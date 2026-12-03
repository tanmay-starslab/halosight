//! Wave 51A (GitHub Issue #202): Astrophysical ML Phase-Space Clustering,
//! PCA / Diffusion Manifold Embedding & Bayesian Anomaly Detection Engine.
//!
//! 100% pure Rust, zero C dependencies, `rayon`-parallelized, deterministic `SplitMix64` PRNG.
//!
//! Implements:
//! - Configurable multi-dimensional astrophysical feature extraction from `GasSnapshot`
//!   or calibrated multiphase CGM / ISM / ICM synthetic benchmarks
//!   (`log10 n_H`, `log10 T`, `Z/Z_sun`, `r/R_200`, `v_r`, `v_rot`, `log10 P_th`,
//!   `log10(t_cool/t_ff)`, `log10 |B|`) with Z-score or robust Median/IQR scaling.
//! - Unsupervised clustering:
//!   - **k-Means++** with exact Silhouette score, Calinski-Harabasz index, and $k = 2 \dots 8$ sweep.
//!   - **Gaussian Mixture Model (GMM — diagonal & full covariance EM)** with BIC/AIC model selection
//!     and soft posterior responsibility probabilities.
//!   - **DBSCAN** density-based clustering with automatic k-distance Kneedle elbow $\epsilon$ estimator.
//! - Dimensionality reduction:
//!   - Exact **PCA** via symmetric Jacobi eigendecomposition of the feature covariance matrix
//!     (PC1/PC2/PC3 scores, explained variance ratios, scree spectrum, and feature loading vectors).
//!   - **Landmark Spectral / Diffusion Manifold Embedding** (self-tuning Gaussian affinity kernel,
//!     symmetric normalized Laplacian/diffusion operator, and Nyström out-of-sample extension).
//! - Bayesian Anomaly & Outlier Detection:
//!   - **Isolation Forest** (ensemble of isolation trees with exact harmonic path-length normalization).
//!   - **Bayesian Outlier-Corrected Mixture Likelihood** (Hogg, Bovy & Lang 2010:
//!     $p(\text{outlier} \mid \mathbf{x})$ with adjustable prior $\epsilon_{\rm out}$ and broad outlier dispersion)
//!     producing ranked outliers with 3D positions and astrophysical reason tags.
//! - CSV & ApJ `deluxetable*` LaTeX exporters.

use crate::snapshot::GasSnapshot;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::f64::consts::PI;
use std::fmt::Write as _;
use std::time::Instant;

const K_B_ERG: f64 = 1.380649e-16;
const G_CGS: f64 = 6.67430e-8;
const MSUN_G: f64 = 1.98847e33;
const KPC_CM: f64 = 3.085677581491367e21;
#[allow(clippy::approx_constant)]
const EULER_GAMMA: f64 = 0.5772156649015329;

/// Deterministic 64-bit SplitMix64 PRNG.
#[derive(Debug, Clone)]
pub struct SplitMix64 {
    state: u64,
    spare_gauss: Option<f64>,
}

impl SplitMix64 {
    #[inline]
    pub fn new(seed: u64) -> Self {
        Self {
            state: seed ^ 0x9E37_79B9_7F4A_7C15,
            spare_gauss: None,
        }
    }

    #[inline]
    pub fn next_u64(&mut self) -> u64 {
        self.state = self.state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.state;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    #[inline]
    pub fn next_f64(&mut self) -> f64 {
        // Uniform in [0, 1)
        ((self.next_u64() >> 11) as f64) * (1.0 / ((1u64 << 53) as f64))
    }

    #[inline]
    pub fn next_usize(&mut self, upper: usize) -> usize {
        if upper <= 1 {
            return 0;
        }
        (self.next_u64() as usize) % upper
    }

    #[inline]
    pub fn next_gaussian(&mut self) -> f64 {
        if let Some(g) = self.spare_gauss.take() {
            return g;
        }
        let u1 = self.next_f64().clamp(1e-15, 1.0 - 1e-15);
        let u2 = self.next_f64();
        let r = (-2.0 * u1.ln()).sqrt();
        let theta = 2.0 * PI * u2;
        self.spare_gauss = Some(r * theta.sin());
        r * theta.cos()
    }
}

/// Configurable astrophysical phase-space features.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MlFeatureId {
    Log10Nh,
    Log10T,
    ZZsun,
    RFrac,
    VrKms,
    VrotKms,
    Log10Pth,
    Log10TcoolTff,
    Log10B,
}

impl MlFeatureId {
    pub const ALL: [MlFeatureId; 9] = [
        Self::Log10Nh,
        Self::Log10T,
        Self::ZZsun,
        Self::RFrac,
        Self::VrKms,
        Self::VrotKms,
        Self::Log10Pth,
        Self::Log10TcoolTff,
        Self::Log10B,
    ];

    pub fn key(self) -> &'static str {
        match self {
            Self::Log10Nh => "log10_nh",
            Self::Log10T => "log10_t",
            Self::ZZsun => "z_zsun",
            Self::RFrac => "r_frac",
            Self::VrKms => "vr_kms",
            Self::VrotKms => "vrot_kms",
            Self::Log10Pth => "log10_pth",
            Self::Log10TcoolTff => "log10_tcool_tff",
            Self::Log10B => "log10_b",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Log10Nh => "log10 n_H",
            Self::Log10T => "log10 T",
            Self::ZZsun => "Z / Z_sun",
            Self::RFrac => "r / R_200",
            Self::VrKms => "v_r",
            Self::VrotKms => "v_rot",
            Self::Log10Pth => "log10 P_th",
            Self::Log10TcoolTff => "log10(t_cool/t_ff)",
            Self::Log10B => "log10 |B|",
        }
    }

    pub fn latex(self) -> &'static str {
        match self {
            Self::Log10Nh => r"$\log_{10}(n_{\rm H})$",
            Self::Log10T => r"$\log_{10}(T)$",
            Self::ZZsun => r"$Z / Z_{\odot}$",
            Self::RFrac => r"$r / R_{200}$",
            Self::VrKms => r"$v_r$",
            Self::VrotKms => r"$v_{\rm rot}$",
            Self::Log10Pth => r"$\log_{10}(P_{\rm th}/k_B)$",
            Self::Log10TcoolTff => r"$\log_{10}(t_{\rm cool}/t_{\rm ff})$",
            Self::Log10B => r"$\log_{10}(|B|)$",
        }
    }

    pub fn unit(self) -> &'static str {
        match self {
            Self::Log10Nh => "cm^-3",
            Self::Log10T => "K",
            Self::ZZsun => "Z_sun",
            Self::RFrac => "R_200",
            Self::VrKms => "km/s",
            Self::VrotKms => "km/s",
            Self::Log10Pth => "K cm^-3",
            Self::Log10TcoolTff => "dex",
            Self::Log10B => "uG",
        }
    }
}

/// Feature standardization method.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ScalingMode {
    #[default]
    ZScore,
    RobustIqr,
}

/// Unsupervised clustering algorithm.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ClusterAlgorithm {
    #[default]
    KMeans,
    Gmm,
    Dbscan,
}

/// Covariance structure for GMM.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GmmCovariance {
    #[default]
    Diagonal,
    Full,
}

/// Built-in synthetic benchmark preset (used when no active snapshot is requested or by preset choice).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MlDatasetPreset {
    #[default]
    CgmMultiphase,
    ActiveSnapshot,
    IsmTurbulent,
    IcmCoolCore,
}

/// Extracted physical sample cell ready for ML phase-space analysis.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GasFeatureSample {
    pub cell_index: usize,
    pub x_kpc: f64,
    pub y_kpc: f64,
    pub z_kpc: f64,
    pub mass_msun: f64,
    pub log10_nh: f64,
    pub log10_t: f64,
    pub z_zsun: f64,
    pub r_frac: f64,
    pub vr_kms: f64,
    pub vrot_kms: f64,
    pub log10_pth: f64,
    pub log10_tcool_tff: f64,
    pub log10_b: f64,
    /// Optional ground-truth label for synthetic benchmarks (`None` for live snapshots).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub truth_phase: Option<usize>,
    /// Optional synthetic injected-outlier flag for verification.
    #[serde(default)]
    pub injected_outlier: bool,
}

impl GasFeatureSample {
    #[inline]
    pub fn feature_value(&self, f: MlFeatureId) -> f64 {
        match f {
            MlFeatureId::Log10Nh => self.log10_nh,
            MlFeatureId::Log10T => self.log10_t,
            MlFeatureId::ZZsun => self.z_zsun,
            MlFeatureId::RFrac => self.r_frac,
            MlFeatureId::VrKms => self.vr_kms,
            MlFeatureId::VrotKms => self.vrot_kms,
            MlFeatureId::Log10Pth => self.log10_pth,
            MlFeatureId::Log10TcoolTff => self.log10_tcool_tff,
            MlFeatureId::Log10B => self.log10_b,
        }
    }
}

/// Approximate optically-thin radiative cooling function $\Lambda(T, Z)$ [erg cm^3 s^-1]
/// following Sutherland & Dopita (1993) / Wiersma et al. (2009) CIE shape.
#[inline]
pub fn approx_cooling_lambda_cgs(temp_k: f64, z_zsun: f64) -> f64 {
    const LN_10: f64 = std::f64::consts::LN_10;
    let t_safe = temp_k.max(100.0);
    let lt = t_safe.log10();
    let z = if z_zsun.is_finite() {
        z_zsun.clamp(0.0, 10.0)
    } else {
        0.0
    };
    // H/He peak near logT ~ 4.2 + metal line bump near logT ~ 5.2 + bremsstrahlung > 6.5
    let d_h = lt - 4.25;
    let h_peak = ((-21.6 - 5.5 * d_h * d_h) * LN_10).exp();
    let (metal_peak, fe_peak) = if z > 0.0 {
        let d_m = lt - 5.15;
        let d_fe = lt - 6.10;
        (
            z * ((-21.1 - 1.55 * d_m * d_m) * LN_10).exp(),
            z * ((-22.1 - 1.8 * d_fe * d_fe) * LN_10).exp(),
        )
    } else {
        (0.0, 0.0)
    };
    let brem = 1.6e-27 * t_safe.sqrt();
    let low_t = if lt < 4.0 && z > 0.0 {
        z * 1e-26 * (temp_k * 1e-3).clamp(0.05, 5.0)
    } else {
        0.0
    };
    (h_peak + metal_peak + fe_peak + brem + low_t).max(1e-28)
}

/// Compute $\log_{10}(t_{\rm cool} / t_{\rm ff})$ for a cell at radius `r_kpc` inside a halo with `rvir_kpc` at `redshift`.
#[inline]
pub fn compute_log10_tcool_tff(
    nh_cm3: f64,
    temp_k: f64,
    z_zsun: f64,
    r_kpc: f64,
    rvir_kpc: f64,
    redshift: f64,
) -> f64 {
    let nh = nh_cm3.max(1e-10);
    let t = temp_k.max(10.0);
    let ne = nh * if t > 1.2e4 { 1.16 } else { 0.12 };
    let lambda = approx_cooling_lambda_cgs(t, z_zsun);
    // t_cool = (3/2) n_tot k_B T / (n_e n_H Lambda)
    let n_tot = nh * 2.16;
    let t_cool_s = (1.5 * n_tot * K_B_ERG * t) / (ne * nh * lambda).max(1e-50);

    // NFW-like free-fall time using cosmological M200c(R_vir, z) (includes E(z)^2)
    let rvir_eff = rvir_kpc.max(0.1);
    let r_eff_kpc = r_kpc.max(0.05 * rvir_eff);
    let m200_msun = crate::profiles::infer_m200c_from_r200c(rvir_eff, redshift);
    let frac = (r_eff_kpc / rvir_eff).clamp(0.02, 2.0);
    let m_enc_g = (m200_msun * (frac / (0.25 + frac)).powf(1.3)).max(1e5) * MSUN_G;
    let r_cm = r_eff_kpc * KPC_CM;
    let g_cgs = (G_CGS * m_enc_g) / (r_cm * r_cm);
    let t_ff_s = (2.0 * r_cm / g_cgs.max(1e-20)).sqrt();

    (t_cool_s / t_ff_s.max(1e10)).clamp(1e-4, 1e5).log10()
}

/// Extract deterministic stratified feature samples from an active `GasSnapshot`.
pub fn extract_samples_from_snapshot(
    snap: &GasSnapshot,
    max_samples: usize,
    seed: u64,
) -> Vec<GasFeatureSample> {
    let n_total = snap.len();
    if n_total == 0 {
        return Vec::new();
    }
    let target = max_samples.clamp(32, 3000).min(n_total);
    let mut indices: Vec<usize> = if target == n_total {
        (0..n_total).collect()
    } else {
        // Deterministic Fisher-Yates partial selection without allocating full shuffled copy
        let mut rng = SplitMix64::new(seed ^ 0x51A0_0001);
        let step = (n_total as f64) / (target as f64);
        let mut out = Vec::with_capacity(target);
        for k in 0..target {
            let lo = (k as f64 * step) as usize;
            let hi = (((k + 1) as f64 * step) as usize).min(n_total).max(lo + 1);
            let span = hi.saturating_sub(lo).max(1);
            let pick = (lo + rng.next_usize(span)).min(n_total - 1);
            out.push(pick);
        }
        out
    };
    indices.sort_unstable();
    indices.dedup();

    let [cx, cy, cz] = snap.effective_center_kpc();
    let rvir = snap.meta.rvir_kpc.max(snap.meta.box_size_kpc * 0.25).max(1.0);
    let lhat = {
        let l = snap.meta.lhat;
        let mag = (l[0] * l[0] + l[1] * l[1] + l[2] * l[2]).sqrt();
        if mag > 1e-9 {
            [l[0] / mag, l[1] / mag, l[2] / mag]
        } else {
            [0.0, 0.0, 1.0]
        }
    };
    let has_b = snap.has_bfield();

    indices
        .into_par_iter()
        .map(|i| {
            let dx = snap.x_kpc[i] as f64 - cx;
            let dy = snap.y_kpc[i] as f64 - cy;
            let dz = snap.z_kpc[i] as f64 - cz;
            let r = (dx * dx + dy * dy + dz * dz).sqrt();
            let vx = snap.vx_kms[i] as f64;
            let vy = snap.vy_kms[i] as f64;
            let vz = snap.vz_kms[i] as f64;

            let vr = if r > 1e-9 {
                (vx * dx + vy * dy + vz * dz) / r
            } else {
                0.0
            };
            // Azimuthal / rotational velocity around angular momentum axis lhat
            // phi_hat = normalize(lhat x r_vec)
            let px = lhat[1] * dz - lhat[2] * dy;
            let py = lhat[2] * dx - lhat[0] * dz;
            let pz = lhat[0] * dy - lhat[1] * dx;
            let p_mag = (px * px + py * py + pz * pz).sqrt();
            let vrot = if p_mag > 1e-9 {
                (vx * px + vy * py + vz * pz) / p_mag
            } else {
                0.0
            };

            let nh = (snap.nh_cm3[i] as f64).clamp(1e-10, 1e6);
            let t = (snap.temp_k[i] as f64).clamp(10.0, 1e9);
            let z = (snap.metallicity_zsun[i] as f64).clamp(1e-4, 15.0);
            let pth = (nh * t).max(1e-12);
            let b_ug = if has_b {
                snap.b_mag_ug(i).max(1e-3)
            } else {
                // Equipartition fallback: B ~ sqrt(8 pi beta^-1 P_th)
                (0.08 * (pth / 1e3).max(1e-6).sqrt()).clamp(1e-3, 1e3)
            };
            let mass = (snap.mass_msun[i] as f64).max(1.0);

            GasFeatureSample {
                cell_index: i,
                x_kpc: dx,
                y_kpc: dy,
                z_kpc: dz,
                mass_msun: mass,
                log10_nh: nh.log10(),
                log10_t: t.log10(),
                z_zsun: z,
                r_frac: (r / rvir).clamp(0.0, 3.0),
                vr_kms: vr.clamp(-2500.0, 2500.0),
                vrot_kms: vrot.clamp(-1500.0, 1500.0),
                log10_pth: pth.log10(),
                log10_tcool_tff: compute_log10_tcool_tff(nh, t, z, r, rvir, snap.meta.redshift),
                log10_b: b_ug.log10(),
                truth_phase: None,
                injected_outlier: false,
            }
        })
        .collect()
}

/// Generate a richly structured synthetic multiphase astrophysical dataset with optional
/// injected physical $5\sigma$ anomalies for clustering & anomaly benchmarking.
pub fn generate_synthetic_ml_dataset(
    preset: MlDatasetPreset,
    n_samples: usize,
    outlier_fraction: f64,
    seed: u64,
) -> (Vec<GasFeatureSample>, f64, String) {
    let n = n_samples.clamp(90, 3000);
    let mut rng = SplitMix64::new(seed ^ 0x51A0_BEEF);
    let n_out = ((n as f64) * outlier_fraction.clamp(0.0, 0.15)).round() as usize;
    let n_in = n.saturating_sub(n_out);

    let (rvir_kpc, label) = match preset {
        MlDatasetPreset::CgmMultiphase | MlDatasetPreset::ActiveSnapshot => {
            (210.0, "Calibrated Multiphase L* CGM Halo (3 Phases + Outflow + Anomalies)".to_string())
        }
        MlDatasetPreset::IsmTurbulent => {
            (0.5, "Multiphase Turbulent ISM Slab (CNM / WNM / SN-HIM + Shock Pockets)".to_string())
        }
        MlDatasetPreset::IcmCoolCore => {
            (1650.0, "Cool-Core Galaxy Cluster ICM (Cool Core / Bulk ICM / Cavity Rim + Shocks)".to_string())
        }
    };

    let mut out = Vec::with_capacity(n);

    for i in 0..n_in {
        let u = (i as f64) / (n_in.max(1) as f64);
        let (phase_id, log_nh, log_t, z_zsun, r_frac, vr, vrot, b_log, mass) = match preset {
            MlDatasetPreset::CgmMultiphase | MlDatasetPreset::ActiveSnapshot => {
                if u < 0.34 {
                    // Phase 0: Cool Photoionized CGM Clouds (T ~ 10^4.1 K, nH ~ 10^-2.2, sub-virial inflow)
                    let lnh = -2.20 + rng.next_gaussian() * 0.24;
                    let lt = 4.12 + rng.next_gaussian() * 0.15;
                    let z = (0.38 + rng.next_gaussian() * 0.10).clamp(0.05, 1.5);
                    let rf = (0.32 + rng.next_gaussian() * 0.11).clamp(0.06, 0.85);
                    let vr = -65.0 + rng.next_gaussian() * 28.0;
                    let vrot = 145.0 + rng.next_gaussian() * 26.0;
                    let lb = 0.25 + rng.next_gaussian() * 0.18;
                    (0, lnh, lt, z, rf, vr, vrot, lb, 4.2e5)
                } else if u < 0.68 {
                    // Phase 1: Warm-Hot Interface / O VI Corona (T ~ 10^5.3 K, nH ~ 10^-3.7, outflowing wind)
                    let lnh = -3.72 + rng.next_gaussian() * 0.22;
                    let lt = 5.32 + rng.next_gaussian() * 0.16;
                    let z = (0.72 + rng.next_gaussian() * 0.14).clamp(0.15, 2.0);
                    let rf = (0.58 + rng.next_gaussian() * 0.13).clamp(0.15, 1.10);
                    let vr = 140.0 + rng.next_gaussian() * 35.0;
                    let vrot = 55.0 + rng.next_gaussian() * 25.0;
                    let lb = -0.35 + rng.next_gaussian() * 0.18;
                    (1, lnh, lt, z, rf, vr, vrot, lb, 2.6e5)
                } else {
                    // Phase 2: Hot Virialized Halo (T ~ 10^6.35 K, nH ~ 10^-4.6, quasi-hydrostatic)
                    let lnh = -4.62 + rng.next_gaussian() * 0.20;
                    let lt = 6.38 + rng.next_gaussian() * 0.14;
                    let z = (0.14 + rng.next_gaussian() * 0.05).clamp(0.02, 0.5);
                    let rf = (0.86 + rng.next_gaussian() * 0.14).clamp(0.35, 1.45);
                    let vr = 8.0 + rng.next_gaussian() * 25.0;
                    let vrot = 18.0 + rng.next_gaussian() * 20.0;
                    let lb = -1.05 + rng.next_gaussian() * 0.18;
                    (2, lnh, lt, z, rf, vr, vrot, lb, 7.8e5)
                }
            }
            MlDatasetPreset::IsmTurbulent => {
                if u < 0.35 {
                    // CNM / Dense Molecular
                    let lnh = 1.55 + rng.next_gaussian() * 0.30;
                    let lt = 2.05 + rng.next_gaussian() * 0.18;
                    let z = (1.15 + rng.next_gaussian() * 0.14).clamp(0.4, 2.2);
                    let rf = (0.35 + rng.next_gaussian() * 0.12).clamp(0.05, 0.9);
                    let vr = -5.0 + rng.next_gaussian() * 8.0;
                    let vrot = 215.0 + rng.next_gaussian() * 14.0;
                    let lb = 1.05 + rng.next_gaussian() * 0.16;
                    (0, lnh, lt, z, rf, vr, vrot, lb, 8.5e2)
                } else if u < 0.72 {
                    // WNM
                    let lnh = -0.35 + rng.next_gaussian() * 0.25;
                    let lt = 3.88 + rng.next_gaussian() * 0.14;
                    let z = (0.95 + rng.next_gaussian() * 0.12).clamp(0.3, 1.8);
                    let rf = (0.55 + rng.next_gaussian() * 0.15).clamp(0.08, 1.0);
                    let vr = 3.0 + rng.next_gaussian() * 12.0;
                    let vrot = 195.0 + rng.next_gaussian() * 18.0;
                    let lb = 0.58 + rng.next_gaussian() * 0.15;
                    (1, lnh, lt, z, rf, vr, vrot, lb, 4.2e2)
                } else {
                    // SN-Heated HIM
                    let lnh = -2.45 + rng.next_gaussian() * 0.24;
                    let lt = 6.18 + rng.next_gaussian() * 0.16;
                    let z = (1.65 + rng.next_gaussian() * 0.22).clamp(0.6, 3.0);
                    let rf = (0.72 + rng.next_gaussian() * 0.16).clamp(0.15, 1.1);
                    let vr = 85.0 + rng.next_gaussian() * 28.0;
                    let vrot = 110.0 + rng.next_gaussian() * 25.0;
                    let lb = -0.15 + rng.next_gaussian() * 0.18;
                    (2, lnh, lt, z, rf, vr, vrot, lb, 1.8e2)
                }
            }
            MlDatasetPreset::IcmCoolCore => {
                if u < 0.30 {
                    // Cool Core
                    let lnh = -1.55 + rng.next_gaussian() * 0.22;
                    let lt = 7.22 + rng.next_gaussian() * 0.12;
                    let z = (0.78 + rng.next_gaussian() * 0.12).clamp(0.3, 1.6);
                    let rf = (0.09 + rng.next_gaussian() * 0.04).clamp(0.02, 0.25);
                    let vr = -75.0 + rng.next_gaussian() * 35.0;
                    let vrot = 85.0 + rng.next_gaussian() * 30.0;
                    let lb = 0.95 + rng.next_gaussian() * 0.16;
                    (0, lnh, lt, z, rf, vr, vrot, lb, 5.2e7)
                } else if u < 0.70 {
                    // Bulk Virial ICM
                    let lnh = -3.35 + rng.next_gaussian() * 0.25;
                    let lt = 7.82 + rng.next_gaussian() * 0.12;
                    let z = (0.31 + rng.next_gaussian() * 0.07).clamp(0.1, 0.7);
                    let rf = (0.55 + rng.next_gaussian() * 0.16).clamp(0.2, 1.15);
                    let vr = 12.0 + rng.next_gaussian() * 90.0;
                    let vrot = 120.0 + rng.next_gaussian() * 55.0;
                    let lb = 0.15 + rng.next_gaussian() * 0.18;
                    (1, lnh, lt, z, rf, vr, vrot, lb, 1.4e8)
                } else {
                    // Stripped Jellyfish Tail / Subcluster Gas
                    let lnh = -2.25 + rng.next_gaussian() * 0.24;
                    let lt = 5.45 + rng.next_gaussian() * 0.22;
                    let z = (0.92 + rng.next_gaussian() * 0.14).clamp(0.3, 1.9);
                    let rf = (0.42 + rng.next_gaussian() * 0.12).clamp(0.15, 0.85);
                    let vr = -420.0 + rng.next_gaussian() * 65.0;
                    let vrot = 260.0 + rng.next_gaussian() * 50.0;
                    let lb = 0.55 + rng.next_gaussian() * 0.18;
                    (2, lnh, lt, z, rf, vr, vrot, lb, 2.4e7)
                }
            }
        };

        let r_kpc = r_frac * rvir_kpc;
        let cos_t = (rng.next_f64() * 2.0 - 1.0).clamp(-1.0, 1.0);
        let sin_t = (1.0 - cos_t * cos_t).max(0.0).sqrt();
        let phi = 2.0 * PI * rng.next_f64();
        let x_kpc = r_kpc * sin_t * phi.cos();
        let y_kpc = r_kpc * sin_t * phi.sin();
        let z_kpc = r_kpc * cos_t;

        let nh = 10.0_f64.powf(log_nh);
        let t = 10.0_f64.powf(log_t);
        let log10_pth = log_nh + log_t;
        let log10_tcool_tff = compute_log10_tcool_tff(nh, t, z_zsun, r_kpc, rvir_kpc, 0.0);

        out.push(GasFeatureSample {
            cell_index: i,
            x_kpc,
            y_kpc,
            z_kpc,
            mass_msun: mass,
            log10_nh: log_nh,
            log10_t: log_t,
            z_zsun,
            r_frac,
            vr_kms: vr,
            vrot_kms: vrot,
            log10_pth,
            log10_tcool_tff,
            log10_b: b_log,
            truth_phase: Some(phase_id),
            injected_outlier: false,
        });
    }

    // Inject genuine physical >5-sigma astrophysical anomalies
    for j in 0..n_out {
        let kind = j % 3;
        let (log_nh, log_t, z_zsun, r_frac, vr, vrot, b_log, mass) = match kind {
            0 => {
                // Shock-heated overpressured AGN / merger bow shock
                let lnh = if matches!(preset, MlDatasetPreset::IsmTurbulent) {
                    2.6 + rng.next_gaussian() * 0.15
                } else {
                    -0.35 + rng.next_gaussian() * 0.18
                };
                let lt = if matches!(preset, MlDatasetPreset::IcmCoolCore) {
                    8.55 + rng.next_gaussian() * 0.10
                } else {
                    7.45 + rng.next_gaussian() * 0.12
                };
                let z = (2.8 + rng.next_gaussian() * 0.35).clamp(1.8, 5.5);
                let rf = (0.35 + rng.next_gaussian() * 0.12).clamp(0.08, 0.95);
                let vr = 780.0 + rng.next_gaussian() * 80.0;
                let vrot = 30.0 + rng.next_gaussian() * 25.0;
                let lb = 1.95 + rng.next_gaussian() * 0.18;
                (lnh, lt, z, rf, vr, vrot, lb, 1.5e5)
            }
            1 => {
                // Ultra-metal-rich supernova / AGN enriched pocket
                let lnh = if matches!(preset, MlDatasetPreset::IsmTurbulent) {
                    2.9 + rng.next_gaussian() * 0.15
                } else {
                    -0.75 + rng.next_gaussian() * 0.18
                };
                let lt = 4.65 + rng.next_gaussian() * 0.15;
                let z = (4.6 + rng.next_gaussian() * 0.45).clamp(3.2, 7.5);
                let rf = (0.22 + rng.next_gaussian() * 0.08).clamp(0.05, 0.65);
                let vr = 540.0 + rng.next_gaussian() * 65.0;
                let vrot = 360.0 + rng.next_gaussian() * 35.0;
                let lb = 1.65 + rng.next_gaussian() * 0.15;
                (lnh, lt, z, rf, vr, vrot, lb, 2.2e5)
            }
            _ => {
                // Extreme high-velocity cold-mode accretion / stripped bullet
                let lnh = if matches!(preset, MlDatasetPreset::IsmTurbulent) {
                    -3.8 + rng.next_gaussian() * 0.18
                } else {
                    -1.15 + rng.next_gaussian() * 0.20
                };
                let lt = 3.25 + rng.next_gaussian() * 0.14;
                let z = (0.015 + rng.next_f64() * 0.02).clamp(0.005, 0.06);
                let rf = (1.35 + rng.next_gaussian() * 0.12).clamp(0.95, 1.75);
                let vr = -760.0 + rng.next_gaussian() * 75.0;
                let vrot = 440.0 + rng.next_gaussian() * 40.0;
                let lb = -2.25 + rng.next_gaussian() * 0.18;
                (lnh, lt, z, rf, vr, vrot, lb, 1.8e5)
            }
        };

        let r_kpc = r_frac * rvir_kpc;
        let cos_t = (rng.next_f64() * 2.0 - 1.0).clamp(-1.0, 1.0);
        let sin_t = (1.0 - cos_t * cos_t).max(0.0).sqrt();
        let phi = 2.0 * PI * rng.next_f64();
        let x_kpc = r_kpc * sin_t * phi.cos();
        let y_kpc = r_kpc * sin_t * phi.sin();
        let z_kpc = r_kpc * cos_t;
        let nh = 10.0_f64.powf(log_nh);
        let t = 10.0_f64.powf(log_t);

        out.push(GasFeatureSample {
            cell_index: n_in + j,
            x_kpc,
            y_kpc,
            z_kpc,
            mass_msun: mass,
            log10_nh: log_nh,
            log10_t: log_t,
            z_zsun,
            r_frac,
            vr_kms: vr,
            vrot_kms: vrot,
            log10_pth: log_nh + log_t,
            log10_tcool_tff: compute_log10_tcool_tff(nh, t, z_zsun, r_kpc, rvir_kpc, 0.0),
            log10_b: b_log,
            truth_phase: None,
            injected_outlier: true,
        });
    }

    (out, rvir_kpc, label)
}

/// Standardized feature matrix along with per-feature center and scale statistics.
#[derive(Debug, Clone)]
pub struct StandardizedMatrix {
    pub n_samples: usize,
    pub n_features: usize,
    pub features: Vec<MlFeatureId>,
    /// Row-major standardized values: `data[i * n_features + j]`.
    pub data: Vec<f64>,
    pub centers: Vec<f64>,
    pub scales: Vec<f64>,
}

impl StandardizedMatrix {
    #[inline]
    pub fn row(&self, i: usize) -> &[f64] {
        let start = i * self.n_features;
        &self.data[start..start + self.n_features]
    }
}

fn sorted_quantile(sorted: &[f64], q: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    if sorted.len() == 1 {
        return sorted[0];
    }
    let pos = q.clamp(0.0, 1.0) * (sorted.len() - 1) as f64;
    let lo = pos.floor() as usize;
    let hi = (lo + 1).min(sorted.len() - 1);
    let frac = pos - lo as f64;
    sorted[lo] * (1.0 - frac) + sorted[hi] * frac
}

fn median_of_mut(tmp: &mut [f64]) -> f64 {
    let n = tmp.len();
    if n == 0 {
        return 0.0;
    }
    if n == 1 {
        return tmp[0];
    }
    let mid = n / 2;
    if n % 2 == 1 {
        *tmp.select_nth_unstable_by(mid, f64::total_cmp).1
    } else {
        let (left, &mut hi, _) = tmp.select_nth_unstable_by(mid, f64::total_cmp);
        let lo = left
            .iter()
            .copied()
            .max_by(f64::total_cmp)
            .unwrap_or(hi);
        0.5 * (lo + hi)
    }
}

fn median_of(values: &[f64]) -> f64 {
    if values.is_empty() {
        return 0.0;
    }
    let mut tmp = values.to_vec();
    median_of_mut(&mut tmp)
}

/// Build standardized feature matrix using Z-score or robust Median/IQR scaling.
pub fn standardize_features(
    samples: &[GasFeatureSample],
    features: &[MlFeatureId],
    scaling: ScalingMode,
) -> StandardizedMatrix {
    let n = samples.len();
    let d = features.len();
    let mut centers = vec![0.0; d];
    let mut scales = vec![1.0; d];

    for (j, &feat) in features.iter().enumerate() {
        let mut col: Vec<f64> = samples
            .iter()
            .map(|s| {
                let v = s.feature_value(feat);
                if v.is_finite() { v } else { 0.0 }
            })
            .collect();
        if col.is_empty() {
            continue;
        }
        match scaling {
            ScalingMode::ZScore => {
                let mean = col.iter().sum::<f64>() / (n as f64);
                let var = col.iter().map(|&v| (v - mean) * (v - mean)).sum::<f64>() / (n as f64);
                let std = var.sqrt();
                centers[j] = mean;
                scales[j] = if std > 1e-9 { std } else { 1.0 };
            }
            ScalingMode::RobustIqr => {
                col.sort_by(|a, b| a.total_cmp(b));
                let med = sorted_quantile(&col, 0.5);
                let q25 = sorted_quantile(&col, 0.25);
                let q75 = sorted_quantile(&col, 0.75);
                let iqr_scale = (q75 - q25) / 1.3489795;
                let scale = if iqr_scale > 1e-9 {
                    iqr_scale
                } else {
                    let mean = col.iter().sum::<f64>() / (n as f64);
                    let std = (col.iter().map(|&v| (v - mean).powi(2)).sum::<f64>() / (n as f64))
                        .sqrt();
                    if std > 1e-9 { std } else { 1.0 }
                };
                centers[j] = med;
                scales[j] = scale;
            }
        }
    }

    let mut data = vec![0.0; n * d];
    for i in 0..n {
        for (j, &feat) in features.iter().enumerate() {
            let v = samples[i].feature_value(feat);
            let safe_v = if v.is_finite() { v } else { centers[j] };
            let z = ((safe_v - centers[j]) / scales[j]).clamp(-18.0, 18.0);
            data[i * d + j] = z;
        }
    }

    StandardizedMatrix {
        n_samples: n,
        n_features: d,
        features: features.to_vec(),
        data,
        centers,
        scales,
    }
}

#[inline]
fn sq_dist(a: &[f64], b: &[f64]) -> f64 {
    let mut acc = 0.0;
    for k in 0..a.len() {
        let diff = a[k] - b[k];
        acc += diff * diff;
    }
    acc
}

/// Exact symmetric Jacobi eigendecomposition for an $m \times m$ symmetric matrix `a` (row-major).
/// Returns `(eigenvalues, eigenvectors_col_major)` sorted in **descending** eigenvalue order,
/// where `eigenvectors[col * m + row]` is component `row` of the `col`-th eigenvector.
pub fn jacobi_symmetric_eigen(a_in: &[f64], m: usize) -> (Vec<f64>, Vec<f64>) {
    if m == 0 {
        return (Vec::new(), Vec::new());
    }
    let mut a = a_in.to_vec();
    let mut v = vec![0.0; m * m];
    for i in 0..m {
        v[i * m + i] = 1.0;
    }

    let max_sweeps = (50 * m * m).max(200);
    for _ in 0..max_sweeps {
        // Find largest off-diagonal element
        let mut p = 0;
        let mut q = 1.min(m - 1);
        let mut max_off = 0.0;
        for i in 0..m {
            for j in (i + 1)..m {
                let val = a[i * m + j].abs();
                if val > max_off {
                    max_off = val;
                    p = i;
                    q = j;
                }
            }
        }
        if max_off < 1e-13 || p == q {
            break;
        }

        let app = a[p * m + p];
        let aqq = a[q * m + q];
        let apq = a[p * m + q];
        let tau = (aqq - app) / (2.0 * apq);
        let t = if tau >= 0.0 {
            1.0 / (tau + (1.0 + tau * tau).sqrt())
        } else {
            -1.0 / (-tau + (1.0 + tau * tau).sqrt())
        };
        let c = 1.0 / (1.0 + t * t).sqrt();
        let s = t * c;

        // Update diagonal entries
        a[p * m + p] = app - t * apq;
        a[q * m + q] = aqq + t * apq;
        a[p * m + q] = 0.0;
        a[q * m + p] = 0.0;

        // Update remaining rows/cols
        for r in 0..m {
            if r != p && r != q {
                let arp = a[r * m + p];
                let arq = a[r * m + q];
                let nrp = c * arp - s * arq;
                let nrq = s * arp + c * arq;
                a[r * m + p] = nrp;
                a[p * m + r] = nrp;
                a[r * m + q] = nrq;
                a[q * m + r] = nrq;
            }
        }

        // Accumulate eigenvectors (stored as columns: col * m + row)
        for r in 0..m {
            let vrp = v[p * m + r];
            let vrq = v[q * m + r];
            v[p * m + r] = c * vrp - s * vrq;
            v[q * m + r] = s * vrp + c * vrq;
        }
    }

    let mut order: Vec<usize> = (0..m).collect();
    order.sort_by(|&i, &j| a[j * m + j].total_cmp(&a[i * m + i]));

    let mut evals = Vec::with_capacity(m);
    let mut evecs = vec![0.0; m * m];
    for (new_col, &old_col) in order.iter().enumerate() {
        evals.push(a[old_col * m + old_col]);
        // Deterministic sign: make largest-magnitude loading positive
        let mut max_idx = 0;
        let mut max_abs = 0.0;
        for r in 0..m {
            let val = v[old_col * m + r].abs();
            if val > max_abs {
                max_abs = val;
                max_idx = r;
            }
        }
        let sign = if v[old_col * m + max_idx] < 0.0 {
            -1.0
        } else {
            1.0
        };
        for r in 0..m {
            evecs[new_col * m + r] = sign * v[old_col * m + r];
        }
    }

    (evals, evecs)
}

/// Feature loading vector for PCA biplot.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PcaFeatureLoading {
    pub key: String,
    pub label: String,
    pub latex: String,
    pub unit: String,
    pub pc1: f64,
    pub pc2: f64,
    pub pc3: f64,
}

/// Exact PCA result from Jacobi eigendecomposition of the standardized covariance matrix.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PcaResult {
    pub eigenvalues: Vec<f64>,
    pub explained_variance_ratio: Vec<f64>,
    pub cumulative_variance_ratio: Vec<f64>,
    pub loadings: Vec<PcaFeatureLoading>,
    pub scores_pc1: Vec<f64>,
    pub scores_pc2: Vec<f64>,
    pub scores_pc3: Vec<f64>,
}

/// Compute exact PCA via symmetric Jacobi eigendecomposition of the feature covariance matrix.
pub fn compute_pca(mat: &StandardizedMatrix) -> PcaResult {
    let n = mat.n_samples;
    let d = mat.n_features;
    if n == 0 || d == 0 {
        return PcaResult {
            eigenvalues: Vec::new(),
            explained_variance_ratio: Vec::new(),
            cumulative_variance_ratio: Vec::new(),
            loadings: Vec::new(),
            scores_pc1: Vec::new(),
            scores_pc2: Vec::new(),
            scores_pc3: Vec::new(),
        };
    }

    // Center standardized columns explicitly (important for RobustIqr where mean != 0)
    let mut means = vec![0.0; d];
    for i in 0..n {
        let row = mat.row(i);
        for j in 0..d {
            means[j] += row[j];
        }
    }
    for m in &mut means {
        *m /= n as f64;
    }

    let denom = ((n.saturating_sub(1)).max(1)) as f64;
    let mut cov = vec![0.0; d * d];
    for i in 0..n {
        let row = mat.row(i);
        for j in 0..d {
            let xj = row[j] - means[j];
            for k in j..d {
                cov[j * d + k] += xj * (row[k] - means[k]);
            }
        }
    }
    for j in 0..d {
        for k in j..d {
            let val = cov[j * d + k] / denom;
            cov[j * d + k] = val;
            cov[k * d + j] = val;
        }
    }

    let (raw_evals, evecs) = jacobi_symmetric_eigen(&cov, d);
    let eigenvalues: Vec<f64> = raw_evals.into_iter().map(|e| e.max(0.0)).collect();
    let total_var: f64 = eigenvalues.iter().sum::<f64>().max(1e-15);

    let mut explained_variance_ratio = Vec::with_capacity(d);
    let mut cumulative_variance_ratio = Vec::with_capacity(d);
    let mut cum = 0.0;
    for &ev in &eigenvalues {
        let r = ev / total_var;
        cum += r;
        explained_variance_ratio.push(r);
        cumulative_variance_ratio.push(cum.min(1.0));
    }

    let loadings: Vec<PcaFeatureLoading> = mat
        .features
        .iter()
        .enumerate()
        .map(|(r, &feat)| {
            let l1 = if d >= 1 { evecs[r] * eigenvalues[0].sqrt() } else { 0.0 };
            let l2 = if d >= 2 { evecs[d + r] * eigenvalues[1].sqrt() } else { 0.0 };
            let l3 = if d >= 3 { evecs[2 * d + r] * eigenvalues[2].sqrt() } else { 0.0 };
            PcaFeatureLoading {
                key: feat.key().to_string(),
                label: feat.label().to_string(),
                latex: feat.latex().to_string(),
                unit: feat.unit().to_string(),
                pc1: l1,
                pc2: l2,
                pc3: l3,
            }
        })
        .collect();

    let mut scores_pc1 = vec![0.0; n];
    let mut scores_pc2 = vec![0.0; n];
    let mut scores_pc3 = vec![0.0; n];
    for i in 0..n {
        let row = mat.row(i);
        let mut s1 = 0.0;
        let mut s2 = 0.0;
        let mut s3 = 0.0;
        for r in 0..d {
            let xr = row[r] - means[r];
            if d >= 1 {
                s1 += xr * evecs[r];
            }
            if d >= 2 {
                s2 += xr * evecs[d + r];
            }
            if d >= 3 {
                s3 += xr * evecs[2 * d + r];
            }
        }
        scores_pc1[i] = s1;
        scores_pc2[i] = s2;
        scores_pc3[i] = s3;
    }

    PcaResult {
        eigenvalues,
        explained_variance_ratio,
        cumulative_variance_ratio,
        loadings,
        scores_pc1,
        scores_pc2,
        scores_pc3,
    }
}

/// Landmark Spectral / Diffusion Manifold Embedding (2D nonlinear layout preserving local
/// phase-space neighborhoods via self-tuning Gaussian kernel + Nyström out-of-sample extension).
pub fn compute_landmark_diffusion_embedding(
    mat: &StandardizedMatrix,
    seed: u64,
) -> (Vec<f64>, Vec<f64>) {
    let n = mat.n_samples;
    if n == 0 {
        return (Vec::new(), Vec::new());
    }
    if n <= 3 {
        return ((0..n).map(|i| i as f64).collect(), vec![0.0; n]);
    }

    let l = n.min(96);
    let mut rng = SplitMix64::new(seed ^ 0xD1FF_0510);

    // Select L well-spread landmarks via farthest-point (k-Means++ style) seeding
    let mut landmarks = Vec::with_capacity(l);
    landmarks.push(rng.next_usize(n));
    let mut min_d2 = vec![f64::INFINITY; n];
    for _ in 1..l {
        let last = *landmarks.last().unwrap();
        let last_row = mat.row(last);
        let mut best_idx = 0;
        let mut best_d2 = -1.0;
        for (i, md) in min_d2.iter_mut().enumerate() {
            let d2 = sq_dist(mat.row(i), last_row);
            if d2 < *md {
                *md = d2;
            }
            if *md > best_d2 {
                best_d2 = *md;
                best_idx = i;
            }
        }
        landmarks.push(best_idx);
    }

    // Pairwise landmark squared distances + self-tuning local scale sigma_i (7th neighbor)
    let mut d2_ll = vec![0.0; l * l];
    let mut sigma_l = vec![1.0; l];
    let k_scale = 7.min(l - 1).max(1);
    for i in 0..l {
        let ri = mat.row(landmarks[i]);
        let mut dists = Vec::with_capacity(l);
        for j in 0..l {
            let d2 = sq_dist(ri, mat.row(landmarks[j]));
            d2_ll[i * l + j] = d2;
            dists.push(d2.sqrt());
        }
        dists.sort_by(|a, b| a.total_cmp(b));
        sigma_l[i] = dists[k_scale].max(0.25);
    }

    // Symmetric Gaussian affinity W_ll and normalized diffusion operator M = D^-1/2 W D^-1/2
    let mut w_ll = vec![0.0; l * l];
    let mut deg = vec![0.0; l];
    for i in 0..l {
        for j in 0..l {
            let denom = 2.0 * sigma_l[i] * sigma_l[j];
            let w = (-d2_ll[i * l + j] / denom).exp();
            w_ll[i * l + j] = w;
            deg[i] += w;
        }
    }
    let inv_sqrt_deg: Vec<f64> = deg.iter().map(|&d| 1.0 / d.max(1e-12).sqrt()).collect();
    let mut m_sym = vec![0.0; l * l];
    for i in 0..l {
        for j in 0..l {
            m_sym[i * l + j] = w_ll[i * l + j] * inv_sqrt_deg[i] * inv_sqrt_deg[j];
        }
    }

    // Exact stationary eigenvector of M = D^-1/2 W D^-1/2 is v0 = D^1/2 * 1 / ||D^1/2 * 1|| (lambda_0 = 1).
    // Extract top-2 non-trivial diffusion eigenvectors (v1, v2) via deflated power iteration (~0.3 ms even in debug).
    let mut v0: Vec<f64> = deg.iter().map(|&d| d.max(1e-12).sqrt()).collect();
    let v0_norm = v0.iter().map(|&x| x * x).sum::<f64>().sqrt().max(1e-12);
    for x in &mut v0 {
        *x /= v0_norm;
    }

    let power_eig = |basis: &[Vec<f64>], seed_salt: u64| -> (f64, Vec<f64>) {
        let mut prng = SplitMix64::new(seed ^ seed_salt);
        let mut vec: Vec<f64> = (0..l).map(|_| prng.next_gaussian()).collect();
        let orthogonalize = |v: &mut [f64]| {
            for b in basis {
                let dot: f64 = v.iter().zip(b.iter()).map(|(&a, &bb)| a * bb).sum();
                for (vi, &bi) in v.iter_mut().zip(b.iter()) {
                    *vi -= dot * bi;
                }
            }
            let norm = v.iter().map(|&x| x * x).sum::<f64>().sqrt().max(1e-12);
            for vi in v.iter_mut() {
                *vi /= norm;
            }
        };
        orthogonalize(&mut vec);

        let mut next = vec![0.0; l];
        for _ in 0..80 {
            for (i, nv) in next.iter_mut().enumerate() {
                let row = &m_sym[i * l..(i + 1) * l];
                *nv = row.iter().zip(vec.iter()).map(|(&a, &x)| a * x).sum();
            }
            // Shift by +0.5*I to keep spectrum strictly positive & accelerate convergence
            for (nv, &vi) in next.iter_mut().zip(vec.iter()) {
                *nv += 0.5 * vi;
            }
            orthogonalize(&mut next);
            let diff: f64 = next
                .iter()
                .zip(vec.iter())
                .map(|(&a, &b)| (a - b) * (a - b))
                .sum::<f64>()
                .sqrt();
            vec.copy_from_slice(&next);
            if diff < 1e-8 {
                break;
            }
        }
        // Rayleigh quotient on unshifted M
        let mut mv = vec![0.0; l];
        for (i, mvi) in mv.iter_mut().enumerate() {
            let row = &m_sym[i * l..(i + 1) * l];
            *mvi = row.iter().zip(vec.iter()).map(|(&a, &x)| a * x).sum();
        }
        let eval: f64 = vec.iter().zip(mv.iter()).map(|(&x, &y)| x * y).sum();
        // Deterministic sign convention
        if let Some((max_i, _)) = vec
            .iter()
            .enumerate()
            .max_by(|(_, a), (_, b)| a.abs().total_cmp(&b.abs()))
        {
            if vec[max_i] < 0.0 {
                for vi in &mut vec {
                    *vi = -*vi;
                }
            }
        }
        (eval, vec)
    };

    let (ev1, v1) = power_eig(&[v0.clone()], 0xD1FF_0001);
    let (ev2, v2) = power_eig(&[v0, v1.clone()], 0xD1FF_0002);
    let lam1 = ev1.abs().max(1e-4);
    let lam2 = ev2.abs().max(1e-4);

    // Precompute normalized landmark eigenvectors psi_m = D^-1/2 v_m
    let psi1: Vec<f64> = v1.iter().zip(inv_sqrt_deg.iter()).map(|(&v, &s)| v * s).collect();
    let psi2: Vec<f64> = v2.iter().zip(inv_sqrt_deg.iter()).map(|(&v, &s)| v * s).collect();

    // Nystrom out-of-sample extension in parallel across all n points
    let coords: Vec<(f64, f64)> = (0..n)
        .into_par_iter()
        .map(|i| {
            let ri = mat.row(i);
            let mut weights = Vec::with_capacity(l);
            let mut w_sum = 0.0;
            // Local bandwidth for sample i estimated from nearest landmarks
            let mut d2_vec = Vec::with_capacity(l);
            for &lm in &landmarks {
                d2_vec.push(sq_dist(ri, mat.row(lm)));
            }
            let mut sorted_d = d2_vec.clone();
            sorted_d.sort_by(|a, b| a.total_cmp(b));
            let sig_i = sorted_d[k_scale.min(l - 1)].sqrt().max(0.25);

            for j in 0..l {
                let w = (-d2_vec[j] / (2.0 * sig_i * sigma_l[j])).exp();
                weights.push(w);
                w_sum += w;
            }
            let inv_w = 1.0 / w_sum.max(1e-12);
            let mut c1 = 0.0;
            let mut c2 = 0.0;
            for j in 0..l {
                let p_ij = weights[j] * inv_w;
                c1 += p_ij * psi1[j];
                c2 += p_ij * psi2[j];
            }
            (c1 / lam1, c2 / lam2)
        })
        .collect();

    let mut x: Vec<f64> = coords.iter().map(|c| c.0).collect();
    let mut y: Vec<f64> = coords.iter().map(|c| c.1).collect();

    // Normalize both axes to zero-mean unit-variance for clean visual framing
    for axis in [&mut x, &mut y] {
        let mean = axis.iter().sum::<f64>() / (n as f64);
        let std = (axis.iter().map(|&v| (v - mean).powi(2)).sum::<f64>() / (n as f64))
            .sqrt()
            .max(1e-9);
        for v in axis.iter_mut() {
            *v = ((*v - mean) / std).clamp(-8.0, 8.0);
        }
    }

    (x, y)
}

/// Internal result of a single k-Means++ run.
#[derive(Debug, Clone)]
pub struct KMeansFit {
    pub k: usize,
    pub labels: Vec<i32>,
    pub centroids: Vec<Vec<f64>>,
    pub inertia: f64,
    pub silhouette: f64,
    pub calinski_harabasz: f64,
}

fn kmeans_single_run(mat: &StandardizedMatrix, k: usize, seed: u64) -> (Vec<i32>, Vec<Vec<f64>>, f64) {
    let n = mat.n_samples;
    let d = mat.n_features;
    let k_eff = k.clamp(1, n.max(1));
    let mut rng = SplitMix64::new(seed);

    // k-Means++ initialization
    let mut centroids: Vec<Vec<f64>> = Vec::with_capacity(k_eff);
    centroids.push(mat.row(rng.next_usize(n)).to_vec());
    let mut min_d2 = vec![f64::INFINITY; n];

    for _ in 1..k_eff {
        let last = centroids.last().unwrap();
        let mut total_d2 = 0.0;
        for (i, md) in min_d2.iter_mut().enumerate() {
            let d2 = sq_dist(mat.row(i), last);
            if d2 < *md {
                *md = d2;
            }
            total_d2 += *md;
        }
        let chosen = if total_d2 <= 1e-15 {
            rng.next_usize(n)
        } else {
            let mut r = rng.next_f64() * total_d2;
            let mut idx = n - 1;
            for (i, &w) in min_d2.iter().enumerate() {
                r -= w;
                if r <= 0.0 {
                    idx = i;
                    break;
                }
            }
            idx
        };
        centroids.push(mat.row(chosen).to_vec());
    }

    let mut labels = vec![0i32; n];
    let mut inertia = f64::INFINITY;

    for _iter in 0..100 {
        let mut changed = false;
        let mut next_inertia = 0.0;
        for (i, lbl) in labels.iter_mut().enumerate() {
            let row = mat.row(i);
            let mut best_c = 0usize;
            let mut best_d2 = f64::INFINITY;
            for (c, cent) in centroids.iter().enumerate() {
                let d2 = sq_dist(row, cent);
                if d2 < best_d2 {
                    best_d2 = d2;
                    best_c = c;
                }
            }
            if *lbl != best_c as i32 {
                *lbl = best_c as i32;
                changed = true;
            }
            next_inertia += best_d2;
        }
        inertia = next_inertia;
        if !changed && _iter > 0 {
            break;
        }

        // Update centroids
        let mut sums = vec![vec![0.0; d]; k_eff];
        let mut counts = vec![0usize; k_eff];
        for (i, &lbl) in labels.iter().enumerate() {
            let c = lbl as usize;
            counts[c] += 1;
            let row = mat.row(i);
            for j in 0..d {
                sums[c][j] += row[j];
            }
        }
        for c in 0..k_eff {
            if counts[c] > 0 {
                let inv = 1.0 / (counts[c] as f64);
                for j in 0..d {
                    centroids[c][j] = sums[c][j] * inv;
                }
            } else {
                // Re-seed empty cluster to farthest point from its assigned centroid
                let mut far_idx = rng.next_usize(n);
                let mut max_d2 = -1.0;
                for (i, &lbl) in labels.iter().enumerate() {
                    let cur = lbl as usize;
                    let d2 = sq_dist(mat.row(i), &centroids[cur]);
                    if d2 > max_d2 {
                        max_d2 = d2;
                        far_idx = i;
                    }
                }
                centroids[c] = mat.row(far_idx).to_vec();
            }
        }
    }

    (labels, centroids, inertia)
}

/// Compute exact Silhouette score ($s \in [-1, 1]$) ignoring noise labels (`< 0`).
pub fn compute_silhouette_score(mat: &StandardizedMatrix, labels: &[i32]) -> f64 {
    let n = mat.n_samples;
    if n < 3 {
        return 0.0;
    }
    let mut cluster_members: BTreeMap<i32, Vec<usize>> = BTreeMap::new();
    for (i, &lbl) in labels.iter().enumerate() {
        if lbl >= 0 {
            cluster_members.entry(lbl).or_default().push(i);
        }
    }
    if cluster_members.len() < 2 {
        return 0.0;
    }
    let clusters: Vec<(i32, Vec<usize>)> = cluster_members.into_iter().collect();

    // Evaluate exact silhouette (subsampled deterministically if n > 1200 for <30ms interactivity)
    let eval_indices: Vec<usize> = if n <= 1200 {
        (0..n).filter(|&i| labels[i] >= 0).collect()
    } else {
        let step = n / 900;
        (0..n).step_by(step.max(1)).filter(|&i| labels[i] >= 0).collect()
    };
    if eval_indices.is_empty() {
        return 0.0;
    }

    let scores: Vec<f64> = eval_indices
        .par_iter()
        .map(|&i| {
            let my_lbl = labels[i];
            let ri = mat.row(i);
            let mut a = 0.0;
            let mut b = f64::INFINITY;
            for (lbl, members) in &clusters {
                if *lbl == my_lbl {
                    if members.len() <= 1 {
                        return 0.0;
                    }
                    let mut sum = 0.0;
                    for &j in members {
                        if j != i {
                            sum += sq_dist(ri, mat.row(j)).sqrt();
                        }
                    }
                    a = sum / ((members.len() - 1) as f64);
                } else {
                    let mut sum = 0.0;
                    for &j in members {
                        sum += sq_dist(ri, mat.row(j)).sqrt();
                    }
                    let mean_d = sum / (members.len() as f64);
                    if mean_d < b {
                        b = mean_d;
                    }
                }
            }
            let denom = a.max(b);
            if denom > 1e-12 {
                (b - a) / denom
            } else {
                0.0
            }
        })
        .collect();
    let sum_s: f64 = scores.into_iter().sum();

    (sum_s / (eval_indices.len() as f64)).clamp(-1.0, 1.0)
}

/// Compute Calinski-Harabasz variance ratio index (higher = better separated clusters).
pub fn compute_calinski_harabasz(mat: &StandardizedMatrix, labels: &[i32]) -> f64 {
    let n_all = mat.n_samples;
    let d = mat.n_features;
    let mut groups: BTreeMap<i32, Vec<usize>> = BTreeMap::new();
    for (i, &lbl) in labels.iter().enumerate() {
        if lbl >= 0 {
            groups.entry(lbl).or_default().push(i);
        }
    }
    let k = groups.len();
    let n: usize = groups.values().map(Vec::len).sum();
    if k < 2 || n <= k || n_all == 0 {
        return 0.0;
    }

    let mut global_mean = vec![0.0; d];
    for members in groups.values() {
        for &i in members {
            let row = mat.row(i);
            for j in 0..d {
                global_mean[j] += row[j];
            }
        }
    }
    for v in &mut global_mean {
        *v /= n as f64;
    }

    let mut bgss = 0.0;
    let mut wgss = 0.0;
    for members in groups.values() {
        let nc = members.len();
        let mut cmean = vec![0.0; d];
        for &i in members {
            let row = mat.row(i);
            for j in 0..d {
                cmean[j] += row[j];
            }
        }
        for v in &mut cmean {
            *v /= nc as f64;
        }
        bgss += (nc as f64) * sq_dist(&cmean, &global_mean);
        for &i in members {
            wgss += sq_dist(mat.row(i), &cmean);
        }
    }

    if wgss <= 1e-15 {
        return 0.0;
    }
    (bgss / ((k - 1) as f64)) / (wgss / ((n - k) as f64))
}

/// Fit k-Means++ with `n_init` parallel deterministic restarts, returning the best fit.
pub fn fit_kmeans(mat: &StandardizedMatrix, k: usize, n_init: usize, seed: u64) -> KMeansFit {
    let runs: Vec<(Vec<i32>, Vec<Vec<f64>>, f64)> = (0..n_init.max(1))
        .into_par_iter()
        .map(|r| {
            let run_seed = seed
                .wrapping_add((k as u64).wrapping_mul(0x9E37_79B9))
                .wrapping_add((r as u64).wrapping_mul(0xBF58_476D));
            kmeans_single_run(mat, k, run_seed)
        })
        .collect();

    let (labels, centroids, inertia) = runs
        .into_iter()
        .min_by(|a, b| a.2.total_cmp(&b.2))
        .unwrap();
    let silhouette = compute_silhouette_score(mat, &labels);
    let calinski_harabasz = compute_calinski_harabasz(mat, &labels);

    KMeansFit {
        k,
        labels,
        centroids,
        inertia,
        silhouette,
        calinski_harabasz,
    }
}

/// Internal result of a Gaussian Mixture Model EM fit.
#[derive(Debug, Clone)]
pub struct GmmFit {
    pub k: usize,
    pub covariance: GmmCovariance,
    pub weights: Vec<f64>,
    pub means: Vec<Vec<f64>>,
    /// Diagonal variances `[k][d]` (also populated as diagonal of full covariance).
    pub diag_vars: Vec<Vec<f64>>,
    /// Optional full covariance matrices `[k][d*d]`.
    pub full_covs: Option<Vec<Vec<f64>>>,
    pub responsibilities: Vec<Vec<f64>>,
    pub labels: Vec<i32>,
    pub log_likelihood: f64,
    pub bic: f64,
    pub aic: f64,
    pub silhouette: f64,
}

/// Cholesky decomposition of symmetric positive-definite `a` ($d \times d$, row-major).
/// Returns lower triangular $L$ such that $A = L L^T$, or `None` if not SPD.
fn cholesky_spd(a: &[f64], d: usize) -> Option<Vec<f64>> {
    let mut l = vec![0.0; d * d];
    for i in 0..d {
        for j in 0..=i {
            let mut sum = a[i * d + j];
            for k in 0..j {
                sum -= l[i * d + k] * l[j * d + k];
            }
            if i == j {
                if sum <= 1e-12 || !sum.is_finite() {
                    return None;
                }
                l[i * d + j] = sum.sqrt();
            } else {
                l[i * d + j] = sum / l[j * d + j];
            }
        }
    }
    Some(l)
}

fn solve_lower_triangular_into(l: &[f64], b: &[f64], d: usize, y: &mut [f64]) {
    for i in 0..d {
        let mut sum = b[i];
        let row_off = i * d;
        for j in 0..i {
            sum -= l[row_off + j] * y[j];
        }
        y[i] = sum / l[row_off + i];
    }
}

fn log_sum_exp(vals: &[f64]) -> f64 {
    let max_v = vals
        .iter()
        .copied()
        .fold(f64::NEG_INFINITY, f64::max);
    if !max_v.is_finite() {
        return -1e30;
    }
    let sum: f64 = vals.iter().map(|&v| (v - max_v).exp()).sum();
    max_v + sum.max(1e-300).ln()
}

/// Fit a Gaussian Mixture Model via EM (diagonal or full covariance) initialized from k-Means++.
pub fn fit_gmm(
    mat: &StandardizedMatrix,
    k: usize,
    covariance: GmmCovariance,
    seed: u64,
) -> GmmFit {
    let n = mat.n_samples;
    let d = mat.n_features;
    let k_eff = k.clamp(1, n.max(1));

    // Warm-start with k-Means++
    let km = fit_kmeans(mat, k_eff, 3, seed ^ 0x6AA1_1111);
    let mut means = km.centroids;
    let mut weights = vec![1.0 / (k_eff as f64); k_eff];
    let mut diag_vars = vec![vec![1.0; d]; k_eff];
    let mut full_covs: Vec<Vec<f64>> = (0..k_eff)
        .map(|_| {
            let mut eye = vec![0.0; d * d];
            for j in 0..d {
                eye[j * d + j] = 1.0;
            }
            eye
        })
        .collect();

    // Empirical initial weights and variances
    let mut counts = vec![0usize; k_eff];
    for &lbl in &km.labels {
        counts[lbl as usize] += 1;
    }
    for c in 0..k_eff {
        weights[c] = (counts[c].max(1) as f64) / (n.max(1) as f64);
        let mut var = vec![0.0; d];
        for (i, &lbl) in km.labels.iter().enumerate() {
            if lbl as usize == c {
                let row = mat.row(i);
                for j in 0..d {
                    let diff = row[j] - means[c][j];
                    var[j] += diff * diff;
                }
            }
        }
        let denom = counts[c].max(1) as f64;
        for j in 0..d {
            let v = (var[j] / denom).max(0.05);
            diag_vars[c][j] = v;
            full_covs[c][j * d + j] = v;
        }
    }

    let reg = 1e-3_f64;
    let mut resp_flat = vec![1.0 / (k_eff as f64); n * k_eff];
    let mut prev_ll = f64::NEG_INFINITY;
    let mut total_ll = 0.0;
    let d_log_2pi = (d as f64) * (2.0 * PI).ln();
    // Fixed chunk sizes independent of Rayon thread count for bit-for-bit deterministic EM
    const GMM_E_CHUNK_ROWS: usize = 256;
    const GMM_M_CHUNK_ROWS: usize = 256;
    let e_chunk_rows = GMM_E_CHUNK_ROWS;
    let m_chunk_len = GMM_M_CHUNK_ROWS;
    let m_num_chunks = n.div_ceil(m_chunk_len).max(1);

    let mut log_weights = vec![0.0; k_eff];
    let mut diag_inv_vars = vec![vec![1.0; d]; k_eff];
    let mut diag_log_dets = vec![0.0; k_eff];

    for _iter in 0..90 {
        // Hoist per-cluster constants outside the sample loop
        for c in 0..k_eff {
            log_weights[c] = weights[c].max(1e-12).ln();
            let mut ld = 0.0;
            for j in 0..d {
                let v = diag_vars[c][j].max(reg);
                diag_inv_vars[c][j] = 1.0 / v;
                ld += v.ln();
            }
            diag_log_dets[c] = ld;
        }

        // Prepare Cholesky factors for full covariance
        let chol_factors: Vec<Option<(Vec<f64>, f64)>> = if covariance == GmmCovariance::Full {
            (0..k_eff)
                .map(|c| {
                    let mut cov = full_covs[c].clone();
                    for j in 0..d {
                        cov[j * d + j] += reg;
                    }
                    cholesky_spd(&cov, d).map(|l| {
                        let log_det = 2.0 * (0..d).map(|j| l[j * d + j].ln()).sum::<f64>();
                        (l, log_det)
                    })
                })
                .collect()
        } else {
            Vec::new()
        };

        // Parallel E-step over fixed-size contiguous chunks with deterministic sequential sum
        total_ll = if n == 0 {
            0.0
        } else {
            let chunk_lls: Vec<f64> = resp_flat
                .par_chunks_mut(e_chunk_rows * k_eff)
                .enumerate()
                .map(|(chunk_idx, resp_chunk)| {
                    let row_start = chunk_idx * e_chunk_rows;
                    let mut log_probs = vec![0.0; k_eff];
                    let mut diff = vec![0.0; d];
                    let mut y_buf = vec![0.0; d];
                    let mut chunk_ll = 0.0;

                    for (local_i, resp_row) in resp_chunk.chunks_exact_mut(k_eff).enumerate() {
                        let row = mat.row(row_start + local_i);
                        for c in 0..k_eff {
                            let lw = log_weights[c];
                            let mean_c = &means[c];
                            let log_gauss = if covariance == GmmCovariance::Full {
                                if let Some((ref l, log_det)) = chol_factors[c] {
                                    for j in 0..d {
                                        diff[j] = row[j] - mean_c[j];
                                    }
                                    solve_lower_triangular_into(l, &diff, d, &mut y_buf);
                                    let quad: f64 = y_buf.iter().map(|&v| v * v).sum();
                                    -0.5 * (d_log_2pi + log_det + quad)
                                } else {
                                    let inv_v = &diag_inv_vars[c];
                                    let mut quad = 0.0;
                                    for j in 0..d {
                                        let df = row[j] - mean_c[j];
                                        quad += (df * df) * inv_v[j];
                                    }
                                    -0.5 * (d_log_2pi + diag_log_dets[c] + quad)
                                }
                            } else {
                                let inv_v = &diag_inv_vars[c];
                                let mut quad = 0.0;
                                for j in 0..d {
                                    let df = row[j] - mean_c[j];
                                    quad += (df * df) * inv_v[j];
                                }
                                -0.5 * (d_log_2pi + diag_log_dets[c] + quad)
                            };
                            log_probs[c] = lw + log_gauss;
                        }
                        let lse = log_sum_exp(&log_probs);
                        chunk_ll += lse;
                        for (r_slot, &lp) in resp_row.iter_mut().zip(log_probs.iter()) {
                            *r_slot = (lp - lse).exp().clamp(0.0, 1.0);
                        }
                    }
                    chunk_ll
                })
                .collect();
            chunk_lls.into_iter().sum()
        };

        if (total_ll - prev_ll).abs() < 1e-4 * (1.0 + total_ll.abs()) && _iter > 3 {
            break;
        }
        prev_ll = total_ll;

        // Parallel M-step Pass 1: accumulate cluster weights nk and weighted sums for means
        // using fixed-order sequential merge across deterministic chunks
        let (nk_tot, mean_num) = if n == 0 {
            (vec![0.0; k_eff], vec![0.0; k_eff * d])
        } else {
            let partials: Vec<(Vec<f64>, Vec<f64>)> = (0..m_num_chunks)
                .into_par_iter()
                .map(|chunk_idx| {
                    let start = chunk_idx * m_chunk_len;
                    let end = ((chunk_idx + 1) * m_chunk_len).min(n);
                    let mut nk_loc = vec![0.0; k_eff];
                    let mut mean_loc = vec![0.0; k_eff * d];
                    for i in start..end {
                        let r_row = &resp_flat[i * k_eff..(i + 1) * k_eff];
                        let row = mat.row(i);
                        for c in 0..k_eff {
                            let w = r_row[c];
                            nk_loc[c] += w;
                            let m_off = c * d;
                            for j in 0..d {
                                mean_loc[m_off + j] += w * row[j];
                            }
                        }
                    }
                    (nk_loc, mean_loc)
                })
                .collect();
            let mut nk_tot = vec![0.0; k_eff];
            let mut mean_num = vec![0.0; k_eff * d];
            for (nkb, mb) in partials {
                for c in 0..k_eff {
                    nk_tot[c] += nkb[c];
                }
                for (dst, src) in mean_num.iter_mut().zip(mb.iter()) {
                    *dst += *src;
                }
            }
            (nk_tot, mean_num)
        };

        let mut nk_clamped = vec![1e-9; k_eff];
        for c in 0..k_eff {
            let nk = nk_tot[c].max(1e-9);
            nk_clamped[c] = nk;
            weights[c] = (nk / (n as f64)).clamp(1e-6, 1.0);
            let m_off = c * d;
            for j in 0..d {
                means[c][j] = mean_num[m_off + j] / nk;
            }
        }

        // Parallel M-step Pass 2: accumulate diagonal variances and (if Full) upper-triangular
        // covariances using fixed-order sequential merge across deterministic chunks
        let is_full = covariance == GmmCovariance::Full;
        let (diag_num, cov_num) = if n == 0 {
            (
                vec![0.0; k_eff * d],
                if is_full { vec![0.0; k_eff * d * d] } else { Vec::new() },
            )
        } else {
            let partials: Vec<(Vec<f64>, Vec<f64>)> = (0..m_num_chunks)
                .into_par_iter()
                .map(|chunk_idx| {
                    let start = chunk_idx * m_chunk_len;
                    let end = ((chunk_idx + 1) * m_chunk_len).min(n);
                    let mut d_loc = vec![0.0; k_eff * d];
                    let mut c_loc = if is_full {
                        vec![0.0; k_eff * d * d]
                    } else {
                        Vec::new()
                    };
                    let mut diff = vec![0.0; d];
                    for i in start..end {
                        let r_row = &resp_flat[i * k_eff..(i + 1) * k_eff];
                        let row = mat.row(i);
                        for c in 0..k_eff {
                            let w = r_row[c];
                            let mean_c = &means[c];
                            let d_off = c * d;
                            for j in 0..d {
                                let df = row[j] - mean_c[j];
                                diff[j] = df;
                                d_loc[d_off + j] += w * df * df;
                            }
                            if is_full {
                                let cov_off = c * d * d;
                                for a in 0..d {
                                    let w_da = w * diff[a];
                                    let row_off = cov_off + a * d;
                                    for b in a..d {
                                        c_loc[row_off + b] += w_da * diff[b];
                                    }
                                }
                            }
                        }
                    }
                    (d_loc, c_loc)
                })
                .collect();
            let mut diag_num = vec![0.0; k_eff * d];
            let mut cov_num = if is_full {
                vec![0.0; k_eff * d * d]
            } else {
                Vec::new()
            };
            for (db, cb) in partials {
                for (dst, src) in diag_num.iter_mut().zip(db.iter()) {
                    *dst += *src;
                }
                for (dst, src) in cov_num.iter_mut().zip(cb.iter()) {
                    *dst += *src;
                }
            }
            (diag_num, cov_num)
        };

        for c in 0..k_eff {
            let nk = nk_clamped[c];
            let d_off = c * d;
            for j in 0..d {
                diag_vars[c][j] = (diag_num[d_off + j] / nk).max(reg);
            }
            if is_full {
                let cov = &mut full_covs[c];
                let cov_off = c * d * d;
                for a in 0..d {
                    for b in a..d {
                        let val = cov_num[cov_off + a * d + b] / nk;
                        cov[a * d + b] = val;
                        cov[b * d + a] = val;
                    }
                    cov[a * d + a] = cov[a * d + a].max(reg);
                }
            }
        }
        // Renormalize weights
        let wsum: f64 = weights.iter().sum::<f64>().max(1e-12);
        for w in &mut weights {
            *w /= wsum;
        }
    }

    let labels: Vec<i32> = resp_flat
        .chunks_exact(k_eff)
        .map(|r| {
            let mut best_c = 0;
            let mut best_p = -1.0;
            for (c, &p) in r.iter().enumerate() {
                if p > best_p {
                    best_p = p;
                    best_c = c;
                }
            }
            best_c as i32
        })
        .collect();
    let resp: Vec<Vec<f64>> = resp_flat
        .chunks_exact(k_eff)
        .map(|r| r.to_vec())
        .collect();

    let n_params = match covariance {
        GmmCovariance::Diagonal => k_eff * (2 * d) + (k_eff - 1),
        GmmCovariance::Full => k_eff * (d + d * (d + 1) / 2) + (k_eff - 1),
    } as f64;
    let bic = -2.0 * total_ll + n_params * (n.max(2) as f64).ln();
    let aic = -2.0 * total_ll + 2.0 * n_params;
    let silhouette = compute_silhouette_score(mat, &labels);

    GmmFit {
        k: k_eff,
        covariance,
        weights,
        means,
        diag_vars,
        full_covs: if covariance == GmmCovariance::Full {
            Some(full_covs)
        } else {
            None
        },
        responsibilities: resp,
        labels,
        log_likelihood: total_ll,
        bic,
        aic,
        silhouette,
    }
}

/// Evaluate the GMM inlier log-density $\log \mathcal{L}_{\rm in}(\mathbf{x})$ for sample `row`.
#[cfg(test)]
fn gmm_log_density(gmm: &GmmFit, row: &[f64]) -> f64 {
    let d = row.len();
    let d_log_2pi = (d as f64) * (2.0 * PI).ln();
    let mut terms = Vec::with_capacity(gmm.k);
    for c in 0..gmm.k {
        let lw = gmm.weights[c].max(1e-12).ln();
        let mut quad = 0.0;
        let mut log_det = 0.0;
        for j in 0..d {
            let v = gmm.diag_vars[c][j].max(1e-3);
            let df = row[j] - gmm.means[c][j];
            quad += (df * df) / v;
            log_det += v.ln();
        }
        terms.push(lw - 0.5 * (d_log_2pi + log_det + quad));
    }
    log_sum_exp(&terms)
}

/// Internal DBSCAN fit result with automatic k-distance elbow diagnostics.
#[derive(Debug, Clone)]
pub struct DbscanFit {
    pub eps: f64,
    pub min_pts: usize,
    pub n_clusters: usize,
    pub n_noise: usize,
    pub labels: Vec<i32>,
    pub silhouette: f64,
    pub k_distances_sorted: Vec<f64>,
    pub elbow_index: usize,
}

/// Compute automatic k-distance elbow $\epsilon$ via maximum perpendicular distance to chord (Kneedle).
pub fn estimate_dbscan_eps(mat: &StandardizedMatrix, min_pts: usize) -> (f64, Vec<f64>, usize) {
    let n = mat.n_samples;
    if n < 4 {
        return (1.0, vec![1.0; n], 0);
    }
    let k = min_pts.clamp(2, n - 1);
    let mut k_dists: Vec<f64> = (0..n)
        .into_par_iter()
        .map(|i| {
            let ri = mat.row(i);
            if k <= 32 {
                // Zero-allocation fixed stack buffer maintaining the k smallest squared distances,
                // avoiding O(N) heap allocs, O(N) sqrt() calls, and O(N log N) full sort per point.
                let mut top = [f64::INFINITY; 32];
                for j in 0..n {
                    if i == j {
                        continue;
                    }
                    let d2 = sq_dist(ri, mat.row(j));
                    if d2 < top[k - 1] {
                        let mut pos = k - 1;
                        while pos > 0 && d2 < top[pos - 1] {
                            top[pos] = top[pos - 1];
                            pos -= 1;
                        }
                        top[pos] = d2;
                    }
                }
                top[k - 1].sqrt()
            } else {
                let mut d2s = Vec::with_capacity(n - 1);
                for j in 0..n {
                    if i != j {
                        d2s.push(sq_dist(ri, mat.row(j)));
                    }
                }
                let target = (k - 1).min(d2s.len() - 1);
                let (_, kth, _) = d2s.select_nth_unstable_by(target, |a, b| a.total_cmp(b));
                (*kth).sqrt()
            }
        })
        .collect();
    k_dists.sort_by(|a, b| a.total_cmp(b));

    // Find Kneedle elbow in upper half of sorted k-distances
    let lo_idx = (n / 3).min(n - 2);
    let hi_idx = ((n * 98) / 100).max(lo_idx + 1).min(n - 1);
    let x0 = lo_idx as f64;
    let y0 = k_dists[lo_idx];
    let x1 = hi_idx as f64;
    let y1 = k_dists[hi_idx];
    let dx = (x1 - x0).max(1.0);
    let dy = (y1 - y0).max(1e-9);

    let mut best_idx = ((lo_idx + hi_idx) / 2).min(n - 1);
    let mut best_dist = -1.0;
    for (idx, &val) in k_dists.iter().enumerate().take(hi_idx + 1).skip(lo_idx) {
        let nx = (idx as f64 - x0) / dx;
        let ny = (val - y0) / dy;
        // Distance below the diagonal line y = x (convex knee)
        let d_perp = nx - ny;
        if d_perp > best_dist {
            best_dist = d_perp;
            best_idx = idx;
        }
    }
    let eps = k_dists[best_idx].clamp(0.35, 6.0);
    (eps, k_dists, best_idx)
}

/// Fit DBSCAN density-based clustering with optional automatic elbow $\epsilon$.
pub fn fit_dbscan(
    mat: &StandardizedMatrix,
    eps_override: Option<f64>,
    min_pts_opt: Option<usize>,
) -> DbscanFit {
    let n = mat.n_samples;
    let min_pts = min_pts_opt
        .unwrap_or_else(|| (mat.n_features + 2).clamp(6, 16))
        .clamp(3, n.max(3));
    let (auto_eps, k_distances_sorted, elbow_index) = estimate_dbscan_eps(mat, min_pts);
    let eps = eps_override
        .filter(|v| v.is_finite() && *v > 0.0)
        .unwrap_or(auto_eps);
    let eps2 = eps * eps;

    // Parallel neighborhood lists
    let neighbors: Vec<Vec<usize>> = (0..n)
        .into_par_iter()
        .map(|i| {
            let ri = mat.row(i);
            let mut nb = Vec::new();
            for j in 0..n {
                if sq_dist(ri, mat.row(j)) <= eps2 {
                    nb.push(j);
                }
            }
            nb
        })
        .collect();

    const UNVISITED: i32 = -2;
    const NOISE: i32 = -1;
    let mut labels = vec![UNVISITED; n];
    let mut queued = vec![false; n];
    let mut queue: Vec<usize> = Vec::new();
    let mut cluster_id = 0i32;

    for i in 0..n {
        if labels[i] != UNVISITED {
            continue;
        }
        if neighbors[i].len() < min_pts {
            labels[i] = NOISE;
            continue;
        }
        labels[i] = cluster_id;
        queued[i] = true;
        queue.clear();
        for &nb in &neighbors[i] {
            if !queued[nb] && (labels[nb] == UNVISITED || labels[nb] == NOISE) {
                queued[nb] = true;
                queue.push(nb);
            }
        }
        let mut head = 0;
        while head < queue.len() {
            let q = queue[head];
            head += 1;
            if labels[q] == NOISE {
                labels[q] = cluster_id;
            }
            if labels[q] != UNVISITED {
                continue;
            }
            labels[q] = cluster_id;
            if neighbors[q].len() >= min_pts {
                for &nb in &neighbors[q] {
                    if !queued[nb] && (labels[nb] == UNVISITED || labels[nb] == NOISE) {
                        queued[nb] = true;
                        queue.push(nb);
                    }
                }
            }
        }
        cluster_id += 1;
    }

    let n_noise = labels.iter().filter(|&&l| l < 0).count();
    let silhouette = compute_silhouette_score(mat, &labels);

    DbscanFit {
        eps,
        min_pts,
        n_clusters: cluster_id as usize,
        n_noise,
        labels,
        silhouette,
        k_distances_sorted,
        elbow_index,
    }
}

/// Isolation Tree node for pure-Rust Isolation Forest.
#[derive(Debug, Clone)]
enum IsoNode {
    External {
        size: usize,
    },
    Internal {
        split_feature: usize,
        split_value: f64,
        left: Box<IsoNode>,
        right: Box<IsoNode>,
    },
}

/// Exact average path length $c(n)$ of unsuccessful search in a Binary Search Tree.
#[inline]
pub fn isolation_c_factor(n: usize) -> f64 {
    if n <= 1 {
        return 0.0;
    }
    if n == 2 {
        return 1.0;
    }
    let nf = n as f64;
    let h = (nf - 1.0).ln() + EULER_GAMMA;
    2.0 * h - (2.0 * (nf - 1.0) / nf)
}

fn build_iso_tree(
    mat: &StandardizedMatrix,
    indices: &mut [usize],
    depth: usize,
    max_depth: usize,
    rng: &mut SplitMix64,
) -> IsoNode {
    if depth >= max_depth || indices.len() <= 1 {
        return IsoNode::External {
            size: indices.len(),
        };
    }
    let d = mat.n_features;
    if d == 0 {
        return IsoNode::External {
            size: indices.len(),
        };
    }

    // Try up to d random features to find one with non-zero spread
    let start_f = rng.next_usize(d);
    for offset in 0..d {
        let feat = (start_f + offset) % d;
        let mut min_v = f64::INFINITY;
        let mut max_v = f64::NEG_INFINITY;
        for &idx in indices.iter() {
            let v = mat.row(idx)[feat];
            if v < min_v {
                min_v = v;
            }
            if v > max_v {
                max_v = v;
            }
        }
        if (max_v - min_v) > 1e-9 {
            let split_value = min_v + rng.next_f64() * (max_v - min_v);
            // Zero-allocation in-place partition of `indices` into `< split_value` and `>= split_value`.
            let mut split_pos = 0usize;
            for i in 0..indices.len() {
                if mat.row(indices[i])[feat] < split_value {
                    indices.swap(split_pos, i);
                    split_pos += 1;
                }
            }
            if split_pos > 0 && split_pos < indices.len() {
                let (left_idx, right_idx) = indices.split_at_mut(split_pos);
                let left = Box::new(build_iso_tree(mat, left_idx, depth + 1, max_depth, rng));
                let right = Box::new(build_iso_tree(mat, right_idx, depth + 1, max_depth, rng));
                return IsoNode::Internal {
                    split_feature: feat,
                    split_value,
                    left,
                    right,
                };
            }
        }
    }

    IsoNode::External {
        size: indices.len(),
    }
}

#[inline]
fn iso_path_length(mut node: &IsoNode, row: &[f64]) -> f64 {
    let mut depth = 0usize;
    loop {
        match node {
            IsoNode::External { size } => return (depth as f64) + isolation_c_factor(*size),
            IsoNode::Internal {
                split_feature,
                split_value,
                left,
                right,
            } => {
                depth += 1;
                node = if row[*split_feature] < *split_value {
                    left
                } else {
                    right
                };
            }
        }
    }
}

/// Compute Isolation Forest anomaly scores $s(\mathbf{x}) \in [0, 1]$ in parallel with `rayon`.
pub fn compute_isolation_forest_scores(
    mat: &StandardizedMatrix,
    n_trees: usize,
    seed: u64,
) -> Vec<f64> {
    let n = mat.n_samples;
    if n == 0 {
        return Vec::new();
    }
    let trees_count = n_trees.clamp(16, 256);
    let subsample = n.min(256).max(8.min(n));
    let max_depth = ((subsample as f64).log2().ceil() as usize).max(4);
    let c_psi = isolation_c_factor(subsample).max(1e-6);

    let trees: Vec<IsoNode> = (0..trees_count)
        .into_par_iter()
        .map(|t| {
            let mut rng = SplitMix64::new(
                seed ^ 0x150F_0000_u64.wrapping_add((t as u64).wrapping_mul(0x9E37_79B9)),
            );
            let mut sub_idx = Vec::with_capacity(subsample);
            if subsample == n {
                sub_idx.extend(0..n);
            } else {
                // Reservoir / partial swap without mutating global
                let mut pool: Vec<usize> = (0..n).collect();
                for i in 0..subsample {
                    let j = i + rng.next_usize(n - i);
                    pool.swap(i, j);
                    sub_idx.push(pool[i]);
                }
            }
            build_iso_tree(mat, &mut sub_idx, 0, max_depth, &mut rng)
        })
        .collect();

    let neg_ln2_over_trees_c = -std::f64::consts::LN_2 / ((trees.len() as f64) * c_psi);
    (0..n)
        .into_par_iter()
        .map(|i| {
            let row = mat.row(i);
            let sum_h: f64 = trees.iter().map(|tr| iso_path_length(tr, row)).sum();
            (sum_h * neg_ln2_over_trees_c).exp().clamp(0.0, 1.0)
        })
        .collect()
}

/// Fit a contamination-resistant inlier GMM (Hogg, Bovy & Lang 2010 inlier core) by trimming
/// the highest-isolation tail (`12%` upper tail) prior to EM so extreme outliers cannot hijack
/// k-Means++ seeds or inflate component variances.
pub fn fit_robust_inlier_gmm(
    mat: &StandardizedMatrix,
    iso_scores: &[f64],
    k: usize,
    seed: u64,
) -> GmmFit {
    let n = mat.n_samples;
    let d = mat.n_features;
    if n < 24 || iso_scores.len() != n {
        return fit_gmm(mat, k, GmmCovariance::Diagonal, seed);
    }
    let mut order: Vec<usize> = (0..n).collect();
    order.sort_by(|&a, &b| iso_scores[a].total_cmp(&iso_scores[b]));
    let keep = (((n as f64) * 0.88).round() as usize).clamp((k * 4).max(16).min(n), n);
    let mut sub_data = Vec::with_capacity(keep * d);
    for &idx in &order[..keep] {
        sub_data.extend_from_slice(mat.row(idx));
    }
    let core_mat = StandardizedMatrix {
        n_samples: keep,
        n_features: d,
        features: mat.features.clone(),
        data: sub_data,
        centers: mat.centers.clone(),
        scales: mat.scales.clone(),
    };
    fit_gmm(&core_mat, k, GmmCovariance::Diagonal, seed ^ 0xB070_2010)
}

/// Compute Bayesian outlier-corrected posterior probability $p(\text{outlier} \mid \mathbf{x})$
/// (Hogg, Bovy & Lang 2010) using a fitted GMM inlier likelihood and broad isotropic outlier model.
/// Returns `(p_outlier, sigma_mahalanobis)`.
pub fn compute_bayesian_outlier_probabilities(
    mat: &StandardizedMatrix,
    gmm: &GmmFit,
    outlier_prior: f64,
    outlier_sigma: f64,
) -> (Vec<f64>, Vec<f64>) {
    let n = mat.n_samples;
    let d = mat.n_features;
    let k = gmm.k;
    let eps = outlier_prior.clamp(1e-4, 0.45);
    let sig_out = outlier_sigma.clamp(1.8, 12.0);
    let var_out = sig_out * sig_out;
    let inv_var_out = 1.0 / var_out;
    let inv_d = 1.0 / (d.max(1) as f64);
    let log_eps = eps.ln();
    let log_1_minus_eps = (1.0 - eps).ln();
    let d_log_2pi = (d as f64) * (2.0 * PI).ln();
    let d_log_2pi_var = (d as f64) * (2.0 * PI * var_out).ln();

    // Compute robust center of standardized data for broad outlier distribution in O(N) per feature
    let mut out_mean = vec![0.0; d];
    let mut col_buf = Vec::with_capacity(n);
    for (j, om_j) in out_mean.iter_mut().enumerate() {
        col_buf.clear();
        for i in 0..n {
            col_buf.push(mat.row(i)[j]);
        }
        *om_j = median_of_mut(&mut col_buf);
    }

    // Hoist per-component log-normalizations and inverse variances out of the O(N) sample loop
    let mut comp_log_norm = Vec::with_capacity(k);
    let mut comp_inv_vars = Vec::with_capacity(k * d);
    let mut comp_inv_vars_maha = Vec::with_capacity(k * d);
    for c in 0..k {
        let lw = gmm.weights[c].max(1e-12).ln();
        let mut log_det = 0.0;
        for &raw_v in gmm.diag_vars[c].iter().take(d) {
            let v = raw_v.max(1e-3);
            log_det += v.ln();
            comp_inv_vars.push(1.0 / v);
            comp_inv_vars_maha.push(1.0 / raw_v.max(0.05));
        }
        comp_log_norm.push(lw - 0.5 * (d_log_2pi + log_det));
    }

    let results: Vec<(f64, f64)> = (0..n)
        .into_par_iter()
        .map_init(
            || Vec::with_capacity(k),
            |terms, i| {
                let row = mat.row(i);
                terms.clear();
                let mut min_maha_sq = f64::INFINITY;
                for c in 0..k {
                    let mean_c = &gmm.means[c];
                    let base = c * d;
                    let inv_v = &comp_inv_vars[base..base + d];
                    let inv_vm = &comp_inv_vars_maha[base..base + d];
                    let mut quad = 0.0;
                    let mut q_maha = 0.0;
                    for j in 0..d {
                        let df = row[j] - mean_c[j];
                        let df2 = df * df;
                        quad += df2 * inv_v[j];
                        q_maha += df2 * inv_vm[j];
                    }
                    terms.push(comp_log_norm[c] - 0.5 * quad);
                    if q_maha < min_maha_sq {
                        min_maha_sq = q_maha;
                    }
                }
                let log_l_in = log_sum_exp(terms);
                let mut quad_out = 0.0;
                for j in 0..d {
                    let df = row[j] - out_mean[j];
                    quad_out += df * df;
                }
                let log_l_out = -0.5 * (d_log_2pi_var + quad_out * inv_var_out);

                let a = log_eps + log_l_out;
                let b = log_1_minus_eps + log_l_in;
                let denom = log_sum_exp(&[a, b]);
                let p_out = (a - denom).exp().clamp(0.0, 1.0);
                let min_maha = if min_maha_sq.is_finite() {
                    (min_maha_sq * inv_d).sqrt()
                } else {
                    f64::INFINITY
                };
                (p_out, min_maha.min(30.0))
            },
        )
        .collect();

    let mut p_out = Vec::with_capacity(n);
    let mut sigmas = Vec::with_capacity(n);
    for (p, s) in results {
        p_out.push(p);
        sigmas.push(s);
    }
    (p_out, sigmas)
}

/// Andrew's monotone chain 2D convex hull (returns vertices in CCW order, up to 32 points).
pub fn convex_hull_2d(points: &[[f64; 2]]) -> Vec<[f64; 2]> {
    if points.len() <= 2 {
        return points.to_vec();
    }
    let mut pts: Vec<[f64; 2]> = points
        .iter()
        .copied()
        .filter(|p| p[0].is_finite() && p[1].is_finite())
        .collect();
    if pts.len() <= 2 {
        return pts;
    }
    pts.sort_by(|a, b| a[0].total_cmp(&b[0]).then_with(|| a[1].total_cmp(&b[1])));
    pts.dedup_by(|a, b| (a[0] - b[0]).abs() < 1e-10 && (a[1] - b[1]).abs() < 1e-10);
    if pts.len() <= 2 {
        return pts;
    }

    let cross = |o: [f64; 2], a: [f64; 2], b: [f64; 2]| -> f64 {
        (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
    };

    let mut lower: Vec<[f64; 2]> = Vec::new();
    for &p in &pts {
        while lower.len() >= 2 && cross(lower[lower.len() - 2], lower[lower.len() - 1], p) <= 0.0 {
            lower.pop();
        }
        lower.push(p);
    }

    let mut upper: Vec<[f64; 2]> = Vec::new();
    for &p in pts.iter().rev() {
        while upper.len() >= 2 && cross(upper[upper.len() - 2], upper[upper.len() - 1], p) <= 0.0 {
            upper.pop();
        }
        upper.push(p);
    }

    lower.pop();
    upper.pop();
    lower.extend(upper);
    lower
}

/// Compute Adjusted Rand Index (ARI) between two integer cluster labelings of equal length.
/// `ARI = 1.0` indicates perfect recovery up to label permutation.
pub fn adjusted_rand_index(truth: &[usize], pred: &[i32]) -> f64 {
    let n = truth.len().min(pred.len());
    if n < 2 {
        return 0.0;
    }
    let mut contingency: BTreeMap<(usize, i32), usize> = BTreeMap::new();
    let mut row_sums: BTreeMap<usize, usize> = BTreeMap::new();
    let mut col_sums: BTreeMap<i32, usize> = BTreeMap::new();
    for i in 0..n {
        *contingency.entry((truth[i], pred[i])).or_insert(0) += 1;
        *row_sums.entry(truth[i]).or_insert(0) += 1;
        *col_sums.entry(pred[i]).or_insert(0) += 1;
    }

    let comb2 = |x: usize| -> f64 {
        if x < 2 {
            0.0
        } else {
            (x as f64) * ((x - 1) as f64) * 0.5
        }
    };

    let sum_nij: f64 = contingency.values().map(|&c| comb2(c)).sum();
    let sum_a: f64 = row_sums.values().map(|&c| comb2(c)).sum();
    let sum_b: f64 = col_sums.values().map(|&c| comb2(c)).sum();
    let total_pairs = comb2(n);
    if total_pairs <= 0.0 {
        return 0.0;
    }
    let expected = (sum_a * sum_b) / total_pairs;
    let max_idx = 0.5 * (sum_a + sum_b);
    let denom = max_idx - expected;
    if denom.abs() < 1e-12 {
        if (sum_nij - expected).abs() < 1e-12 {
            1.0
        } else {
            0.0
        }
    } else {
        (sum_nij - expected) / denom
    }
}

/// Infer a human-readable astrophysical gas phase label from cluster median thermodynamics.
pub fn infer_astrophysical_phase_label(
    med_log_t: f64,
    med_log_nh: f64,
    med_vr: f64,
    med_z: f64,
    is_noise: bool,
) -> String {
    if is_noise {
        return "DBSCAN Phase-Space Outliers".to_string();
    }
    if med_log_t >= 7.55 {
        if med_vr.abs() > 260.0 {
            "Shocked / Sloshing Hot ICM".to_string()
        } else {
            "Bulk Virialized Hot ICM".to_string()
        }
    } else if med_log_t >= 6.95 {
        if med_log_nh > -2.1 {
            "Cluster Cool-Core Plasma".to_string()
        } else {
            "Hot Virialized Corona".to_string()
        }
    } else if med_log_t >= 5.85 {
        if med_vr > 120.0 {
            "Hot Supernova / AGN Wind".to_string()
        } else {
            "Hot Virialized Halo".to_string()
        }
    } else if med_log_t >= 4.75 {
        if med_vr > 95.0 {
            "Warm-Hot Outflowing Interface (O VI)".to_string()
        } else if med_vr < -180.0 {
            "Stripped Jellyfish / Infall Tail".to_string()
        } else {
            "Warm-Hot CGM Interface (O VI)".to_string()
        }
    } else if med_log_t >= 3.2 {
        if med_log_nh > -0.9 {
            "Warm Neutral / Ionized ISM (WNM)".to_string()
        } else if med_vr < -40.0 {
            "Cool Infalling CGM Clouds".to_string()
        } else if med_vr > 80.0 {
            "Entrained Cool Outflow Clouds".to_string()
        } else if med_z > 1.2 {
            "Metal-Enriched Cool Clouds".to_string()
        } else {
            "Cool Photoionized CGM Clouds".to_string()
        }
    } else {
        "Cold Molecular / CNM Clouds".to_string()
    }
}

/// Generate a human-readable physical anomaly explanation tag from feature z-scores and physical state.
pub fn classify_anomaly_reason(sample: &GasFeatureSample, z_row: &[f64], features: &[MlFeatureId]) -> String {
    // Check explicit extreme astrophysical signatures first
    if sample.log10_t > 6.8 && sample.log10_pth > 5.0 {
        return "Shock-Heated Overpressured Parcel".to_string();
    }
    if sample.z_zsun >= 2.8 {
        return "Ultra-Metal-Rich Ejecta Pocket".to_string();
    }
    if sample.vr_kms >= 420.0 {
        return "High-Velocity Outflow Bullet".to_string();
    }
    if sample.vr_kms <= -420.0 {
        return "Supersonic Cold Infall / Stripped Stream".to_string();
    }
    if sample.log10_b >= 1.5 {
        return "Strongly Magnetized Filament".to_string();
    }

    // Fallback to dominant absolute z-score feature
    let mut best_feat = MlFeatureId::Log10T;
    let mut best_z: f64 = 0.0;
    for (j, &f) in features.iter().enumerate() {
        let z = z_row.get(j).copied().unwrap_or(0.0);
        if z.abs() > best_z.abs() {
            best_z = z;
            best_feat = f;
        }
    }
    match (best_feat, best_z >= 0.0) {
        (MlFeatureId::Log10T, true) => "Shock-Heated Thermal Spike".to_string(),
        (MlFeatureId::Log10T, false) => "Cryogenic Cold Clump Outlier".to_string(),
        (MlFeatureId::Log10Nh, true) => "Overdense Clump / Core Outlier".to_string(),
        (MlFeatureId::Log10Nh, false) => "Rarefied Cavity / Void Parcel".to_string(),
        (MlFeatureId::ZZsun, true) => "Metal-Enriched Chemical Anomaly".to_string(),
        (MlFeatureId::ZZsun, false) => "Pristine Low-Metallicity Infall".to_string(),
        (MlFeatureId::VrKms, true) => "Extreme Outflowing Wind Parcel".to_string(),
        (MlFeatureId::VrKms, false) => "High-Velocity Infalling Stream".to_string(),
        (MlFeatureId::VrotKms, _) => "Anomalous Angular Momentum Stream".to_string(),
        (MlFeatureId::Log10Pth, true) => "Overpressured Shock Front".to_string(),
        (MlFeatureId::Log10Pth, false) => "Underpressured Cavity Parcel".to_string(),
        (MlFeatureId::Log10TcoolTff, false) => "Rapid Thermal Instability Cloud".to_string(),
        (MlFeatureId::Log10TcoolTff, true) => "Long-Cooling Buoyant Plume".to_string(),
        (MlFeatureId::Log10B, true) => "Strongly Magnetized Plasma".to_string(),
        (MlFeatureId::Log10B, false) => "Demagnetized Plasma Pocket".to_string(),
        (MlFeatureId::RFrac, _) => "Outer Halo Virial Boundary Outlier".to_string(),
    }
}

/// Request payload for `POST /api/ml/cluster`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MlClusterRequest {
    #[serde(default)]
    pub algorithm: ClusterAlgorithm,
    #[serde(default)]
    pub gmm_covariance: GmmCovariance,
    #[serde(default)]
    pub scaling: ScalingMode,
    #[serde(default)]
    pub preset: MlDatasetPreset,
    /// Number of clusters for k-Means++ / GMM (`2..=8`). Ignored if `auto_k` is true.
    #[serde(default = "default_k")]
    pub k: usize,
    /// Automatically pick optimal `k` via Silhouette (k-Means++) or minimum BIC (GMM).
    #[serde(default = "default_auto_k")]
    pub auto_k: bool,
    /// Optional explicit DBSCAN `eps` (auto-estimated via Kneedle elbow if omitted).
    #[serde(default)]
    pub dbscan_eps: Option<f64>,
    #[serde(default)]
    pub dbscan_min_pts: Option<usize>,
    /// Optional subset of features (defaults to all 9 astrophysical features).
    #[serde(default)]
    pub features: Option<Vec<MlFeatureId>>,
    /// Maximum cells to analyze (stratified deterministic subsampling).
    #[serde(default = "default_max_samples")]
    pub max_samples: usize,
    /// Bayesian outlier prior $\epsilon_{\rm out} \in [0.001, 0.35]$.
    #[serde(default = "default_outlier_prior")]
    pub outlier_prior: f64,
    /// Broad outlier Gaussian dispersion in standardized units.
    #[serde(default = "default_outlier_sigma")]
    pub outlier_sigma: f64,
    /// Number of Isolation Forest trees.
    #[serde(default = "default_n_trees")]
    pub n_trees: usize,
    #[serde(default = "default_seed")]
    pub seed: u64,
    /// Optional active catalog object context (for server fallback resolution).
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub box_size_kpc: Option<f64>,
}

fn default_k() -> usize {
    3
}
fn default_auto_k() -> bool {
    true
}
fn default_max_samples() -> usize {
    750
}
fn default_outlier_prior() -> f64 {
    0.05
}
fn default_outlier_sigma() -> f64 {
    4.0
}
fn default_n_trees() -> usize {
    64
}
fn default_seed() -> u64 {
    5101
}

impl Default for MlClusterRequest {
    fn default() -> Self {
        Self {
            algorithm: ClusterAlgorithm::KMeans,
            gmm_covariance: GmmCovariance::Diagonal,
            scaling: ScalingMode::ZScore,
            preset: MlDatasetPreset::CgmMultiphase,
            k: default_k(),
            auto_k: default_auto_k(),
            dbscan_eps: None,
            dbscan_min_pts: None,
            features: None,
            max_samples: default_max_samples(),
            outlier_prior: default_outlier_prior(),
            outlier_sigma: default_outlier_sigma(),
            n_trees: default_n_trees(),
            seed: default_seed(),
            object_id: None,
            scale: None,
            suite: None,
            box_size_kpc: None,
        }
    }
}

/// Request payload for `POST /api/ml/anomalies`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MlAnomalyRequest {
    #[serde(default)]
    pub preset: MlDatasetPreset,
    #[serde(default)]
    pub scaling: ScalingMode,
    #[serde(default)]
    pub features: Option<Vec<MlFeatureId>>,
    #[serde(default = "default_max_samples")]
    pub max_samples: usize,
    #[serde(default = "default_k")]
    pub n_inlier_components: usize,
    #[serde(default = "default_outlier_prior")]
    pub outlier_prior: f64,
    #[serde(default = "default_outlier_sigma")]
    pub outlier_sigma: f64,
    #[serde(default = "default_n_trees")]
    pub n_trees: usize,
    #[serde(default = "default_top_k")]
    pub top_k: usize,
    #[serde(default = "default_seed")]
    pub seed: u64,
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub box_size_kpc: Option<f64>,
}

fn default_top_k() -> usize {
    25
}

impl Default for MlAnomalyRequest {
    fn default() -> Self {
        Self {
            preset: MlDatasetPreset::CgmMultiphase,
            scaling: ScalingMode::ZScore,
            features: None,
            max_samples: default_max_samples(),
            n_inlier_components: default_k(),
            outlier_prior: default_outlier_prior(),
            outlier_sigma: default_outlier_sigma(),
            n_trees: default_n_trees(),
            top_k: default_top_k(),
            seed: default_seed(),
            object_id: None,
            scale: None,
            suite: None,
            box_size_kpc: None,
        }
    }
}

/// Sweep diagnostic point for $k = 2 \dots 8$.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KSweepPoint {
    pub k: usize,
    pub inertia: f64,
    pub silhouette: f64,
    pub calinski_harabasz: f64,
    pub bic: f64,
    pub aic: f64,
}

/// Per-sample embedded point returned to frontend for scatter & interactive inspection.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MlEmbeddedPoint {
    pub idx: usize,
    pub cell_index: usize,
    pub cluster_id: i32,
    pub responsibility: f64,
    pub pc1: f64,
    pub pc2: f64,
    pub pc3: f64,
    pub manifold_x: f64,
    pub manifold_y: f64,
    pub log10_nh: f64,
    pub log10_t: f64,
    pub z_zsun: f64,
    pub r_frac: f64,
    pub vr_kms: f64,
    pub log10_pth: f64,
    pub x_kpc: f64,
    pub y_kpc: f64,
    pub z_kpc: f64,
    pub isolation_score: f64,
    pub bayesian_outlier_prob: f64,
    pub sigma_deviation: f64,
    pub is_flagged_anomaly: bool,
    pub reason_tag: String,
}

/// Per-cluster astrophysical summary & convex hulls for 2D overlay and 3D linked selection.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClusterAstrophysicsSummary {
    pub cluster_id: i32,
    pub phase_label: String,
    pub is_noise: bool,
    pub count: usize,
    pub cell_fraction: f64,
    pub mass_fraction: f64,
    pub median_log10_nh: f64,
    pub median_log10_t: f64,
    pub median_z_zsun: f64,
    pub median_r_frac: f64,
    pub median_vr_kms: f64,
    pub median_vrot_kms: f64,
    pub median_log10_pth: f64,
    pub median_log10_tcool_tff: f64,
    pub median_log10_b: f64,
    pub mean_responsibility: f64,
    pub centroid_pca: [f64; 2],
    pub centroid_manifold: [f64; 2],
    pub centroid_nh_t: [f64; 2],
    /// `[log10_nh_p10, log10_nh_p90, log10_t_p10, log10_t_p90]` for 3D selection box.
    pub phase_box_nh_t: [f64; 4],
    pub hull_pca: Vec<[f64; 2]>,
    pub hull_manifold: Vec<[f64; 2]>,
    pub hull_nh_t: Vec<[f64; 2]>,
}

/// Ranked astrophysical anomaly record returned by `/api/ml/anomalies` and `/api/ml/cluster`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RankedAnomalyRecord {
    pub rank: usize,
    pub sample_idx: usize,
    pub cell_index: usize,
    pub cluster_id: i32,
    pub bayesian_outlier_prob: f64,
    pub isolation_score: f64,
    pub combined_score: f64,
    pub sigma_deviation: f64,
    pub x_kpc: f64,
    pub y_kpc: f64,
    pub z_kpc: f64,
    pub r_kpc: f64,
    pub log10_nh: f64,
    pub log10_t: f64,
    pub z_zsun: f64,
    pub vr_kms: f64,
    pub log10_pth: f64,
    pub pc1: f64,
    pub pc2: f64,
    pub manifold_x: f64,
    pub manifold_y: f64,
    pub reason_tag: String,
    pub injected_outlier: bool,
}

/// Full response payload for `POST /api/ml/cluster`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MlClusterResult {
    pub source_label: String,
    pub algorithm: ClusterAlgorithm,
    pub scaling: ScalingMode,
    pub n_samples: usize,
    pub n_features: usize,
    pub feature_keys: Vec<String>,
    pub feature_labels: Vec<String>,
    pub chosen_k: usize,
    pub optimal_k_silhouette: usize,
    pub optimal_k_bic: usize,
    pub silhouette_score: f64,
    pub calinski_harabasz: f64,
    pub inertia: f64,
    pub gmm_bic: f64,
    pub gmm_aic: f64,
    pub dbscan_eps: f64,
    pub dbscan_min_pts: usize,
    pub dbscan_noise_count: usize,
    pub dbscan_k_distances: Vec<f64>,
    pub dbscan_elbow_index: usize,
    pub k_sweep: Vec<KSweepPoint>,
    pub pca: PcaResult,
    pub clusters: Vec<ClusterAstrophysicsSummary>,
    pub points: Vec<MlEmbeddedPoint>,
    pub top_anomalies: Vec<RankedAnomalyRecord>,
    pub flagged_anomaly_count: usize,
    pub outlier_prior: f64,
    pub outlier_sigma: f64,
    pub rvir_kpc: f64,
    pub elapsed_ms: f64,
}

/// Full response payload for `POST /api/ml/anomalies`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MlAnomalyResult {
    pub source_label: String,
    pub n_samples: usize,
    pub outlier_prior: f64,
    pub outlier_sigma: f64,
    pub n_trees: usize,
    pub flagged_count: usize,
    pub flagged_fraction: f64,
    pub mean_isolation_score: f64,
    pub max_outlier_prob: f64,
    pub score_hist_edges: Vec<f64>,
    pub score_hist_counts: Vec<usize>,
    pub prob_hist_counts: Vec<usize>,
    pub top_anomalies: Vec<RankedAnomalyRecord>,
    pub per_point_outlier_prob: Vec<f64>,
    pub per_point_isolation_score: Vec<f64>,
    pub per_point_sigma: Vec<f64>,
    pub elapsed_ms: f64,
}

/// Resolve the active feature list (defaulting to all 9 astrophysical features).
pub fn resolve_features(req_features: Option<&[MlFeatureId]>) -> Vec<MlFeatureId> {
    match req_features {
        Some(list) if list.len() >= 2 => {
            let mut out = Vec::new();
            for &f in list {
                if !out.contains(&f) {
                    out.push(f);
                }
            }
            if out.len() >= 2 {
                out
            } else {
                MlFeatureId::ALL.to_vec()
            }
        }
        _ => MlFeatureId::ALL.to_vec(),
    }
}

/// Run the full Astrophysical ML Phase-Space Clustering, PCA/Manifold Embedding, and Bayesian Anomaly pipeline.
pub fn run_ml_cluster_analysis(
    samples: &[GasFeatureSample],
    source_label: impl Into<String>,
    rvir_kpc: f64,
    req: &MlClusterRequest,
) -> Result<MlClusterResult, String> {
    let t0 = Instant::now();
    if samples.len() < 12 {
        return Err("At least 12 gas cells are required for phase-space clustering".into());
    }

    let features = resolve_features(req.features.as_deref());
    let mat = standardize_features(samples, &features, req.scaling);
    let pca = compute_pca(&mat);
    let (manifold_x, manifold_y) = compute_landmark_diffusion_embedding(&mat, req.seed);

    // Parallel sweep k = 2..=8 for both k-Means++ and Diagonal GMM diagnostics
    let max_k = 8.min(samples.len() / 4).max(2);
    let k_range: Vec<usize> = (2..=max_k).collect();
    let sweep_results: Vec<(KSweepPoint, KMeansFit, GmmFit)> = k_range
        .par_iter()
        .map(|&k| {
            let km = fit_kmeans(&mat, k, 4, req.seed);
            let gmm = fit_gmm(&mat, k, req.gmm_covariance, req.seed);
            let pt = KSweepPoint {
                k,
                inertia: km.inertia,
                silhouette: km.silhouette,
                calinski_harabasz: km.calinski_harabasz,
                bic: gmm.bic,
                aic: gmm.aic,
            };
            (pt, km, gmm)
        })
        .collect();

    let k_sweep: Vec<KSweepPoint> = sweep_results.iter().map(|r| r.0.clone()).collect();
    let optimal_k_silhouette = k_sweep
        .iter()
        .max_by(|a, b| a.silhouette.total_cmp(&b.silhouette))
        .map(|p| p.k)
        .unwrap_or(3);
    let optimal_k_bic = k_sweep
        .iter()
        .min_by(|a, b| a.bic.total_cmp(&b.bic))
        .map(|p| p.k)
        .unwrap_or(3);

    // Pick best inlier GMM (BIC optimal or requested k) for Bayesian outlier probability
    let gmm_for_bayes_k = if req.auto_k {
        optimal_k_bic
    } else {
        req.k.clamp(2, max_k)
    };
    let gmm_for_bayes = sweep_results
        .iter()
        .find(|r| r.0.k == gmm_for_bayes_k)
        .map(|r| r.2.clone())
        .unwrap_or_else(|| fit_gmm(&mat, gmm_for_bayes_k, req.gmm_covariance, req.seed));

    // Also compute DBSCAN diagnostics (cheap for <= 1000 samples)
    let dbscan_fit = if req.algorithm == ClusterAlgorithm::Dbscan {
        Some(fit_dbscan(&mat, req.dbscan_eps, req.dbscan_min_pts))
    } else {
        None
    };

    // Select active clustering output
    let (
        chosen_k,
        labels,
        responsibilities,
        silhouette_score,
        calinski_harabasz,
        inertia,
        gmm_bic,
        gmm_aic,
        dbscan_eps,
        dbscan_min_pts,
        dbscan_noise_count,
        dbscan_k_distances,
        dbscan_elbow_index,
    ) = match req.algorithm {
        ClusterAlgorithm::KMeans => {
            let k_sel = if req.auto_k {
                optimal_k_silhouette
            } else {
                req.k.clamp(2, max_k)
            };
            let entry = sweep_results
                .iter()
                .find(|r| r.0.k == k_sel)
                .unwrap_or(&sweep_results[0]);
            let km = &entry.1;
            let gm = &entry.2;
            (
                km.k,
                km.labels.clone(),
                vec![1.0; samples.len()],
                km.silhouette,
                km.calinski_harabasz,
                km.inertia,
                gm.bic,
                gm.aic,
                0.0,
                0,
                0,
                Vec::new(),
                0,
            )
        }
        ClusterAlgorithm::Gmm => {
            let k_sel = if req.auto_k {
                optimal_k_bic
            } else {
                req.k.clamp(2, max_k)
            };
            let entry = sweep_results
                .iter()
                .find(|r| r.0.k == k_sel)
                .unwrap_or(&sweep_results[0]);
            let km = &entry.1;
            let gm = &entry.2;
            let resp_max: Vec<f64> = gm
                .responsibilities
                .iter()
                .map(|r| r.iter().copied().fold(0.0_f64, f64::max))
                .collect();
            let ch = compute_calinski_harabasz(&mat, &gm.labels);
            (
                gm.k,
                gm.labels.clone(),
                resp_max,
                gm.silhouette,
                ch,
                km.inertia,
                gm.bic,
                gm.aic,
                0.0,
                0,
                0,
                Vec::new(),
                0,
            )
        }
        ClusterAlgorithm::Dbscan => {
            let db = dbscan_fit.unwrap();
            let ch = compute_calinski_harabasz(&mat, &db.labels);
            // Downsample k-distance curve to <= 180 points for compact JSON
            let kd_curve: Vec<f64> = if db.k_distances_sorted.len() <= 180 {
                db.k_distances_sorted.clone()
            } else {
                let step = (db.k_distances_sorted.len() as f64) / 180.0;
                (0..180)
                    .map(|i| {
                        let idx = ((i as f64) * step) as usize;
                        db.k_distances_sorted[idx.min(db.k_distances_sorted.len() - 1)]
                    })
                    .collect()
            };
            let elbow_scaled = if db.k_distances_sorted.is_empty() {
                0
            } else {
                ((db.elbow_index as f64 / db.k_distances_sorted.len() as f64) * kd_curve.len() as f64)
                    .round() as usize
            }
            .min(kd_curve.len().saturating_sub(1));
            (
                db.n_clusters,
                db.labels,
                vec![1.0; samples.len()],
                db.silhouette,
                ch,
                0.0,
                gmm_for_bayes.bic,
                gmm_for_bayes.aic,
                db.eps,
                db.min_pts,
                db.n_noise,
                kd_curve,
                elbow_scaled,
            )
        }
    };

    // Run Isolation Forest + Hogg/Bovy/Lang (2010) robust inlier GMM Bayesian outlier model
    let iso_scores = compute_isolation_forest_scores(&mat, req.n_trees, req.seed);
    let robust_inlier_gmm = fit_robust_inlier_gmm(&mat, &iso_scores, gmm_for_bayes.k, req.seed);
    let (bayes_probs, sigmas) = compute_bayesian_outlier_probabilities(
        &mat,
        &robust_inlier_gmm,
        req.outlier_prior,
        req.outlier_sigma,
    );

    // Build embedded points & ranked anomalies
    let mut points = Vec::with_capacity(samples.len());
    let mut ranked: Vec<RankedAnomalyRecord> = Vec::with_capacity(samples.len());
    let mut flagged_anomaly_count = 0usize;

    for (i, s) in samples.iter().enumerate() {
        let p_out = bayes_probs[i];
        let iso = iso_scores[i];
        let sig = sigmas[i];
        let is_flagged = p_out >= 0.5 || iso >= 0.68;
        if is_flagged {
            flagged_anomaly_count += 1;
        }
        let reason_tag = classify_anomaly_reason(s, mat.row(i), &features);
        let combined = 0.62 * p_out + 0.38 * iso;

        points.push(MlEmbeddedPoint {
            idx: i,
            cell_index: s.cell_index,
            cluster_id: labels[i],
            responsibility: responsibilities[i],
            pc1: pca.scores_pc1[i],
            pc2: pca.scores_pc2[i],
            pc3: pca.scores_pc3[i],
            manifold_x: manifold_x[i],
            manifold_y: manifold_y[i],
            log10_nh: s.log10_nh,
            log10_t: s.log10_t,
            z_zsun: s.z_zsun,
            r_frac: s.r_frac,
            vr_kms: s.vr_kms,
            log10_pth: s.log10_pth,
            x_kpc: s.x_kpc,
            y_kpc: s.y_kpc,
            z_kpc: s.z_kpc,
            isolation_score: iso,
            bayesian_outlier_prob: p_out,
            sigma_deviation: sig,
            is_flagged_anomaly: is_flagged,
            reason_tag: reason_tag.clone(),
        });

        ranked.push(RankedAnomalyRecord {
            rank: 0,
            sample_idx: i,
            cell_index: s.cell_index,
            cluster_id: labels[i],
            bayesian_outlier_prob: p_out,
            isolation_score: iso,
            combined_score: combined,
            sigma_deviation: sig,
            x_kpc: s.x_kpc,
            y_kpc: s.y_kpc,
            z_kpc: s.z_kpc,
            r_kpc: (s.x_kpc * s.x_kpc + s.y_kpc * s.y_kpc + s.z_kpc * s.z_kpc).sqrt(),
            log10_nh: s.log10_nh,
            log10_t: s.log10_t,
            z_zsun: s.z_zsun,
            vr_kms: s.vr_kms,
            log10_pth: s.log10_pth,
            pc1: pca.scores_pc1[i],
            pc2: pca.scores_pc2[i],
            manifold_x: manifold_x[i],
            manifold_y: manifold_y[i],
            reason_tag,
            injected_outlier: s.injected_outlier,
        });
    }

    ranked.sort_by(|a, b| {
        b.combined_score
            .total_cmp(&a.combined_score)
            .then_with(|| b.sigma_deviation.total_cmp(&a.sigma_deviation))
    });
    let top_anomalies: Vec<RankedAnomalyRecord> = ranked
        .into_iter()
        .take(25)
        .enumerate()
        .map(|(idx, mut r)| {
            r.rank = idx + 1;
            r
        })
        .collect();

    // Build per-cluster astrophysical summary & convex hulls
    let total_mass: f64 = samples.iter().map(|s| s.mass_msun.max(0.0)).sum::<f64>().max(1e-12);
    let mut unique_ids: Vec<i32> = labels.clone();
    unique_ids.sort_unstable();
    unique_ids.dedup();
    // Put non-noise clusters first, noise (-1) last
    unique_ids.sort_by_key(|&id| if id < 0 { (1, id) } else { (0, id) });

    let mut clusters = Vec::with_capacity(unique_ids.len());
    for cid in unique_ids {
        let members: Vec<usize> = (0..samples.len()).filter(|&i| labels[i] == cid).collect();
        if members.is_empty() {
            continue;
        }
        let is_noise = cid < 0;
        let count = members.len();
        let c_mass: f64 = members.iter().map(|&i| samples[i].mass_msun.max(0.0)).sum();

        let mut nh_v: Vec<f64> = members.iter().map(|&i| samples[i].log10_nh).collect();
        let mut t_v: Vec<f64> = members.iter().map(|&i| samples[i].log10_t).collect();
        nh_v.sort_by(|a, b| a.total_cmp(b));
        t_v.sort_by(|a, b| a.total_cmp(b));
        let med_nh = sorted_quantile(&nh_v, 0.5);
        let med_t = sorted_quantile(&t_v, 0.5);
        let phase_box_nh_t = [
            sorted_quantile(&nh_v, 0.08),
            sorted_quantile(&nh_v, 0.92),
            sorted_quantile(&t_v, 0.08),
            sorted_quantile(&t_v, 0.92),
        ];

        let med_z = median_of(&members.iter().map(|&i| samples[i].z_zsun).collect::<Vec<_>>());
        let med_rf = median_of(&members.iter().map(|&i| samples[i].r_frac).collect::<Vec<_>>());
        let med_vr = median_of(&members.iter().map(|&i| samples[i].vr_kms).collect::<Vec<_>>());
        let med_vrot = median_of(&members.iter().map(|&i| samples[i].vrot_kms).collect::<Vec<_>>());
        let med_pth = median_of(&members.iter().map(|&i| samples[i].log10_pth).collect::<Vec<_>>());
        let med_tc = median_of(
            &members
                .iter()
                .map(|&i| samples[i].log10_tcool_tff)
                .collect::<Vec<_>>(),
        );
        let med_b = median_of(&members.iter().map(|&i| samples[i].log10_b).collect::<Vec<_>>());
        let mean_resp =
            members.iter().map(|&i| responsibilities[i]).sum::<f64>() / (count as f64);

        let pca_pts: Vec<[f64; 2]> = members
            .iter()
            .filter(|&&i| !points[i].is_flagged_anomaly || is_noise)
            .map(|&i| [pca.scores_pc1[i], pca.scores_pc2[i]])
            .collect();
        let man_pts: Vec<[f64; 2]> = members
            .iter()
            .filter(|&&i| !points[i].is_flagged_anomaly || is_noise)
            .map(|&i| [manifold_x[i], manifold_y[i]])
            .collect();
        let nht_pts: Vec<[f64; 2]> = members
            .iter()
            .filter(|&&i| !points[i].is_flagged_anomaly || is_noise)
            .map(|&i| [samples[i].log10_nh, samples[i].log10_t])
            .collect();

        let cx_pca = members.iter().map(|&i| pca.scores_pc1[i]).sum::<f64>() / (count as f64);
        let cy_pca = members.iter().map(|&i| pca.scores_pc2[i]).sum::<f64>() / (count as f64);
        let cx_man = members.iter().map(|&i| manifold_x[i]).sum::<f64>() / (count as f64);
        let cy_man = members.iter().map(|&i| manifold_y[i]).sum::<f64>() / (count as f64);

        let phase_label = infer_astrophysical_phase_label(med_t, med_nh, med_vr, med_z, is_noise);

        clusters.push(ClusterAstrophysicsSummary {
            cluster_id: cid,
            phase_label,
            is_noise,
            count,
            cell_fraction: (count as f64) / (samples.len() as f64),
            mass_fraction: (c_mass / total_mass).clamp(0.0, 1.0),
            median_log10_nh: med_nh,
            median_log10_t: med_t,
            median_z_zsun: med_z,
            median_r_frac: med_rf,
            median_vr_kms: med_vr,
            median_vrot_kms: med_vrot,
            median_log10_pth: med_pth,
            median_log10_tcool_tff: med_tc,
            median_log10_b: med_b,
            mean_responsibility: mean_resp,
            centroid_pca: [cx_pca, cy_pca],
            centroid_manifold: [cx_man, cy_man],
            centroid_nh_t: [med_nh, med_t],
            phase_box_nh_t,
            hull_pca: if is_noise { Vec::new() } else { convex_hull_2d(&pca_pts) },
            hull_manifold: if is_noise { Vec::new() } else { convex_hull_2d(&man_pts) },
            hull_nh_t: if is_noise { Vec::new() } else { convex_hull_2d(&nht_pts) },
        });
    }

    Ok(MlClusterResult {
        source_label: source_label.into(),
        algorithm: req.algorithm,
        scaling: req.scaling,
        n_samples: samples.len(),
        n_features: features.len(),
        feature_keys: features.iter().map(|f| f.key().to_string()).collect(),
        feature_labels: features.iter().map(|f| f.label().to_string()).collect(),
        chosen_k,
        optimal_k_silhouette,
        optimal_k_bic,
        silhouette_score,
        calinski_harabasz,
        inertia,
        gmm_bic,
        gmm_aic,
        dbscan_eps,
        dbscan_min_pts,
        dbscan_noise_count,
        dbscan_k_distances,
        dbscan_elbow_index,
        k_sweep,
        pca,
        clusters,
        points,
        top_anomalies,
        flagged_anomaly_count,
        outlier_prior: req.outlier_prior,
        outlier_sigma: req.outlier_sigma,
        rvir_kpc,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    })
}

/// Run dedicated Isolation Forest + Bayesian Outlier-Corrected Mixture Anomaly Detection.
pub fn run_ml_anomaly_detection(
    samples: &[GasFeatureSample],
    source_label: impl Into<String>,
    req: &MlAnomalyRequest,
) -> Result<MlAnomalyResult, String> {
    let t0 = Instant::now();
    if samples.len() < 12 {
        return Err("At least 12 gas cells are required for anomaly detection".into());
    }
    let features = resolve_features(req.features.as_deref());
    let mat = standardize_features(samples, &features, req.scaling);
    let pca = compute_pca(&mat);
    let (manifold_x, manifold_y) = compute_landmark_diffusion_embedding(&mat, req.seed);

    let k_in = req.n_inlier_components.clamp(2, 6.min(samples.len() / 4).max(2));
    let iso_scores = compute_isolation_forest_scores(&mat, req.n_trees, req.seed);
    let gmm = fit_robust_inlier_gmm(&mat, &iso_scores, k_in, req.seed);
    let (bayes_probs, sigmas) = compute_bayesian_outlier_probabilities(
        &mat,
        &gmm,
        req.outlier_prior,
        req.outlier_sigma,
    );
    // Assign full-dataset nearest inlier cluster label for reporting
    let full_labels: Vec<i32> = (0..samples.len())
        .map(|i| {
            let row = mat.row(i);
            let mut best_c = 0usize;
            let mut best_d2 = f64::INFINITY;
            for (c, mean) in gmm.means.iter().enumerate() {
                let d2 = sq_dist(row, mean);
                if d2 < best_d2 {
                    best_d2 = d2;
                    best_c = c;
                }
            }
            best_c as i32
        })
        .collect();

    let n_bins = 20usize;
    let score_hist_edges: Vec<f64> = (0..=n_bins).map(|b| (b as f64) / (n_bins as f64)).collect();
    let mut score_hist_counts = vec![0usize; n_bins];
    let mut prob_hist_counts = vec![0usize; n_bins];

    let mut flagged_count = 0usize;
    let mut max_prob = 0.0_f64;
    let mut sum_iso = 0.0_f64;
    let mut ranked = Vec::with_capacity(samples.len());

    for (i, s) in samples.iter().enumerate() {
        let iso = iso_scores[i];
        let p_out = bayes_probs[i];
        let sig = sigmas[i];
        sum_iso += iso;
        if p_out > max_prob {
            max_prob = p_out;
        }
        if p_out >= 0.5 || iso >= 0.68 {
            flagged_count += 1;
        }

        let b_iso = ((iso * n_bins as f64).floor() as usize).min(n_bins - 1);
        let b_prob = ((p_out * n_bins as f64).floor() as usize).min(n_bins - 1);
        score_hist_counts[b_iso] += 1;
        prob_hist_counts[b_prob] += 1;

        ranked.push(RankedAnomalyRecord {
            rank: 0,
            sample_idx: i,
            cell_index: s.cell_index,
            cluster_id: full_labels[i],
            bayesian_outlier_prob: p_out,
            isolation_score: iso,
            combined_score: 0.62 * p_out + 0.38 * iso,
            sigma_deviation: sig,
            x_kpc: s.x_kpc,
            y_kpc: s.y_kpc,
            z_kpc: s.z_kpc,
            r_kpc: (s.x_kpc * s.x_kpc + s.y_kpc * s.y_kpc + s.z_kpc * s.z_kpc).sqrt(),
            log10_nh: s.log10_nh,
            log10_t: s.log10_t,
            z_zsun: s.z_zsun,
            vr_kms: s.vr_kms,
            log10_pth: s.log10_pth,
            pc1: pca.scores_pc1[i],
            pc2: pca.scores_pc2[i],
            manifold_x: manifold_x[i],
            manifold_y: manifold_y[i],
            reason_tag: classify_anomaly_reason(s, mat.row(i), &features),
            injected_outlier: s.injected_outlier,
        });
    }

    ranked.sort_by(|a, b| {
        b.combined_score
            .total_cmp(&a.combined_score)
            .then_with(|| b.sigma_deviation.total_cmp(&a.sigma_deviation))
    });
    let top_anomalies: Vec<RankedAnomalyRecord> = ranked
        .into_iter()
        .take(req.top_k.clamp(5, 100))
        .enumerate()
        .map(|(idx, mut r)| {
            r.rank = idx + 1;
            r
        })
        .collect();

    Ok(MlAnomalyResult {
        source_label: source_label.into(),
        n_samples: samples.len(),
        outlier_prior: req.outlier_prior,
        outlier_sigma: req.outlier_sigma,
        n_trees: req.n_trees.clamp(16, 256),
        flagged_count,
        flagged_fraction: (flagged_count as f64) / (samples.len() as f64),
        mean_isolation_score: sum_iso / (samples.len() as f64),
        max_outlier_prob: max_prob,
        score_hist_edges,
        score_hist_counts,
        prob_hist_counts,
        top_anomalies,
        per_point_outlier_prob: bayes_probs,
        per_point_isolation_score: iso_scores,
        per_point_sigma: sigmas,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    })
}

/// Format cluster assignments, PCA/Manifold embeddings, and Bayesian anomaly scores as CSV.
pub fn format_ml_csv(result: &MlClusterResult) -> String {
    let mut out = String::with_capacity(result.points.len() * 120 + 1024);
    let _ = writeln!(
        out,
        "# Cosmic Gas Studio — ML Phase-Space Clustering & Bayesian Anomaly Export"
    );
    let _ = writeln!(
        out,
        "# Source: {} | Algorithm: {:?} | k={} | Silhouette={:.4} | GMM_BIC={:.2} | OutlierPrior={:.4}",
        result.source_label,
        result.algorithm,
        result.chosen_k,
        result.silhouette_score,
        result.gmm_bic,
        result.outlier_prior
    );
    let _ = writeln!(
        out,
        "sample_idx,cell_index,cluster_id,responsibility,pc1,pc2,pc3,manifold_x,manifold_y,log10_nh,log10_t,z_zsun,r_frac,vr_kms,log10_pth,x_kpc,y_kpc,z_kpc,isolation_score,bayesian_outlier_prob,sigma_deviation,is_flagged_anomaly,reason_tag"
    );
    for p in &result.points {
        let _ = writeln!(
            out,
            "{},{},{},{:.5},{:.5},{:.5},{:.5},{:.5},{:.5},{:.4},{:.4},{:.4},{:.4},{:.2},{:.4},{:.3},{:.3},{:.3},{:.5},{:.5},{:.3},{},\"{}\"",
            p.idx,
            p.cell_index,
            p.cluster_id,
            p.responsibility,
            p.pc1,
            p.pc2,
            p.pc3,
            p.manifold_x,
            p.manifold_y,
            p.log10_nh,
            p.log10_t,
            p.z_zsun,
            p.r_frac,
            p.vr_kms,
            p.log10_pth,
            p.x_kpc,
            p.y_kpc,
            p.z_kpc,
            p.isolation_score,
            p.bayesian_outlier_prob,
            p.sigma_deviation,
            p.is_flagged_anomaly,
            p.reason_tag.replace('"', "'")
        );
    }
    out
}

use crate::text_util::escape_latex;

/// Format publication-ready ApJ `deluxetable*` LaTeX cluster astrophysics & top-anomaly table.
pub fn format_ml_apj_latex(result: &MlClusterResult) -> String {
    let mut out = String::with_capacity(4096);
    let algo_name = match result.algorithm {
        ClusterAlgorithm::KMeans => "k-Means++",
        ClusterAlgorithm::Gmm => "Gaussian Mixture Model (EM)",
        ClusterAlgorithm::Dbscan => "DBSCAN",
    };

    let _ = writeln!(out, r"\begin{{deluxetable*}}{{rlrrrrrrr}}");
    let _ = writeln!(out, r"\tabletypesize{{\footnotesize}}");
    let _ = writeln!(
        out,
        r"\tablecaption{{Unsupervised Phase-Space Gas Clusters ({} | {} | Silhouette $= {:.3}$, BIC $= {:.1}$) \label{{tab:ml_phase_clusters}}}}",
        escape_latex(algo_name),
        escape_latex(&result.source_label),
        result.silhouette_score,
        result.gmm_bic
    );
    let _ = writeln!(out, r"\tablehead{{");
    let _ = writeln!(
        out,
        r"\colhead{{ID}} & \colhead{{Physical Gas Phase}} & \colhead{{$N_{{\rm cell}}$}} & \colhead{{$f_M$}} & \colhead{{$\log n_{{\rm H}}$}} & \colhead{{$\log T$}} & \colhead{{$Z/Z_\odot$}} & \colhead{{$v_r$}} & \colhead{{$\log(t_{{\rm cool}}/t_{{\rm ff}})$}} \\"
    );
    let _ = writeln!(
        out,
        r"\colhead{{}} & \colhead{{}} & \colhead{{}} & \colhead{{(\%)}} & \colhead{{($\rm cm^{{-3}}$)}} & \colhead{{(K)}} & \colhead{{}} & \colhead{{($\rm km\,s^{{-1}}$)}} & \colhead{{(dex)}}"
    );
    let _ = writeln!(out, r"}}");
    let _ = writeln!(out, r"\startdata");
    for c in &result.clusters {
        let id_str = if c.is_noise {
            "Noise".to_string()
        } else {
            format!("C{}", c.cluster_id + 1)
        };
        let _ = writeln!(
            out,
            "{} & {} & {} & {:.1} & {:.2} & {:.2} & {:.2} & {:+.1} & {:.2} \\\\",
            id_str,
            escape_latex(&c.phase_label),
            c.count,
            c.mass_fraction * 100.0,
            c.median_log10_nh,
            c.median_log10_t,
            c.median_z_zsun,
            c.median_vr_kms,
            c.median_log10_tcool_tff
        );
    }
    let _ = writeln!(out, r"\enddata");
    let _ = writeln!(
        out,
        r"\tablecomments{{Generated by Cosmic Gas Studio (Pure-Rust ML Engine). Top 2 PCA components explain {:.1}\% of total phase-space variance; {} outlier parcels flagged at $\epsilon_{{\rm out}} = {:.3}$.}}",
        result
            .pca
            .cumulative_variance_ratio
            .get(1)
            .copied()
            .unwrap_or(0.0)
            * 100.0,
        result.flagged_anomaly_count,
        result.outlier_prior
    );
    let _ = writeln!(out, r"\end{{deluxetable*}}");
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_kmeans_and_gmm_recover_three_phase_cgm_ari_gt_090() {
        let (samples, _, _) =
            generate_synthetic_ml_dataset(MlDatasetPreset::CgmMultiphase, 600, 0.0, 5101);
        let truth: Vec<usize> = samples.iter().map(|s| s.truth_phase.unwrap()).collect();
        let mat = standardize_features(&samples, &MlFeatureId::ALL, ScalingMode::ZScore);

        let km = fit_kmeans(&mat, 3, 6, 5101);
        let ari_km = adjusted_rand_index(&truth, &km.labels);
        assert!(
            ari_km > 0.90,
            "Expected k-Means++ ARI > 0.90 on 3-phase CGM, got {ari_km:.4}"
        );
        assert!(km.silhouette > 0.45, "Expected strong Silhouette, got {:.4}", km.silhouette);
        assert!(km.calinski_harabasz > 100.0);

        let gmm_diag = fit_gmm(&mat, 3, GmmCovariance::Diagonal, 5101);
        let ari_gmm = adjusted_rand_index(&truth, &gmm_diag.labels);
        assert!(
            ari_gmm > 0.90,
            "Expected Diagonal GMM ARI > 0.90 on 3-phase CGM, got {ari_gmm:.4}"
        );

        let gmm_full = fit_gmm(&mat, 3, GmmCovariance::Full, 5101);
        let ari_full = adjusted_rand_index(&truth, &gmm_full.labels);
        assert!(
            ari_full > 0.90,
            "Expected Full-Covariance GMM ARI > 0.90 on 3-phase CGM, got {ari_full:.4}"
        );
    }

    #[test]
    fn test_pca_explained_variance_sums_to_unity_within_1e6() {
        let (samples, _, _) =
            generate_synthetic_ml_dataset(MlDatasetPreset::CgmMultiphase, 450, 0.04, 5102);
        let mat = standardize_features(&samples, &MlFeatureId::ALL, ScalingMode::ZScore);
        let pca = compute_pca(&mat);

        assert_eq!(pca.explained_variance_ratio.len(), MlFeatureId::ALL.len());
        let sum: f64 = pca.explained_variance_ratio.iter().sum();
        assert!(
            (sum - 1.0).abs() < 1e-6,
            "PCA explained variance ratio sum must equal 1.0 within 1e-6, got {sum:.10}"
        );
        // Eigenvalues must be sorted non-increasing
        for w in pca.eigenvalues.windows(2) {
            assert!(w[0] + 1e-12 >= w[1], "PCA eigenvalues not sorted descending");
        }
        assert!((pca.cumulative_variance_ratio.last().copied().unwrap() - 1.0).abs() < 1e-6);
    }

    #[test]
    fn test_isolation_forest_and_bayesian_outlier_rank_5sigma_in_top_5_percent() {
        // 500 total samples with 15 injected 5-sigma physical anomalies (3%)
        let (samples, _, _) =
            generate_synthetic_ml_dataset(MlDatasetPreset::CgmMultiphase, 500, 0.03, 5103);
        let injected_count = samples.iter().filter(|s| s.injected_outlier).count();
        assert!(injected_count >= 10);

        let req = MlAnomalyRequest {
            preset: MlDatasetPreset::CgmMultiphase,
            scaling: ScalingMode::RobustIqr,
            max_samples: 500,
            n_inlier_components: 3,
            outlier_prior: 0.03,
            outlier_sigma: 4.5,
            n_trees: 64,
            top_k: 25, // top 5% of 500 = 25
            seed: 5103,
            ..Default::default()
        };
        let res = run_ml_anomaly_detection(&samples, "Test CGM 5-sigma", &req).unwrap();

        // Check Isolation Forest alone ranks injected outliers in top 5%
        let mut iso_order: Vec<usize> = (0..samples.len()).collect();
        iso_order.sort_by(|&a, &b| {
            res.per_point_isolation_score[b].total_cmp(&res.per_point_isolation_score[a])
        });
        let top5_n = (samples.len() as f64 * 0.05).ceil() as usize;
        let iso_hits = iso_order[..top5_n]
            .iter()
            .filter(|&&i| samples[i].injected_outlier)
            .count();
        assert!(
            (iso_hits as f64) / (injected_count as f64) >= 0.85,
            "Expected Isolation Forest to rank >=85% of 5-sigma outliers in top 5%, got {iso_hits}/{injected_count}"
        );

        // Check Bayesian outlier model ranks injected outliers in top 5%
        let mut bayes_order: Vec<usize> = (0..samples.len()).collect();
        bayes_order.sort_by(|&a, &b| {
            res.per_point_outlier_prob[b].total_cmp(&res.per_point_outlier_prob[a])
        });
        let bayes_hits = bayes_order[..top5_n]
            .iter()
            .filter(|&&i| samples[i].injected_outlier)
            .count();
        assert!(
            (bayes_hits as f64) / (injected_count as f64) >= 0.90,
            "Expected Bayesian outlier model to rank >=90% of 5-sigma outliers in top 5%, got {bayes_hits}/{injected_count}"
        );

        // Combined top_anomalies should recover virtually all injected 5-sigma outliers
        let combined_hits = res
            .top_anomalies
            .iter()
            .filter(|r| r.injected_outlier)
            .count();
        assert!(
            (combined_hits as f64) / (injected_count as f64) >= 0.90,
            "Expected combined ranking to recover >=90% of 5-sigma outliers in top 5%, got {combined_hits}/{injected_count}"
        );
    }

    #[test]
    fn test_dbscan_manifold_and_exporters_finite() {
        let (samples, rvir, label) =
            generate_synthetic_ml_dataset(MlDatasetPreset::IsmTurbulent, 300, 0.03, 5104);
        let req = MlClusterRequest {
            algorithm: ClusterAlgorithm::Dbscan,
            preset: MlDatasetPreset::IsmTurbulent,
            scaling: ScalingMode::RobustIqr,
            max_samples: 300,
            seed: 5104,
            ..Default::default()
        };
        let res = run_ml_cluster_analysis(&samples, label, rvir, &req).unwrap();
        assert!(res.dbscan_eps > 0.0 && res.dbscan_eps.is_finite());
        assert!(res.chosen_k >= 2, "DBSCAN should find >= 2 ISM phases, got {}", res.chosen_k);
        assert!(res.points.iter().all(|p| p.manifold_x.is_finite() && p.manifold_y.is_finite()));

        let csv = format_ml_csv(&res);
        assert!(csv.contains("bayesian_outlier_prob"));
        assert!(csv.lines().count() > 250);

        let tex = format_ml_apj_latex(&res);
        assert!(tex.contains(r"\begin{deluxetable*}"));
        assert!(tex.contains(r"\end{deluxetable*}"));
    }

    #[test]
    fn test_snapshot_extraction_pipeline() {
        let snap = GasSnapshot::generate_synthetic_cgm(2000, 77);
        let samples = extract_samples_from_snapshot(&snap, 320, 77);
        assert_eq!(samples.len(), 320);
        let req = MlClusterRequest {
            algorithm: ClusterAlgorithm::Gmm,
            preset: MlDatasetPreset::ActiveSnapshot,
            auto_k: true,
            ..Default::default()
        };
        let res = run_ml_cluster_analysis(&samples, "Synthetic CGM Snap", snap.meta.rvir_kpc, &req)
            .unwrap();
        assert!(res.chosen_k >= 2);
        assert!(res.silhouette_score.is_finite());
        assert!(res.gmm_bic.is_finite());
    }

    #[test]
    fn test_fit_gmm_parallel_parity_with_reference() {
        let (samples, _rvir, _) =
            generate_synthetic_ml_dataset(MlDatasetPreset::IsmTurbulent, 240, 0.02, 7771);
        let mat = standardize_features(&samples, &MlFeatureId::ALL, ScalingMode::ZScore);
        let n = mat.n_samples;
        let d = mat.n_features;
        let k_eff = 4usize;
        let seed = 1337u64;

        // Direct single-threaded reference EM matching the exact pre-optimization algorithm
        let reference_gmm = |covariance: GmmCovariance| -> (f64, Vec<f64>, Vec<Vec<f64>>, Vec<i32>) {
            let km = fit_kmeans(&mat, k_eff, 3, seed ^ 0x6AA1_1111);
            let mut means = km.centroids;
            let mut weights = vec![1.0 / (k_eff as f64); k_eff];
            let mut diag_vars = vec![vec![1.0; d]; k_eff];
            let mut full_covs: Vec<Vec<f64>> = (0..k_eff)
                .map(|_| {
                    let mut eye = vec![0.0; d * d];
                    for j in 0..d {
                        eye[j * d + j] = 1.0;
                    }
                    eye
                })
                .collect();
            let mut counts = vec![0usize; k_eff];
            for &lbl in &km.labels {
                counts[lbl as usize] += 1;
            }
            for c in 0..k_eff {
                weights[c] = (counts[c].max(1) as f64) / (n.max(1) as f64);
                let mut var = vec![0.0; d];
                for (i, &lbl) in km.labels.iter().enumerate() {
                    if lbl as usize == c {
                        let row = mat.row(i);
                        for j in 0..d {
                            let diff = row[j] - means[c][j];
                            var[j] += diff * diff;
                        }
                    }
                }
                let denom = counts[c].max(1) as f64;
                for j in 0..d {
                    let v = (var[j] / denom).max(0.05);
                    diag_vars[c][j] = v;
                    full_covs[c][j * d + j] = v;
                }
            }
            let reg = 1e-3_f64;
            let mut resp = vec![vec![1.0 / (k_eff as f64); k_eff]; n];
            let mut prev_ll = f64::NEG_INFINITY;
            let mut total_ll = 0.0;
            let d_log_2pi = (d as f64) * (2.0 * PI).ln();
            for iter in 0..90 {
                let chol_factors: Vec<Option<(Vec<f64>, f64)>> = if covariance == GmmCovariance::Full {
                    (0..k_eff)
                        .map(|c| {
                            let mut cov = full_covs[c].clone();
                            for j in 0..d {
                                cov[j * d + j] += reg;
                            }
                            cholesky_spd(&cov, d).map(|l| {
                                let log_det = 2.0 * (0..d).map(|j| l[j * d + j].ln()).sum::<f64>();
                                (l, log_det)
                            })
                        })
                        .collect()
                } else {
                    Vec::new()
                };
                total_ll = 0.0;
                let mut log_probs = vec![0.0; k_eff];
                let mut diff = vec![0.0; d];
                let mut y = vec![0.0; d];
                for (i, resp_row) in resp.iter_mut().enumerate() {
                    let row = mat.row(i);
                    for c in 0..k_eff {
                        let lw = weights[c].max(1e-12).ln();
                        let log_gauss = if covariance == GmmCovariance::Full {
                            if let Some((ref l, log_det)) = chol_factors[c] {
                                for j in 0..d {
                                    diff[j] = row[j] - means[c][j];
                                }
                                solve_lower_triangular_into(l, &diff, d, &mut y);
                                let quad: f64 = y.iter().map(|&v| v * v).sum();
                                -0.5 * (d_log_2pi + log_det + quad)
                            } else {
                                let mut quad = 0.0;
                                let mut log_det = 0.0;
                                for j in 0..d {
                                    let v = diag_vars[c][j].max(reg);
                                    let df = row[j] - means[c][j];
                                    quad += (df * df) / v;
                                    log_det += v.ln();
                                }
                                -0.5 * (d_log_2pi + log_det + quad)
                            }
                        } else {
                            let mut quad = 0.0;
                            let mut log_det = 0.0;
                            for j in 0..d {
                                let v = diag_vars[c][j].max(reg);
                                let df = row[j] - means[c][j];
                                quad += (df * df) / v;
                                log_det += v.ln();
                            }
                            -0.5 * (d_log_2pi + log_det + quad)
                        };
                        log_probs[c] = lw + log_gauss;
                    }
                    let lse = log_sum_exp(&log_probs);
                    total_ll += lse;
                    for (r_slot, &lp) in resp_row.iter_mut().zip(log_probs.iter()) {
                        *r_slot = (lp - lse).exp().clamp(0.0, 1.0);
                    }
                }
                if (total_ll - prev_ll).abs() < 1e-4 * (1.0 + total_ll.abs()) && iter > 3 {
                    break;
                }
                prev_ll = total_ll;
                for c in 0..k_eff {
                    let nk: f64 = resp.iter().map(|r| r[c]).sum::<f64>().max(1e-9);
                    weights[c] = (nk / (n as f64)).clamp(1e-6, 1.0);
                    for (j, mean_j) in means[c].iter_mut().enumerate().take(d) {
                        let m: f64 = resp.iter().enumerate().map(|(i, r)| r[c] * mat.row(i)[j]).sum();
                        *mean_j = m / nk;
                    }
                    for j in 0..d {
                        let mcj = means[c][j];
                        let v: f64 = resp
                            .iter()
                            .enumerate()
                            .map(|(i, r)| {
                                let df = mat.row(i)[j] - mcj;
                                r[c] * df * df
                            })
                            .sum();
                        diag_vars[c][j] = (v / nk).max(reg);
                    }
                    if covariance == GmmCovariance::Full {
                        let cov = &mut full_covs[c];
                        cov.fill(0.0);
                        for (i, r_row) in resp.iter().enumerate() {
                            let w = r_row[c];
                            let row = mat.row(i);
                            for a in 0..d {
                                let da = row[a] - means[c][a];
                                for b in a..d {
                                    cov[a * d + b] += w * da * (row[b] - means[c][b]);
                                }
                            }
                        }
                        for a in 0..d {
                            for b in a..d {
                                let val = cov[a * d + b] / nk;
                                cov[a * d + b] = val;
                                cov[b * d + a] = val;
                            }
                            cov[a * d + a] = cov[a * d + a].max(reg);
                        }
                    }
                }
                let wsum: f64 = weights.iter().sum::<f64>().max(1e-12);
                for w in &mut weights {
                    *w /= wsum;
                }
            }
            let labels = resp
                .iter()
                .map(|r| {
                    r.iter()
                        .enumerate()
                        .max_by(|a, b| a.1.total_cmp(b.1))
                        .map(|(idx, _)| idx as i32)
                        .unwrap_or(0)
                })
                .collect();
            (total_ll, weights, means, labels)
        };

        for cov in [GmmCovariance::Diagonal, GmmCovariance::Full] {
            let opt = fit_gmm(&mat, k_eff, cov, seed);
            let (ref_ll, ref_w, ref_m, ref_lbl) = reference_gmm(cov);
            let ll_rel = (opt.log_likelihood - ref_ll).abs() / ref_ll.abs().max(1.0);
            assert!(
                ll_rel <= 1e-12,
                "GMM ({cov:?}) log_likelihood parity failed: opt={} ref={} rel={ll_rel}",
                opt.log_likelihood,
                ref_ll
            );
            for c in 0..k_eff {
                assert!(
                    (opt.weights[c] - ref_w[c]).abs() <= 1e-12,
                    "GMM ({cov:?}) weight[{c}] mismatch"
                );
                for j in 0..d {
                    let rel = (opt.means[c][j] - ref_m[c][j]).abs() / ref_m[c][j].abs().max(1.0);
                    assert!(rel <= 1e-12, "GMM ({cov:?}) mean[{c}][{j}] mismatch: rel={rel}");
                }
            }
            assert_eq!(opt.labels, ref_lbl, "GMM ({cov:?}) labels mismatch");
        }
    }

    #[test]
    fn tcool_tff_and_cooling_lambda_extreme_redshift_and_primordial_metallicity() {
        // 1. Cosmological E(z)^2 scaling: at z = 15, rho_crit(15)/rho_crit(0) = E(15)^2 ~ 1266
        //    so t_ff drops by E(15) and log10(t_cool / t_ff) increases by +0.5 * log10(E(15)^2) ~ +1.55 dex.
        let r0 = compute_log10_tcool_tff(1.0e-3, 1.0e6, 0.3, 30.0, 150.0, 0.0);
        let r15 = compute_log10_tcool_tff(1.0e-3, 1.0e6, 0.3, 30.0, 150.0, 15.0);
        let ez15_sq =
            crate::profiles::rho_crit_msun_kpc3(15.0) / crate::profiles::rho_crit_msun_kpc3(0.0);
        let expected_shift = 0.5 * ez15_sq.log10();
        let actual_shift = r15 - r0;
        assert!(
            (actual_shift - expected_shift).abs() < 1.0e-9,
            "z=15 tcool/tff shift mismatch: got {actual_shift:.6} dex, expected {expected_shift:.6} dex (r0={r0:.3}, r15={r15:.3})"
        );

        // 2. Primordial metallicity Z = 0 and 1e-5 Z_sun must not be floored to 1e-3 Z_sun
        let lam_m3 = approx_cooling_lambda_cgs(1.5e5, 1.0e-3);
        let lam_m5 = approx_cooling_lambda_cgs(1.5e5, 1.0e-5);
        let lam_0 = approx_cooling_lambda_cgs(1.5e5, 0.0);
        let lam_10 = approx_cooling_lambda_cgs(1.5e5, 10.0);
        assert!(lam_0.is_finite() && lam_0 > 0.0);
        assert!(lam_m5.is_finite() && lam_m5 < lam_m3 * 0.5);
        // Metal cooling contribution above primordial H/He+brem must scale linearly by 100x
        let metal_ratio = (lam_m5 - lam_0) / (lam_m3 - lam_0);
        assert!(
            (metal_ratio - 0.01).abs() < 1.0e-6,
            "Z=1e-5 metal cooling contribution should be 0.01x of Z=1e-3, got {metal_ratio:.6}"
        );
        assert!(lam_10.is_finite() && lam_10 > lam_m3 * 100.0);
    }

    #[test]
    fn test_gmm_and_clustering_metrics_are_thread_count_deterministic() {
        let mut rng = SplitMix64::new(0x59A5_9A59);
        let n = 700usize;
        let d = 5usize;
        let mut data = Vec::with_capacity(n * d);
        let mut truth = Vec::with_capacity(n);
        for i in 0..n {
            let cluster = i % 4;
            truth.push(cluster);
            for j in 0..d {
                let center = ((cluster as f64) - 1.5) * 1.8 + ((j as f64) * 0.3);
                data.push(center + rng.next_gaussian() * 0.45);
            }
        }
        let mat = StandardizedMatrix {
            n_samples: n,
            n_features: d,
            features: MlFeatureId::ALL[..d].to_vec(),
            centers: vec![0.0; d],
            scales: vec![1.0; d],
            data,
        };

        let pool_1 = rayon::ThreadPoolBuilder::new()
            .num_threads(1)
            .build()
            .expect("1-thread pool");
        let pool_4 = rayon::ThreadPoolBuilder::new()
            .num_threads(4)
            .build()
            .expect("4-thread pool");

        for cov in [GmmCovariance::Diagonal, GmmCovariance::Full] {
            let (fit1, sil1, ch1, ari1) = pool_1.install(|| {
                let fit = fit_gmm(&mat, 4, cov, 9001);
                let sil = compute_silhouette_score(&mat, &fit.labels);
                let ch = compute_calinski_harabasz(&mat, &fit.labels);
                let ari = adjusted_rand_index(&truth, &fit.labels);
                (fit, sil, ch, ari)
            });
            let (fit4, sil4, ch4, ari4) = pool_4.install(|| {
                let fit = fit_gmm(&mat, 4, cov, 9001);
                let sil = compute_silhouette_score(&mat, &fit.labels);
                let ch = compute_calinski_harabasz(&mat, &fit.labels);
                let ari = adjusted_rand_index(&truth, &fit.labels);
                (fit, sil, ch, ari)
            });

            assert_eq!(
                fit1.log_likelihood.to_bits(),
                fit4.log_likelihood.to_bits(),
                "GMM ({cov:?}) log_likelihood must be bit-for-bit identical across 1 vs 4 threads"
            );
            assert_eq!(fit1.bic.to_bits(), fit4.bic.to_bits());
            assert_eq!(fit1.labels, fit4.labels);
            assert_eq!(fit1.weights, fit4.weights);
            assert_eq!(fit1.means, fit4.means);
            assert_eq!(
                sil1.to_bits(),
                sil4.to_bits(),
                "Silhouette score must be bit-for-bit identical across 1 vs 4 threads"
            );
            assert_eq!(
                ch1.to_bits(),
                ch4.to_bits(),
                "Calinski-Harabasz must be bit-for-bit identical across 1 vs 4 threads"
            );
            assert_eq!(
                ari1.to_bits(),
                ari4.to_bits(),
                "Adjusted Rand Index must be bit-for-bit identical across 1 vs 4 threads"
            );
        }
    }

    #[test]
    fn test_dbscan_k_distance_and_bfs_match_naive_reference() {
        let mut rng = SplitMix64::new(0x72D0_DB5C);
        let n = 120usize;
        let d = 4usize;
        let mut data = Vec::with_capacity(n * d);
        for i in 0..n {
            let cluster = i % 3;
            for j in 0..d {
                let center = (cluster as f64) * 3.5 + (j as f64) * 0.25;
                data.push(center + rng.next_gaussian() * 0.35);
            }
        }
        let mat = StandardizedMatrix {
            n_samples: n,
            n_features: d,
            features: MlFeatureId::ALL[..d].to_vec(),
            centers: vec![0.0; d],
            scales: vec![1.0; d],
            data,
        };

        // Test both stack fast-path (k <= 32) and fallback quickselect path (k > 32)
        for min_pts in [6usize, 40usize] {
            let (eps, k_dists, elbow) = estimate_dbscan_eps(&mat, min_pts);
            let k = min_pts.clamp(2, n - 1);
            let mut ref_k_dists: Vec<f64> = (0..n)
                .map(|i| {
                    let ri = mat.row(i);
                    let mut dists: Vec<f64> = (0..n)
                        .filter(|&j| j != i)
                        .map(|j| sq_dist(ri, mat.row(j)).sqrt())
                        .collect();
                    dists.sort_by(|a, b| a.total_cmp(b));
                    dists[k - 1]
                })
                .collect();
            ref_k_dists.sort_by(|a, b| a.total_cmp(b));

            assert_eq!(k_dists.len(), ref_k_dists.len());
            for (got, expected) in k_dists.iter().zip(ref_k_dists.iter()) {
                assert!(
                    (got - expected).abs() < 1e-12,
                    "k-distance mismatch for min_pts={min_pts}: got={got} expected={expected}"
                );
            }
            assert!(eps.is_finite() && eps > 0.0 && elbow < n);
        }

        // Verify dense clusters find all 3 clusters cleanly with zero duplicate BFS drift
        let fit = fit_dbscan(&mat, Some(1.6), Some(6));
        assert_eq!(fit.n_clusters, 3);
        assert!(fit.n_noise < 10);
    }

    #[test]
    fn test_ml_phase_space_perf_batch46_golden_parity() {
        // 1. approx_cooling_lambda_cgs exp(x * LN_10) parity against 10.0_f64.powf(x)
        for &temp in &[300.0, 1.5e4, 1.4e5, 1.2e6, 5.0e7] {
            for &z in &[0.0, 0.3, 1.0, 3.0] {
                let got = approx_cooling_lambda_cgs(temp, z);
                let lt = temp.max(100.0).log10();
                let zc = z.clamp(0.0, 10.0);
                let ref_v = (10.0_f64.powf(-21.6 - 5.5 * (lt - 4.25).powi(2))
                    + zc * 10.0_f64.powf(-21.1 - 1.55 * (lt - 5.15).powi(2))
                    + zc * 10.0_f64.powf(-22.1 - 1.8 * (lt - 6.10).powi(2))
                    + 1.6e-27 * temp.max(100.0).sqrt()
                    + if lt < 4.0 {
                        zc * 1e-26 * (temp / 1e3).clamp(0.05, 5.0)
                    } else {
                        0.0
                    })
                .max(1e-28);
                assert!(
                    (got - ref_v).abs() <= 1e-12 * ref_v.abs().max(1e-30),
                    "cooling parity mismatch at T={temp}, Z={z}: got={got}, ref={ref_v}"
                );
            }
        }

        // 2. compute_bayesian_outlier_probabilities hoisted GMM density vs direct gmm_log_density
        let mut rng = SplitMix64::new(0xB46_0046);
        let n = 96usize;
        let d = 4usize;
        let mut data = Vec::with_capacity(n * d);
        for i in 0..n {
            let c = if i < 84 { (i % 3) as f64 * 2.8 } else { 11.0 };
            for j in 0..d {
                data.push(c + (j as f64) * 0.3 + rng.next_gaussian() * 0.45);
            }
        }
        let mat = StandardizedMatrix {
            n_samples: n,
            n_features: d,
            features: MlFeatureId::ALL[..d].to_vec(),
            centers: vec![0.0; d],
            scales: vec![1.0; d],
            data,
        };
        let gmm = fit_gmm(&mat, 3, GmmCovariance::Diagonal, 42);
        let (p_opt, s_opt) = compute_bayesian_outlier_probabilities(&mat, &gmm, 0.05, 4.0);

        let var_out = 16.0_f64;
        let log_eps = 0.05_f64.ln();
        let log_1m_eps = 0.95_f64.ln();
        let d_log_2pi_var = (d as f64) * (2.0 * PI * var_out).ln();
        let mut out_mean = vec![0.0; d];
        for (j, om_j) in out_mean.iter_mut().enumerate() {
            let mut col: Vec<f64> = (0..n).map(|i| mat.row(i)[j]).collect();
            col.sort_by(|a, b| a.total_cmp(b));
            *om_j = sorted_quantile(&col, 0.5);
        }
        for i in 0..n {
            let row = mat.row(i);
            let log_l_in = gmm_log_density(&gmm, row);
            let quad_out: f64 = (0..d).map(|j| (row[j] - out_mean[j]).powi(2) / var_out).sum();
            let a = log_eps - 0.5 * (d_log_2pi_var + quad_out);
            let b = log_1m_eps + log_l_in;
            let p_ref = (a - log_sum_exp(&[a, b])).exp().clamp(0.0, 1.0);
            let mut min_m = f64::INFINITY;
            for c in 0..gmm.k {
                let q: f64 = (0..d)
                    .map(|j| (row[j] - gmm.means[c][j]).powi(2) / gmm.diag_vars[c][j].max(0.05))
                    .sum();
                min_m = min_m.min((q / (d as f64)).sqrt());
            }
            let s_ref = min_m.min(30.0);
            assert!(
                (p_opt[i] - p_ref).abs() <= 1e-12 * p_ref.max(1.0),
                "p_out mismatch at i={i}: opt={}, ref={p_ref}",
                p_opt[i]
            );
            assert!(
                (s_opt[i] - s_ref).abs() <= 1e-12 * s_ref.max(1.0),
                "sigma mismatch at i={i}: opt={}, ref={s_ref}",
                s_opt[i]
            );
        }

        // 3. Isolation forest in-place partition & exp(-ln2 * h / c) produces finite, deterministic scores
        let iso1 = compute_isolation_forest_scores(&mat, 32, 99);
        let iso2 = compute_isolation_forest_scores(&mat, 32, 99);
        assert_eq!(iso1, iso2);
        let mean_inlier: f64 = iso1[..84].iter().sum::<f64>() / 84.0;
        let mean_outlier: f64 = iso1[84..].iter().sum::<f64>() / 12.0;
        assert!(
            mean_outlier > mean_inlier,
            "outliers should score higher than inliers: {mean_outlier} vs {mean_inlier}"
        );
    }
}
