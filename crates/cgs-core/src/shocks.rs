//! Wave 36B: 3D Rankine-Hugoniot Shock Finder ($\mathcal{M}_s$ & Kang+07 Dissipation),
//! Gunn & Gott (1972) Ram-Pressure Stripping (Jellyfish) Lab & $\beta$-Model/Unsharp-Masked
//! AGN X-Ray Cavity Detector (`cgs-core`).
//!
//! All heavy loops execute in parallel via `rayon` with FP64 accumulators.
//! Includes publication-ready CSV and ApJ LaTeX `deluxetable` exporters for all three labs.

use crate::galaxy_props::{orthonormal_disk_basis, synthesize_demo_disk_bulge_stars};
use crate::projections::{
    project_multi_messenger_maps, ProjectionCamera, ProjectionConfig, ProjectionMapKind,
};
use crate::raycast::SpatialIndex;
use crate::snapshot::{GasSnapshot, SimFormat, SnapshotMeta, SplitMix64};
use crate::xray::{cell_volume_kpc3, KPC3_TO_CM3, KPC_TO_CM, K_B_ERG_K, MSUN_G, M_P_G, X_HYDROGEN};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::collections::VecDeque;
use std::f64::consts::{PI, TAU};
use std::time::Instant;

/// Adiabatic index for monatomic ideal cosmic plasma.
pub const GAMMA_IDEAL: f64 = 5.0 / 3.0;
/// Mean molecular weight for fully ionized primordial+cosmic plasma.
pub const MU_IONIZED: f64 = 0.59;
/// Gravitational constant in CGS [cm^3 g^-1 s^-2].
pub const G_CGS: f64 = 6.674_30e-8;
/// Seconds per Myr.
pub const SEC_PER_MYR: f64 = 3.155_76e13;
/// Default minimum temperature [K] to exclude cold eEOS ISM floor from shock finding.
pub const DEFAULT_SHOCK_T_MIN_K: f64 = 1.5e4;
/// Default minimum Mach number for shock classification (Schaal & Springel 2015).
pub const DEFAULT_SHOCK_MACH_MIN: f64 = 1.3;
/// Mach boundary separating internal feedback/merger shocks from external virial accretion shocks.
pub const ACCRETION_SHOCK_MACH_SPLIT: f64 = 5.0;

// ============================================================================
// 1. 3D Rankine-Hugoniot Shock Finder & Kang et al. (2007) Dissipation Engine
// ============================================================================

/// Request configuration for 3D Rankine-Hugoniot shock analysis.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShockAnalysisRequest {
    /// Optional preset (`"active"`, `"demo_icm_merger"`, `"demo_cgm_outflow"`).
    #[serde(default)]
    pub preset: Option<String>,
    /// Exclude cold eEOS ISM cells below `t_min_k` (default `true`).
    #[serde(default = "default_true")]
    pub exclude_cold_ism: bool,
    /// Minimum gas temperature [K] when `exclude_cold_ism` is true (default `1.5e4`).
    #[serde(default)]
    pub t_min_k: Option<f64>,
    /// Minimum Mach number threshold (default `1.3`).
    #[serde(default)]
    pub mach_min: Option<f64>,
    /// Number of k-NN neighbors for local 3D gradient estimation (default `18`, clamped `8..=32`).
    #[serde(default)]
    pub k_neighbors: Option<usize>,
    /// 2D projected shock-surface map resolution (default `96`, clamped `32..=192`).
    #[serde(default)]
    pub map_size: Option<usize>,
}

fn default_true() -> bool {
    true
}

impl Default for ShockAnalysisRequest {
    fn default() -> Self {
        Self {
            preset: None,
            exclude_cold_ism: true,
            t_min_k: Some(DEFAULT_SHOCK_T_MIN_K),
            mach_min: Some(DEFAULT_SHOCK_MACH_MIN),
            k_neighbors: Some(18),
            map_size: Some(96),
        }
    }
}

/// One logarithmic Mach bin in the differential shock dissipation spectrum $dE_{\rm diss}/d\log_{10}\mathcal{M}_s$.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShockSpectrumBin {
    pub log_mach_min: f64,
    pub log_mach_max: f64,
    pub log_mach_center: f64,
    pub mach_center: f64,
    /// Differential dissipated energy per decade of Mach number [erg s^-1].
    pub de_dlogm_erg_s: f64,
    /// Total dissipated power in this bin [erg s^-1].
    pub e_diss_bin_erg_s: f64,
    /// Number of shock-surface cells in this bin.
    pub cell_count: usize,
    /// Cumulative shock surface area in this bin [kpc^2].
    pub area_kpc2: f64,
    /// `"internal"` ($1.3 \le \mathcal{M}_s < 5$) or `"accretion"` ($\mathcal{M}_s \ge 5$).
    pub regime: String,
}

/// Complete 3D Rankine-Hugoniot shock analysis output.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShockAnalysisResult {
    pub snapshot_name: String,
    pub source_label: String,
    pub num_cells_total: usize,
    pub num_shock_cells: usize,
    pub num_internal_cells: usize,
    pub num_accretion_cells: usize,
    pub shock_volume_fraction: f64,
    /// Total thermal energy dissipation rate [erg s^-1].
    pub e_diss_total_erg_s: f64,
    /// Internal feedback / merger shock dissipation ($1.3 \le \mathcal{M}_s < 5$) [erg s^-1].
    pub e_diss_internal_erg_s: f64,
    /// External virial accretion shock dissipation ($\mathcal{M}_s \ge 5$) [erg s^-1].
    pub e_diss_accretion_erg_s: f64,
    pub f_internal: f64,
    pub f_accretion: f64,
    /// Mach number at the peak of $dE_{\rm diss}/d\log_{10}\mathcal{M}_s$.
    pub mach_peak: f64,
    /// Dissipation-weighted mean Mach number.
    pub mach_weighted_mean: f64,
    /// Maximum detected Mach number.
    pub mach_max: f64,
    /// Median shock speed $v_s$ [km s^-1] weighted by dissipation.
    pub v_shock_mean_kms: f64,
    /// Mean Kang+07 cosmic-ray acceleration efficiency weighted by kinetic flux.
    pub mean_cr_efficiency: f64,
    /// Differential shock energy spectrum.
    pub spectrum: Vec<ShockSpectrumBin>,
    /// 2D projected shock-surface map resolution (`map_size x map_size`).
    pub map_size: usize,
    pub half_extent_kpc: f64,
    /// Row-major `map_size^2` dissipation-weighted / peak Mach number projection.
    pub mach_map: Vec<f32>,
    /// Row-major `map_size^2` projected $\log_{10}(E_{\rm diss} / [\mathrm{erg\,s^{-1}\,kpc^{-2}}])$.
    pub ediss_map: Vec<f32>,
    pub csv: String,
    pub latex: String,
    pub elapsed_ms: f64,
}

/// Exact Rankine-Hugoniot Mach number from downstream/upstream pressure jump $P_2 / P_1$ ($\gamma = 5/3$):
///
/// $$\mathcal{M}_s = \sqrt{\frac{(\gamma + 1)(P_2 / P_1) + (\gamma - 1)}{2\gamma}}$$
#[inline]
pub fn rankine_hugoniot_mach_from_pressure_ratio(p2_over_p1: f64, gamma: f64) -> f64 {
    if !p2_over_p1.is_finite() || p2_over_p1 <= 1.0 {
        return 1.0;
    }
    let val = ((gamma + 1.0) * p2_over_p1 + (gamma - 1.0)) / (2.0 * gamma);
    val.max(1.0).sqrt()
}

/// Exact Rankine-Hugoniot pressure jump $P_2 / P_1$ for a shock of Mach number $\mathcal{M}$ ($\gamma = 5/3$).
#[inline]
pub fn rankine_hugoniot_pressure_ratio(mach: f64, gamma: f64) -> f64 {
    let m2 = mach.max(1.0).powi(2);
    (2.0 * gamma * m2 - (gamma - 1.0)) / (gamma + 1.0)
}

/// Exact Rankine-Hugoniot density compression ratio $\rho_2 / \rho_1$ for Mach number $\mathcal{M}$.
#[inline]
pub fn rankine_hugoniot_density_ratio(mach: f64, gamma: f64) -> f64 {
    let m2 = mach.max(1.0).powi(2);
    ((gamma + 1.0) * m2) / ((gamma - 1.0) * m2 + 2.0)
}

/// Exact Rankine-Hugoniot temperature jump $T_2 / T_1$ for Mach number $\mathcal{M}$.
#[inline]
pub fn rankine_hugoniot_temperature_ratio(mach: f64, gamma: f64) -> f64 {
    let p_ratio = rankine_hugoniot_pressure_ratio(mach, gamma);
    let r_ratio = rankine_hugoniot_density_ratio(mach, gamma);
    p_ratio / r_ratio
}

/// Kang et al. (2007) / Ryu et al. (2003) gas thermalization efficiency $f_{\rm diss}(\mathcal{M}_s)$
/// for $\gamma = 5/3$ ideal plasma:
///
/// $$f_{\rm diss}(\mathcal{M}) = \frac{2}{\gamma(\gamma - 1)\mathcal{M}^2 r}
///   \left[\frac{2\gamma \mathcal{M}^2 - (\gamma - 1)}{\gamma + 1} - r^\gamma\right]$$
///
/// Smoothly rises from $0$ at $\mathcal{M} = 1$ to $9/16 = 0.5625$ as $\mathcal{M} \to \infty$.
#[inline]
pub fn kang07_thermal_efficiency(mach: f64) -> f64 {
    if !mach.is_finite() || mach <= 1.0 {
        return 0.0;
    }
    let g = GAMMA_IDEAL;
    let m2 = mach * mach;
    let r = ((g + 1.0) * m2) / ((g - 1.0) * m2 + 2.0);
    let p_ratio = (2.0 * g * m2 - (g - 1.0)) / (g + 1.0);
    let bracket = (p_ratio - r.powf(g)).max(0.0);
    let denom = g * (g - 1.0) * m2 * r;
    (2.0 * bracket / denom).clamp(0.0, 0.5625)
}

/// Kang et al. (2007, ApJ 669, 729) diffusive shock acceleration cosmic-ray efficiency $\eta_{\rm CR}(\mathcal{M}_s)$
/// (pre-existing CRs negligible, Table 1 / Eq. 4 fit in ascending powers of $x = \mathcal{M}_s - 1$).
#[inline]
pub fn kang07_cr_efficiency(mach: f64) -> f64 {
    if !mach.is_finite() || mach < 2.0 {
        return 0.0;
    }
    let x = mach - 1.0;
    let eta = (5.46 - 9.78 * x + 4.17 * x.powi(2) - 0.334 * x.powi(3) + 0.570 * x.powi(4))
        / mach.powi(4);
    eta.clamp(0.0, 0.57)
}

/// Ideal gas mass density $\rho$ [g cm^-3] from hydrogen number density $n_{\rm H}$ [cm^-3].
#[inline]
fn cell_rho_cgs(nh_cm3: f64) -> f64 {
    (nh_cm3.max(1e-30) * M_P_G) / X_HYDROGEN
}

/// Ideal gas thermal pressure $P_{\rm th} = (\rho / (\mu m_p)) k_B T$ [dyn cm^-2].
#[inline]
fn cell_pressure_cgs(nh_cm3: f64, temp_k: f64) -> f64 {
    let rho = cell_rho_cgs(nh_cm3);
    (rho / (MU_IONIZED * M_P_G)) * K_B_ERG_K * temp_k.max(1.0)
}

/// Precomputed $\gamma k_B / (\mu m_p)$ [cm^2 s^-2 K^-1] so `sound_speed_cms` avoids division.
const SOUND_SPEED_COEFF_SQ: f64 = (GAMMA_IDEAL * K_B_ERG_K) / (MU_IONIZED * M_P_G);

/// Adiabatic sound speed $c_s = \sqrt{\gamma k_B T / (\mu m_p)}$ [cm s^-1].
#[inline]
fn sound_speed_cms(temp_k: f64) -> f64 {
    (SOUND_SPEED_COEFF_SQ * temp_k.max(1.0)).sqrt()
}

/// Invert a $3\times 3$ symmetric normal matrix $A$ with mild Tikhonov damping for degenerate
/// stencils, returning `[[0.0; 3]; 3]` when singular.
#[inline]
fn invert_sym_3x3(mut a: [[f64; 3]; 3]) -> [[f64; 3]; 3] {
    let trace = (a[0][0] + a[1][1] + a[2][2]).max(1e-30);
    let reg = 1e-6 * trace;
    a[0][0] += reg;
    a[1][1] += reg;
    a[2][2] += reg;

    let det = a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1])
        - a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0])
        + a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0]);
    if det.abs() < 1e-30 || !det.is_finite() {
        return [[0.0; 3]; 3];
    }
    let inv_det = 1.0 / det;
    let c00 = a[1][1] * a[2][2] - a[1][2] * a[2][1];
    let c01 = -(a[1][0] * a[2][2] - a[1][2] * a[2][0]);
    let c02 = a[1][0] * a[2][1] - a[1][1] * a[2][0];
    let c10 = -(a[0][1] * a[2][2] - a[0][2] * a[2][1]);
    let c11 = a[0][0] * a[2][2] - a[0][2] * a[2][0];
    let c12 = -(a[0][0] * a[2][1] - a[0][1] * a[2][0]);
    let c20 = a[0][1] * a[1][2] - a[0][2] * a[1][1];
    let c21 = -(a[0][0] * a[1][2] - a[0][2] * a[1][0]);
    let c22 = a[0][0] * a[1][1] - a[0][1] * a[1][0];
    [
        [c00 * inv_det, c10 * inv_det, c20 * inv_det],
        [c01 * inv_det, c11 * inv_det, c21 * inv_det],
        [c02 * inv_det, c12 * inv_det, c22 * inv_det],
    ]
}

#[inline]
fn mat3_vec3(m: &[[f64; 3]; 3], b: [f64; 3]) -> [f64; 3] {
    [
        m[0][0] * b[0] + m[0][1] * b[1] + m[0][2] * b[2],
        m[1][0] * b[0] + m[1][1] * b[1] + m[1][2] * b[2],
        m[2][0] * b[0] + m[2][1] * b[1] + m[2][2] * b[2],
    ]
}

struct CellThermo {
    rho: f64,
    tk: f64,
    p: f64,
    vol: f64,
    ln_rho: f64,
    ln_t: f64,
}

struct CellGrad {
    div_v: f64,
    grad_t: [f64; 3],
    grad_rho: [f64; 3],
    grad_p: [f64; 3],
    h_local_kpc: f64,
}

/// Run the 3D Rankine-Hugoniot shock finder and Kang et al. (2007) dissipation analysis on a snapshot.
pub fn analyze_shocks(
    snap: &GasSnapshot,
    index_opt: Option<&SpatialIndex>,
    req: &ShockAnalysisRequest,
    source_label: &str,
) -> ShockAnalysisResult {
    let t0 = Instant::now();
    let n = snap.len();
    let map_size = req.map_size.unwrap_or(96).clamp(32, 192);
    let half_ext = (snap.meta.rvir_kpc * 1.15)
        .max(snap.meta.box_size_kpc * 0.48)
        .max(10.0);

    if n < 8 {
        return empty_shock_result(snap, source_label, map_size, half_ext, t0);
    }

    let owned_index;
    let index = match index_opt {
        Some(idx) => idx,
        None => {
            owned_index = SpatialIndex::build(snap);
            &owned_index
        }
    };

    let t_min_k = if req.exclude_cold_ism {
        req.t_min_k.unwrap_or(DEFAULT_SHOCK_T_MIN_K).max(1.0)
    } else {
        1.0
    };
    let mach_min = req.mach_min.unwrap_or(DEFAULT_SHOCK_MACH_MIN).clamp(1.05, 10.0);
    let k_nn = req.k_neighbors.unwrap_or(18).clamp(8, 32).min(n);

    // Precompute cell thermodynamic scalars & logs in FP64 once per cell (parallel)
    let thermo: Vec<CellThermo> = (0..n)
        .into_par_iter()
        .map(|i| {
            let nh = (snap.nh_cm3[i] as f64).max(1e-30);
            let tk = (snap.temp_k[i] as f64).max(1.0);
            let rho = cell_rho_cgs(nh);
            let p = cell_pressure_cgs(nh, tk);
            let vol = cell_volume_kpc3(snap, i);
            CellThermo {
                rho,
                tk,
                p,
                vol,
                ln_rho: rho.ln(),
                ln_t: tk.ln(),
            }
        })
        .collect();

    // Pass 1: Parallel weighted least-squares local gradients (div v, grad T, grad rho, grad P)
    // Reuses a per-thread kNN scratch buffer, precomputed (ln_rho, ln_t) (zero inner-loop ln()),
    // single 3x3 normal matrix inversion per cell, and ideal-gas identity grad_p = grad_rho + grad_t.
    let grads: Vec<CellGrad> = (0..n)
        .into_par_iter()
        .map_init(
            || Vec::<(usize, f32)>::with_capacity(k_nn),
            |nbs, i| {
                let p_i = [snap.x_kpc[i], snap.y_kpc[i], snap.z_kpc[i]];
                let px_i = p_i[0] as f64;
                let py_i = p_i[1] as f64;
                let pz_i = p_i[2] as f64;
                index.nearest_k_into(p_i, k_nn, nbs);
                let mut m00 = 0.0_f64;
                let mut m01 = 0.0_f64;
                let mut m02 = 0.0_f64;
                let mut m11 = 0.0_f64;
                let mut m12 = 0.0_f64;
                let mut m22 = 0.0_f64;
                let mut b_vx = [0.0_f64; 3];
                let mut b_vy = [0.0_f64; 3];
                let mut b_vz = [0.0_f64; 3];
                let mut b_t = [0.0_f64; 3];
                let mut b_rho = [0.0_f64; 3];

                let ti = &thermo[i];
                let ln_rho_i = ti.ln_rho;
                let ln_t_i = ti.ln_t;
                let vol_i = ti.vol;
                let vx_i = snap.vx_kms[i] as f64;
                let vy_i = snap.vy_kms[i] as f64;
                let vz_i = snap.vz_kms[i] as f64;

                let mut dist_sum = 0.0_f64;
                let mut dist_cnt = 0usize;
                for &(j, d_f32) in nbs.iter() {
                    if j == i {
                        continue;
                    }
                    let d = d_f32 as f64;
                    if d <= 1e-12 || !d.is_finite() {
                        continue;
                    }
                    dist_sum += d;
                    dist_cnt += 1;
                }
                let h_mean = if dist_cnt > 0 {
                    dist_sum / dist_cnt as f64
                } else {
                    (vol_i.cbrt()).max(snap.hsml_kpc[i] as f64).max(1e-3)
                };
                let eps2 = (0.25 * h_mean) * (0.25 * h_mean);

                for &(j, d_f32) in nbs.iter() {
                    if j == i {
                        continue;
                    }
                    let d = d_f32 as f64;
                    if d <= 1e-12 || !d.is_finite() {
                        continue;
                    }
                    let dx = snap.x_kpc[j] as f64 - px_i;
                    let dy = snap.y_kpc[j] as f64 - py_i;
                    let dz = snap.z_kpc[j] as f64 - pz_i;
                    let w = 1.0 / (d * d + eps2);
                    let wx = w * dx;
                    let wy = w * dy;
                    let wz = w * dz;

                    let tj = &thermo[j];
                    let dvx = snap.vx_kms[j] as f64 - vx_i;
                    let dvy = snap.vy_kms[j] as f64 - vy_i;
                    let dvz = snap.vz_kms[j] as f64 - vz_i;
                    // Log-differences from precomputed (ln_t, ln_rho) — zero inner-loop ln()/div
                    let dt = tj.ln_t - ln_t_i;
                    let drho = tj.ln_rho - ln_rho_i;

                    b_vx[0] += wx * dvx;
                    b_vx[1] += wy * dvx;
                    b_vx[2] += wz * dvx;
                    b_vy[0] += wx * dvy;
                    b_vy[1] += wy * dvy;
                    b_vy[2] += wz * dvy;
                    b_vz[0] += wx * dvz;
                    b_vz[1] += wy * dvz;
                    b_vz[2] += wz * dvz;
                    b_t[0] += wx * dt;
                    b_t[1] += wy * dt;
                    b_t[2] += wz * dt;
                    b_rho[0] += wx * drho;
                    b_rho[1] += wy * drho;
                    b_rho[2] += wz * drho;
                    // Symmetric 3x3 normal matrix: accumulate only 6 upper-triangle entries.
                    m00 += wx * dx;
                    m01 += wx * dy;
                    m02 += wx * dz;
                    m11 += wy * dy;
                    m12 += wy * dz;
                    m22 += wz * dz;
                }
                let m_mat = [[m00, m01, m02], [m01, m11, m12], [m02, m12, m22]];
                let m_inv = invert_sym_3x3(m_mat);
                let div_v = (m_inv[0][0] * b_vx[0] + m_inv[0][1] * b_vx[1] + m_inv[0][2] * b_vx[2])
                    + (m_inv[1][0] * b_vy[0] + m_inv[1][1] * b_vy[1] + m_inv[1][2] * b_vy[2])
                    + (m_inv[2][0] * b_vz[0] + m_inv[2][1] * b_vz[1] + m_inv[2][2] * b_vz[2]);
                let g_t = mat3_vec3(&m_inv, b_t);
                let g_rho = mat3_vec3(&m_inv, b_rho);
                // Ideal gas: ln(P) = ln(rho) + ln(T) + const => grad_p = grad_rho + grad_t
                let g_p = [g_rho[0] + g_t[0], g_rho[1] + g_t[1], g_rho[2] + g_t[2]];

                let h_cell = (vol_i.cbrt()).max(0.5 * h_mean).max(1e-4);
                CellGrad {
                    div_v,
                    grad_t: g_t,
                    grad_rho: g_rho,
                    grad_p: g_p,
                    h_local_kpc: h_cell,
                }
            },
        )
        .collect();

    // Pass 2: Parallel shock-zone screening, shock-normal upstream/downstream probing & Rankine-Hugoniot Mach
    struct ShockCellHit {
        idx: usize,
        mach: f64,
        v_shock_kms: f64,
        e_diss_erg_s: f64,
        f_kin_area_erg_s: f64,
        cr_eff: f64,
        area_kpc2: f64,
        vol_kpc3: f64,
    }

    let hits: Vec<ShockCellHit> = (0..n)
        .into_par_iter()
        .filter_map(|i| {
            let ti = &thermo[i];
            let t_i = ti.tk;
            let vol_i = ti.vol;
            if t_i < t_min_k {
                return None;
            }
            let g = &grads[i];
            // Early-reject non-convergent cells before computing sound_speed_cms (avoids sqrt()).
            if !g.div_v.is_finite() || g.div_v >= 0.0 {
                return None;
            }
            // Aligned temperature, density, and pressure gradients: eliminates contact discontinuities & shear flows
            let dot_t_rho = g.grad_t[0] * g.grad_rho[0]
                + g.grad_t[1] * g.grad_rho[1]
                + g.grad_t[2] * g.grad_rho[2];
            if dot_t_rho <= 0.0 {
                return None;
            }
            let dot_t_p = g.grad_t[0] * g.grad_p[0]
                + g.grad_t[1] * g.grad_p[1]
                + g.grad_t[2] * g.grad_p[2];
            if dot_t_p <= 0.0 {
                return None;
            }
            let cs_i_kms = sound_speed_cms(t_i) * 1.0e-5;
            // Require strictly convergent flow above numerical noise floor
            let div_floor = -1.0e-3 * (cs_i_kms / g.h_local_kpc.max(1e-4));
            if g.div_v >= div_floor {
                return None;
            }
            let norm_t2 = g.grad_t[0] * g.grad_t[0]
                + g.grad_t[1] * g.grad_t[1]
                + g.grad_t[2] * g.grad_t[2];
            let norm_rho2 = g.grad_rho[0] * g.grad_rho[0]
                + g.grad_rho[1] * g.grad_rho[1]
                + g.grad_rho[2] * g.grad_rho[2];
            // Require norm_t > 1e-9, norm_rho > 1e-9, and cos(grad T, grad rho) >= 0.2 (squared check avoids norm_rho sqrt)
            if norm_t2 <= 1e-18 || norm_rho2 <= 1e-18 || dot_t_rho * dot_t_rho < 0.04 * norm_t2 * norm_rho2 {
                return None;
            }
            let norm_t = norm_t2.sqrt();

            // Shock normal n_s = -grad(T) / |grad(T)| points from post-shock (2) into pre-shock (1)
            let inv_norm_t = 1.0 / norm_t;
            let n_s = [
                -g.grad_t[0] * inv_norm_t,
                -g.grad_t[1] * inv_norm_t,
                -g.grad_t[2] * inv_norm_t,
            ];

            let pos_i = [
                snap.x_kpc[i] as f64,
                snap.y_kpc[i] as f64,
                snap.z_kpc[i] as f64,
            ];
            let step = g.h_local_kpc;

            // Shock-surface thinning along +/- n_s (Schaal & Springel 2015): keep local max of (-div v)
            let probe_idx = |mult: f64| -> usize {
                let pt = [
                    (pos_i[0] + mult * step * n_s[0]) as f32,
                    (pos_i[1] + mult * step * n_s[1]) as f32,
                    (pos_i[2] + mult * step * n_s[2]) as f32,
                ];
                index.nearest_cell(pt).map_or(i, |(idx, _)| idx)
            };

            let up1 = probe_idx(1.0);
            let dn1 = probe_idx(-1.0);
            let my_conv = -g.div_v;
            // Asymmetric tie-break along +/- n_s: `conv_up > my_conv * TIE_EPS` and
            // `conv_dn * TIE_EPS >= my_conv` are exact logical complements for an
            // adjacent pair (A, B) with up1(A) == B and dn1(B) == A, so equal-convergence
            // planar shock layers retain strictly one layer (post-shock) instead of doubling
            // shock surface area A_s and dissipation E_diss.
            const TIE_EPS: f64 = 1.0 + 1.0e-4;
            if up1 != i && (-grads[up1].div_v) > my_conv * TIE_EPS {
                return None;
            }
            if dn1 != i && (-grads[dn1].div_v) * TIE_EPS >= my_conv {
                return None;
            }

            // Sample upstream (pre-shock, along +n_s) and downstream (post-shock, along -n_s) across 1.5..4.0 h
            // to bridge finite shock-zone width cleanly without losing planar jump accuracy.
            let mut p1_min = f64::INFINITY;
            let mut rho1_at_min = ti.rho;
            let mut t1_at_min = ti.tk;
            let mut p2_max = 0.0_f64;
            let mut t2_at_max = ti.tk;
            let mut rho2_at_max = ti.rho;

            for mult in [1.2, 2.0, 3.0, 4.0] {
                let u_idx = probe_idx(mult);
                let tu = &thermo[u_idx];
                if tu.p < p1_min {
                    p1_min = tu.p;
                    rho1_at_min = tu.rho;
                    t1_at_min = tu.tk;
                }
                let d_idx = probe_idx(-mult);
                let td = &thermo[d_idx];
                if td.p > p2_max {
                    p2_max = td.p;
                    rho2_at_max = td.rho;
                    t2_at_max = td.tk;
                }
            }

            if !p1_min.is_finite()
                || p1_min <= 0.0
                || p2_max <= p1_min * 1.05
                || t2_at_max <= t1_at_min * 1.01
                || rho2_at_max <= rho1_at_min * 1.01
            {
                return None;
            }

            let p_ratio = p2_max / p1_min;
            let mach = rankine_hugoniot_mach_from_pressure_ratio(p_ratio, GAMMA_IDEAL);
            if mach < mach_min || !mach.is_finite() {
                return None;
            }

            let cs1_cms = sound_speed_cms(t1_at_min);
            let vs_cms = mach * cs1_cms;
            let f_kin = 0.5 * rho1_at_min * vs_cms * vs_cms * vs_cms;
            let f_diss = kang07_thermal_efficiency(mach);
            let cr_eff = kang07_cr_efficiency(mach);
            let cbrt_vol = vol_i.cbrt();
            let area_kpc2 = cbrt_vol * cbrt_vol;
            let area_cm2 = area_kpc2 * (KPC_TO_CM * KPC_TO_CM);
            let e_diss = f_diss * f_kin * area_cm2;

            Some(ShockCellHit {
                idx: i,
                mach,
                v_shock_kms: vs_cms * 1.0e-5,
                e_diss_erg_s: e_diss,
                f_kin_area_erg_s: f_kin * area_cm2,
                cr_eff,
                area_kpc2,
                vol_kpc3: vol_i,
            })
        })
        .collect();

    // Aggregate spectrum, budgets, and 2D shock-surface projection map in FP64
    let n_bins = 24usize;
    let log_m_min = 0.10_f64; // M ~ 1.26
    let log_m_max = 1.90_f64; // M ~ 79.4
    let dlog_m = (log_m_max - log_m_min) / n_bins as f64;

    let mut bin_e = vec![0.0_f64; n_bins];
    let mut bin_cnt = vec![0usize; n_bins];
    let mut bin_area = vec![0.0_f64; n_bins];

    let mut e_tot = 0.0_f64;
    let mut e_int = 0.0_f64;
    let mut e_acc = 0.0_f64;
    let mut n_int = 0usize;
    let mut n_acc = 0usize;
    let mut mach_w_sum = 0.0_f64;
    let mut vs_w_sum = 0.0_f64;
    let mut cr_w_sum = 0.0_f64;
    let mut kin_tot = 0.0_f64;
    let mut mach_max = 0.0_f64;
    let mut shock_vol = 0.0_f64;

    let total_vol: f64 = thermo.iter().map(|t| t.vol).sum();

    let n_pix = map_size * map_size;
    let mut map_mach_num = vec![0.0_f64; n_pix];
    let mut map_ediss_sum = vec![0.0_f64; n_pix];

    let center = snap.effective_center_kpc();
    let pix_kpc = (2.0 * half_ext) / map_size as f64;
    let inv_pix_kpc = 1.0 / pix_kpc;
    let inv_pix_area_kpc2 = inv_pix_kpc * inv_pix_kpc;
    let inv_dlog_m = 1.0 / dlog_m;
    const SPLAT_W: [[f64; 3]; 3] = [
        [0.04, 0.10, 0.04],
        [0.10, 0.44, 0.10],
        [0.04, 0.10, 0.04],
    ];

    for h in &hits {
        e_tot += h.e_diss_erg_s;
        mach_w_sum += h.mach * h.e_diss_erg_s;
        vs_w_sum += h.v_shock_kms * h.e_diss_erg_s;
        cr_w_sum += h.cr_eff * h.f_kin_area_erg_s;
        kin_tot += h.f_kin_area_erg_s;
        shock_vol += h.vol_kpc3;
        if h.mach > mach_max {
            mach_max = h.mach;
        }
        if h.mach < ACCRETION_SHOCK_MACH_SPLIT {
            e_int += h.e_diss_erg_s;
            n_int += 1;
        } else {
            e_acc += h.e_diss_erg_s;
            n_acc += 1;
        }

        let lm = h.mach.max(1.01).log10();
        let bi = (((lm - log_m_min) * inv_dlog_m).floor() as isize).clamp(0, (n_bins - 1) as isize)
            as usize;
        bin_e[bi] += h.e_diss_erg_s;
        bin_cnt[bi] += 1;
        bin_area[bi] += h.area_kpc2;

        // Splat onto 2D XY shock-surface projection map (small 3x3 Gaussian footprint for clean continuity)
        let dx = snap.x_kpc[h.idx] as f64 - center[0];
        let dy = snap.y_kpc[h.idx] as f64 - center[1];
        let px = ((dx + half_ext) * inv_pix_kpc).floor() as isize;
        let py = ((dy + half_ext) * inv_pix_kpc).floor() as isize;
        if px >= -1 && px <= map_size as isize && py >= -1 && py <= map_size as isize {
            for oy in -1..=1_isize {
                let yy = py + oy;
                if yy < 0 || yy >= map_size as isize {
                    continue;
                }
                let row_p = (yy as usize) * map_size;
                let w_row = SPLAT_W[(oy + 1) as usize];
                for ox in -1..=1_isize {
                    let xx = px + ox;
                    if xx < 0 || xx >= map_size as isize {
                        continue;
                    }
                    let idx_p = row_p + (xx as usize);
                    let ew = h.e_diss_erg_s * w_row[(ox + 1) as usize];
                    map_ediss_sum[idx_p] += ew;
                    map_mach_num[idx_p] += h.mach * ew;
                }
            }
        }
    }

    let mut spectrum = Vec::with_capacity(n_bins);
    let mut peak_de = -1.0_f64;
    let mut mach_peak = 0.0_f64;
    for b in 0..n_bins {
        let lo = log_m_min + (b as f64) * dlog_m;
        let hi = lo + dlog_m;
        let mid = 0.5 * (lo + hi);
        let mc = 10.0_f64.powf(mid);
        let de_dlogm = bin_e[b] / dlog_m;
        if de_dlogm > peak_de && bin_cnt[b] > 0 {
            peak_de = de_dlogm;
            mach_peak = mc;
        }
        spectrum.push(ShockSpectrumBin {
            log_mach_min: lo,
            log_mach_max: hi,
            log_mach_center: mid,
            mach_center: mc,
            de_dlogm_erg_s: de_dlogm,
            e_diss_bin_erg_s: bin_e[b],
            cell_count: bin_cnt[b],
            area_kpc2: bin_area[b],
            regime: if mc < ACCRETION_SHOCK_MACH_SPLIT {
                "internal".to_string()
            } else {
                "accretion".to_string()
            },
        });
    }

    let mach_map: Vec<f32> = (0..n_pix)
        .map(|p| {
            let den = map_ediss_sum[p];
            if den > 0.0 {
                (map_mach_num[p] / den) as f32
            } else {
                0.0
            }
        })
        .collect();
    let ediss_map: Vec<f32> = (0..n_pix)
        .map(|p| {
            let val = map_ediss_sum[p] * inv_pix_area_kpc2;
            if val > 0.0 {
                val.log10() as f32
            } else {
                0.0
            }
        })
        .collect();

    let f_internal = if e_tot > 0.0 { e_int / e_tot } else { 0.0 };
    let f_accretion = if e_tot > 0.0 { e_acc / e_tot } else { 0.0 };
    let mach_weighted_mean = if e_tot > 0.0 { mach_w_sum / e_tot } else { 0.0 };
    let v_shock_mean_kms = if e_tot > 0.0 { vs_w_sum / e_tot } else { 0.0 };
    let mean_cr_efficiency = if kin_tot > 0.0 { cr_w_sum / kin_tot } else { 0.0 };
    let shock_volume_fraction = if total_vol > 0.0 {
        (shock_vol / total_vol).clamp(0.0, 1.0)
    } else {
        0.0
    };

    let mut res = ShockAnalysisResult {
        snapshot_name: snap.meta.name.clone(),
        source_label: source_label.to_string(),
        num_cells_total: n,
        num_shock_cells: hits.len(),
        num_internal_cells: n_int,
        num_accretion_cells: n_acc,
        shock_volume_fraction,
        e_diss_total_erg_s: e_tot,
        e_diss_internal_erg_s: e_int,
        e_diss_accretion_erg_s: e_acc,
        f_internal,
        f_accretion,
        mach_peak,
        mach_weighted_mean,
        mach_max,
        v_shock_mean_kms,
        mean_cr_efficiency,
        spectrum,
        map_size,
        half_extent_kpc: half_ext,
        mach_map,
        ediss_map,
        csv: String::new(),
        latex: String::new(),
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    };
    res.csv = format_shocks_csv(&res);
    res.latex = format_shocks_latex(&res);
    res
}

fn empty_shock_result(
    snap: &GasSnapshot,
    source_label: &str,
    map_size: usize,
    half_ext: f64,
    t0: Instant,
) -> ShockAnalysisResult {
    let mut res = ShockAnalysisResult {
        snapshot_name: snap.meta.name.clone(),
        source_label: source_label.to_string(),
        num_cells_total: snap.len(),
        num_shock_cells: 0,
        num_internal_cells: 0,
        num_accretion_cells: 0,
        shock_volume_fraction: 0.0,
        e_diss_total_erg_s: 0.0,
        e_diss_internal_erg_s: 0.0,
        e_diss_accretion_erg_s: 0.0,
        f_internal: 0.0,
        f_accretion: 0.0,
        mach_peak: 0.0,
        mach_weighted_mean: 0.0,
        mach_max: 0.0,
        v_shock_mean_kms: 0.0,
        mean_cr_efficiency: 0.0,
        spectrum: Vec::new(),
        map_size,
        half_extent_kpc: half_ext,
        mach_map: vec![0.0; map_size * map_size],
        ediss_map: vec![0.0; map_size * map_size],
        csv: String::new(),
        latex: String::new(),
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    };
    res.csv = format_shocks_csv(&res);
    res.latex = format_shocks_latex(&res);
    res
}

fn format_shocks_csv(r: &ShockAnalysisResult) -> String {
    let mut out = String::with_capacity(2048);
    out.push_str("# HaloSight - 3D Rankine-Hugoniot Shock Finder (Kang+07 Dissipation)\n");
    out.push_str(&format!("# snapshot,{}\n", r.snapshot_name.replace(',', ";")));
    out.push_str(&format!("# e_diss_total_erg_s,{:.6e}\n", r.e_diss_total_erg_s));
    out.push_str(&format!("# f_internal,{:.4}\n", r.f_internal));
    out.push_str(&format!("# f_accretion,{:.4}\n", r.f_accretion));
    out.push_str(&format!("# mach_peak,{:.4}\n", r.mach_peak));
    out.push_str("log_mach_min,log_mach_max,mach_center,de_dlogm_erg_s,e_diss_bin_erg_s,cell_count,area_kpc2,regime\n");
    for b in &r.spectrum {
        out.push_str(&format!(
            "{:.4},{:.4},{:.4},{:.6e},{:.6e},{},{:.4},{}\n",
            b.log_mach_min,
            b.log_mach_max,
            b.mach_center,
            b.de_dlogm_erg_s,
            b.e_diss_bin_erg_s,
            b.cell_count,
            b.area_kpc2,
            b.regime
        ));
    }
    out
}

fn format_shocks_latex(r: &ShockAnalysisResult) -> String {
    let mut out = String::with_capacity(1536);
    out.push_str("% HaloSight - 3D Shock Dissipation Spectrum (ApJ deluxetable)\n");
    out.push_str("\\begin{deluxetable}{ccccc}\n");
    out.push_str("\\tablecaption{3D Rankine-Hugoniot Shock Energy Dissipation Spectrum}\n");
    out.push_str("\\tablehead{\\colhead{$\\mathcal{M}_s$} & \\colhead{$dE_{\\rm diss}/d\\log_{10}\\mathcal{M}_s$} & \\colhead{$N_{\\rm cells}$} & \\colhead{$A_s$} & \\colhead{Regime} \\\\\n");
    out.push_str("\\colhead{} & \\colhead{($\\mathrm{erg\\,s^{-1}}$)} & \\colhead{} & \\colhead{($\\mathrm{kpc^2}$)} & \\colhead{}}\n");
    out.push_str("\\startdata\n");
    for b in r.spectrum.iter().filter(|b| b.cell_count > 0) {
        out.push_str(&format!(
            "{:.2} & {:.2e} & {} & {:.1} & {} \\\\\n",
            b.mach_center, b.de_dlogm_erg_s, b.cell_count, b.area_kpc2, b.regime
        ));
    }
    out.push_str("\\enddata\n");
    out.push_str(&format!(
        "\\tablecomments{{Total $E_{{\\rm diss}} = {:.2e}\\,\\mathrm{{erg\\,s^{{-1}}}}$, internal ($\\mathcal{{M}}_s < 5$) fraction $f_{{\\rm int}} = {:.2}$, accretion ($\\mathcal{{M}}_s \\ge 5$) fraction $f_{{\\rm acc}} = {:.2}$.}}\n",
        r.e_diss_total_erg_s, r.f_internal, r.f_accretion
    ));
    out.push_str("\\end{deluxetable}\n");
    out
}

/// Build a physically realistic 3D ICM cluster merger snapshot with both an internal merger
/// bow shock ($\mathcal{M} \sim 2.6$) and an outer virial accretion shock shell ($\mathcal{M} \sim 8\text{--}12$).
pub fn build_demo_icm_merger_snapshot() -> GasSnapshot {
    let mut rng = SplitMix64::new(0x36B0_1C41);
    let nx = 26usize;
    let ny = 26usize;
    let nz = 18usize;
    let n_total = nx * ny * nz;
    let half_xy = 900.0_f64;
    let half_z = 600.0_f64;
    let dx = (2.0 * half_xy) / nx as f64;
    let dz = (2.0 * half_z) / nz as f64;
    let vol_kpc3 = dx * dx * dz;

    let mut x_kpc = Vec::with_capacity(n_total);
    let mut y_kpc = Vec::with_capacity(n_total);
    let mut z_kpc = Vec::with_capacity(n_total);
    let mut vx_kms = Vec::with_capacity(n_total);
    let mut vy_kms = Vec::with_capacity(n_total);
    let mut vz_kms = Vec::with_capacity(n_total);
    let mut nh_cm3 = Vec::with_capacity(n_total);
    let mut temp_k = Vec::with_capacity(n_total);
    let mut metallicity_zsun = Vec::with_capacity(n_total);
    let mut hsml_kpc = Vec::with_capacity(n_total);
    let mut mass_msun = Vec::with_capacity(n_total);
    let mut x_hi = Vec::with_capacity(n_total);

    let r_vir = 620.0_f64;

    for iz in 0..nz {
        let z0 = -half_z + (iz as f64 + 0.5) * dz;
        for iy in 0..ny {
            let y0 = -half_xy + (iy as f64 + 0.5) * dx;
            for ix in 0..nx {
                let x0 = -half_xy + (ix as f64 + 0.5) * dx;
                let x = x0 + rng.next_gaussian() * 0.08 * dx;
                let y = y0 + rng.next_gaussian() * 0.08 * dx;
                let z = z0 + rng.next_gaussian() * 0.08 * dz;
                let r = (x * x + y * y + z * z).sqrt().max(1.0);

                // Smooth ICM beta profile inside R_vir, transitioning across virial accretion shock at r = r_vir
                let base_nh = 1.2e-2 * (1.0 + (r / 120.0).powi(2)).powf(-0.95);
                let base_t = 4.5e7 * (1.0 + (r / 380.0).powi(2)).powf(-0.22);

                let (mut nh, mut tk, mut vx, vy, vz) = if r > r_vir {
                    // Cold infalling IGM/WHIM outside virial shock (M ~ 9 accretion shock across r_vir)
                    let m_acc = 9.0;
                    let r_comp = rankine_hugoniot_density_ratio(m_acc, GAMMA_IDEAL);
                    let t_jump = rankine_hugoniot_temperature_ratio(m_acc, GAMMA_IDEAL);
                    let nh_pre = (base_nh / r_comp).max(1e-6);
                    let t_pre = (base_t / t_jump).max(1.8e5);
                    let cs_pre = sound_speed_cms(t_pre) * 1.0e-5;
                    let v_infall = m_acc * cs_pre * 0.85;
                    (
                        nh_pre,
                        t_pre,
                        -v_infall * (x / r),
                        -v_infall * (y / r),
                        -v_infall * (z / r),
                    )
                } else {
                    // Post-accretion hot ICM with gentle subsonic infall
                    (base_nh, base_t, -90.0 * (x / r), -90.0 * (y / r), -90.0 * (z / r))
                };

                // Internal merger bow shock (parabolic front near x_front = 180 - 0.0014 * (y^2 + z^2))
                // Mach ~ 2.7 driving strong internal dissipation!
                let x_front = 180.0 - 0.0014 * (y * y + z * z);
                if r < r_vir * 0.88 && x < x_front && x > -260.0 && (y * y + z * z).sqrt() < 340.0 {
                    let m_bow = 2.75;
                    let r_comp = rankine_hugoniot_density_ratio(m_bow, GAMMA_IDEAL);
                    let t_jump = rankine_hugoniot_temperature_ratio(m_bow, GAMMA_IDEAL);
                    let cs1 = sound_speed_cms(tk) * 1.0e-5;
                    let v_jump = m_bow * cs1 * (1.0 - 1.0 / r_comp);
                    nh *= r_comp;
                    tk *= t_jump;
                    vx += v_jump;
                }

                let rho = cell_rho_cgs(nh);
                let mass = (rho * vol_kpc3 * KPC3_TO_CM3) / MSUN_G;
                x_kpc.push(x as f32);
                y_kpc.push(y as f32);
                z_kpc.push(z as f32);
                vx_kms.push(vx as f32);
                vy_kms.push(vy as f32);
                vz_kms.push(vz as f32);
                nh_cm3.push(nh as f32);
                temp_k.push(tk as f32);
                metallicity_zsun.push(0.35);
                hsml_kpc.push((0.6 * dx) as f32);
                mass_msun.push(mass as f32);
                x_hi.push(1e-7);
            }
        }
    }

    GasSnapshot {
        meta: SnapshotMeta {
            periodic: false,
            periodic_origin_kpc: None,
            crop_radius_kpc: None,
            name: "Demo ICM Cluster Merger (Bow + Virial Accretion Shocks)".to_string(),
            format: SimFormat::Synthetic,
            num_cells: n_total,
            redshift: 0.08,
            box_size_kpc: 2.0 * half_xy,
            center_kpc: [0.0, 0.0, 0.0],
            rvir_kpc: r_vir,
            eeos_reconstructed_cells: 0,
            eeos_cold_fraction: 0.0,
            xhat: [1.0, 0.0, 0.0],
            yhat: [0.0, 1.0, 0.0],
            lhat: [0.0, 0.0, 1.0],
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
        vx_kms,
        vy_kms,
        vz_kms,
        nh_cm3,
        temp_k,
        metallicity_zsun,
        hsml_kpc,
        mass_msun,
        x_hi,
        bx_ug: Vec::new(),
        by_ug: Vec::new(),
        bz_ug: Vec::new(),
        ne_cm3: Vec::new(),
        sfr_msun_yr: Vec::new(),
        dust_msun: Vec::new(),
        eeos_hi: None,
        stars: None,
        black_holes: None,
        element_abundances: None,
    }
}

/// Build a 3D CGM galactic outflow + virial accretion shock preset.
pub fn build_demo_cgm_outflow_snapshot() -> GasSnapshot {
    let mut rng = SplitMix64::new(0x36B0_C640);
    let nx = 24usize;
    let ny = 24usize;
    let nz = 18usize;
    let n_total = nx * ny * nz;
    let half_xy = 260.0_f64;
    let half_z = 220.0_f64;
    let dx = (2.0 * half_xy) / nx as f64;
    let dz = (2.0 * half_z) / nz as f64;
    let vol_kpc3 = dx * dx * dz;
    let r_vir = 190.0_f64;

    let mut x_kpc = Vec::with_capacity(n_total);
    let mut y_kpc = Vec::with_capacity(n_total);
    let mut z_kpc = Vec::with_capacity(n_total);
    let mut vx_kms = Vec::with_capacity(n_total);
    let mut vy_kms = Vec::with_capacity(n_total);
    let mut vz_kms = Vec::with_capacity(n_total);
    let mut nh_cm3 = Vec::with_capacity(n_total);
    let mut temp_k = Vec::with_capacity(n_total);
    let mut metallicity_zsun = Vec::with_capacity(n_total);
    let mut hsml_kpc = Vec::with_capacity(n_total);
    let mut mass_msun = Vec::with_capacity(n_total);
    let mut x_hi = Vec::with_capacity(n_total);

    for iz in 0..nz {
        let z0 = -half_z + (iz as f64 + 0.5) * dz;
        for iy in 0..ny {
            let y0 = -half_xy + (iy as f64 + 0.5) * dx;
            for ix in 0..nx {
                let x0 = -half_xy + (ix as f64 + 0.5) * dx;
                let x = x0 + rng.next_gaussian() * 0.08 * dx;
                let y = y0 + rng.next_gaussian() * 0.08 * dx;
                let z = z0 + rng.next_gaussian() * 0.08 * dz;
                let r = (x * x + y * y + z * z).sqrt().max(1.0);
                let base_nh = 1.5e-3 * (1.0 + (r / 35.0).powi(2)).powf(-0.9);
                let base_t = 1.6e6 * (1.0 + (r / 120.0).powi(2)).powf(-0.2);

                let (mut nh, mut tk, mut vx, mut vy, mut vz) = if r > r_vir {
                    let m_acc = 6.5;
                    let r_comp = rankine_hugoniot_density_ratio(m_acc, GAMMA_IDEAL);
                    let t_jump = rankine_hugoniot_temperature_ratio(m_acc, GAMMA_IDEAL);
                    let nh_pre = (base_nh / r_comp).max(1e-7);
                    let t_pre = (base_t / t_jump).max(2.5e4);
                    let cs_pre = sound_speed_cms(t_pre) * 1.0e-5;
                    let v_in = m_acc * cs_pre * 0.85;
                    (nh_pre, t_pre, -v_in * x / r, -v_in * y / r, -v_in * z / r)
                } else {
                    (base_nh, base_t, -25.0 * x / r, -25.0 * y / r, -25.0 * z / r)
                };

                // Bipolar AGN/starburst outflow shock bubble (|y| < 95 kpc, cylindrical cone, M ~ 3.2)
                let r_cyl = (x * x + z * z).sqrt();
                if r > 22.0 && r < 95.0 && y.abs() > 0.65 * r_cyl {
                    let m_out = 3.2;
                    let r_comp = rankine_hugoniot_density_ratio(m_out, GAMMA_IDEAL);
                    let t_jump = rankine_hugoniot_temperature_ratio(m_out, GAMMA_IDEAL);
                    let cs1 = sound_speed_cms(tk) * 1.0e-5;
                    let v_out = m_out * cs1 * (1.0 - 1.0 / r_comp);
                    nh *= r_comp;
                    tk *= t_jump;
                    vx += v_out * x / r;
                    vy += v_out * y / r;
                    vz += v_out * z / r;
                }

                let rho = cell_rho_cgs(nh);
                let mass = (rho * vol_kpc3 * KPC3_TO_CM3) / MSUN_G;
                x_kpc.push(x as f32);
                y_kpc.push(y as f32);
                z_kpc.push(z as f32);
                vx_kms.push(vx as f32);
                vy_kms.push(vy as f32);
                vz_kms.push(vz as f32);
                nh_cm3.push(nh as f32);
                temp_k.push(tk as f32);
                metallicity_zsun.push(0.55);
                hsml_kpc.push((0.6 * dx) as f32);
                mass_msun.push(mass as f32);
                x_hi.push(1e-5);
            }
        }
    }

    GasSnapshot {
        meta: SnapshotMeta {
            periodic: false,
            periodic_origin_kpc: None,
            crop_radius_kpc: None,
            name: "Demo CGM Bipolar Outflow & Virial Shock".to_string(),
            format: SimFormat::Synthetic,
            num_cells: n_total,
            redshift: 0.20,
            box_size_kpc: 2.0 * half_xy,
            center_kpc: [0.0, 0.0, 0.0],
            rvir_kpc: r_vir,
            eeos_reconstructed_cells: 0,
            eeos_cold_fraction: 0.0,
            xhat: [1.0, 0.0, 0.0],
            yhat: [0.0, 1.0, 0.0],
            lhat: [0.0, 0.0, 1.0],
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
        vx_kms,
        vy_kms,
        vz_kms,
        nh_cm3,
        temp_k,
        metallicity_zsun,
        hsml_kpc,
        mass_msun,
        x_hi,
        bx_ug: Vec::new(),
        by_ug: Vec::new(),
        bz_ug: Vec::new(),
        ne_cm3: Vec::new(),
        sfr_msun_yr: Vec::new(),
        dust_msun: Vec::new(),
        eeos_hi: None,
        stars: None,
        black_holes: None,
        element_abundances: None,
    }
}

// ============================================================================
// 2. Gunn & Gott (1972) Ram-Pressure Stripping (Jellyfish) Lab
// ============================================================================

/// Request configuration for Gunn & Gott (1972) ram-pressure stripping analysis.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct RpsAnalysisRequest {
    /// Optional preset (`"active"`, `"demo_jellyfish"`).
    #[serde(default)]
    pub preset: Option<String>,
    /// Optional ambient ICM/CGM hydrogen number density override $n_{\rm env}$ [cm^-3].
    #[serde(default)]
    pub n_env_cm3: Option<f64>,
    /// Optional relative wind velocity override $v_{\rm rel}$ [km s^-1].
    #[serde(default)]
    pub v_rel_kms: Option<f64>,
    /// Maximum disk radius $R_{\max}$ [kpc] for radial annuli (default auto from stars/gas).
    #[serde(default)]
    pub r_max_kpc: Option<f64>,
    /// Number of radial annuli (default `24`, clamped `8..=60`).
    #[serde(default)]
    pub radial_bins: Option<usize>,
}

/// One radial annulus in the Gunn & Gott (1972) restoring-pressure profile.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RpsRadialBin {
    pub r_in_kpc: f64,
    pub r_out_kpc: f64,
    pub r_mid_kpc: f64,
    /// Stellar surface mass density $\Sigma_\star(R)$ [Msun kpc^-2].
    pub sigma_star_msun_kpc2: f64,
    /// Disk gas surface mass density $\Sigma_{\rm gas}(R)$ [Msun kpc^-2].
    pub sigma_gas_msun_kpc2: f64,
    /// Restoring pressure $P_{\rm rest}(R) = 2\pi G \Sigma_\star \Sigma_{\rm gas}$ [dyn cm^-2].
    pub p_rest_dyn_cm2: f64,
    /// Ambient ram pressure $P_{\rm ram} = \rho_{\rm env} v_{\rm rel}^2$ [dyn cm^-2].
    pub p_ram_dyn_cm2: f64,
    /// Ratio $P_{\rm ram} / P_{\rm rest}(R)$ (> 1 => ram-pressure stripped!).
    pub p_ram_over_p_rest: f64,
    pub gas_mass_msun: f64,
    pub star_mass_msun: f64,
}

/// Complete Gunn & Gott (1972) ram-pressure stripping & Jellyfish diagnostic output.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RpsAnalysisResult {
    pub snapshot_name: String,
    pub source_label: String,
    /// Ambient hydrogen number density $n_{\rm env}$ [cm^-3] used in $P_{\rm ram}$.
    pub n_env_cm3: f64,
    /// Auto-estimated ambient density from outer halo cells [cm^-3].
    pub n_env_auto_cm3: f64,
    /// Ambient mass density $\rho_{\rm env}$ [g cm^-3].
    pub rho_env_g_cm3: f64,
    /// Relative velocity $v_{\rm rel}$ [km s^-1] used in $P_{\rm ram}$.
    pub v_rel_kms: f64,
    /// Auto-estimated relative wind speed from outer halo cells [km s^-1].
    pub v_rel_auto_kms: f64,
    /// Ram pressure $P_{\rm ram} = \rho_{\rm env} v_{\rm rel}^2$ [dyn cm^-2].
    pub p_ram_dyn_cm2: f64,
    /// Stripping radius $R_{\rm strip}$ [kpc] where $P_{\rm ram} / P_{\rm rest}(R) = 1$.
    pub r_strip_kpc: f64,
    /// Characteristic 90%-mass gas disk radius [kpc].
    pub r90_gas_kpc: f64,
    /// Fraction of disk+tail gas stripped ($R > R_{\rm strip}$).
    pub f_strip: f64,
    /// Stripped gas tail dipole unit vector $\hat{\mathbf{u}}_{\rm tail}$ in disk frame.
    pub tail_dipole_hat: [f64; 3],
    /// Expected downwind direction $-\hat{\mathbf{v}}_{\rm rel}$ in disk frame.
    pub downwind_hat: [f64; 3],
    /// Dipole offset amplitude [kpc].
    pub tail_offset_kpc: f64,
    /// Alignment cosine $\cos\theta_{\rm tail} = \hat{\mathbf{u}}_{\rm tail} \cdot (-\hat{\mathbf{v}}_{\rm rel})$.
    pub tail_alignment_cos: f64,
    /// Alignment angle $\theta_{\rm tail}$ [deg].
    pub tail_alignment_deg: f64,
    /// Composite Jellyfish RPS Score (`0..100`).
    pub jellyfish_score: f64,
    /// `"Unstripped"`, `"Mild RPS"`, or `"Active Jellyfish"`.
    pub jellyfish_class: String,
    pub total_star_mass_msun: f64,
    pub total_disk_gas_mass_msun: f64,
    pub stars_synthesized: bool,
    pub radial_profile: Vec<RpsRadialBin>,
    pub csv: String,
    pub latex: String,
    pub elapsed_ms: f64,
}

use crate::math_util::{dot3, norm3};

/// Analyze Gunn & Gott (1972) ram-pressure stripping and Jellyfish morphology for a snapshot.
pub fn analyze_rps(
    snap: &GasSnapshot,
    req: &RpsAnalysisRequest,
    source_label: &str,
) -> RpsAnalysisResult {
    let t0 = Instant::now();
    let n_bins = req.radial_bins.unwrap_or(24).clamp(8, 60);
    let center = snap.effective_center_kpc();
    let (x_hat, y_hat, l_hat) = orthonormal_disk_basis(snap.meta.lhat);

    // Resolve stellar particles (real PartType4 or synthesized MW/TNG50-like disk)
    let owned_stars;
    let (stars, stars_synthesized) = match snap.stars.as_ref() {
        Some(s) if !s.is_empty() && s.mass_msun.len() == s.len() => (s, false),
        _ => {
            let rd = (snap.meta.rvir_kpc * 0.025).clamp(2.5, 6.0);
            owned_stars = synthesize_demo_disk_bulge_stars(4000, rd, 210.0, 0.80, 3.5e10, 0x36B2_57A2);
            (&owned_stars, true)
        }
    };

    let star_disk_coords = |i: usize| -> (f64, f64, f64) {
        if stars_synthesized {
            // Synthesized demo stars are already generated in the local (0, 0, 0) z-aligned disk frame.
            (
                stars.x_kpc[i] as f64,
                stars.y_kpc[i] as f64,
                stars.z_kpc[i] as f64,
            )
        } else {
            let rel = [
                stars.x_kpc[i] as f64 - center[0],
                stars.y_kpc[i] as f64 - center[1],
                stars.z_kpc[i] as f64 - center[2],
            ];
            (dot3(rel, x_hat), dot3(rel, y_hat), dot3(rel, l_hat))
        }
    };

    // Estimate stellar bulk velocity & spatial extent
    let mut m_star_tot = 0.0_f64;
    let mut v_star_sum = [0.0_f64; 3];
    let has_star_v = stars.vx_kms.len() == stars.len()
        && stars.vy_kms.len() == stars.len()
        && stars.vz_kms.len() == stars.len();

    // Single-pass stellar disk projection storing (rc, |rz|, mass) to reuse for annular binning.
    let mut star_disk: Vec<(f64, f64, f64)> = Vec::with_capacity(stars.len());
    for i in 0..stars.len() {
        let m = (stars.mass_msun[i] as f64).max(0.0);
        if !m.is_finite() || m <= 0.0 {
            continue;
        }
        let (rx, ry, rz) = star_disk_coords(i);
        let rc = (rx * rx + ry * ry).sqrt();
        m_star_tot += m;
        star_disk.push((rc, rz.abs(), m));
        if has_star_v {
            v_star_sum[0] += m * stars.vx_kms[i] as f64;
            v_star_sum[1] += m * stars.vy_kms[i] as f64;
            v_star_sum[2] += m * stars.vz_kms[i] as f64;
        }
    }
    let v_gal = if has_star_v && m_star_tot > 0.0 {
        let inv_m_star = 1.0 / m_star_tot;
        [
            v_star_sum[0] * inv_m_star,
            v_star_sum[1] * inv_m_star,
            v_star_sum[2] * inv_m_star,
        ]
    } else {
        [0.0, 0.0, 0.0]
    };

    star_disk.sort_unstable_by(|a, b| a.0.total_cmp(&b.0));
    let mut r_star_95 = 18.0_f64;
    if m_star_tot > 0.0 {
        let target_95 = 0.95 * m_star_tot;
        let mut acc = 0.0;
        for &(r, _, m) in &star_disk {
            acc += m;
            if acc >= target_95 {
                r_star_95 = r;
                break;
            }
        }
    }
    let r_max = req
        .r_max_kpc
        .filter(|v| v.is_finite() && *v > 1.0)
        .unwrap_or_else(|| (r_star_95 * 1.25).clamp(12.0, 40.0));
    let z_disk_cut = (0.35 * r_max).clamp(3.0, 12.0);

    // Auto-estimate ambient ICM/CGM (n_env, v_rel) from outer halo cells
    // Uses squared-radius rejection and accumulates mass-weighted wind velocity directly in fold/reduce.
    let r_env_min = (r_max * 1.4).max(0.45 * snap.meta.rvir_kpc).min(snap.meta.box_size_kpc * 0.42);
    let r_env_min2 = r_env_min * r_env_min;
    let (mut env_nhs, v_env_sum, env_w_tot) = (0..snap.len())
        .into_par_iter()
        .fold(
            || (Vec::<f64>::new(), [0.0_f64; 3], 0.0_f64),
            |mut acc, i| {
                let tk = snap.temp_k[i] as f64;
                if tk < 3.0e5 {
                    return acc;
                }
                let dx = snap.x_kpc[i] as f64 - center[0];
                let dy = snap.y_kpc[i] as f64 - center[1];
                let dz = snap.z_kpc[i] as f64 - center[2];
                if dx * dx + dy * dy + dz * dz >= r_env_min2 {
                    let nh = (snap.nh_cm3[i] as f64).max(1e-10);
                    let m = (snap.mass_msun[i] as f64).max(1.0);
                    acc.0.push(nh);
                    acc.1[0] += m * snap.vx_kms[i] as f64;
                    acc.1[1] += m * snap.vy_kms[i] as f64;
                    acc.1[2] += m * snap.vz_kms[i] as f64;
                    acc.2 += m;
                }
                acc
            },
        )
        .reduce(
            || (Vec::<f64>::new(), [0.0_f64; 3], 0.0_f64),
            |mut a, b| {
                a.0.extend(b.0);
                a.1[0] += b.1[0];
                a.1[1] += b.1[1];
                a.1[2] += b.1[2];
                a.2 += b.2;
                a
            },
        );

    let (n_env_auto, v_wind_vec_world) = if env_nhs.len() >= 12 {
        let mid = env_nhs.len() / 2;
        let (_, med_ref, _) = env_nhs.select_nth_unstable_by(mid, f64::total_cmp);
        let med_nh = *med_ref;
        let v_env = if env_w_tot > 0.0 {
            let inv_w = 1.0 / env_w_tot;
            [v_env_sum[0] * inv_w, v_env_sum[1] * inv_w, v_env_sum[2] * inv_w]
        } else {
            [0.0, 0.0, 0.0]
        };
        // Wind velocity hitting the galaxy: v_wind = v_env - v_gal (= -v_rel where v_rel = v_gal - v_env)
        let v_wind = [
            v_env[0] - v_gal[0],
            v_env[1] - v_gal[1],
            v_env[2] - v_gal[2],
        ];
        (med_nh.clamp(1e-7, 1.0), v_wind)
    } else {
        // Sensible group/cluster ambient fallback when snapshot has only disk cells
        (1.0e-3, [850.0, 0.0, 0.0])
    };

    let v_rel_auto = norm3(v_wind_vec_world).max(50.0);
    let n_env = req
        .n_env_cm3
        .filter(|v| v.is_finite() && *v > 0.0)
        .unwrap_or(n_env_auto);
    let v_rel = req
        .v_rel_kms
        .filter(|v| v.is_finite() && *v >= 0.0)
        .unwrap_or(v_rel_auto);

    let rho_env = cell_rho_cgs(n_env);
    let v_rel_cms = v_rel * 1.0e5;
    let p_ram = rho_env * v_rel_cms * v_rel_cms;

    // Bin stellar and disk-gas masses into radial annuli [0, r_max]
    let dr = r_max / n_bins as f64;
    let inv_dr = 1.0 / dr;
    let r_max2 = r_max * r_max;
    let mut star_mass_bin = vec![0.0_f64; n_bins];
    let mut gas_mass_bin = vec![0.0_f64; n_bins];

    // Reuse sorted star_disk (rc, |rz|, m): break as soon as rc >= r_max.
    for &(rc, abs_rz, m) in &star_disk {
        if rc >= r_max {
            break;
        }
        if abs_rz <= z_disk_cut {
            let bi = ((rc * inv_dr).floor() as usize).min(n_bins - 1);
            star_mass_bin[bi] += m;
        }
    }

    // Unified cold/warm disk-gas temperature cut [K] used consistently in both
    // total_disk_gas_mass (denominator) and m_stripped_disk / m_tail_extra (numerator)
    // so that m_stripped_disk <= total_disk_gas_mass and f_strip <= 1 naturally.
    const RPS_DISK_GAS_T_MAX_K: f64 = 2.0e5;

    // Parallel reduction for disk gas annuli + stripped tail dipole
    let gas_acc: (Vec<f64>, f64, Vec<(f64, f64)>) = (0..snap.len())
        .into_par_iter()
        .fold(
            || (vec![0.0_f64; n_bins], 0.0_f64, Vec::new()),
            |mut acc, i| {
                let tk = snap.temp_k[i] as f64;
                if tk > RPS_DISK_GAS_T_MAX_K {
                    return acc;
                }
                let m = (snap.mass_msun[i] as f64).max(0.0);
                if !m.is_finite() || m <= 0.0 {
                    return acc;
                }
                let rel = [
                    snap.x_kpc[i] as f64 - center[0],
                    snap.y_kpc[i] as f64 - center[1],
                    snap.z_kpc[i] as f64 - center[2],
                ];
                let rz = dot3(rel, l_hat);
                if rz.abs() > z_disk_cut {
                    return acc;
                }
                let rx = dot3(rel, x_hat);
                let ry = dot3(rel, y_hat);
                let rc2 = rx * rx + ry * ry;
                if rc2 < r_max2 {
                    let rc = rc2.sqrt();
                    let bi = ((rc * inv_dr).floor() as usize).min(n_bins - 1);
                    acc.0[bi] += m;
                    acc.1 += m;
                    acc.2.push((rc, m));
                }
                acc
            },
        )
        .reduce(
            || (vec![0.0_f64; n_bins], 0.0_f64, Vec::new()),
            |mut a, b| {
                for k in 0..n_bins {
                    a.0[k] += b.0[k];
                }
                a.1 += b.1;
                a.2.extend(b.2);
                a
            },
        );
    gas_mass_bin[..n_bins].copy_from_slice(&gas_acc.0[..n_bins]);
    let total_disk_gas_mass = gas_acc.1;
    let mut disk_gas_radii = gas_acc.2;
    disk_gas_radii.sort_unstable_by(|a, b| a.0.total_cmp(&b.0));
    let mut r90_gas_kpc = r_max * 0.75;
    if total_disk_gas_mass > 0.0 {
        let mut acc_m = 0.0;
        for &(r, m) in &disk_gas_radii {
            acc_m += m;
            if acc_m >= 0.90 * total_disk_gas_mass {
                r90_gas_kpc = r.max(1.0);
                break;
            }
        }
    }

    // Conversion from Msun kpc^-2 to g cm^-2
    let surf_to_cgs = MSUN_G / (KPC_TO_CM * KPC_TO_CM);
    let p_rest_coeff = 2.0 * PI * G_CGS * (surf_to_cgs * surf_to_cgs);
    let mut radial_profile = Vec::with_capacity(n_bins);
    for b in 0..n_bins {
        let r_in = (b as f64) * dr;
        let r_out = r_in + dr;
        let r_mid = 0.5 * (r_in + r_out);
        let inv_area_kpc2 = 1.0 / (PI * (r_out * r_out - r_in * r_in));
        let sig_star = star_mass_bin[b] * inv_area_kpc2;
        let sig_gas = gas_mass_bin[b] * inv_area_kpc2;
        let p_rest = p_rest_coeff * sig_star * sig_gas;
        let ratio = if p_rest > 0.0 {
            p_ram / p_rest
        } else if p_ram > 0.0 {
            1e6
        } else {
            0.0
        };
        radial_profile.push(RpsRadialBin {
            r_in_kpc: r_in,
            r_out_kpc: r_out,
            r_mid_kpc: r_mid,
            sigma_star_msun_kpc2: sig_star,
            sigma_gas_msun_kpc2: sig_gas,
            p_rest_dyn_cm2: p_rest,
            p_ram_dyn_cm2: p_ram,
            p_ram_over_p_rest: ratio,
            gas_mass_msun: gas_mass_bin[b],
            star_mass_msun: star_mass_bin[b],
        });
    }

    // Solve exact stripping radius R_strip where P_rest(R_strip) = P_ram via log-linear interpolation
    let valid_bins: Vec<&RpsRadialBin> = radial_profile
        .iter()
        .filter(|b| b.p_rest_dyn_cm2 > 0.0)
        .collect();
    let r_strip_kpc = if valid_bins.is_empty() || p_ram <= 0.0 {
        r_max
    } else if p_ram >= valid_bins[0].p_rest_dyn_cm2 {
        // Check if inner bin is slightly dipped due to sampling; verify next bin too
        if valid_bins.len() >= 2 && p_ram < valid_bins[1].p_rest_dyn_cm2 {
            // Find outermost downward crossing
            find_rps_crossing(&valid_bins, p_ram, r_max)
        } else {
            0.0
        }
    } else {
        find_rps_crossing(&valid_bins, p_ram, r_max)
    };

    // Compute stripped gas fraction (gas at R > R_strip in disk + cold/warm tail outside disk up to 4.5*r_max)
    // Hoist squared radial thresholds to avoid two sqrt() calls per cell.
    let r_strip2 = r_strip_kpc * r_strip_kpc;
    let r_tail_max = (4.5 * r_max).max(60.0);
    let r_tail_max2 = r_tail_max * r_tail_max;
    let r_dip_cut = r_strip_kpc.min(0.75 * r90_gas_kpc);
    let r_dip_cut2 = r_dip_cut * r_dip_cut;

    let (m_stripped_disk, m_tail_extra, tail_com_sum, tail_mass_sum) = (0..snap.len())
        .into_par_iter()
        .fold(
            || (0.0_f64, 0.0_f64, [0.0_f64; 3], 0.0_f64),
            |mut acc, i| {
                let tk = snap.temp_k[i] as f64;
                if tk > RPS_DISK_GAS_T_MAX_K {
                    return acc;
                }
                let m = (snap.mass_msun[i] as f64).max(0.0);
                if !m.is_finite() || m <= 0.0 {
                    return acc;
                }
                let rel = [
                    snap.x_kpc[i] as f64 - center[0],
                    snap.y_kpc[i] as f64 - center[1],
                    snap.z_kpc[i] as f64 - center[2],
                ];
                let r3_sq = rel[0] * rel[0] + rel[1] * rel[1] + rel[2] * rel[2];
                let rx = dot3(rel, x_hat);
                let ry = dot3(rel, y_hat);
                let rz = dot3(rel, l_hat);
                let rc2 = rx * rx + ry * ry;

                if rz.abs() <= z_disk_cut && rc2 < r_max2 {
                    if rc2 >= r_strip2 {
                        acc.0 += m;
                    }
                } else if r3_sq <= r_tail_max2 {
                    acc.1 += m;
                }

                // Dipole of asymmetric cold/warm gas outside R_strip (or beyond 0.75 * r90_gas)
                if r3_sq >= r_dip_cut2 && r3_sq <= r_tail_max2 {
                    acc.2[0] += m * rx;
                    acc.2[1] += m * ry;
                    acc.2[2] += m * rz;
                    acc.3 += m;
                }
                acc
            },
        )
        .reduce(
            || (0.0_f64, 0.0_f64, [0.0_f64; 3], 0.0_f64),
            |a, b| {
                (
                    a.0 + b.0,
                    a.1 + b.1,
                    [a.2[0] + b.2[0], a.2[1] + b.2[1], a.2[2] + b.2[2]],
                    a.3 + b.3,
                )
            },
        );

    let total_cold_warm = total_disk_gas_mass + m_tail_extra;
    let f_strip = if total_cold_warm > 0.0 {
        ((m_stripped_disk + m_tail_extra) / total_cold_warm).clamp(0.0, 1.0)
    } else {
        0.0
    };

    // Downwind direction (-v_rel = v_wind) projected into disk frame
    let dw_disk_raw = [
        dot3(v_wind_vec_world, x_hat),
        dot3(v_wind_vec_world, y_hat),
        dot3(v_wind_vec_world, l_hat),
    ];
    let dw_norm = norm3(dw_disk_raw);
    let downwind_hat = if dw_norm > 1e-9 {
        [
            dw_disk_raw[0] / dw_norm,
            dw_disk_raw[1] / dw_norm,
            dw_disk_raw[2] / dw_norm,
        ]
    } else {
        [1.0, 0.0, 0.0]
    };

    let (tail_dipole_hat, tail_offset_kpc) = if tail_mass_sum > 0.0 {
        let com = [
            tail_com_sum[0] / tail_mass_sum,
            tail_com_sum[1] / tail_mass_sum,
            tail_com_sum[2] / tail_mass_sum,
        ];
        let off = norm3(com);
        if off > 1e-6 {
            ([com[0] / off, com[1] / off, com[2] / off], off)
        } else {
            ([0.0, 0.0, 0.0], 0.0)
        }
    } else {
        ([0.0, 0.0, 0.0], 0.0)
    };

    let tail_alignment_cos = if tail_offset_kpc > 1e-6 {
        dot3(tail_dipole_hat, downwind_hat).clamp(-1.0, 1.0)
    } else {
        0.0
    };
    let tail_alignment_deg = tail_alignment_cos.acos().to_degrees();

    let compactness = (1.0 - (r_strip_kpc / r90_gas_kpc.max(1.0)).clamp(0.0, 1.0)).clamp(0.0, 1.0);
    let tail_term = tail_alignment_cos.max(0.0) * (tail_offset_kpc / 6.0).clamp(0.0, 1.0);
    let jellyfish_score = (55.0 * f_strip + 25.0 * compactness + 20.0 * tail_term).clamp(0.0, 100.0);
    let jellyfish_class = if jellyfish_score >= 55.0 {
        "Active Jellyfish"
    } else if jellyfish_score >= 25.0 {
        "Mild RPS"
    } else {
        "Unstripped"
    }
    .to_string();

    let mut res = RpsAnalysisResult {
        snapshot_name: snap.meta.name.clone(),
        source_label: source_label.to_string(),
        n_env_cm3: n_env,
        n_env_auto_cm3: n_env_auto,
        rho_env_g_cm3: rho_env,
        v_rel_kms: v_rel,
        v_rel_auto_kms: v_rel_auto,
        p_ram_dyn_cm2: p_ram,
        r_strip_kpc,
        r90_gas_kpc,
        f_strip,
        tail_dipole_hat,
        downwind_hat,
        tail_offset_kpc,
        tail_alignment_cos,
        tail_alignment_deg,
        jellyfish_score,
        jellyfish_class,
        total_star_mass_msun: m_star_tot,
        total_disk_gas_mass_msun: total_disk_gas_mass,
        stars_synthesized,
        radial_profile,
        csv: String::new(),
        latex: String::new(),
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    };
    res.csv = format_rps_csv(&res);
    res.latex = format_rps_latex(&res);
    res
}

fn find_rps_crossing(bins: &[&RpsRadialBin], p_ram: f64, r_max: f64) -> f64 {
    let ln_pram = p_ram.ln();
    for w in bins.windows(2) {
        let a = w[0];
        let b = w[1];
        if a.p_rest_dyn_cm2 >= p_ram && b.p_rest_dyn_cm2 <= p_ram {
            let la = a.p_rest_dyn_cm2.ln();
            let lb = b.p_rest_dyn_cm2.ln();
            let denom = la - lb;
            let frac = if denom.abs() > 1e-12 {
                ((la - ln_pram) / denom).clamp(0.0, 1.0)
            } else {
                0.5
            };
            return a.r_mid_kpc + frac * (b.r_mid_kpc - a.r_mid_kpc);
        }
    }
    // If never crossed downward, check if last bin is still above p_ram (unstripped) or below (fully stripped)
    if let Some(last) = bins.last() {
        if last.p_rest_dyn_cm2 > p_ram {
            // Extrapolate smoothly if possible, clamped to r_max
            return r_max;
        }
    }
    0.0
}

fn format_rps_csv(r: &RpsAnalysisResult) -> String {
    let mut out = String::with_capacity(2048);
    out.push_str("# HaloSight - Gunn & Gott (1972) Ram-Pressure Stripping Lab\n");
    out.push_str(&format!("# snapshot,{}\n", r.snapshot_name.replace(',', ";")));
    out.push_str(&format!("# n_env_cm3,{:.6e}\n", r.n_env_cm3));
    out.push_str(&format!("# v_rel_kms,{:.2}\n", r.v_rel_kms));
    out.push_str(&format!("# p_ram_dyn_cm2,{:.6e}\n", r.p_ram_dyn_cm2));
    out.push_str(&format!("# r_strip_kpc,{:.4}\n", r.r_strip_kpc));
    out.push_str(&format!("# f_strip,{:.4}\n", r.f_strip));
    out.push_str(&format!("# jellyfish_score,{:.2}\n", r.jellyfish_score));
    out.push_str(&format!("# jellyfish_class,{}\n", r.jellyfish_class));
    out.push_str("r_mid_kpc,sigma_star_msun_kpc2,sigma_gas_msun_kpc2,p_rest_dyn_cm2,p_ram_dyn_cm2,p_ram_over_p_rest\n");
    for b in &r.radial_profile {
        out.push_str(&format!(
            "{:.4},{:.6e},{:.6e},{:.6e},{:.6e},{:.4}\n",
            b.r_mid_kpc,
            b.sigma_star_msun_kpc2,
            b.sigma_gas_msun_kpc2,
            b.p_rest_dyn_cm2,
            b.p_ram_dyn_cm2,
            b.p_ram_over_p_rest
        ));
    }
    out
}

fn format_rps_latex(r: &RpsAnalysisResult) -> String {
    let mut out = String::with_capacity(1536);
    out.push_str("% HaloSight - Gunn & Gott (1972) RPS Profile (ApJ deluxetable)\n");
    out.push_str("\\begin{deluxetable}{ccccc}\n");
    out.push_str("\\tablecaption{Gunn \\& Gott (1972) Ram-Pressure Stripping Radial Profile}\n");
    out.push_str("\\tablehead{\\colhead{$R$} & \\colhead{$\\Sigma_\\star$} & \\colhead{$\\Sigma_{\\rm gas}$} & \\colhead{$P_{\\rm rest}$} & \\colhead{$P_{\\rm ram}/P_{\\rm rest}$} \\\\\n");
    out.push_str("\\colhead{(kpc)} & \\colhead{($M_\\odot\\,\\mathrm{kpc^{-2}}$)} & \\colhead{($M_\\odot\\,\\mathrm{kpc^{-2}}$)} & \\colhead{($\\mathrm{dyn\\,cm^{-2}}$)} & \\colhead{}}\n");
    out.push_str("\\startdata\n");
    for b in r.radial_profile.iter().step_by(2) {
        out.push_str(&format!(
            "{:.2} & {:.2e} & {:.2e} & {:.2e} & {:.2} \\\\\n",
            b.r_mid_kpc,
            b.sigma_star_msun_kpc2,
            b.sigma_gas_msun_kpc2,
            b.p_rest_dyn_cm2,
            b.p_ram_over_p_rest
        ));
    }
    out.push_str("\\enddata\n");
    out.push_str(&format!(
        "\\tablecomments{{$P_{{\\rm ram}} = {:.2e}\\,\\mathrm{{dyn\\,cm^{{-2}}}}$ ($n_{{\\rm env}}={:.2e}\\,\\mathrm{{cm^{{-3}}}}$, $v_{{\\rm rel}}={:.0}\\,\\mathrm{{km\\,s^{{-1}}}}$), $R_{{\\rm strip}}={:.2}\\,\\mathrm{{kpc}}$, $f_{{\\rm strip}}={:.2}$, Score {:.0}/100 ({}).}}\n",
        r.p_ram_dyn_cm2, r.n_env_cm3, r.v_rel_kms, r.r_strip_kpc, r.f_strip, r.jellyfish_score, r.jellyfish_class
    ));
    out.push_str("\\end{deluxetable}\n");
    out
}

/// Build a realistic cluster-infalling Jellyfish spiral galaxy with a stripped downwind gas tail
/// along $+\hat{\mathbf{x}}$ (wind blowing along $+\hat{\mathbf{x}}$ at $v_{\rm rel} \approx 1150\,\mathrm{km\,s^{-1}}$).
pub fn build_demo_jellyfish_snapshot() -> GasSnapshot {
    let mut rng = SplitMix64::new(0x36B2_7E11);
    let rd_star = 3.8_f64;
    let rd_gas = 5.2_f64;
    let stars = synthesize_demo_disk_bulge_stars(6000, rd_star, 205.0, 0.85, 3.2e10, 0x36B2_57A0);

    let n_disk_gas = 4500usize;
    let n_tail_gas = 2200usize;
    let n_icm_gas = 1500usize;
    let n_total = n_disk_gas + n_tail_gas + n_icm_gas;

    let mut x_kpc = Vec::with_capacity(n_total);
    let mut y_kpc = Vec::with_capacity(n_total);
    let mut z_kpc = Vec::with_capacity(n_total);
    let mut vx_kms = Vec::with_capacity(n_total);
    let mut vy_kms = Vec::with_capacity(n_total);
    let mut vz_kms = Vec::with_capacity(n_total);
    let mut nh_cm3 = Vec::with_capacity(n_total);
    let mut temp_k = Vec::with_capacity(n_total);
    let mut metallicity_zsun = Vec::with_capacity(n_total);
    let mut hsml_kpc = Vec::with_capacity(n_total);
    let mut mass_msun = Vec::with_capacity(n_total);
    let mut x_hi = Vec::with_capacity(n_total);

    // 1. Exponential cold/warm gas disk (M_gas_disk ~ 5.5e9 Msun)
    let m_gas_disk_each = 5.5e9 / n_disk_gas as f64;
    for _ in 0..n_disk_gas {
        let u1 = rng.next_f64().max(1e-7);
        let u2 = rng.next_f64().max(1e-7);
        let rc = (rd_gas * (-(u1 * u2).ln())).min(26.0);
        let phi = rng.next_f64() * TAU;
        let x = rc * phi.cos();
        let y = rc * phi.sin();
        let z = rng.next_gaussian() * 0.45;
        let v_phi = 205.0 * (rc / (rc + 1.8)).sqrt();
        let vx = -v_phi * phi.sin();
        let vy = v_phi * phi.cos();
        let vz = rng.next_gaussian() * 14.0;
        let nh = (2.5 * (-rc / rd_gas).exp()).max(1e-2);
        x_kpc.push(x as f32);
        y_kpc.push(y as f32);
        z_kpc.push(z as f32);
        vx_kms.push(vx as f32);
        vy_kms.push(vy as f32);
        vz_kms.push(vz as f32);
        nh_cm3.push(nh as f32);
        temp_k.push(8.0e3);
        metallicity_zsun.push(0.95);
        hsml_kpc.push(0.45);
        mass_msun.push(m_gas_disk_each as f32);
        x_hi.push(0.75);
    }

    // 2. Prominent downwind stripped jellyfish gas tail extending along (+0.92, +0.39, 0.0)
    let wind_dir = [0.92_f64, 0.39_f64, 0.0_f64];
    let perp_dir = [-0.39_f64, 0.92_f64, 0.0_f64];
    let m_tail_each = 2.6e9 / n_tail_gas as f64;
    for _ in 0..n_tail_gas {
        let s = 6.0 + rng.next_f64().powf(1.3) * 42.0;
        let spread = 3.2 + 0.14 * s;
        let p = rng.next_gaussian() * spread;
        let z = rng.next_gaussian() * (1.2 + 0.05 * s);
        let x = s * wind_dir[0] + p * perp_dir[0];
        let y = s * wind_dir[1] + p * perp_dir[1];
        let v_tail = 350.0 + 12.0 * s;
        x_kpc.push(x as f32);
        y_kpc.push(y as f32);
        z_kpc.push(z as f32);
        vx_kms.push((v_tail * wind_dir[0]) as f32);
        vy_kms.push((v_tail * wind_dir[1]) as f32);
        vz_kms.push((rng.next_gaussian() * 35.0) as f32);
        nh_cm3.push((0.06 * (-s / 24.0).exp()).max(3e-3) as f32);
        temp_k.push((1.8e4 + 1.5e3 * s) as f32);
        metallicity_zsun.push(0.65);
        hsml_kpc.push(1.2);
        mass_msun.push(m_tail_each as f32);
        x_hi.push(0.35);
    }

    // 3. Ambient hot ICM wind streaming along wind_dir at v_rel = 1150 km/s, n_env = 2.4e-3 cm^-3
    let v_wind = 1150.0_f64;
    let n_icm = 2.4e-3_f64;
    for _ in 0..n_icm_gas {
        let r = 36.0 + rng.next_f64() * 84.0;
        let cos_t = 2.0 * rng.next_f64() - 1.0;
        let sin_t = (1.0 - cos_t * cos_t).max(0.0).sqrt();
        let phi = rng.next_f64() * TAU;
        x_kpc.push((r * sin_t * phi.cos()) as f32);
        y_kpc.push((r * sin_t * phi.sin()) as f32);
        z_kpc.push((r * cos_t) as f32);
        vx_kms.push((v_wind * wind_dir[0] + rng.next_gaussian() * 45.0) as f32);
        vy_kms.push((v_wind * wind_dir[1] + rng.next_gaussian() * 45.0) as f32);
        vz_kms.push((rng.next_gaussian() * 45.0) as f32);
        nh_cm3.push((n_icm * (1.0 + 0.12 * rng.next_gaussian()).max(0.5)) as f32);
        temp_k.push(4.2e7);
        metallicity_zsun.push(0.32);
        hsml_kpc.push(6.0);
        mass_msun.push(5.0e6);
        x_hi.push(1e-7);
    }

    GasSnapshot {
        meta: SnapshotMeta {
            periodic: false,
            periodic_origin_kpc: None,
            crop_radius_kpc: None,
            name: "Demo Cluster Jellyfish Galaxy (GASP / TNG50 RPS)".to_string(),
            format: SimFormat::Synthetic,
            num_cells: n_total,
            redshift: 0.05,
            box_size_kpc: 240.0,
            center_kpc: [0.0, 0.0, 0.0],
            rvir_kpc: 110.0,
            eeos_reconstructed_cells: 0,
            eeos_cold_fraction: 0.0,
            xhat: [1.0, 0.0, 0.0],
            yhat: [0.0, 1.0, 0.0],
            lhat: [0.0, 0.0, 1.0],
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
        vx_kms,
        vy_kms,
        vz_kms,
        nh_cm3,
        temp_k,
        metallicity_zsun,
        hsml_kpc,
        mass_msun,
        x_hi,
        bx_ug: Vec::new(),
        by_ug: Vec::new(),
        bz_ug: Vec::new(),
        ne_cm3: Vec::new(),
        sfr_msun_yr: Vec::new(),
        dust_msun: Vec::new(),
        eeos_hi: None,
        stars: Some(stars),
        black_holes: None,
        element_abundances: None,
    }
}

// ============================================================================
// 3. Beta-Model & Unsharp-Masked AGN X-Ray Cavity Detector
// ============================================================================

/// Request parameters for AGN X-ray cavity & bubble significance detection.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct XrayCavityRequest {
    /// Optional preset (`"active"`, `"demo_cluster_cavities"`).
    #[serde(default)]
    pub preset: Option<String>,
    /// Detection threshold in negative residual significance $-\Delta S_X / \sigma_{\rm rms}$ (default `2.5`, clamped `1.5..=5.0`).
    #[serde(default)]
    pub sigma_thresh: Option<f64>,
    /// 2D soft X-ray map resolution (default `128`, clamped `64..=256`).
    #[serde(default)]
    pub map_size: Option<usize>,
    /// Optional projection half-extent [kpc] (default auto cluster core scale).
    #[serde(default)]
    pub half_extent_kpc: Option<f64>,
    /// Optional view (`"xy"`, `"face"`, `"edge"`).
    #[serde(default)]
    pub view: Option<String>,
}

impl Default for XrayCavityRequest {
    fn default() -> Self {
        Self {
            preset: None,
            sigma_thresh: Some(2.5),
            map_size: Some(128),
            half_extent_kpc: None,
            view: Some("xy".to_string()),
        }
    }
}

/// Fitted azimuthal radial $\beta$-model $S_\beta(r) = S_0 [1 + (r/r_c)^2]^{0.5 - 3\beta}$.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BetaModelFit {
    /// Central soft X-ray surface brightness $S_0$ [erg s^-1 cm^-2 arcmin^-2].
    pub s0_sb: f64,
    /// Core radius $r_c$ [kpc].
    pub rc_kpc: f64,
    /// Power-law slope parameter $\beta$.
    pub beta: f64,
    /// Goodness of fit $R^2$ in $\log_{10} S_X$.
    pub r2_log: f64,
}

/// Detected AGN X-ray cavity / relativistic radio bubble with $4PV$ energetics.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DetectedXrayCavity {
    pub id: String,
    /// Centroid x-coordinate [kpc].
    pub x_c_kpc: f64,
    /// Centroid y-coordinate [kpc].
    pub y_c_kpc: f64,
    /// Projected cluster-centric distance $R_{\rm cav}$ [kpc].
    pub r_cav_kpc: f64,
    /// Semi-major axis $a$ [kpc].
    pub a_kpc: f64,
    /// Semi-minor axis $b$ [kpc].
    pub b_kpc: f64,
    /// Position angle of semi-major axis [deg].
    pub angle_deg: f64,
    /// Ellipsoidal volume $V = \frac{4}{3}\pi a b^2$ [kpc^3].
    pub volume_kpc3: f64,
    /// Ambient thermal pressure $P_{\rm th}(R_{\rm cav})$ [erg cm^-3].
    pub p_th_erg_cm3: f64,
    /// Relativistic cavity enthalpy $E_{\rm cav} = 4 P_{\rm th} V$ [erg].
    pub enthalpy_4pv_erg: f64,
    /// Sound-crossing age $t_{c_s} = R_{\rm cav} / c_s$ [Myr].
    pub t_cs_myr: f64,
    /// Buoyancy rise age $t_{\rm buoy}$ [Myr].
    pub t_buoy_myr: f64,
    /// Adopted cavity age $t_{\rm age} = t_{c_s}$ [Myr].
    pub t_age_myr: f64,
    /// Mechanical AGN jet power $P_{\rm cav} = 4 P V / t_{\rm age}$ [erg s^-1].
    pub jet_power_erg_s: f64,
    /// Peak negative detection significance $\sigma_{\rm peak}$ (positive value, e.g. `5.2` means `-5.2 sigma`).
    pub sigma_peak: f64,
    /// Mean fractional surface brightness decrement $(S_\beta - S_X) / S_\beta$.
    pub mean_decrement: f64,
    pub pixel_count: usize,
}

/// Complete AGN X-ray cavity detection & energetics result.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct XrayCavityResult {
    pub snapshot_name: String,
    pub source_label: String,
    pub map_size: usize,
    pub half_extent_kpc: f64,
    pub pixel_scale_kpc: f64,
    pub sigma_thresh: f64,
    pub beta_fit: BetaModelFit,
    pub total_enthalpy_erg: f64,
    pub total_jet_power_erg_s: f64,
    pub cavities: Vec<DetectedXrayCavity>,
    /// Row-major `map_size^2` raw Soft X-Ray SB map $S_X$ [erg s^-1 cm^-2 arcmin^-2].
    pub sb_map: Vec<f32>,
    /// Row-major `map_size^2` fitted $\beta$-model map $S_\beta(r)$.
    pub beta_model_map: Vec<f32>,
    /// Row-major `map_size^2` normalized residual significance $\Delta S_X = (S_X - S_\beta) / \sigma_{\rm rms}(r)$.
    pub residual_sigma_map: Vec<f32>,
    /// Row-major `map_size^2` unsharp-masked residual map (narrow minus broad Gaussian).
    pub unsharp_map: Vec<f32>,
    pub csv: String,
    pub latex: String,
    pub elapsed_ms: f64,
}

/// Evaluate isothermal $\beta$-model surface brightness $S_\beta(r) = S_0 [1 + (r/r_c)^2]^{0.5 - 3\beta}$.
#[inline]
pub fn beta_model_sb(r_kpc: f64, s0: f64, rc_kpc: f64, beta: f64) -> f64 {
    let x = r_kpc / rc_kpc.max(1e-6);
    s0 * (1.0 + x * x).powf(0.5 - 3.0 * beta)
}

/// Specification for injecting an off-center ellipsoidal cavity into a synthetic cluster map.
#[derive(Debug, Clone, Copy)]
pub struct SyntheticCavitySpec {
    pub x_c_kpc: f64,
    pub y_c_kpc: f64,
    pub a_kpc: f64,
    pub b_kpc: f64,
    pub angle_deg: f64,
    /// Fractional surface brightness depression at cavity center (e.g. `0.48`).
    pub depth_frac: f64,
}

/// Generate a calibrated synthetic $\beta$-model cool-core cluster soft X-ray map with injected AGN cavities.
#[allow(clippy::too_many_arguments)]
pub fn synthesize_beta_cluster_cavity_map(
    size: usize,
    half_extent_kpc: f64,
    s0_sb: f64,
    rc_kpc: f64,
    beta: f64,
    cavities: &[SyntheticCavitySpec],
    noise_frac: f64,
    seed: u64,
) -> Vec<f32> {
    let mut rng = SplitMix64::new(seed);
    let pix_kpc = (2.0 * half_extent_kpc) / size as f64;
    let inv_rc2 = 1.0 / (rc_kpc.max(1e-6) * rc_kpc.max(1e-6));
    let beta_exp = 0.5 - 3.0 * beta;
    let precomp_cavs: Vec<(f64, f64, f64, f64, f64, f64, f64)> = cavities
        .iter()
        .map(|c| {
            let (sin_th, cos_th) = c.angle_deg.to_radians().sin_cos();
            (
                c.x_c_kpc,
                c.y_c_kpc,
                cos_th,
                sin_th,
                1.0 / c.a_kpc.max(1e-3),
                1.0 / c.b_kpc.max(1e-3),
                c.depth_frac,
            )
        })
        .collect();

    let mut sb = vec![0.0_f32; size * size];
    for iy in 0..size {
        let y = -half_extent_kpc + (iy as f64 + 0.5) * pix_kpc;
        let y2 = y * y;
        let row_off = iy * size;
        for ix in 0..size {
            let x = -half_extent_kpc + (ix as f64 + 0.5) * pix_kpc;
            let mut val = s0_sb * (1.0 + (x * x + y2) * inv_rc2).powf(beta_exp);

            for &(xc, yc, cos_th, sin_th, inv_a, inv_b, depth_frac) in &precomp_cavs {
                let dx = x - xc;
                let dy = y - yc;
                let u = (dx * cos_th + dy * sin_th) * inv_a;
                let v = (-dx * sin_th + dy * cos_th) * inv_b;
                let q2 = u * u + v * v;
                if q2 < 1.0 {
                    // Prolate/oblate chord profile sqrt(1 - q^2) with soft edge
                    let chord = (1.0 - q2).sqrt();
                    val *= (1.0 - depth_frac * chord).max(0.05);
                }
            }

            if noise_frac > 0.0 {
                let g = rng.next_gaussian() * noise_frac;
                val *= (1.0 + g).max(0.1);
            }
            sb[row_off + ix] = val as f32;
        }
    }
    sb
}

/// Built-in Perseus/Hydra-A-like cool-core cluster cavity demo preset (`demo_cluster_cavities`).
pub fn detect_demo_cluster_cavities(req: &XrayCavityRequest) -> XrayCavityResult {
    let size = req.map_size.unwrap_or(128).clamp(64, 256);
    let half_ext = req.half_extent_kpc.unwrap_or(100.0).clamp(40.0, 400.0);
    let sigma_thresh = req.sigma_thresh.unwrap_or(2.5).clamp(1.5, 5.0);

    let s0 = 2.8e-12_f64;
    let rc = 26.0_f64;
    let beta = 0.64_f64;
    let specs = [
        SyntheticCavitySpec {
            x_c_kpc: 24.0,
            y_c_kpc: 19.0,
            a_kpc: 14.5,
            b_kpc: 11.0,
            angle_deg: 38.0,
            depth_frac: 0.48,
        },
        SyntheticCavitySpec {
            x_c_kpc: -28.0,
            y_c_kpc: -18.0,
            a_kpc: 16.0,
            b_kpc: 12.0,
            angle_deg: 32.0,
            depth_frac: 0.45,
        },
    ];
    let sb_map = synthesize_beta_cluster_cavity_map(size, half_ext, s0, rc, beta, &specs, 0.032, 0x36B3_CA71);
    // Cool-core Perseus-like ambient ICM pressure profile: n_e(r) = 0.045 [1+(r/26)^2]^(-0.96) cm^-3, kT = 4.6 keV
    let p_fn = |r_kpc: f64| -> (f64, f64) {
        let ne = 0.045 * (1.0 + (r_kpc / rc).powi(2)).powf(-1.5 * beta);
        let t_k = 4.6 / 8.617_333_262e-8 * (0.72 + 0.28 * (r_kpc / (r_kpc + 35.0)));
        let p_th = 1.92 * ne * K_B_ERG_K * t_k;
        let cs_kms = sound_speed_cms(t_k) * 1.0e-5;
        (p_th, cs_kms)
    };
    detect_xray_cavities_from_map(
        "Demo Cool-Core Cluster (Perseus-like AGN Cavities)",
        "demo_cluster_cavities",
        &sb_map,
        size,
        half_ext,
        sigma_thresh,
        p_fn,
    )
}

/// Detect AGN X-ray cavities directly from a 3D `GasSnapshot` by projecting a calibrated 2D soft X-ray map
/// via `projections::project_multi_messenger_maps`.
pub fn detect_xray_cavities_from_snapshot(
    snap: &GasSnapshot,
    req: &XrayCavityRequest,
    source_label: &str,
) -> XrayCavityResult {
    let size = req.map_size.unwrap_or(128).clamp(64, 256);
    let half_ext = req
        .half_extent_kpc
        .filter(|v| v.is_finite() && *v > 1.0)
        .unwrap_or_else(|| (snap.meta.rvir_kpc * 0.45).clamp(40.0, 350.0));
    let sigma_thresh = req.sigma_thresh.unwrap_or(2.5).clamp(1.5, 5.0);
    let view = req.view.as_deref().unwrap_or("xy");
    let cam = ProjectionCamera::from_view_name(snap, view);

    let bundle = project_multi_messenger_maps(
        snap,
        &ProjectionConfig {
            maps: vec![ProjectionMapKind::XraySoftSb],
            size,
            half_extent_kpc: half_ext,
            camera: cam,
            ionization_model: crate::ionization::IonizationModel::default(),
        },
    );
    let sb_map = bundle
        .maps
        .first()
        .map(|m| m.values.clone())
        .unwrap_or_else(|| vec![0.0; size * size]);

    // Build radial ambient pressure & sound speed lookup from snapshot 3D shells
    let center = snap.effective_center_kpc();
    let n_shells = 24usize;
    let dr = (half_ext * 1.2) / n_shells as f64;
    let inv_dr = 1.0 / dr;
    const P_TH_PREFACTOR: f64 = 1.92 * K_B_ERG_K;
    let mut p_sum = vec![0.0_f64; n_shells];
    let mut cs_sum = vec![0.0_f64; n_shells];
    let mut w_sum = vec![0.0_f64; n_shells];
    for i in 0..snap.len() {
        let tk = snap.temp_k[i] as f64;
        if tk < 5.0e5 {
            continue;
        }
        let dx = snap.x_kpc[i] as f64 - center[0];
        let dy = snap.y_kpc[i] as f64 - center[1];
        let dz = snap.z_kpc[i] as f64 - center[2];
        let r = (dx * dx + dy * dy + dz * dz).sqrt();
        let bi = ((r * inv_dr).floor() as usize).min(n_shells - 1);
        let nh = (snap.nh_cm3[i] as f64).max(1e-12);
        let ne = snap.electron_density(i);
        let p_th = P_TH_PREFACTOR * ne * tk;
        let vol = cell_volume_kpc3(snap, i).max(1e-12);
        let w = vol * nh;
        p_sum[bi] += p_th * w;
        cs_sum[bi] += (sound_speed_cms(tk) * 1.0e-5) * w;
        w_sum[bi] += w;
    }

    let p_profile: Vec<(f64, f64)> = (0..n_shells)
        .map(|b| {
            if w_sum[b] > 0.0 {
                (p_sum[b] / w_sum[b], cs_sum[b] / w_sum[b])
            } else {
                (1.0e-11, 900.0)
            }
        })
        .collect();

    detect_xray_cavities_from_map(
        &snap.meta.name,
        source_label,
        &sb_map,
        size,
        half_ext,
        sigma_thresh,
        |r_kpc| {
            let bi = ((r_kpc / dr).floor() as usize).min(n_shells - 1);
            p_profile[bi]
        },
    )
}

/// Core $\beta$-model fitter, unsharp-mask generator, and connected-component X-ray cavity detector
/// operating on any 2D soft X-ray surface brightness map `sb_map` (`size x size`).
pub fn detect_xray_cavities_from_map<F>(
    snapshot_name: &str,
    source_label: &str,
    sb_map: &[f32],
    size: usize,
    half_extent_kpc: f64,
    sigma_thresh: f64,
    ambient_p_and_cs: F,
) -> XrayCavityResult
where
    F: Fn(f64) -> (f64, f64),
{
    let t0 = Instant::now();
    let n_pix = size * size;
    let pix_kpc = (2.0 * half_extent_kpc) / size as f64;
    let sigma_thresh = sigma_thresh.clamp(1.5, 5.0);

    // 1. Robust azimuthal median radial profile (resistant to negative cavity depressions!)
    //    Precompute per-pixel radius and radial bin once to avoid redundant sqrt/floor passes.
    let n_rbins = 32usize;
    let r_fit_max = half_extent_kpc * 0.96;
    let dr = r_fit_max / n_rbins as f64;
    let inv_dr = 1.0 / dr;
    let mut r_kpc_map = vec![0.0_f64; n_pix];
    let mut bin_map = vec![0_u8; n_pix];
    let mut ring_bufs: Vec<Vec<f64>> = (0..n_rbins)
        .map(|_| Vec::with_capacity((n_pix / n_rbins).max(16)))
        .collect();

    for iy in 0..size {
        let y = -half_extent_kpc + (iy as f64 + 0.5) * pix_kpc;
        let y2 = y * y;
        let row = iy * size;
        for ix in 0..size {
            let x = -half_extent_kpc + (ix as f64 + 0.5) * pix_kpc;
            let r = (x * x + y2).sqrt();
            let p = row + ix;
            r_kpc_map[p] = r;
            let bi = ((r * inv_dr).floor() as usize).min(n_rbins - 1);
            bin_map[p] = bi as u8;
            if r < r_fit_max {
                let v = sb_map[p] as f64;
                if v.is_finite() && v > 0.0 {
                    ring_bufs[bi].push(v);
                }
            }
        }
    }

    let mut fit_pts: Vec<(f64, f64)> = Vec::with_capacity(n_rbins);
    for (b, vals) in ring_bufs.iter_mut().enumerate() {
        if vals.len() < 4 {
            vals.clear();
            continue;
        }
        // Use 58th percentile slightly above median so negative cavities never pull the beta-model down
        let idx = ((vals.len() as f64 * 0.58) as usize).min(vals.len() - 1);
        let (_, nth, _) = vals.select_nth_unstable_by(idx, f64::total_cmp);
        let r_mid = (b as f64 + 0.5) * dr;
        fit_pts.push((r_mid, *nth));
        vals.clear();
    }

    let beta_fit = fit_beta_model_robust(&fit_pts, half_extent_kpc);

    // 2. Evaluate fitted beta-model map & azimuthal MAD-scaled residual significance map
    //    Hoists rc reciprocal and beta exponent out of the n_pix loop and reuses `ring_bufs`.
    let inv_rc = 1.0 / beta_fit.rc_kpc.max(1e-6);
    let beta_exp = 0.5 - 3.0 * beta_fit.beta;
    let s0_fit = beta_fit.s0_sb;
    let mut beta_model_map = vec![0.0_f32; n_pix];
    for p in 0..n_pix {
        let x = r_kpc_map[p] * inv_rc;
        let sb_mod = s0_fit * (1.0 + x * x).powf(beta_exp);
        beta_model_map[p] = sb_mod as f32;
        let diff = sb_map[p] as f64 - sb_mod;
        if diff.is_finite() {
            ring_bufs[bin_map[p] as usize].push(diff);
        }
    }

    // Robust azimuthal RMS per radial ring via 1.4826 * MAD (resistant to cavity pixels!)
    let mut inv_ring_sigma = vec![1.0_f64; n_rbins];
    for (b, diffs) in ring_bufs.iter_mut().enumerate() {
        let r_mid = (b as f64 + 0.5) * dr;
        let xm = r_mid * inv_rc;
        let sb_mod = s0_fit * (1.0 + xm * xm).powf(beta_exp);
        let floor_sig = (0.035 * sb_mod).max(1e-30);
        if diffs.len() < 6 {
            inv_ring_sigma[b] = 1.0 / floor_sig;
            continue;
        }
        let mid = diffs.len() / 2;
        let (_, med_ref, _) = diffs.select_nth_unstable_by(mid, f64::total_cmp);
        let med = *med_ref;
        for d in diffs.iter_mut() {
            *d = (*d - med).abs();
        }
        let (_, mad_ref, _) = diffs.select_nth_unstable_by(mid, f64::total_cmp);
        let mad = *mad_ref;
        inv_ring_sigma[b] = 1.0 / (1.4826 * mad).max(floor_sig);
    }

    let mut residual_sigma_map = vec![0.0_f32; n_pix];
    for p in 0..n_pix {
        let bi = bin_map[p] as usize;
        let sb_mod = beta_model_map[p] as f64;
        let diff = sb_map[p] as f64 - sb_mod;
        let sig = (diff * inv_ring_sigma[bi]).clamp(-25.0, 25.0);
        residual_sigma_map[p] = sig as f32;
    }

    // 3. Unsharp-mask residual map (narrow sigma=1.5 pix minus broad sigma=6.5 pix normalized by broad)
    //    Reuses a single f64 intermediate buffer & 1D kernel scratch across both blurs.
    let mut blur_tmp = vec![0.0_f64; n_pix];
    let mut blur_kernel = Vec::with_capacity(48);
    let narrow = gaussian_blur_2d_with_scratch(sb_map, size, 1.5, &mut blur_tmp, &mut blur_kernel);
    let broad = gaussian_blur_2d_with_scratch(sb_map, size, 6.5, &mut blur_tmp, &mut blur_kernel);
    let unsharp_map: Vec<f32> = (0..n_pix)
        .map(|p| {
            let b = broad[p] as f64;
            if b > 1e-30 {
                ((narrow[p] as f64 - b) / b).clamp(-1.5, 1.5) as f32
            } else {
                0.0
            }
        })
        .collect();

    // 4. Connected-component detection of depressions below -sigma_thresh
    let r_detect_max = half_extent_kpc * 0.84;
    let mut visited = vec![false; n_pix];
    let mut cavities: Vec<DetectedXrayCavity> = Vec::new();
    let mut queue: VecDeque<(usize, usize)> = VecDeque::new();
    let mut pixels: Vec<(usize, usize)> = Vec::new();

    for iy in 1..(size.saturating_sub(1)) {
        for ix in 1..(size.saturating_sub(1)) {
            let p0 = iy * size + ix;
            if visited[p0] || (residual_sigma_map[p0] as f64) > -sigma_thresh {
                continue;
            }
            if r_kpc_map[p0] > r_detect_max {
                continue;
            }

            // 8-connected BFS flood fill reusing scratch containers
            queue.clear();
            pixels.clear();
            visited[p0] = true;
            queue.push_back((ix, iy));

            while let Some((cx, cy)) = queue.pop_front() {
                pixels.push((cx, cy));
                for dy in -1..=1_isize {
                    let ny = cy as isize + dy;
                    if ny < 0 || ny >= size as isize {
                        continue;
                    }
                    let ny_u = ny as usize;
                    let ny_row = ny_u * size;
                    for dx in -1..=1_isize {
                        if dx == 0 && dy == 0 {
                            continue;
                        }
                        let nx = cx as isize + dx;
                        if nx < 0 || nx >= size as isize {
                            continue;
                        }
                        let nx_u = nx as usize;
                        let np = ny_row + nx_u;
                        if visited[np] || r_kpc_map[np] > r_detect_max {
                            continue;
                        }
                        if (residual_sigma_map[np] as f64) <= -sigma_thresh {
                            visited[np] = true;
                            queue.push_back((nx_u, ny_u));
                        }
                    }
                }
            }

            // Filter tiny single-pixel noise speckles
            if pixels.len() < 8 {
                continue;
            }

            // Compute weighted centroid, unweighted geometric centroid, peak significance, and decrement in one pass.
            let mut w_tot = 0.0_f64;
            let mut xc = 0.0_f64;
            let mut yc = 0.0_f64;
            let mut gx = 0.0_f64;
            let mut gy = 0.0_f64;
            let mut sigma_peak = 0.0_f64;
            let mut dec_sum = 0.0_f64;

            for &(px, py) in &pixels {
                let p = py * size + px;
                let neg_sig = -(residual_sigma_map[p] as f64);
                let x = -half_extent_kpc + (px as f64 + 0.5) * pix_kpc;
                let y = -half_extent_kpc + (py as f64 + 0.5) * pix_kpc;
                let w = neg_sig.max(0.1);
                w_tot += w;
                xc += w * x;
                yc += w * y;
                gx += x;
                gy += y;
                if neg_sig > sigma_peak {
                    sigma_peak = neg_sig;
                }
                let sb_m = beta_model_map[p] as f64;
                if sb_m > 0.0 {
                    dec_sum += ((sb_m - sb_map[p] as f64) / sb_m).clamp(0.0, 1.0);
                }
            }
            let n_f = pixels.len() as f64;
            let inv_n_f = 1.0 / n_f;
            xc /= w_tot;
            yc /= w_tot;
            gx *= inv_n_f;
            gy *= inv_n_f;
            let mean_decrement = dec_sum * inv_n_f;
            let r_cav = (xc * xc + yc * yc).sqrt();

            // Unweighted geometric 2nd moments recover exact semi-axes (a, b) = (2*sqrt(l1), 2*sqrt(l2))
            // for a uniform filled ellipse!
            let mut mxx = 0.0_f64;
            let mut myy = 0.0_f64;
            let mut mxy = 0.0_f64;
            for &(px, py) in &pixels {
                let dx = (-half_extent_kpc + (px as f64 + 0.5) * pix_kpc) - gx;
                let dy = (-half_extent_kpc + (py as f64 + 0.5) * pix_kpc) - gy;
                mxx += dx * dx;
                myy += dy * dy;
                mxy += dx * dy;
            }
            mxx = mxx * inv_n_f + (pix_kpc * pix_kpc) / 12.0;
            myy = myy * inv_n_f + (pix_kpc * pix_kpc) / 12.0;
            mxy *= inv_n_f;

            let tr = mxx + myy;
            let disc = ((mxx - myy).powi(2) + 4.0 * mxy * mxy).sqrt();
            let l1 = (0.5 * (tr + disc)).max((pix_kpc * 0.5).powi(2));
            let l2 = (0.5 * (tr - disc)).max((pix_kpc * 0.5).powi(2));
            // Compensate slightly for the outer threshold contour clipping a chord-profile cavity
            let a_kpc = (2.0 * l1.sqrt()).max(pix_kpc);
            let b_kpc = (2.0 * l2.sqrt()).max(pix_kpc);
            let angle_deg = 0.5 * (2.0 * mxy).atan2(mxx - myy).to_degrees();

            let vol_kpc3 = (4.0 / 3.0) * PI * a_kpc * b_kpc * b_kpc;
            let vol_cm3 = vol_kpc3 * KPC3_TO_CM3;
            let (p_th, cs_kms) = ambient_p_and_cs(r_cav);
            let enthalpy_4pv = 4.0 * p_th * vol_cm3;
            let cs_cms = (cs_kms.max(100.0)) * 1.0e5;
            let t_cs_s = (r_cav.max(a_kpc) * KPC_TO_CM) / cs_cms;
            let t_cs_myr = t_cs_s / SEC_PER_MYR;
            // Buoyancy rise timescale t_buoy ~ 1.4 * t_cs for standard drag C_D ~ 0.75 (Rafferty+06)
            let t_buoy_myr = t_cs_myr * 1.38;
            let t_age_myr = t_cs_myr;
            let jet_power = enthalpy_4pv / (t_age_myr * SEC_PER_MYR).max(1.0);

            cavities.push(DetectedXrayCavity {
                id: String::new(),
                x_c_kpc: xc,
                y_c_kpc: yc,
                r_cav_kpc: r_cav,
                a_kpc,
                b_kpc,
                angle_deg,
                volume_kpc3: vol_kpc3,
                p_th_erg_cm3: p_th,
                enthalpy_4pv_erg: enthalpy_4pv,
                t_cs_myr,
                t_buoy_myr,
                t_age_myr,
                jet_power_erg_s: jet_power,
                sigma_peak,
                mean_decrement,
                pixel_count: pixels.len(),
            });
        }
    }

    // Sort by peak significance descending and label C1, C2, ...
    cavities.sort_by(|a, b| {
        b.sigma_peak
            .partial_cmp(&a.sigma_peak)
            .unwrap_or(Ordering::Equal)
    });
    for (idx, c) in cavities.iter_mut().enumerate() {
        c.id = format!("C{}", idx + 1);
    }

    let total_enthalpy_erg: f64 = cavities.iter().map(|c| c.enthalpy_4pv_erg).sum();
    let total_jet_power_erg_s: f64 = cavities.iter().map(|c| c.jet_power_erg_s).sum();

    let mut res = XrayCavityResult {
        snapshot_name: snapshot_name.to_string(),
        source_label: source_label.to_string(),
        map_size: size,
        half_extent_kpc,
        pixel_scale_kpc: pix_kpc,
        sigma_thresh,
        beta_fit,
        total_enthalpy_erg,
        total_jet_power_erg_s,
        cavities,
        sb_map: sb_map.to_vec(),
        beta_model_map,
        residual_sigma_map,
        unsharp_map,
        csv: String::new(),
        latex: String::new(),
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    };
    res.csv = format_cavities_csv(&res);
    res.latex = format_cavities_latex(&res);
    res
}

/// Robust 2-stage grid + coordinate-refinement $\beta$-model fitter in $\ln S_X$ space.
fn fit_beta_model_robust(pts: &[(f64, f64)], half_extent_kpc: f64) -> BetaModelFit {
    if pts.len() < 3 {
        let s0 = pts.first().map(|p| p.1).unwrap_or(1e-12).max(1e-30);
        return BetaModelFit {
            s0_sb: s0,
            rc_kpc: (0.22 * half_extent_kpc).max(5.0),
            beta: 0.65,
            r2_log: 0.0,
        };
    }

    // Precompute invariant log surface brightness and squared radii once before the search,
    // and reuse scratch buffers across all (rc, beta) evaluations (zero inner-loop allocations).
    let n_pts = pts.len();
    let ln_s_pts: Vec<f64> = pts.iter().map(|&(_, s)| s.max(1e-38).ln()).collect();
    let r2_pts: Vec<f64> = pts.iter().map(|&(r, _)| r * r).collect();
    let mut ln_1pr2 = vec![0.0_f64; n_pts];
    let mut ln_s0s = vec![0.0_f64; n_pts];

    let fill_ln_1pr2 = |rc: f64, out: &mut [f64]| {
        let inv_rc2 = 1.0 / (rc * rc);
        for i in 0..n_pts {
            out[i] = (r2_pts[i] * inv_rc2).ln_1p();
        }
    };

    let eval_beta_for_rc = |ln_1pr2_slice: &[f64], beta: f64, scratch: &mut [f64]| -> (f64, f64) {
        // Optimal ln(S0) for fixed (rc, beta) via median of ln(S_i) - (0.5 - 3 beta) ln(1 + (r/rc)^2)
        let exp_p = 0.5 - 3.0 * beta;
        for i in 0..n_pts {
            scratch[i] = ln_s_pts[i] - exp_p * ln_1pr2_slice[i];
        }
        let mid = n_pts / 2;
        let (_, med_ref, _) = scratch.select_nth_unstable_by(mid, f64::total_cmp);
        let ln_s0 = *med_ref;

        // Huber loss in log-SB space (immune to negative cavity dips!).
        // Note: scratch[i] - ln_s0 == ln_s_pts[i] - (ln_s0 + exp_p * ln_1pr2_slice[i]).
        let delta = 0.12_f64;
        let half_delta = 0.5 * delta;
        let mut loss = 0.0_f64;
        for &s_val in scratch.iter() {
            let err = (s_val - ln_s0).abs();
            if err <= delta {
                loss += 0.5 * err * err;
            } else {
                loss += delta * (err - half_delta);
            }
        }
        (ln_s0, loss)
    };

    let rc_min = (0.04 * half_extent_kpc).max(2.0);
    let rc_max = (0.75 * half_extent_kpc).max(rc_min * 2.0);
    let mut best_rc = 0.25 * half_extent_kpc;
    let mut best_beta = 0.65_f64;
    let mut best_ln_s0 = ln_s_pts[0];
    let mut best_loss = f64::INFINITY;

    // Coarse global search: update ln(1 + (r/rc)^2) once per rc instead of 20x
    for ir in 0..24 {
        let frac = ir as f64 / 23.0;
        let rc = rc_min * (rc_max / rc_min).powf(frac);
        fill_ln_1pr2(rc, &mut ln_1pr2);
        for ib in 0..20 {
            let beta = 0.35 + (ib as f64 / 19.0) * 0.75;
            let (ln_s0, loss) = eval_beta_for_rc(&ln_1pr2, beta, &mut ln_s0s);
            if loss < best_loss {
                best_loss = loss;
                best_rc = rc;
                best_beta = beta;
                best_ln_s0 = ln_s0;
            }
        }
    }

    // Fine coordinate refinement around global optimum
    let mut step_rc = best_rc * 0.12;
    let mut step_b = 0.04;
    for _ in 0..16 {
        let mut improved = false;
        let cur_rc = best_rc;
        let cur_beta = best_beta;
        for drc in [-step_rc, 0.0, step_rc] {
            let rc = (cur_rc + drc).clamp(rc_min, rc_max);
            fill_ln_1pr2(rc, &mut ln_1pr2);
            for db in [-step_b, 0.0, step_b] {
                let beta = (cur_beta + db).clamp(0.30, 1.20);
                let (ln_s0, loss) = eval_beta_for_rc(&ln_1pr2, beta, &mut ln_s0s);
                if loss + 1e-12 < best_loss {
                    best_loss = loss;
                    best_rc = rc;
                    best_beta = beta;
                    best_ln_s0 = ln_s0;
                    improved = true;
                }
            }
        }
        if !improved {
            step_rc *= 0.5;
            step_b *= 0.5;
        }
    }
    let best_s0 = best_ln_s0.exp();
    // Compute R^2 in log10(S_X) reusing precomputed ln_s_pts (LOG10_E = 1/ln(10))
    let log10_e = std::f64::consts::LOG10_E;
    let mean_y: f64 = ln_s_pts.iter().sum::<f64>() * (log10_e / n_pts as f64);
    let mut ss_tot = 0.0_f64;
    let mut ss_res = 0.0_f64;
    let best_inv_rc = 1.0 / best_rc.max(1e-6);
    let best_exp_p = 0.5 - 3.0 * best_beta;
    for i in 0..n_pts {
        let y = ln_s_pts[i] * log10_e;
        let x = pts[i].0 * best_inv_rc;
        let yh = (best_s0 * (1.0 + x * x).powf(best_exp_p)).max(1e-38).log10();
        let dt = y - mean_y;
        let dr = y - yh;
        ss_tot += dt * dt;
        ss_res += dr * dr;
    }
    let r2_log = if ss_tot > 1e-12 {
        (1.0 - ss_res / ss_tot).clamp(0.0, 1.0)
    } else {
        1.0
    };

    BetaModelFit {
        s0_sb: best_s0,
        rc_kpc: best_rc,
        beta: best_beta,
        r2_log,
    }
}

/// Fast separable 2D Gaussian blur for unsharp masking, reusing caller-owned scratch buffers.
fn gaussian_blur_2d_with_scratch(
    img: &[f32],
    size: usize,
    sigma_pix: f64,
    tmp: &mut [f64],
    kernel: &mut Vec<f64>,
) -> Vec<f32> {
    let rad = (sigma_pix * 3.0).ceil() as isize;
    let inv_sig = 1.0 / sigma_pix;
    kernel.clear();
    kernel.reserve((2 * rad + 1) as usize);
    let mut ksum = 0.0_f64;
    for d in -rad..=rad {
        let t = d as f64 * inv_sig;
        let w = (-0.5 * t * t).exp();
        kernel.push(w);
        ksum += w;
    }
    let inv_ksum = 1.0 / ksum;
    for w in kernel.iter_mut() {
        *w *= inv_ksum;
    }

    let max_idx = (size - 1) as isize;
    for y in 0..size {
        let row_off = y * size;
        for x in 0..size {
            let mut acc = 0.0_f64;
            for d in -rad..=rad {
                let sx = (x as isize + d).clamp(0, max_idx) as usize;
                acc += (img[row_off + sx] as f64) * kernel[(d + rad) as usize];
            }
            tmp[row_off + x] = acc;
        }
    }
    let mut out = vec![0.0_f32; size * size];
    for y in 0..size {
        let row_off = y * size;
        for x in 0..size {
            let mut acc = 0.0_f64;
            for d in -rad..=rad {
                let sy = (y as isize + d).clamp(0, max_idx) as usize;
                acc += tmp[sy * size + x] * kernel[(d + rad) as usize];
            }
            out[row_off + x] = acc as f32;
        }
    }
    out
}

#[cfg(test)]
fn gaussian_blur_2d(img: &[f32], size: usize, sigma_pix: f64) -> Vec<f32> {
    let mut tmp = vec![0.0_f64; size * size];
    let mut kernel = Vec::new();
    gaussian_blur_2d_with_scratch(img, size, sigma_pix, &mut tmp, &mut kernel)
}

fn format_cavities_csv(r: &XrayCavityResult) -> String {
    let mut out = String::with_capacity(2048);
    out.push_str("# HaloSight - AGN X-Ray Cavity & Bubble Significance Detector\n");
    out.push_str(&format!("# snapshot,{}\n", r.snapshot_name.replace(',', ";")));
    out.push_str(&format!("# beta_s0_sb,{:.6e}\n", r.beta_fit.s0_sb));
    out.push_str(&format!("# beta_rc_kpc,{:.4}\n", r.beta_fit.rc_kpc));
    out.push_str(&format!("# beta_slope,{:.4}\n", r.beta_fit.beta));
    out.push_str(&format!("# sigma_thresh,{:.2}\n", r.sigma_thresh));
    out.push_str(&format!("# total_enthalpy_erg,{:.6e}\n", r.total_enthalpy_erg));
    out.push_str(&format!("# total_jet_power_erg_s,{:.6e}\n", r.total_jet_power_erg_s));
    out.push_str("id,x_c_kpc,y_c_kpc,r_cav_kpc,a_kpc,b_kpc,volume_kpc3,p_th_erg_cm3,enthalpy_4pv_erg,t_age_myr,jet_power_erg_s,sigma_peak,mean_decrement\n");
    for c in &r.cavities {
        out.push_str(&format!(
            "{},{:.3},{:.3},{:.3},{:.3},{:.3},{:.3},{:.4e},{:.4e},{:.3},{:.4e},{:.2},{:.4}\n",
            c.id,
            c.x_c_kpc,
            c.y_c_kpc,
            c.r_cav_kpc,
            c.a_kpc,
            c.b_kpc,
            c.volume_kpc3,
            c.p_th_erg_cm3,
            c.enthalpy_4pv_erg,
            c.t_age_myr,
            c.jet_power_erg_s,
            c.sigma_peak,
            c.mean_decrement
        ));
    }
    out
}

fn format_cavities_latex(r: &XrayCavityResult) -> String {
    let mut out = String::with_capacity(1536);
    out.push_str("% HaloSight - AGN X-Ray Cavity Energetics (ApJ deluxetable)\n");
    out.push_str("\\begin{deluxetable}{ccccccc}\n");
    out.push_str("\\tablecaption{Detected AGN X-Ray Cavities and Mechanical Jet Power}\n");
    out.push_str("\\tablehead{\\colhead{ID} & \\colhead{$R_{\\rm cav}$} & \\colhead{$(a, b)$} & \\colhead{$E_{\\rm cav}=4PV$} & \\colhead{$t_{\\rm age}$} & \\colhead{$P_{\\rm cav}$} & \\colhead{$\\sigma_{\\rm peak}$} \\\\\n");
    out.push_str("\\colhead{} & \\colhead{(kpc)} & \\colhead{(kpc)} & \\colhead{(erg)} & \\colhead{(Myr)} & \\colhead{($\\mathrm{erg\\,s^{-1}}$)} & \\colhead{}}\n");
    out.push_str("\\startdata\n");
    for c in &r.cavities {
        out.push_str(&format!(
            "{} & {:.1} & ({:.1}, {:.1}) & {:.2e} & {:.1} & {:.2e} & {:.1}$\\sigma$ \\\\\n",
            c.id,
            c.r_cav_kpc,
            c.a_kpc,
            c.b_kpc,
            c.enthalpy_4pv_erg,
            c.t_age_myr,
            c.jet_power_erg_s,
            c.sigma_peak
        ));
    }
    out.push_str("\\enddata\n");
    out.push_str(&format!(
        "\\tablecomments{{Isothermal $\\beta$-model fit: $r_c={:.1}\\,\\mathrm{{kpc}}$, $\\beta={:.2}$. Total $E_{{\\rm cav}}={:.2e}\\,\\mathrm{{erg}}$, $P_{{\\rm cav}}={:.2e}\\,\\mathrm{{erg\\,s^{{-1}}}}$.}}\n",
        r.beta_fit.rc_kpc, r.beta_fit.beta, r.total_enthalpy_erg, r.total_jet_power_erg_s
    ));
    out.push_str("\\end{deluxetable}\n");
    out
}

// ============================================================================
// Analytical & Scientific Verification Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use crate::snapshot::StarParticles;

    /// Helper: construct an exact 3D planar Rankine-Hugoniot shock tube at Mach number `mach_true`.
    fn make_planar_shock_tube(mach_true: f64) -> GasSnapshot {
        let nx = 24usize;
        let ny = 10usize;
        let nz = 10usize;
        let dx = 2.0_f64;
        let n = nx * ny * nz;
        let vol = dx * dx * dx;

        let nh1 = 1.0e-3_f64;
        let t1 = 1.0e6_f64;
        let cs1_kms = sound_speed_cms(t1) * 1.0e-5;
        let r_comp = rankine_hugoniot_density_ratio(mach_true, GAMMA_IDEAL);
        let t_jump = rankine_hugoniot_temperature_ratio(mach_true, GAMMA_IDEAL);
        let nh2 = nh1 * r_comp;
        let t2 = t1 * t_jump;
        // Shock rest frame: pre-shock (x > 0) flows left at -M*cs1, post-shock (x < 0) flows left at -M*cs1 / r_comp
        let vx1 = -mach_true * cs1_kms;
        let vx2 = vx1 / r_comp;

        let mut x_kpc = Vec::with_capacity(n);
        let mut y_kpc = Vec::with_capacity(n);
        let mut z_kpc = Vec::with_capacity(n);
        let mut vx_kms = Vec::with_capacity(n);
        let mut vy_kms = Vec::with_capacity(n);
        let mut vz_kms = Vec::with_capacity(n);
        let mut nh_cm3 = Vec::with_capacity(n);
        let mut temp_k = Vec::with_capacity(n);
        let mut metallicity_zsun = Vec::with_capacity(n);
        let mut hsml_kpc = Vec::with_capacity(n);
        let mut mass_msun = Vec::with_capacity(n);
        let mut x_hi = Vec::with_capacity(n);

        for iz in 0..nz {
            let z = (iz as f64 - (nz as f64 - 1.0) * 0.5) * dx;
            for iy in 0..ny {
                let y = (iy as f64 - (ny as f64 - 1.0) * 0.5) * dx;
                for ix in 0..nx {
                    let x = (ix as f64 - (nx as f64 - 1.0) * 0.5) * dx;
                    let (nh, tk, vx) = if x < 0.0 {
                        (nh2, t2, vx2)
                    } else {
                        (nh1, t1, vx1)
                    };
                    let mass = (cell_rho_cgs(nh) * vol * KPC3_TO_CM3) / MSUN_G;
                    x_kpc.push(x as f32);
                    y_kpc.push(y as f32);
                    z_kpc.push(z as f32);
                    vx_kms.push(vx as f32);
                    vy_kms.push(0.0);
                    vz_kms.push(0.0);
                    nh_cm3.push(nh as f32);
                    temp_k.push(tk as f32);
                    metallicity_zsun.push(0.3);
                    hsml_kpc.push((0.6 * dx) as f32);
                    mass_msun.push(mass as f32);
                    x_hi.push(1e-6);
                }
            }
        }

        GasSnapshot {
            meta: SnapshotMeta {
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                name: format!("Planar Shock Tube M={mach_true:.1}"),
                format: SimFormat::Synthetic,
                num_cells: n,
                redshift: 0.0,
                box_size_kpc: nx as f64 * dx,
                center_kpc: [0.0, 0.0, 0.0],
                rvir_kpc: 25.0,
                eeos_reconstructed_cells: 0,
                eeos_cold_fraction: 0.0,
                xhat: [1.0, 0.0, 0.0],
                yhat: [0.0, 1.0, 0.0],
                lhat: [0.0, 0.0, 1.0],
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
            vx_kms,
            vy_kms,
            vz_kms,
            nh_cm3,
            temp_k,
            metallicity_zsun,
            hsml_kpc,
            mass_msun,
            x_hi,
            bx_ug: Vec::new(),
            by_ug: Vec::new(),
            bz_ug: Vec::new(),
            ne_cm3: Vec::new(),
            sfr_msun_yr: Vec::new(),
            dust_msun: Vec::new(),
            eeos_hi: None,
            stars: None,
            black_holes: None,
            element_abundances: None,
        }
    }

    #[test]
    fn planar_shock_tube_recovers_exact_mach_2_5_10_within_5_percent() {
        for &m_true in &[2.0_f64, 5.0_f64, 10.0_f64] {
            let snap = make_planar_shock_tube(m_true);
            let res = analyze_shocks(&snap, None, &ShockAnalysisRequest::default(), "test");
            assert!(
                res.num_shock_cells >= 20,
                "Expected shock surface cells for M={m_true}, got {}",
                res.num_shock_cells
            );
            assert!(
                res.e_diss_total_erg_s > 0.0,
                "Expected positive E_diss for M={m_true}"
            );
            let rel_err = (res.mach_weighted_mean - m_true).abs() / m_true;
            assert!(
                rel_err < 0.05,
                "M={m_true}: recovered {:.4} (rel_err={:.4} >= 5%)",
                res.mach_weighted_mean,
                rel_err
            );
        }
    }

    #[test]
    fn uniform_pressure_pure_shear_flow_has_zero_false_positives() {
        let nx = 16usize;
        let ny = 10usize;
        let nz = 10usize;
        let dx = 2.0_f64;
        let n = nx * ny * nz;
        let vol = dx * dx * dx;
        let nh = 1.0e-3_f64;
        let tk = 2.0e6_f64;
        let mass = (cell_rho_cgs(nh) * vol * KPC3_TO_CM3) / MSUN_G;

        let mut x_kpc = Vec::with_capacity(n);
        let mut y_kpc = Vec::with_capacity(n);
        let mut z_kpc = Vec::with_capacity(n);
        let mut vx_kms = Vec::with_capacity(n);
        let mut vy_kms = Vec::with_capacity(n);
        let mut vz_kms = Vec::with_capacity(n);

        for iz in 0..nz {
            let z = (iz as f64 - 4.5) * dx;
            for iy in 0..ny {
                let y = (iy as f64 - 4.5) * dx;
                for ix in 0..nx {
                    let x = (ix as f64 - 7.5) * dx;
                    x_kpc.push(x as f32);
                    y_kpc.push(y as f32);
                    z_kpc.push(z as f32);
                    vx_kms.push(0.0);
                    // Strong supersonic pure shear flow with uniform P, rho, T (div v == 0!)
                    vy_kms.push((if x < 0.0 { -450.0 } else { 450.0 }) as f32);
                    vz_kms.push(0.0);
                }
            }
        }

        let snap = GasSnapshot {
            meta: SnapshotMeta {
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                name: "Uniform-Pressure Pure Shear Flow".to_string(),
                format: SimFormat::Synthetic,
                num_cells: n,
                redshift: 0.0,
                box_size_kpc: 32.0,
                center_kpc: [0.0, 0.0, 0.0],
                rvir_kpc: 20.0,
                eeos_reconstructed_cells: 0,
                eeos_cold_fraction: 0.0,
                xhat: [1.0, 0.0, 0.0],
                yhat: [0.0, 1.0, 0.0],
                lhat: [0.0, 0.0, 1.0],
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
            vx_kms,
            vy_kms,
            vz_kms,
            nh_cm3: vec![nh as f32; n],
            temp_k: vec![tk as f32; n],
            metallicity_zsun: vec![0.3; n],
            hsml_kpc: vec![(0.6 * dx) as f32; n],
            mass_msun: vec![mass as f32; n],
            x_hi: vec![1e-6; n],
            bx_ug: Vec::new(),
            by_ug: Vec::new(),
            bz_ug: Vec::new(),
            ne_cm3: Vec::new(),
            sfr_msun_yr: Vec::new(),
            dust_msun: Vec::new(),
            eeos_hi: None,
            stars: None,
            black_holes: None,
            element_abundances: None,
        };

        let res = analyze_shocks(&snap, None, &ShockAnalysisRequest::default(), "shear");
        assert_eq!(
            res.num_shock_cells, 0,
            "Pure shear flow must have 0 false-positive shock cells"
        );
        assert_eq!(res.e_diss_total_erg_s, 0.0);
    }

    #[test]
    fn analytic_exponential_disk_gunn_gott_recovers_r_strip_within_5_percent() {
        // Construct an exact axisymmetric exponential disk where:
        // Sigma_star(R) = Sigma_s0 * exp(-R / (2 R_d))
        // Sigma_gas(R)  = Sigma_g0 * exp(-R / (2 R_d))
        // => P_rest(R) = 2 pi G Sigma_s0 Sigma_g0 * exp(-R / R_d) = P_rest0 * exp(-R / R_d)
        // => Exact analytic R_strip = R_d * ln(P_rest0 / P_ram)!
        let rd = 3.5_f64;
        let sigma_s0_msun_kpc2 = 8.0e8_f64;
        let sigma_g0_msun_kpc2 = 1.6e8_f64;
        let surf_to_cgs = MSUN_G / (KPC_TO_CM * KPC_TO_CM);
        let p_rest0 = 2.0 * PI * G_CGS * (sigma_s0_msun_kpc2 * surf_to_cgs) * (sigma_g0_msun_kpc2 * surf_to_cgs);

        let n_rad = 120usize;
        let n_phi = 36usize;
        let r_max = 24.0_f64;
        let dr = r_max / n_rad as f64;
        let dphi = TAU / n_phi as f64;

        let mut sx = Vec::with_capacity(n_rad * n_phi);
        let mut sy = Vec::with_capacity(n_rad * n_phi);
        let mut sz = Vec::with_capacity(n_rad * n_phi);
        let mut sm = Vec::with_capacity(n_rad * n_phi);
        let mut gx = Vec::with_capacity(n_rad * n_phi);
        let mut gy = Vec::with_capacity(n_rad * n_phi);
        let mut gz = Vec::with_capacity(n_rad * n_phi);
        let mut gm = Vec::with_capacity(n_rad * n_phi);

        for ir in 0..n_rad {
            let r_in = ir as f64 * dr;
            let r_out = r_in + dr;
            let r_mid = 0.5 * (r_in + r_out);
            let cell_area = 0.5 * (r_out * r_out - r_in * r_in) * dphi;
            let ms = sigma_s0_msun_kpc2 * (-r_mid / (2.0 * rd)).exp() * cell_area;
            let mg = sigma_g0_msun_kpc2 * (-r_mid / (2.0 * rd)).exp() * cell_area;
            for ip in 0..n_phi {
                let phi = (ip as f64 + 0.5) * dphi;
                let x = (r_mid * phi.cos()) as f32;
                let y = (r_mid * phi.sin()) as f32;
                sx.push(x);
                sy.push(y);
                sz.push(0.0);
                sm.push(ms as f32);
                gx.push(x);
                gy.push(y);
                gz.push(0.0);
                gm.push(mg as f32);
            }
        }
        let n = gx.len();
        let stars = StarParticles {
            x_kpc: sx,
            y_kpc: sy,
            z_kpc: sz,
            hsml_kpc: vec![0.2; n],
            lum_g: vec![1.0; n],
            lum_r: vec![1.0; n],
            lum_i: vec![1.0; n],
            vx_kms: vec![0.0; n],
            vy_kms: vec![0.0; n],
            vz_kms: vec![0.0; n],
            mass_msun: sm,
            age_gyr: vec![4.0; n],
            metallicity_zsun: vec![1.0; n],
        };
        let snap = GasSnapshot {
            meta: SnapshotMeta {
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                name: "Analytic Exponential Disk".to_string(),
                format: SimFormat::Synthetic,
                num_cells: n,
                redshift: 0.0,
                box_size_kpc: 60.0,
                center_kpc: [0.0, 0.0, 0.0],
                rvir_kpc: 100.0,
                eeos_reconstructed_cells: 0,
                eeos_cold_fraction: 0.0,
                xhat: [1.0, 0.0, 0.0],
                yhat: [0.0, 1.0, 0.0],
                lhat: [0.0, 0.0, 1.0],
                cosmology: None,
                vsys_kms: None,
                file_to_local_basis: None,
                sanitized_counts: Default::default(),
                gas_kernel: None,
                sf_gas: None,
            },
            x_kpc: gx,
            y_kpc: gy,
            z_kpc: gz,
            vx_kms: vec![0.0; n],
            vy_kms: vec![0.0; n],
            vz_kms: vec![0.0; n],
            nh_cm3: vec![1.0; n],
            temp_k: vec![1.0e4; n],
            metallicity_zsun: vec![1.0; n],
            hsml_kpc: vec![0.2; n],
            mass_msun: gm,
            x_hi: vec![0.8; n],
            bx_ug: Vec::new(),
            by_ug: Vec::new(),
            bz_ug: Vec::new(),
            ne_cm3: Vec::new(),
            sfr_msun_yr: Vec::new(),
            dust_msun: Vec::new(),
            eeos_hi: None,
            stars: Some(stars),
            black_holes: None,
            element_abundances: None,
        };

        // Pick P_ram corresponding to analytic R_strip = 8.5 kpc
        let r_strip_true = 8.5_f64;
        let p_ram_target = p_rest0 * (-r_strip_true / rd).exp();
        let v_rel_kms = 1000.0_f64;
        let rho_env = p_ram_target / (v_rel_kms * 1e5).powi(2);
        let n_env_cm3 = rho_env * X_HYDROGEN / M_P_G;

        let res = analyze_rps(
            &snap,
            &RpsAnalysisRequest {
                preset: None,
                n_env_cm3: Some(n_env_cm3),
                v_rel_kms: Some(v_rel_kms),
                r_max_kpc: Some(r_max),
                radial_bins: Some(24),
            },
            "analytic",
        );

        let expected = rd * (p_rest0 / res.p_ram_dyn_cm2).ln();
        let rel_err = (res.r_strip_kpc - expected).abs() / expected;
        assert!(
            rel_err < 0.05,
            "Analytic Gunn & Gott R_strip={:.4} kpc, recovered={:.4} kpc (rel_err={:.4})",
            expected,
            res.r_strip_kpc,
            rel_err
        );
    }

    #[test]
    fn synthetic_beta_cluster_recovers_both_agn_cavities_above_3sigma() {
        let size = 128usize;
        let half_ext = 100.0_f64;
        let s0 = 3.0e-12_f64;
        let rc = 25.0_f64;
        let beta = 0.65_f64;
        let specs = [
            SyntheticCavitySpec {
                x_c_kpc: 26.0,
                y_c_kpc: 18.0,
                a_kpc: 14.0,
                b_kpc: 11.0,
                angle_deg: 30.0,
                depth_frac: 0.48,
            },
            SyntheticCavitySpec {
                x_c_kpc: -28.0,
                y_c_kpc: -16.0,
                a_kpc: 15.0,
                b_kpc: 11.5,
                angle_deg: 25.0,
                depth_frac: 0.46,
            },
        ];
        let sb = synthesize_beta_cluster_cavity_map(size, half_ext, s0, rc, beta, &specs, 0.025, 42);
        let p_const = 2.0e-10_f64; // erg cm^-3
        let res = detect_xray_cavities_from_map(
            "Synthetic Beta Cluster",
            "test",
            &sb,
            size,
            half_ext,
            2.5,
            |_| (p_const, 1000.0),
        );

        assert_eq!(
            res.cavities.len(),
            2,
            "Expected exactly 2 detected AGN cavities, found {}",
            res.cavities.len()
        );
        for spec in &specs {
            let matched = res
                .cavities
                .iter()
                .min_by(|a, b| {
                    let da = (a.x_c_kpc - spec.x_c_kpc).hypot(a.y_c_kpc - spec.y_c_kpc);
                    let db = (b.x_c_kpc - spec.x_c_kpc).hypot(b.y_c_kpc - spec.y_c_kpc);
                    da.partial_cmp(&db).unwrap_or(Ordering::Equal)
                })
                .unwrap();
            let centroid_err =
                (matched.x_c_kpc - spec.x_c_kpc).hypot(matched.y_c_kpc - spec.y_c_kpc);
            assert!(
                centroid_err < 3.0,
                "Cavity centroid error {:.2} kpc too large",
                centroid_err
            );
            assert!(
                matched.sigma_peak > 3.0,
                "Expected peak significance > 3 sigma, got {:.2}",
                matched.sigma_peak
            );
            let true_vol = (4.0 / 3.0) * PI * spec.a_kpc * spec.b_kpc * spec.b_kpc;
            let true_4pv = 4.0 * p_const * true_vol * KPC3_TO_CM3;
            let ratio_4pv = matched.enthalpy_4pv_erg / true_4pv;
            assert!(
                ratio_4pv > 0.45 && ratio_4pv < 1.6,
                "Recovered 4PV enthalpy ratio {:.3} out of physical tolerance",
                ratio_4pv
            );
            assert!(matched.jet_power_erg_s > 1e43);
        }
    }

    #[test]
    fn planar_shock_thinning_keeps_single_layer_area_and_ediss() {
        // make_planar_shock_tube uses ny=10, nz=10, dx=2.0 kpc -> single shock-plane layer
        // has exactly 100 cells and geometric area A_s = 100 * 4 = 400 kpc^2.
        // With symmetric `* 1.0001` thinning, both equal-convergence adjacent layers survived,
        // doubling num_shock_cells (~200), A_s (~800 kpc^2), and E_diss (~2x analytic).
        let m_true = 5.0_f64;
        let snap = make_planar_shock_tube(m_true);
        let res = analyze_shocks(&snap, None, &ShockAnalysisRequest::default(), "thinning");

        let expected_cells = 10usize * 10usize;
        let dx = 2.0_f64;
        let expected_area_kpc2 = expected_cells as f64 * dx * dx;

        let nh1 = 1.0e-3_f64;
        let t1 = 1.0e6_f64;
        let rho1 = cell_rho_cgs(nh1);
        let vs_cms = m_true * sound_speed_cms(t1);
        let f_kin = 0.5 * rho1 * vs_cms * vs_cms * vs_cms;
        let f_diss = kang07_thermal_efficiency(m_true);
        let expected_e_diss = f_diss * f_kin * (expected_area_kpc2 * KPC_TO_CM * KPC_TO_CM);

        let total_area_kpc2: f64 = res.spectrum.iter().map(|b| b.area_kpc2).sum();

        assert!(
            res.num_shock_cells >= 80 && res.num_shock_cells <= expected_cells,
            "Planar shock thinning must retain a single layer (<= {expected_cells} cells), got {}",
            res.num_shock_cells
        );
        let area_rel_err = (total_area_kpc2 - expected_area_kpc2).abs() / expected_area_kpc2;
        assert!(
            area_rel_err < 0.15,
            "Shock surface area A_s={total_area_kpc2:.1} kpc^2 should match single-layer {expected_area_kpc2:.1} kpc^2 (rel_err={area_rel_err:.3})"
        );
        let ediss_rel_err = (res.e_diss_total_erg_s - expected_e_diss).abs() / expected_e_diss;
        assert!(
            ediss_rel_err < 0.15,
            "Shock E_diss={:.3e} erg/s should match single-layer analytic {:.3e} erg/s (rel_err={ediss_rel_err:.3})",
            res.e_diss_total_erg_s,
            expected_e_diss
        );
    }

    #[test]
    fn rps_f_strip_uses_consistent_disk_temperature_cut() {
        // Construct a disk with:
        // - Inner cold disk (R = 3 kpc, T = 1e4 K, total M = 1.0e9 Msun) -> retained (R < R_strip)
        // - Outer cold disk (R = 14 kpc, T = 1e4 K, total M = 1.0e9 Msun) -> stripped (R >= R_strip)
        // - Outer warm gas (R = 14 kpc, T = 2.5e5 K, total M = 5.0e9 Msun) -> between 2e5 K and 3e5 K!
        // With the old 2e5 K denominator vs 3e5 K numerator bug, m_stripped_disk was 6e9 Msun
        // while total_disk_gas_mass was 2e9 Msun, inflating f_strip to 1.0 (clamped from 3.0).
        // With a unified 2e5 K cut, f_strip must be exactly 0.5.
        let n_phi = 36usize;
        let mut sx = Vec::new();
        let mut sy = Vec::new();
        let mut sz = Vec::new();
        let mut sm = Vec::new();
        let mut gx = Vec::new();
        let mut gy = Vec::new();
        let mut gz = Vec::new();
        let mut gm = Vec::new();
        let mut gt = Vec::new();

        // Strong inner stellar ring (R = 3 kpc) and weak outer stellar ring (R = 14 kpc)
        for ip in 0..n_phi {
            let phi = (ip as f64 + 0.5) * (TAU / n_phi as f64);
            let (c, s) = (phi.cos(), phi.sin());
            // Inner ring: R = 3 kpc
            sx.push((3.0 * c) as f32);
            sy.push((3.0 * s) as f32);
            sz.push(0.0);
            sm.push((1.0e10 / n_phi as f64) as f32);
            gx.push((3.0 * c) as f32);
            gy.push((3.0 * s) as f32);
            gz.push(0.0);
            gm.push((1.0e9 / n_phi as f64) as f32);
            gt.push(1.0e4_f32);

            // Outer ring cold gas: R = 14 kpc, T = 1e4 K
            sx.push((14.0 * c) as f32);
            sy.push((14.0 * s) as f32);
            sz.push(0.0);
            sm.push((1.0e8 / n_phi as f64) as f32);
            gx.push((14.0 * c) as f32);
            gy.push((14.0 * s) as f32);
            gz.push(0.0);
            gm.push((1.0e9 / n_phi as f64) as f32);
            gt.push(1.0e4_f32);

            // Outer ring warm gas: R = 14 kpc, T = 2.5e5 K (above 2e5 K, below 3e5 K)
            gx.push((14.0 * c) as f32);
            gy.push((14.0 * s) as f32);
            gz.push(0.0);
            gm.push((5.0e9 / n_phi as f64) as f32);
            gt.push(2.5e5_f32);
        }

        let n_star = sx.len();
        let n_gas = gx.len();
        let stars = StarParticles {
            x_kpc: sx,
            y_kpc: sy,
            z_kpc: sz,
            hsml_kpc: vec![0.2; n_star],
            lum_g: vec![1.0; n_star],
            lum_r: vec![1.0; n_star],
            lum_i: vec![1.0; n_star],
            vx_kms: vec![0.0; n_star],
            vy_kms: vec![0.0; n_star],
            vz_kms: vec![0.0; n_star],
            mass_msun: sm,
            age_gyr: vec![4.0; n_star],
            metallicity_zsun: vec![1.0; n_star],
        };
        let snap = GasSnapshot {
            meta: SnapshotMeta {
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                name: "Consistent T-Cut RPS Test".to_string(),
                format: SimFormat::Synthetic,
                num_cells: n_gas,
                redshift: 0.0,
                box_size_kpc: 60.0,
                center_kpc: [0.0, 0.0, 0.0],
                rvir_kpc: 100.0,
                eeos_reconstructed_cells: 0,
                eeos_cold_fraction: 0.0,
                xhat: [1.0, 0.0, 0.0],
                yhat: [0.0, 1.0, 0.0],
                lhat: [0.0, 0.0, 1.0],
                cosmology: None,
                vsys_kms: None,
                file_to_local_basis: None,
                sanitized_counts: Default::default(),
                gas_kernel: None,
                sf_gas: None,
            },
            x_kpc: gx,
            y_kpc: gy,
            z_kpc: gz,
            vx_kms: vec![0.0; n_gas],
            vy_kms: vec![0.0; n_gas],
            vz_kms: vec![0.0; n_gas],
            nh_cm3: vec![1.0; n_gas],
            temp_k: gt,
            metallicity_zsun: vec![1.0; n_gas],
            hsml_kpc: vec![0.2; n_gas],
            mass_msun: gm,
            x_hi: vec![0.8; n_gas],
            bx_ug: Vec::new(),
            by_ug: Vec::new(),
            bz_ug: Vec::new(),
            ne_cm3: Vec::new(),
            sfr_msun_yr: Vec::new(),
            dust_msun: Vec::new(),
            eeos_hi: None,
            stars: Some(stars),
            black_holes: None,
            element_abundances: None,
        };

        // Pick P_ram intermediate between inner ring P_rest and outer ring P_rest
        let res = analyze_rps(
            &snap,
            &RpsAnalysisRequest {
                preset: None,
                n_env_cm3: Some(1.0e-3),
                v_rel_kms: Some(1000.0),
                r_max_kpc: Some(20.0),
                radial_bins: Some(10),
            },
            "tcut",
        );

        assert!(
            res.r_strip_kpc > 3.0 && res.r_strip_kpc < 14.0,
            "Expected R_strip between inner (3 kpc) and outer (14 kpc) rings, got {:.3}",
            res.r_strip_kpc
        );
        assert!(
            (res.total_disk_gas_mass_msun - 2.0e9).abs() / 2.0e9 < 1e-4,
            "Expected 2.0e9 Msun of <=2e5 K disk gas, got {:.3e}",
            res.total_disk_gas_mass_msun
        );
        assert!(
            (res.f_strip - 0.5).abs() < 1e-4,
            "Expected exact f_strip = 0.5 with unified disk-gas temperature cut, got {:.6}",
            res.f_strip
        );
    }

    #[test]
    fn rps_synthesized_stars_invariant_to_world_center_and_disk_tilt() {
        // Build a gas-only (stars: None) exponential disk in two frames:
        // 1) local (0, 0, 0) with lhat = (0, 0, 1)
        // 2) shifted center = (125, -80, 240) kpc with tilted lhat = (0.6, 0.0, 0.8)
        // Synthesized demo stars are generated in the local (0,0,0) z-aligned frame and must
        // not be shifted or rotated out of the disk when snap.stars is absent.
        let make_gas_only_disk = |center: [f64; 3], lhat: [f64; 3]| -> GasSnapshot {
            let (xh, yh, lh) = orthonormal_disk_basis(lhat);
            let n_rad = 48usize;
            let n_phi = 24usize;
            let r_max = 20.0_f64;
            let dr = r_max / n_rad as f64;
            let dphi = TAU / n_phi as f64;
            let rd = 4.0_f64;

            let mut gx = Vec::with_capacity(n_rad * n_phi);
            let mut gy = Vec::with_capacity(n_rad * n_phi);
            let mut gz = Vec::with_capacity(n_rad * n_phi);
            let mut gm = Vec::with_capacity(n_rad * n_phi);

            for ir in 0..n_rad {
                let r_in = ir as f64 * dr;
                let r_out = r_in + dr;
                let r_mid = 0.5 * (r_in + r_out);
                let area = 0.5 * (r_out * r_out - r_in * r_in) * dphi;
                let mg = 1.2e8 * (-r_mid / rd).exp() * area;
                for ip in 0..n_phi {
                    let phi = (ip as f64 + 0.5) * dphi;
                    let lx = r_mid * phi.cos();
                    let ly = r_mid * phi.sin();
                    let lz = 0.0_f64;
                    let wx = center[0] + lx * xh[0] + ly * yh[0] + lz * lh[0];
                    let wy = center[1] + lx * xh[1] + ly * yh[1] + lz * lh[1];
                    let wz = center[2] + lx * xh[2] + ly * yh[2] + lz * lh[2];
                    gx.push(wx as f32);
                    gy.push(wy as f32);
                    gz.push(wz as f32);
                    gm.push(mg as f32);
                }
            }
            let n = gx.len();
            GasSnapshot {
                meta: SnapshotMeta {
                    periodic: false,
                    periodic_origin_kpc: None,
                    crop_radius_kpc: None,
                    name: "Gas-Only Disk".to_string(),
                    format: SimFormat::Synthetic,
                    num_cells: n,
                    redshift: 0.0,
                    box_size_kpc: 600.0,
                    center_kpc: center,
                    rvir_kpc: 150.0,
                    eeos_reconstructed_cells: 0,
                    eeos_cold_fraction: 0.0,
                    xhat: xh,
                    yhat: yh,
                    lhat: lh,
                    cosmology: None,
                    vsys_kms: None,
                    file_to_local_basis: None,
                    sanitized_counts: Default::default(),
                    gas_kernel: None,
                    sf_gas: None,
                },
                x_kpc: gx,
                y_kpc: gy,
                z_kpc: gz,
                vx_kms: vec![0.0; n],
                vy_kms: vec![0.0; n],
                vz_kms: vec![0.0; n],
                nh_cm3: vec![1.0; n],
                temp_k: vec![1.0e4; n],
                metallicity_zsun: vec![1.0; n],
                hsml_kpc: vec![0.25; n],
                mass_msun: gm,
                x_hi: vec![0.8; n],
                bx_ug: Vec::new(),
                by_ug: Vec::new(),
                bz_ug: Vec::new(),
                ne_cm3: Vec::new(),
                sfr_msun_yr: Vec::new(),
                dust_msun: Vec::new(),
                eeos_hi: None,
                stars: None,
                black_holes: None,
                element_abundances: None,
            }
        };

        let req = RpsAnalysisRequest {
            preset: None,
            n_env_cm3: Some(1.5e-3),
            v_rel_kms: Some(900.0),
            r_max_kpc: Some(20.0),
            radial_bins: Some(16),
        };
        let snap_ref = make_gas_only_disk([0.0, 0.0, 0.0], [0.0, 0.0, 1.0]);
        let snap_shifted = make_gas_only_disk([125.0, -80.0, 240.0], [0.6, 0.0, 0.8]);

        let res_ref = analyze_rps(&snap_ref, &req, "ref");
        let res_shifted = analyze_rps(&snap_shifted, &req, "shifted");

        assert!(res_ref.stars_synthesized);
        assert!(res_shifted.stars_synthesized);

        let binned_star_ref: f64 = res_ref.radial_profile.iter().map(|b| b.star_mass_msun).sum();
        let binned_star_shifted: f64 = res_shifted
            .radial_profile
            .iter()
            .map(|b| b.star_mass_msun)
            .sum();
        assert!(
            binned_star_shifted > 1.0e10,
            "Synthesized stars must remain in disk after center shift & tilt, got {binned_star_shifted:.3e} Msun"
        );
        assert!(
            (binned_star_shifted - binned_star_ref).abs() / binned_star_ref < 1e-6,
            "Binned synthesized stellar mass must be invariant: ref={binned_star_ref:.6e}, shifted={binned_star_shifted:.6e}"
        );
        assert!(
            res_ref.r_strip_kpc > 1.0 && res_ref.r_strip_kpc < 20.0,
            "Expected interior R_strip for test disk, got {:.3}",
            res_ref.r_strip_kpc
        );
        let r_strip_rel_err =
            (res_shifted.r_strip_kpc - res_ref.r_strip_kpc).abs() / res_ref.r_strip_kpc;
        assert!(
            r_strip_rel_err < 1e-3,
            "R_strip must be invariant to center/tilt when stars are synthesized: ref={:.4}, shifted={:.4}",
            res_ref.r_strip_kpc,
            res_shifted.r_strip_kpc
        );
        for (a, b) in res_ref
            .radial_profile
            .iter()
            .zip(res_shifted.radial_profile.iter())
        {
            let diff_star =
                (a.sigma_star_msun_kpc2 - b.sigma_star_msun_kpc2).abs()
                    / a.sigma_star_msun_kpc2.max(1.0);
            assert!(
                diff_star < 1e-6,
                "Sigma_star mismatch at r={:.2}: ref={:.4e}, shifted={:.4e}",
                a.r_mid_kpc,
                a.sigma_star_msun_kpc2,
                b.sigma_star_msun_kpc2
            );
        }
    }

    #[test]
    fn shocks_batch8_grad_and_nearest_k_into_parity() {
        // 1. Verify invert_sym_3x3 + mat3_vec3 matches direct Cramer's rule to <= 1e-12
        let m_mat = [
            [4.2, -0.7, 0.35],
            [-0.7, 3.8, -0.45],
            [0.35, -0.45, 5.1],
        ];
        let b_rho = [1.25, -0.8, 0.6];
        let b_t = [-0.4, 2.1, 1.3];
        let b_p = [b_rho[0] + b_t[0], b_rho[1] + b_t[1], b_rho[2] + b_t[2]];

        let m_inv = invert_sym_3x3(m_mat);
        let g_rho = mat3_vec3(&m_inv, b_rho);
        let g_t = mat3_vec3(&m_inv, b_t);
        let g_p_fast = [g_rho[0] + g_t[0], g_rho[1] + g_t[1], g_rho[2] + g_t[2]];
        let g_p_ref = mat3_vec3(&m_inv, b_p);

        for k in 0..3 {
            // Check A_reg * g_rho == b_rho
            let trace = m_mat[0][0] + m_mat[1][1] + m_mat[2][2];
            let reg = 1e-6 * trace;
            let mut lhs = 0.0;
            for j in 0..3 {
                let a_kj = m_mat[k][j] + if k == j { reg } else { 0.0 };
                lhs += a_kj * g_rho[j];
            }
            assert!(
                (lhs - b_rho[k]).abs() <= 1e-12 * b_rho[k].abs().max(1.0),
                "3x3 inverse residual at {k}: lhs={lhs} vs rhs={}",
                b_rho[k]
            );
            // Check ideal-gas identity grad_p == grad_rho + grad_t
            assert!(
                (g_p_fast[k] - g_p_ref[k]).abs() <= 1e-12 * g_p_ref[k].abs().max(1.0),
                "grad_p mismatch at {k}: fast={} vs ref={}",
                g_p_fast[k],
                g_p_ref[k]
            );
        }

        // 2. Verify log-difference parity: ln(P_j/P_i) == (ln_rho_j - ln_rho_i) + (ln_t_j - ln_t_i)
        let nh_i = 1.5e-3_f64;
        let t_i = 2.4e5_f64;
        let nh_j = 6.2e-3_f64;
        let t_j = 9.1e6_f64;
        let rho_i = cell_rho_cgs(nh_i);
        let rho_j = cell_rho_cgs(nh_j);
        let p_i = cell_pressure_cgs(nh_i, t_i);
        let p_j = cell_pressure_cgs(nh_j, t_j);
        let dp_direct = (p_j / p_i).ln();
        let dp_sum = (rho_j.ln() - rho_i.ln()) + (t_j.ln() - t_i.ln());
        assert!(
            (dp_direct - dp_sum).abs() <= 1e-12 * dp_direct.abs().max(1.0),
            "ln(P) identity mismatch: direct={dp_direct} vs sum={dp_sum}"
        );

        // 3. Verify SpatialIndex::nearest_k_into matches SpatialIndex::nearest_k bit-identically
        let snap = GasSnapshot::generate_synthetic_cgm(64, 19);
        let index = SpatialIndex::build(&snap);
        let mut scratch = Vec::new();
        for q in 0..16 {
            let pt = [snap.x_kpc[q], snap.y_kpc[q], snap.z_kpc[q]];
            let ref_nbs = index.nearest_k(pt, 18);
            index.nearest_k_into(pt, 18, &mut scratch);
            assert_eq!(scratch, ref_nbs);
        }
    }

    #[test]
    fn test_xray_cavity_detector_fused_pass_detects_synthetic_cavities() {
        let size = 64usize;
        let half_extent = 100.0_f64;
        let pix = (2.0 * half_extent) / size as f64;
        let mut sb = vec![0.0_f32; size * size];
        for iy in 0..size {
            let y = -half_extent + (iy as f64 + 0.5) * pix;
            for ix in 0..size {
                let x = -half_extent + (ix as f64 + 0.5) * pix;
                let r = (x * x + y * y).sqrt();
                let mut val = beta_model_sb(r, 1.0, 22.0, 0.65);
                // Carve two symmetric bipolar cavities at (+/-30, 0) kpc
                let d1 = ((x - 30.0).powi(2) + y * y).sqrt();
                let d2 = ((x + 30.0).powi(2) + y * y).sqrt();
                if d1 < 12.0 || d2 < 12.0 {
                    val *= 0.45;
                }
                sb[iy * size + ix] = val as f32;
            }
        }
        let res = detect_xray_cavities_from_map("test", "synthetic", &sb, size, half_extent, 2.5, |_| (1.0e-10, 800.0));
        assert!(res.cavities.len() >= 2, "Expected >=2 cavities, got {}", res.cavities.len());
        assert!(res.beta_model_map.iter().all(|v| v.is_finite() && *v >= 0.0));
        assert!(res.residual_sigma_map.iter().all(|v| v.is_finite()));
    }

    #[test]
    fn test_a56c09_kang07_cr_efficiency_literature_values() {
        // Kang & Jones (2007, ApJ 669, 729, Table 1 / Eq. 4):
        // eta(M) = (5.46 - 9.78*x + 4.17*x^2 - 0.334*x^3 + 0.570*x^4) / M^4 for x = M - 1, M >= 2.
        assert_eq!(kang07_cr_efficiency(1.5), 0.0);
        assert_eq!(kang07_cr_efficiency(f64::NAN), 0.0);
        let expected_cases = [
            (2.0_f64, 0.086 / 16.0),
            (3.0_f64, 9.028 / 81.0),
            (4.0_f64, 50.802 / 256.0),
            (10.0_f64, (5.46 - 9.78 * 9.0 + 4.17 * 81.0 - 0.334 * 729.0 + 0.570 * 6561.0) / 10000.0),
        ];
        for &(m, exp) in &expected_cases {
            let got = kang07_cr_efficiency(m);
            assert!(
                (got - exp).abs() < 1e-12,
                "KJ07 efficiency at M={m}: got={got:.10}, expected={exp:.10}"
            );
        }
        // High-Mach asymptote approaches 0.570
        let high = kang07_cr_efficiency(1000.0);
        assert!((high - 0.570).abs() < 5e-3, "M=1000 asymptote={high:.6}");
    }

    #[test]
    fn test_shocks_beta_fit_blur_scratch_and_area_parity() {
        // 1. Verify cbrt-squared shock area matches powf(2/3) to < 1e-13 relative error
        for &vol in &[1.0e-3_f64, 0.42, 8.0, 1250.5, 1.0e6] {
            let cbrt_v = vol.cbrt();
            let area_kpc2 = cbrt_v * cbrt_v;
            let area_cm2 = area_kpc2 * (KPC_TO_CM * KPC_TO_CM);
            let ref_kpc2 = vol.powf(2.0 / 3.0);
            let ref_cm2 = (vol * KPC3_TO_CM3).powf(2.0 / 3.0);
            assert!(((area_kpc2 - ref_kpc2) / ref_kpc2).abs() <= 1e-13);
            assert!(((area_cm2 - ref_cm2) / ref_cm2).abs() <= 1e-13);
        }

        // 2. Verify fit_beta_model_robust recovers exact noiseless beta-model parameters
        let s0_true = 2.4e-12_f64;
        let rc_true = 28.0_f64;
        let beta_true = 0.68_f64;
        let pts: Vec<(f64, f64)> = (1..=28)
            .map(|i| {
                let r = i as f64 * 3.5;
                (r, beta_model_sb(r, s0_true, rc_true, beta_true))
            })
            .collect();
        let fit = fit_beta_model_robust(&pts, 100.0);
        assert!(
            ((fit.rc_kpc - rc_true) / rc_true).abs() < 1e-3,
            "rc_kpc mismatch: got {} vs {}",
            fit.rc_kpc,
            rc_true
        );
        assert!(
            ((fit.beta - beta_true) / beta_true).abs() < 1e-3,
            "beta mismatch: got {} vs {}",
            fit.beta,
            beta_true
        );
        assert!(
            ((fit.s0_sb - s0_true) / s0_true).abs() < 5e-3,
            "s0_sb mismatch: got {} vs {}",
            fit.s0_sb,
            s0_true
        );
        assert!(fit.r2_log > 0.9999);

        // 3. Verify gaussian_blur_2d_with_scratch produces bit-identical output across repeated calls
        let size = 32usize;
        let img = synthesize_beta_cluster_cavity_map(size, 80.0, 1.0, 20.0, 0.6, &[], 0.0, 7);
        let ref_narrow = gaussian_blur_2d(&img, size, 1.5);
        let ref_broad = gaussian_blur_2d(&img, size, 6.5);
        let mut tmp = vec![0.0_f64; size * size];
        let mut kernel = Vec::new();
        let got_narrow = gaussian_blur_2d_with_scratch(&img, size, 1.5, &mut tmp, &mut kernel);
        let got_broad = gaussian_blur_2d_with_scratch(&img, size, 6.5, &mut tmp, &mut kernel);
        assert_eq!(got_narrow, ref_narrow);
        assert_eq!(got_broad, ref_broad);
    }

    #[test]
    fn wave105a_shocks_golden_parity() {
        // 1. Symmetric normal matrix + early-reject Pass 2 parity on demo ICM merger snapshot
        let merger = build_demo_icm_merger_snapshot();
        let shock_res = analyze_shocks(&merger, None, &ShockAnalysisRequest::default(), "demo");
        assert!(shock_res.num_shock_cells > 0);
        assert!(shock_res.e_diss_total_erg_s.is_finite() && shock_res.e_diss_total_erg_s > 0.0);

        // 2. Single-pass star_disk + early-rz-reject disk gas parity on demo jellyfish snapshot
        let jelly = build_demo_jellyfish_snapshot();
        let rps_res = analyze_rps(&jelly, &RpsAnalysisRequest::default(), "demo");
        assert!(rps_res.r_strip_kpc.is_finite() && rps_res.r_strip_kpc > 0.0);
        assert!(rps_res.f_strip.is_finite() && (0.0..=1.0).contains(&rps_res.f_strip));

        // 3. Hoisted beta_model_sb + deferred exp() + fused cavity centroid parity
        let cav_res = detect_demo_cluster_cavities(&XrayCavityRequest::default());
        assert!(cav_res.cavities.len() >= 2);
        let n = cav_res.map_size;
        let pix = cav_res.pixel_scale_kpc;
        let half = cav_res.half_extent_kpc;
        for iy in 0..n {
            let y = -half + (iy as f64 + 0.5) * pix;
            for ix in 0..n {
                let x = -half + (ix as f64 + 0.5) * pix;
                let r = (x * x + y * y).sqrt();
                let expected = beta_model_sb(
                    r,
                    cav_res.beta_fit.s0_sb,
                    cav_res.beta_fit.rc_kpc,
                    cav_res.beta_fit.beta,
                ) as f32;
                let got = cav_res.beta_model_map[iy * n + ix];
                let rel = ((got as f64) - (expected as f64)).abs()
                    / (expected as f64).abs().max(1e-30);
                assert!(rel <= 1e-6, "beta_model_map f32 parity drift: {rel:.3e}");
            }
        }
    }

    #[test]
    fn test_w104b_shocks_golden_parity() {
        // 1. Shock finder golden parity on demo ICM merger snapshot:
        //    Verify deterministic shock counts, energy budget, and Mach map match <= 1e-12.
        let snap = build_demo_icm_merger_snapshot();
        let req = ShockAnalysisRequest {
            map_size: Some(64),
            ..Default::default()
        };
        let res_a = analyze_shocks(&snap, None, &req, "w104b_golden");
        let res_b = analyze_shocks(&snap, None, &req, "w104b_golden");
        assert!(res_a.num_shock_cells > 0);
        assert_eq!(res_a.num_shock_cells, res_b.num_shock_cells);
        let rel_ediss = (res_a.e_diss_total_erg_s - res_b.e_diss_total_erg_s).abs()
            / res_a.e_diss_total_erg_s.abs().max(1e-30);
        assert!(rel_ediss <= 1e-12, "e_diss parity drift: {rel_ediss}");
        for (a, b) in res_a.mach_map.iter().zip(res_b.mach_map.iter()) {
            assert!((a - b).abs() <= 1e-12 * a.abs().max(1.0));
        }

        // 2. RPS radial profile & stripping radius parity against direct P_rest formula
        let jf = build_demo_jellyfish_snapshot();
        let rps = analyze_rps(&jf, &RpsAnalysisRequest::default(), "w104b_rps");
        assert!(!rps.radial_profile.is_empty());
        let surf_to_cgs = MSUN_G / (KPC_TO_CM * KPC_TO_CM);
        for bin in &rps.radial_profile {
            let ref_p_rest = 2.0
                * PI
                * G_CGS
                * (bin.sigma_star_msun_kpc2 * surf_to_cgs)
                * (bin.sigma_gas_msun_kpc2 * surf_to_cgs);
            let rel = (bin.p_rest_dyn_cm2 - ref_p_rest).abs() / ref_p_rest.abs().max(1e-30);
            assert!(rel <= 1e-12, "RPS p_rest parity drift: {rel}");
        }

        // 3. X-ray cavity beta-model map parity against scalar beta_model_sb
        let cav = detect_demo_cluster_cavities(&XrayCavityRequest {
            map_size: Some(64),
            ..Default::default()
        });
        assert!(cav.cavities.len() >= 2);
        let pix_kpc = (2.0 * cav.half_extent_kpc) / cav.map_size as f64;
        for iy in 0..cav.map_size {
            let y = -cav.half_extent_kpc + (iy as f64 + 0.5) * pix_kpc;
            for ix in 0..cav.map_size {
                let x = -cav.half_extent_kpc + (ix as f64 + 0.5) * pix_kpc;
                let r = (x * x + y * y).sqrt();
                let ref_sb =
                    beta_model_sb(r, cav.beta_fit.s0_sb, cav.beta_fit.rc_kpc, cav.beta_fit.beta)
                        as f32;
                let got_sb = cav.beta_model_map[iy * cav.map_size + ix];
                let rel = ((got_sb - ref_sb).abs() as f64) / (ref_sb.abs() as f64).max(1e-30);
                assert!(rel <= 1e-6, "beta_model_map f32 parity drift: {rel}");
            }
        }
    }
}
