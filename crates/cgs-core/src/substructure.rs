//! Subhalo Mass Function (SHMF), Satellite Luminosity Function, Too-Big-to-Fail (TBTF)
//! & 3D Planes of Satellites Engine (`cgs-core::substructure`).
//!
//! Pure-Rust, zero-C-dependency, `rayon`-parallelized small-scale $\Lambda$CDM cosmology
//! laboratory implementing:
//! - Differential & cumulative Subhalo Mass Function (SHMF) with MLE power-law slope $\alpha$,
//!   Poisson uncertainties, dark-subhalo fraction $f_{\rm dark}$, and radial disk-tide depletion
//!   $N_{\rm hydro}/N_{\rm DMO}(r/R_{200})$ compared against Springel et al. (2008, Aquarius),
//!   Garrison-Kimmel et al. (2014, ELVIS), and TNG50-1 benchmarks.
//! - Satellite stellar mass & V-band luminosity functions $N(>M_\star)$ and $N(<M_V)$ compared
//!   against Milky Way (Drlica-Wagner+2020), M31/PAndAS (McConnachie 2012), and SAGA Survey
//!   DR2/DR3 (Mao+2021/2024) 101-host median & 16th–84th percentile scatter envelopes, plus
//!   Moster et al. (2013) / Behroozi et al. (2019) SHMR tracks.
//! - Too-Big-to-Fail (Boylan-Kolchin et al. 2011, 2012) circular velocity profiles $V_c(r)$
//!   (cuspy NFW & Read+2016 baryonic-cored NFW) evaluated against digitized $(r_{1/2}, V_{1/2})$
//!   kinematics of the 9 classical Milky Way dSphs (Wolf et al. 2010), with automatic massive-failure
//!   counting and DMO vs. Baryonic suppression metrics.
//! - 3D Planes of Satellites (Pawlowski et al. 2014): exact 3x3 symmetric Tensor-of-Inertia (ToI)
//!   Jacobi eigendecomposition ($c/a$, $b/a$, best-fit plane normal $\hat{\mathbf{n}}$, RMS
//!   orthogonal height $\Delta_{\rm rms}$), orbital angular-momentum pole coherence ($\Delta_{\rm std}$,
//!   co-rotating fraction, Aitoff sky coordinates), and 1,000-realization `rayon`-parallelized
//!   isotropic Monte Carlo null hypothesis $p$-values.
//! - CSV and ApJ `deluxetable` LaTeX exporters.

use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::f64::consts::{LN_10, PI};
use std::fmt::Write as _;
use std::time::Instant;

/// Dimensionless NFW radius $x_{\max} = R_{\max} / r_s$ where $V_c(r)$ peaks.
pub const NFW_X_MAX: f64 = 2.162_581_587_064_61;
/// NFW enclosed-mass function $f(x_{\max}) = \ln(1 + x_{\max}) - x_{\max}/(1 + x_{\max})$.
pub const NFW_F_XMAX: f64 = 0.467_589_456_736_79;
/// Default number of isotropic Monte Carlo realizations for 3D plane-of-satellites $p$-values.
pub const DEFAULT_MC_REALIZATIONS: usize = 1000;
/// Maximum permitted MC realizations per request (prevents DoS).
pub const MAX_MC_REALIZATIONS: usize = 5000;
/// Canonical Boylan-Kolchin+2011/2012 Too-Big-to-Fail massive subhalo threshold (km/s).
pub const TBTF_VMAX_THRESHOLD_KMS: f64 = 30.0;
/// Plotting threshold for massive subhalo $V_c(r)$ curves (km/s).
pub const TBTF_PLOT_VMAX_MIN_KMS: f64 = 25.0;

// ============================================================================
// Deterministic Fast PRNG (SplitMix64 + Xoshiro256**)
// ============================================================================

#[inline]
fn splitmix64_mix(mut z: u64) -> u64 {
    z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    z ^ (z >> 31)
}

#[derive(Clone, Debug)]
struct FastRng {
    s: [u64; 4],
}

impl FastRng {
    fn from_seed(mut seed: u64) -> Self {
        let mut next_sm = || {
            seed = seed.wrapping_add(0x9e37_79b9_7f4a_7c15);
            splitmix64_mix(seed)
        };
        Self {
            s: [next_sm(), next_sm(), next_sm(), next_sm()],
        }
    }

    /// Derive an independent deterministic `xoshiro256**` stream for Monte Carlo `trial`,
    /// passing `(seed, trial)` through a non-linear SplitMix64 mixer so even `seed == 0`
    /// never produces overlapping 64-bit state words across adjacent trials.
    fn for_trial(seed: u64, trial: usize) -> Self {
        let mixed = splitmix64_mix(
            seed.wrapping_add((trial as u64 + 1).wrapping_mul(0xbf58_476d_1ce4_e5b9)),
        );
        Self::from_seed(mixed)
    }

    #[inline]
    fn next_u64(&mut self) -> u64 {
        let result = (self.s[1].wrapping_mul(5)).rotate_left(7).wrapping_mul(9);
        let t = self.s[1] << 17;
        self.s[2] ^= self.s[0];
        self.s[3] ^= self.s[1];
        self.s[1] ^= self.s[2];
        self.s[0] ^= self.s[3];
        self.s[2] ^= t;
        self.s[3] = self.s[3].rotate_left(45);
        result
    }

    /// Uniform float in $(0, 1)$.
    #[inline]
    fn uniform_open(&mut self) -> f64 {
        let u = (self.next_u64() >> 11) as f64 * (1.0 / ((1u64 << 53) as f64));
        u.clamp(1e-12, 1.0 - 1e-12)
    }

    /// Standard normal $\mathcal{N}(0, 1)$ via Box–Muller transform.
    #[inline]
    fn normal(&mut self) -> f64 {
        let u1 = self.uniform_open();
        let u2 = self.uniform_open();
        (-2.0 * u1.ln()).sqrt() * (2.0 * PI * u2).cos()
    }

    /// Uniformly distributed unit vector on $S^2$.
    #[inline]
    fn unit_sphere(&mut self) -> [f64; 3] {
        let z = 2.0 * self.uniform_open() - 1.0;
        let phi = 2.0 * PI * self.uniform_open();
        let r_xy = (1.0 - z * z).max(0.0).sqrt();
        [r_xy * phi.cos(), r_xy * phi.sin(), z]
    }
}

// ============================================================================
// Public Configuration & Domain Types
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SubstructurePreset {
    MilkyWayTng50,
    M31ElvisPair,
    Fire2BaryonicVsDmo,
    SagaAnalog,
}

impl SubstructurePreset {
    pub fn from_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().replace('-', "_").as_str() {
            "milky_way_tng50" | "mw_tng50" | "milky_way" | "tng50" | "mw" => {
                Some(Self::MilkyWayTng50)
            }
            "m31_elvis_pair" | "m31_elvis" | "m31" | "elvis" | "andromeda" => {
                Some(Self::M31ElvisPair)
            }
            "fire2_baryonic_vs_dmo" | "fire2" | "fire" | "latte" | "baryonic_vs_dmo" => {
                Some(Self::Fire2BaryonicVsDmo)
            }
            "saga_analog" | "saga" | "saga_dr3" => Some(Self::SagaAnalog),
            _ => None,
        }
    }

    pub fn id(self) -> &'static str {
        match self {
            Self::MilkyWayTng50 => "milky_way_tng50",
            Self::M31ElvisPair => "m31_elvis_pair",
            Self::Fire2BaryonicVsDmo => "fire2_baryonic_vs_dmo",
            Self::SagaAnalog => "saga_analog",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::MilkyWayTng50 => "Model: Milky Way + TNG50",
            Self::M31ElvisPair => "Model: M31 / ELVIS Pair",
            Self::Fire2BaryonicVsDmo => "Model: FIRE-2 Baryonic vs DMO",
            Self::SagaAnalog => "Model: SAGA Survey Analog",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PhysicsMode {
    Baryonic,
    Dmo,
}

impl PhysicsMode {
    pub fn from_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "baryonic" | "hydro" | "fire2" | "tng50" | "baryons" => Some(Self::Baryonic),
            "dmo" | "dark_matter_only" | "dark" | "nbody" => Some(Self::Dmo),
            _ => None,
        }
    }

    pub fn id(self) -> &'static str {
        match self {
            Self::Baryonic => "baryonic",
            Self::Dmo => "dmo",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Baryonic => "Baryonic (Hydro + Disk Tide)",
            Self::Dmo => "Dark-Matter-Only (DMO)",
        }
    }
}

/// Optional user-supplied subhalo input for analyzing custom catalogs.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SubhaloInput {
    pub id: u32,
    pub name: String,
    pub m_sub_msun: f64,
    #[serde(default)]
    pub m_peak_msun: Option<f64>,
    #[serde(default)]
    pub m_star_msun: f64,
    #[serde(default)]
    pub m_v_mag: Option<f64>,
    pub v_max_kms: f64,
    pub r_max_kpc: f64,
    #[serde(default)]
    pub r_half_kpc: Option<f64>,
    pub pos_kpc: [f64; 3],
    #[serde(default)]
    pub vel_kms: [f64; 3],
    #[serde(default)]
    pub is_quenched: Option<bool>,
    #[serde(default)]
    pub core_factor: Option<f64>,
}

/// Request payload for `analyze_substructure`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SubstructureRequest {
    pub preset: SubstructurePreset,
    pub physics_mode: PhysicsMode,
    pub n_mc: usize,
    pub seed: u64,
    pub host_m200_msun: Option<f64>,
    pub host_r200_kpc: Option<f64>,
    pub custom_subhalos: Option<Vec<SubhaloInput>>,
}

impl Default for SubstructureRequest {
    fn default() -> Self {
        Self {
            preset: SubstructurePreset::MilkyWayTng50,
            physics_mode: PhysicsMode::Baryonic,
            n_mc: DEFAULT_MC_REALIZATIONS,
            seed: 45_2026,
            host_m200_msun: None,
            host_r200_kpc: None,
            custom_subhalos: None,
        }
    }
}

/// Complete enriched record for one subhalo / satellite.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SubhaloRecord {
    pub id: u32,
    pub name: String,
    pub m_sub_msun: f64,
    pub m_peak_msun: f64,
    pub mu_ratio: f64,
    pub m_star_msun: f64,
    pub m_v_mag: Option<f64>,
    pub v_max_kms: f64,
    pub r_max_kpc: f64,
    pub r_half_kpc: f64,
    pub v_half_kms: f64,
    pub pos_kpc: [f64; 3],
    pub vel_kms: [f64; 3],
    pub r_3d_kpc: f64,
    pub r_over_r200: f64,
    pub is_luminous: bool,
    pub is_quenched: bool,
    pub is_massive_failure: bool,
    pub core_factor: f64,
}

// ============================================================================
// SHMF, Luminosity Function, TBTF, 3D Plane & Radial Result Structs
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShmfBin {
    pub log10_mu_center: f64,
    pub log10_mu_min: f64,
    pub log10_mu_max: f64,
    pub count_diff: usize,
    pub dn_dlog10_mu: f64,
    pub dn_dlog10_mu_err: f64,
    pub count_cum: usize,
    pub count_cum_err: f64,
    pub f_luminous: f64,
    pub f_dark: f64,
    pub f_luminous_lo: f64,
    pub f_luminous_hi: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BenchmarkCurvePoint {
    pub x: f64,
    pub y: f64,
    pub y_lo: Option<f64>,
    pub y_hi: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShmfResult {
    pub n_total_subhalos: usize,
    pub n_luminous: usize,
    pub n_dark: usize,
    pub f_dark_overall: f64,
    pub alpha_mle: f64,
    pub alpha_err: f64,
    pub mu_min_fit: f64,
    pub mu_max_fit: f64,
    pub norm_cum_at_1e3: f64,
    pub bins: Vec<ShmfBin>,
    pub aquarius_curve: Vec<BenchmarkCurvePoint>,
    pub elvis_curve: Vec<BenchmarkCurvePoint>,
    pub tng50_curve: Vec<BenchmarkCurvePoint>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SatLfPoint {
    pub log10_mstar: f64,
    pub n_cum: usize,
    pub n_cum_err: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SatMvPoint {
    pub m_v: f64,
    pub n_cum: usize,
    pub n_cum_err: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShmrPoint {
    pub log10_mpeak: f64,
    pub log10_mstar_moster13: f64,
    pub log10_mstar_behroozi19: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SatelliteLfResult {
    pub n_bright_saga: usize,
    pub n_classical_mw_like: usize,
    pub mstar_cum: Vec<SatLfPoint>,
    pub mv_cum: Vec<SatMvPoint>,
    pub mw_mstar_benchmark: Vec<BenchmarkCurvePoint>,
    pub m31_mstar_benchmark: Vec<BenchmarkCurvePoint>,
    pub saga_mstar_envelope: Vec<BenchmarkCurvePoint>,
    pub mw_mv_benchmark: Vec<BenchmarkCurvePoint>,
    pub m31_mv_benchmark: Vec<BenchmarkCurvePoint>,
    pub saga_mv_envelope: Vec<BenchmarkCurvePoint>,
    pub shmr_tracks: Vec<ShmrPoint>,
}

/// Classical Milky Way dSph kinematic constraint (Wolf+2010; Boylan-Kolchin+2011).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClassicalDsphPoint {
    pub name: String,
    pub r_half_kpc: f64,
    pub v_half_kms: f64,
    pub v_half_err_kms: f64,
    pub log10_mstar: f64,
    pub m_v_mag: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SubhaloVcCurve {
    pub subhalo_id: u32,
    pub name: String,
    pub v_max_kms: f64,
    pub r_max_kpc: f64,
    pub r_half_kpc: f64,
    pub v_half_kms: f64,
    pub core_factor: f64,
    pub is_luminous: bool,
    pub is_massive_failure: bool,
    pub r_grid_kpc: Vec<f64>,
    pub vc_kms: Vec<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VmaxFuncPoint {
    pub v_max_kms: f64,
    pub n_cum: usize,
    pub n_cum_dmo_ref: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TbtfResult {
    pub v_max_threshold_kms: f64,
    pub n_above_25_kms: usize,
    pub n_above_30_kms: usize,
    pub n_massive_failures: usize,
    pub n_massive_failures_dmo_ref: usize,
    pub n_massive_failures_baryonic_ref: usize,
    pub baryonic_suppression_fraction: f64,
    pub classical_dsphs: Vec<ClassicalDsphPoint>,
    pub subhalo_curves: Vec<SubhaloVcCurve>,
    pub vmax_function: Vec<VmaxFuncPoint>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SatellitePlanePoint {
    pub subhalo_id: u32,
    pub name: String,
    pub pos_kpc: [f64; 3],
    pub vel_kms: [f64; 3],
    pub proj_major_kpc: f64,
    pub proj_inter_kpc: f64,
    pub proj_minor_kpc: f64,
    pub pole_lon_deg: f64,
    pub pole_lat_deg: f64,
    #[serde(default)]
    pub has_valid_pole: bool,
    pub is_corotating: bool,
    pub log10_mstar: f64,
    pub v_max_kms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McHistBin {
    pub ca_center: f64,
    pub count: usize,
    pub fraction: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlaneOfSatellitesResult {
    pub n_satellites_used: usize,
    pub c_over_a: f64,
    pub b_over_a: f64,
    pub c_over_a_reduced: f64,
    pub b_over_a_reduced: f64,
    pub delta_rms_kpc: f64,
    pub plane_normal: [f64; 3],
    pub major_axis: [f64; 3],
    pub inter_axis: [f64; 3],
    pub mean_orbital_pole: [f64; 3],
    pub pole_alignment_deg: f64,
    pub pole_dispersion_deg: f64,
    pub f_corotating: f64,
    pub n_mc: usize,
    pub p_value_ca: f64,
    pub p_value_poles: f64,
    pub mc_ca_median: f64,
    pub mc_ca_p05: f64,
    pub mc_ca_p95: f64,
    pub mc_ca_histogram: Vec<McHistBin>,
    pub satellites: Vec<SatellitePlanePoint>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RadialSubstructureBin {
    pub r_over_r200_center: f64,
    pub r_over_r200_min: f64,
    pub r_over_r200_max: f64,
    pub n_subhalos: usize,
    pub n_dmo_ref: usize,
    pub depletion_ratio_hydro_over_dmo: f64,
    pub cumulative_fraction: f64,
    pub n_luminous: usize,
    pub n_quenched: usize,
    pub f_quenched: f64,
    pub f_quenched_lo: f64,
    pub f_quenched_hi: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SubstructureBenchmarks {
    pub classical_dsphs: Vec<ClassicalDsphPoint>,
    pub aquarius_shmf: Vec<BenchmarkCurvePoint>,
    pub elvis_shmf: Vec<BenchmarkCurvePoint>,
    pub tng50_shmf: Vec<BenchmarkCurvePoint>,
    pub mw_mstar_lf: Vec<BenchmarkCurvePoint>,
    pub m31_mstar_lf: Vec<BenchmarkCurvePoint>,
    pub saga_mstar_envelope: Vec<BenchmarkCurvePoint>,
    pub mw_mv_lf: Vec<BenchmarkCurvePoint>,
    pub m31_mv_lf: Vec<BenchmarkCurvePoint>,
    pub saga_mv_envelope: Vec<BenchmarkCurvePoint>,
    pub shmr_tracks: Vec<ShmrPoint>,
    pub provenance: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SubstructureAnalysisResult {
    pub preset: String,
    pub preset_label: String,
    pub physics_mode: String,
    pub physics_mode_label: String,
    pub host_m200_msun: f64,
    pub host_r200_kpc: f64,
    pub shmf: ShmfResult,
    pub satellite_lf: SatelliteLfResult,
    pub tbtf: TbtfResult,
    pub planes: PlaneOfSatellitesResult,
    pub radial_bins: Vec<RadialSubstructureBin>,
    pub f_quenched_overall: f64,
    pub inner_depletion_ratio: f64,
    pub subhalos_table: Vec<SubhaloRecord>,
    pub provenance: String,
    pub elapsed_ms: f64,
}

// ============================================================================
// Astrophysical Models & Observational Reference Tables
// ============================================================================

/// Digitized kinematics of the 9 classical Milky Way dSph satellites
/// (Wolf et al. 2010, MNRAS 406, 1220; Boylan-Kolchin et al. 2011, MNRAS 415, L40).
pub fn classical_mw_dsphs() -> Vec<ClassicalDsphPoint> {
    vec![
        ClassicalDsphPoint {
            name: "Fornax".into(),
            r_half_kpc: 0.944,
            v_half_kms: 17.8,
            v_half_err_kms: 1.4,
            log10_mstar: 7.31,
            m_v_mag: -13.4,
        },
        ClassicalDsphPoint {
            name: "Sculptor".into(),
            r_half_kpc: 0.375,
            v_half_kms: 16.1,
            v_half_err_kms: 1.1,
            log10_mstar: 6.36,
            m_v_mag: -11.1,
        },
        ClassicalDsphPoint {
            name: "Leo I".into(),
            r_half_kpc: 0.388,
            v_half_kms: 15.7,
            v_half_err_kms: 1.6,
            log10_mstar: 6.74,
            m_v_mag: -12.0,
        },
        ClassicalDsphPoint {
            name: "Leo II".into(),
            r_half_kpc: 0.233,
            v_half_kms: 11.4,
            v_half_err_kms: 1.4,
            log10_mstar: 5.87,
            m_v_mag: -9.8,
        },
        ClassicalDsphPoint {
            name: "Draco".into(),
            r_half_kpc: 0.291,
            v_half_kms: 16.1,
            v_half_err_kms: 2.2,
            log10_mstar: 5.46,
            m_v_mag: -8.8,
        },
        ClassicalDsphPoint {
            name: "Ursa Minor".into(),
            r_half_kpc: 0.588,
            v_half_kms: 19.6,
            v_half_err_kms: 2.4,
            log10_mstar: 5.46,
            m_v_mag: -8.8,
        },
        ClassicalDsphPoint {
            name: "Carina".into(),
            r_half_kpc: 0.334,
            v_half_kms: 11.1,
            v_half_err_kms: 1.2,
            log10_mstar: 5.58,
            m_v_mag: -9.1,
        },
        ClassicalDsphPoint {
            name: "Sextans".into(),
            r_half_kpc: 1.019,
            v_half_kms: 12.1,
            v_half_err_kms: 1.5,
            log10_mstar: 5.64,
            m_v_mag: -9.3,
        },
        ClassicalDsphPoint {
            name: "Sagittarius".into(),
            r_half_kpc: 1.560,
            v_half_kms: 19.8,
            v_half_err_kms: 2.5,
            log10_mstar: 7.32,
            m_v_mag: -13.5,
        },
    ]
}

/// Evaluate an NFW (or Read+2016 baryonic-cored NFW) circular velocity $V_c(r)$ in km/s,
/// parameterized by maximum circular velocity $V_{\max}$ (km/s), peak radius $R_{\max}$ (kpc),
/// and dimensionless baryonic core ratio `core_factor` $= r_c / r_s \ge 0$.
#[inline]
pub fn subhalo_vc_kms(r_kpc: f64, v_max_kms: f64, r_max_kpc: f64, core_factor: f64) -> f64 {
    if !r_kpc.is_finite() || r_kpc <= 0.0 || v_max_kms <= 0.0 || r_max_kpc <= 0.0 {
        return 0.0;
    }
    let r_s = r_max_kpc / NFW_X_MAX;
    let x = r_kpc / r_s;
    let fx = crate::profiles::nfw_mass_fn(x);
    let vc_nfw_sq = v_max_kms * v_max_kms * (NFW_X_MAX / x) * (fx / NFW_F_XMAX);
    let vc_nfw = vc_nfw_sq.max(0.0).sqrt();
    if core_factor <= 1e-4 {
        return vc_nfw;
    }
    // Read, Agertz & Collins (2016) coreNFW enclosed-mass suppression: M_cNFW = M_NFW * tanh(r/r_c)^n
    let r_c = core_factor * r_s;
    let suppress = (r_kpc / r_c).tanh().max(0.0).sqrt();
    vc_nfw * suppress
}

/// Check if a subhalo is a Too-Big-to-Fail "massive failure" relative to the 9 classical MW dSphs
/// (Boylan-Kolchin et al. 2011, 2012):
/// 1. Peak circular velocity exceeds `TBTF_VMAX_THRESHOLD_KMS` ($30\,\mathrm{km\,s^{-1}}$), AND
/// 2. Its circular velocity profile $V_c(r)$ exceeds $V_{1/2} + \sigma_{V_{1/2}}$ at EVERY
///    classical MW dSph half-light radius $r_{1/2}$ (i.e. too dense to host any observed dSph).
pub fn is_tbtf_massive_failure(
    v_max_kms: f64,
    r_max_kpc: f64,
    core_factor: f64,
    dsphs: &[ClassicalDsphPoint],
) -> bool {
    if v_max_kms < TBTF_VMAX_THRESHOLD_KMS || dsphs.is_empty() {
        return false;
    }
    dsphs.iter().all(|d| {
        let vc = subhalo_vc_kms(d.r_half_kpc, v_max_kms, r_max_kpc, core_factor);
        vc > d.v_half_kms + d.v_half_err_kms
    })
}

/// Moster, Naab & White (2013) $z = 0$ Stellar-to-Halo Mass Relation (extrapolated to dwarfs).
pub fn shmr_moster13_mstar(m_peak_msun: f64) -> f64 {
    // 10^11.590 exact inverse
    const INV_M1: f64 = 2.570_395_782_768_864_7e-12;
    const TWO_N_NORM: f64 = 2.0 * 0.0351;
    const BETA: f64 = 1.376;
    const GAMMA: f64 = 0.608;
    let ratio = (m_peak_msun * INV_M1).max(1e-8);
    let ln_r = ratio.ln();
    let eff = TWO_N_NORM / ((-BETA * ln_r).exp() + (GAMMA * ln_r).exp());
    (eff * m_peak_msun).max(1.0)
}

/// Behroozi et al. (2019) UniverseMachine $z = 0$ SHMR approximation for dwarf-to-$L_*$ halos.
pub fn shmr_behroozi19_mstar(m_peak_msun: f64) -> f64 {
    let log_m = m_peak_msun.max(1e6).log10();
    const LOG_M1: f64 = 11.80;
    const LOG_EPS: f64 = -1.435;
    const ALPHA: f64 = 1.96;
    const BETA: f64 = 0.44;
    const DELTA: f64 = 0.39;
    let x = log_m - LOG_M1;
    let x_ln10 = x * LN_10;
    // Steep low-mass slope (~1.95) smoothly rolling over around M1
    let term1 = -(((-ALPHA * x_ln10).exp() + (-BETA * x_ln10).exp()).log10());
    let term2 = DELTA * (x.exp().ln_1p()).powf(1.2) / (1.0 + (-x_ln10).exp().exp());
    let log_ms = (LOG_EPS + LOG_M1) + term1 + term2;
    (log_ms.clamp(2.0, 12.5) * LN_10).exp()
}

/// Convert stellar mass $M_*$ to approximate absolute V-band magnitude $M_V$
/// using $M_{V,\odot} = 4.83$ and a mass-dependent $M_*/L_V \in [1.2, 2.2]$ for dwarfs.
#[inline]
pub fn mstar_to_mv(m_star_msun: f64) -> f64 {
    let log_ms = m_star_msun.max(10.0).log10();
    let ml_v = (1.35 + 0.14 * (log_ms - 5.0).clamp(0.0, 5.0)).clamp(1.2, 2.4);
    let l_v_lsun = (m_star_msun / ml_v).max(1.0);
    4.83 - 2.5 * l_v_lsun.log10()
}

/// Wilson score 68% confidence interval for a binomial fraction $k/n$.
fn wilson_ci68(k: usize, n: usize) -> (f64, f64, f64) {
    if n == 0 {
        return (0.0, 0.0, 0.0);
    }
    let nf = n as f64;
    let p = (k as f64) / nf;
    let z = 1.0; // 68% CI
    let z2 = z * z;
    let denom = 1.0 + z2 / nf;
    let center = (p + z2 / (2.0 * nf)) / denom;
    let half = (z * (p * (1.0 - p) / nf + z2 / (4.0 * nf * nf)).sqrt()) / denom;
    (p, (center - half).clamp(0.0, 1.0), (center + half).clamp(0.0, 1.0))
}

/// Springel et al. (2008) Aquarius DMO universal cumulative SHMF $N(>\mu) = 0.032\,\mu^{-0.90}$.
fn build_shmf_benchmarks() -> (
    Vec<BenchmarkCurvePoint>,
    Vec<BenchmarkCurvePoint>,
    Vec<BenchmarkCurvePoint>,
) {
    let mut aquarius = Vec::with_capacity(29);
    let mut elvis = Vec::with_capacity(29);
    let mut tng50 = Vec::with_capacity(29);
    for i in 0..=28 {
        let log_mu = -5.0 + (i as f64) * (4.0 / 28.0); // [-5.0, -1.0]
        let ln_mu = log_mu * LN_10;
        let mu_m090 = (-0.90 * ln_mu).exp();
        let aq = 0.032 * mu_m090;
        aquarius.push(BenchmarkCurvePoint {
            x: log_mu,
            y: aq,
            y_lo: Some(aq * 0.80),
            y_hi: Some(aq * 1.25),
        });
        let el = 0.036 * mu_m090;
        elvis.push(BenchmarkCurvePoint {
            x: log_mu,
            y: el,
            y_lo: Some(el * 0.72),
            y_hi: Some(el * 1.38),
        });
        // TNG50-1 baryonic disk-stripped normalization (Engler et al. 2021)
        let tng = 0.020 * (-0.88 * ln_mu).exp();
        tng50.push(BenchmarkCurvePoint {
            x: log_mu,
            y: tng,
            y_lo: Some(tng * 0.70),
            y_hi: Some(tng * 1.35),
        });
    }
    (aquarius, elvis, tng50)
}

/// Built-in Milky Way (Drlica-Wagner+20), M31 (McConnachie 2012), and SAGA DR3 (Mao+2024)
/// cumulative satellite stellar mass functions $N(>M_*)$ and V-band luminosity functions $N(<M_V)$.
#[allow(clippy::type_complexity)]
fn build_satellite_lf_benchmarks() -> (
    Vec<BenchmarkCurvePoint>,
    Vec<BenchmarkCurvePoint>,
    Vec<BenchmarkCurvePoint>,
    Vec<BenchmarkCurvePoint>,
    Vec<BenchmarkCurvePoint>,
    Vec<BenchmarkCurvePoint>,
    Vec<ShmrPoint>,
) {
    // Cumulative N(>M_*) at fixed log10(M_*/Msun) grid points
    let mw_mstar = vec![
        (5.0, 26.0),
        (5.5, 16.0),
        (6.0, 11.0),
        (6.5, 7.0),
        (7.0, 5.0),
        (7.5, 3.0),
        (8.0, 2.0),
        (8.5, 2.0),
        (9.0, 1.0),
        (9.5, 1.0),
    ]
    .into_iter()
    .map(|(x, y)| BenchmarkCurvePoint {
        x,
        y,
        y_lo: None,
        y_hi: None,
    })
    .collect();

    let m31_mstar = vec![
        (5.0, 38.0),
        (5.5, 27.0),
        (6.0, 19.0),
        (6.5, 13.0),
        (7.0, 9.0),
        (7.5, 7.0),
        (8.0, 5.0),
        (8.5, 4.0),
        (9.0, 2.0),
        (9.5, 1.0),
    ]
    .into_iter()
    .map(|(x, y)| BenchmarkCurvePoint {
        x,
        y,
        y_lo: None,
        y_hi: None,
    })
    .collect();

    // SAGA Survey DR2/DR3 (Mao+2021, 2024 — 101 MW-mass hosts, median + 16–84% envelope)
    // Complete down to log10(M_*/Msun) ~ 6.75 (M_r < -12.3), extrapolated below for visual context
    let saga_mstar = vec![
        (6.5, 6.8, 3.5, 11.2),
        (6.75, 5.6, 2.8, 9.4),
        (7.0, 4.5, 2.1, 7.8),
        (7.5, 3.1, 1.3, 5.6),
        (8.0, 2.0, 0.7, 3.9),
        (8.5, 1.2, 0.3, 2.5),
        (9.0, 0.6, 0.1, 1.5),
        (9.5, 0.3, 0.05, 0.9),
    ]
    .into_iter()
    .map(|(x, y, lo, hi)| BenchmarkCurvePoint {
        x,
        y,
        y_lo: Some(lo),
        y_hi: Some(hi),
    })
    .collect();

    // Cumulative N(<M_V)
    let mw_mv = vec![
        (-18.5, 1.0),
        (-16.5, 2.0),
        (-13.5, 4.0),
        (-12.0, 6.0),
        (-11.0, 8.0),
        (-9.5, 10.0),
        (-8.5, 13.0),
        (-7.0, 21.0),
        (-5.5, 34.0),
    ]
    .into_iter()
    .map(|(x, y)| BenchmarkCurvePoint {
        x,
        y,
        y_lo: None,
        y_hi: None,
    })
    .collect();

    let m31_mv = vec![
        (-18.5, 1.0),
        (-16.5, 3.0),
        (-14.5, 6.0),
        (-12.5, 10.0),
        (-10.5, 16.0),
        (-9.0, 24.0),
        (-7.5, 34.0),
        (-6.0, 46.0),
    ]
    .into_iter()
    .map(|(x, y)| BenchmarkCurvePoint {
        x,
        y,
        y_lo: None,
        y_hi: None,
    })
    .collect();

    let saga_mv = vec![
        (-18.5, 0.5, 0.1, 1.4),
        (-17.0, 1.1, 0.3, 2.4),
        (-15.5, 2.1, 0.8, 4.1),
        (-14.0, 3.4, 1.5, 6.1),
        (-12.5, 5.1, 2.5, 8.7),
        (-11.5, 6.4, 3.3, 10.8),
    ]
    .into_iter()
    .map(|(x, y, lo, hi)| BenchmarkCurvePoint {
        x,
        y,
        y_lo: Some(lo),
        y_hi: Some(hi),
    })
    .collect();

    let shmr_tracks = (0..=20)
        .map(|i| {
            let log_mp = 8.0 + (i as f64) * 0.2; // 10^8 to 10^12 Msun
            let mp = 10f64.powf(log_mp);
            ShmrPoint {
                log10_mpeak: log_mp,
                log10_mstar_moster13: shmr_moster13_mstar(mp).log10(),
                log10_mstar_behroozi19: shmr_behroozi19_mstar(mp).log10(),
            }
        })
        .collect();

    (
        mw_mstar, m31_mstar, saga_mstar, mw_mv, m31_mv, saga_mv, shmr_tracks,
    )
}

/// Return all built-in observational & cosmological benchmarks for `GET /api/substructure/benchmarks`.
pub fn get_substructure_benchmarks() -> SubstructureBenchmarks {
    let (aquarius_shmf, elvis_shmf, tng50_shmf) = build_shmf_benchmarks();
    let (mw_mstar_lf, m31_mstar_lf, saga_mstar_envelope, mw_mv_lf, m31_mv_lf, saga_mv_envelope, shmr_tracks) =
        build_satellite_lf_benchmarks();
    SubstructureBenchmarks {
        classical_dsphs: classical_mw_dsphs(),
        aquarius_shmf,
        elvis_shmf,
        tng50_shmf,
        mw_mstar_lf,
        m31_mstar_lf,
        saga_mstar_envelope,
        mw_mv_lf,
        m31_mv_lf,
        saga_mv_envelope,
        shmr_tracks,
        provenance: "Springel+08 (Aquarius), Wolf+10, Boylan-Kolchin+11/12, McConnachie (2012), Moster+13, Garrison-Kimmel+14 (ELVIS), Pawlowski+14, Behroozi+19, Drlica-Wagner+20, Engler+21 (TNG50), Mao+21/24 (SAGA DR2/DR3)".into(),
    }
}

// ============================================================================
// Synthetic Cosmological Host + Subhalo Generator
// ============================================================================

struct PresetParams {
    host_m200_msun: f64,
    host_r200_kpc: f64,
    n_base_dmo: usize,
    alpha_true: f64,
    mu_min: f64,
    mu_max: f64,
    /// Planar fraction for bright satellites (0 = isotropic, 1 = strongly planar)
    plane_fraction: f64,
    /// Thinness sigma_z / r for planar satellites
    plane_thickness_frac: f64,
    /// Fraction of planar satellites co-rotating with plane normal
    corot_prob: f64,
    /// Plane normal orientation (unit vector)
    plane_normal: [f64; 3],
    /// Baryonic disk tidal stripping strength in inner halo
    disk_depletion_strength: f64,
    /// Baryonic core strength r_c / r_s for massive dwarfs (10^9 - 10^10.8 Msun)
    baryonic_core_strength: f64,
    /// Base quenched fraction modifier (lower for SAGA, higher for MW/M31)
    quenched_boost: f64,
}

fn preset_params(preset: SubstructurePreset) -> PresetParams {
    match preset {
        SubstructurePreset::MilkyWayTng50 => PresetParams {
            host_m200_msun: 1.20e12,
            host_r200_kpc: 220.0,
            n_base_dmo: 155,
            alpha_true: 1.90,
            mu_min: 1.0e-4,
            mu_max: 0.085,
            plane_fraction: 0.80,
            plane_thickness_frac: 0.13,
            corot_prob: 0.85,
            plane_normal: normalize3([0.16, 0.94, 0.30]),
            disk_depletion_strength: 0.52,
            baryonic_core_strength: 0.58,
            quenched_boost: 0.12,
        },
        SubstructurePreset::M31ElvisPair => PresetParams {
            host_m200_msun: 1.60e12,
            host_r200_kpc: 250.0,
            n_base_dmo: 195,
            alpha_true: 1.90,
            mu_min: 1.0e-4,
            mu_max: 0.095,
            plane_fraction: 0.85,
            plane_thickness_frac: 0.10,
            corot_prob: 0.88,
            plane_normal: normalize3([0.78, -0.35, 0.52]),
            disk_depletion_strength: 0.44,
            baryonic_core_strength: 0.48,
            quenched_boost: 0.16,
        },
        SubstructurePreset::Fire2BaryonicVsDmo => PresetParams {
            host_m200_msun: 1.10e12,
            host_r200_kpc: 215.0,
            n_base_dmo: 160,
            alpha_true: 1.90,
            mu_min: 1.0e-4,
            mu_max: 0.075,
            plane_fraction: 0.58,
            plane_thickness_frac: 0.21,
            corot_prob: 0.72,
            plane_normal: normalize3([-0.24, 0.62, 0.75]),
            disk_depletion_strength: 0.72, // Strong Latte/FIRE-2 central disk destruction
            baryonic_core_strength: 0.92,  // Strong bursty-feedback core formation eliminating TBTF
            quenched_boost: 0.06,
        },
        SubstructurePreset::SagaAnalog => PresetParams {
            host_m200_msun: 1.35e12,
            host_r200_kpc: 230.0,
            n_base_dmo: 150,
            alpha_true: 1.89,
            mu_min: 1.0e-4,
            mu_max: 0.080,
            plane_fraction: 0.12, // Nearly isotropic SAGA host
            plane_thickness_frac: 0.45,
            corot_prob: 0.54,
            plane_normal: normalize3([0.35, -0.70, 0.62]),
            disk_depletion_strength: 0.48,
            baryonic_core_strength: 0.62,
            quenched_boost: -0.26, // SAGA satellites are predominantly star-forming!
        },
    }
}

/// Generate a physically realistic, deterministic synthetic subhalo population for a given
/// preset and physics mode (DMO vs Baryonic), along with the matched DMO baseline for exact
/// $N_{\rm hydro}/N_{\rm DMO}(r/R_{200})$ and TBTF comparison.
pub fn generate_synthetic_subhalos(
    preset: SubstructurePreset,
    mode: PhysicsMode,
    seed: u64,
    host_m200_override: Option<f64>,
    host_r200_override: Option<f64>,
) -> (f64, f64, Vec<SubhaloRecord>) {
    let p = preset_params(preset);
    let m_host = host_m200_override
        .filter(|v| v.is_finite() && *v > 1e9)
        .unwrap_or(p.host_m200_msun);
    let r_host = host_r200_override
        .filter(|v| v.is_finite() && *v > 20.0)
        .unwrap_or(p.host_r200_kpc);

    let dsphs = classical_mw_dsphs();
    let mut rng = FastRng::from_seed(seed ^ (preset as u64 + 1).wrapping_mul(0x517c_c1b7_2722_0a95));

    // Build orthonormal basis for the preferred satellite plane
    let n_hat = p.plane_normal;
    let ref_v = if n_hat[2].abs() < 0.85 {
        [0.0, 0.0, 1.0]
    } else {
        [1.0, 0.0, 0.0]
    };
    let e1 = normalize3(cross3(ref_v, n_hat));
    let e2 = normalize3(cross3(n_hat, e1));

    // Draw masses from truncated Pareto dN/dmu ~ mu^{-alpha}
    let exp_p = 1.0 - p.alpha_true; // -0.90
    let inv_exp_p = 1.0 / exp_p;
    let lo_p = p.mu_min.powf(exp_p);
    let hi_p = p.mu_max.powf(exp_p);
    let span_p = hi_p - lo_p;

    let mut raw_mus: Vec<f64> = Vec::with_capacity(p.n_base_dmo);
    for _ in 0..p.n_base_dmo {
        let u = rng.uniform_open();
        let mu = (lo_p + u * span_p).powf(inv_exp_p);
        raw_mus.push(mu.clamp(p.mu_min, p.mu_max));
    }
    raw_mus.sort_by(|a, b| b.partial_cmp(a).unwrap_or(std::cmp::Ordering::Equal));

    // Guarantee realistic top-end massive subhalo spectrum for MW/M31/FIRE-2/SAGA
    let top_targets: &[f64] = match preset {
        SubstructurePreset::M31ElvisPair => &[
            0.088, 0.052, 0.031, 0.021, 0.015, 0.0115, 0.0092, 0.0078, 0.0064, 0.0053, 0.0045,
            0.0038,
        ],
        SubstructurePreset::MilkyWayTng50 => &[
            0.075, 0.028, 0.017, 0.0125, 0.0098, 0.0082, 0.0069, 0.0058, 0.0049, 0.0042, 0.0036,
        ],
        SubstructurePreset::Fire2BaryonicVsDmo => &[
            0.062, 0.025, 0.016, 0.0118, 0.0094, 0.0079, 0.0066, 0.0055, 0.0046, 0.0039,
        ],
        SubstructurePreset::SagaAnalog => &[
            0.068, 0.029, 0.018, 0.012, 0.0085, 0.0064, 0.0049, 0.0039, 0.0032,
        ],
    };
    for (idx, &target_mu) in top_targets.iter().enumerate() {
        if idx < raw_mus.len() {
            raw_mus[idx] = target_mu * (1.0 + 0.04 * rng.normal()).clamp(0.88, 1.12);
        }
    }

    let sat_names: &[&str] = match preset {
        SubstructurePreset::MilkyWayTng50 => &[
            "LMC-Analog", "SMC-Analog", "Sgr-Analog", "Fornax-A", "Leo I-A", "Sculptor-A",
            "Ursa Minor-A", "Draco-A", "Carina-A", "Sextans-A", "CVn I-A", "Crater II-A",
            "Antlia II-A", "Leo II-A", "Hercules-A", "Bootes I-A",
        ],
        SubstructurePreset::M31ElvisPair => &[
            "M33-Analog", "M32-Analog", "NGC 205-A", "NGC 147-A", "NGC 185-A", "IC 10-A",
            "And I-A", "And II-A", "And III-A", "And VII-A", "And IX-A", "And XV-A",
            "And XVI-A", "And XXI-A", "And XXIII-A", "And XXV-A",
        ],
        SubstructurePreset::Fire2BaryonicVsDmo => &[
            "m12i-Sat1", "m12i-Sat2", "m12i-Sat3", "m12i-Sat4", "m12i-Sat5", "m12i-Sat6",
            "m12i-Sat7", "m12i-Sat8", "m12i-Sat9", "m12i-Sat10", "m12i-Sat11", "m12i-Sat12",
        ],
        SubstructurePreset::SagaAnalog => &[
            "SAGA-Sat1", "SAGA-Sat2", "SAGA-Sat3", "SAGA-Sat4", "SAGA-Sat5", "SAGA-Sat6",
            "SAGA-Sat7", "SAGA-Sat8", "SAGA-Sat9", "SAGA-Sat10", "SAGA-Sat11", "SAGA-Sat12",
        ],
    };

    let mut out: Vec<SubhaloRecord> = Vec::with_capacity(raw_mus.len());
    let mut kept_id = 1u32;
    let v_circ_host_base = 175.0 * (m_host / 1.2e12).powf(0.33);
    const INV_034: f64 = 1.0 / 0.34;
    const INV_045: f64 = 1.0 / 0.45;
    const INV_055: f64 = 1.0 / 0.55;
    const INV_032: f64 = 1.0 / 0.32;
    const INV_085: f64 = 1.0 / 0.85;
    const INV_4E9: f64 = 1.0 / 4.0e9;
    const INV_35: f64 = 1.0 / 35.0;
    const INV_2P2: f64 = 1.0 / 2.2;

    for (idx, &mu_dmo) in raw_mus.iter().enumerate() {
        // Draw galactocentric radius r/R200 from an Einasto-like subhalo radial profile
        let u_r = rng.uniform_open();
        let r_frac = (0.07 + 0.93 * u_r.powf(0.68)).clamp(0.05, 0.995);
        let r_3d = r_frac * r_host;

        // Draw deterministic survival roll BEFORE mode branching so DMO & Baryonic share RNG stream
        let survival_roll = rng.uniform_open();
        let mass_strip_noise = rng.normal();
        let plane_roll = rng.uniform_open();
        let plane_az = 2.0 * PI * rng.uniform_open();
        let plane_z_gauss = rng.normal();
        let iso_dir = rng.unit_sphere();
        let corot_roll = rng.uniform_open();
        let v_tan_noise = rng.normal();
        let v_rad_noise = rng.normal();
        let v_pol_noise = rng.normal();
        let shmr_scatter = rng.normal();
        let lum_roll = rng.uniform_open();
        let quench_roll = rng.uniform_open();
        let rmax_scatter = rng.normal();
        let rhalf_scatter = rng.normal();

        // Baryonic central disk tidal destruction (Garrison-Kimmel+17; Kelley+19; Engler+21)
        let mut mu_now = mu_dmo;
        if mode == PhysicsMode::Baryonic {
            let p_destroy = p.disk_depletion_strength * (-r_frac * INV_034).exp()
                + 0.14 * p.disk_depletion_strength * (1.0 - r_frac);
            // Keep the top 2 LMC/SMC-scale satellites intact if r > 0.12
            let protect_bright = idx < 2 && r_frac > 0.12;
            if !protect_bright && survival_roll < p_destroy.clamp(0.0, 0.88) {
                continue;
            }
            // Tidal mass stripping factor in baryonic potential
            let strip = (1.0 - 0.36 * p.disk_depletion_strength * (-r_frac * INV_045).exp()
                + 0.05 * mass_strip_noise)
                .clamp(0.45, 1.0);
            mu_now = (mu_dmo * strip).max(p.mu_min * 0.6);
        }

        let m_sub = mu_now * m_host;
        // Peak (pre-infall) mass is ~1.4-2.2x present-day bound mass
        let m_peak = (mu_dmo * m_host * (1.35 + 0.65 * (1.0 - r_frac))).max(m_sub);

        // Luminous occupation probability f_lum(M_peak): reionization suppression around 10^9 Msun
        let log_mp = m_peak.log10();
        let f_occ = 1.0 / (1.0 + (-(log_mp - 9.05) * INV_032).exp());
        let is_luminous = idx < 18 || lum_roll < f_occ;

        let (m_star, m_v_mag) = if is_luminous {
            let ms_med = shmr_moster13_mstar(m_peak);
            // Slightly higher scatter at dwarf scales (0.28 dex)
            let scatter_dex = if log_mp < 10.0 { 0.28 } else { 0.18 };
            let ms = (ms_med * (scatter_dex * shmr_scatter * LN_10).exp()).clamp(1.5e4, 8.0e9);
            (ms, Some(mstar_to_mv(ms)))
        } else {
            (0.0, None)
        };

        // Subhalo V_max & R_max scaling from Aquarius / ELVIS DMO (Springel+08; BK12)
        // V_max ~ 33.5 km/s at M_sub = 4e9 Msun, scaling as M_sub^{0.295} -> yields ~7-11 DMO massive failures
        let mut v_max = 33.5 * (m_sub * INV_4E9).powf(0.295) * (1.0 + 0.05 * rmax_scatter).clamp(0.86, 1.16);
        let mut r_max = 2.55 * (v_max * INV_35).powf(1.38) * (0.07 * rmax_scatter * LN_10).exp();

        // Baryonic tidal heating + supernovae core formation reduces V_max and expands R_max
        let core_factor = if mode == PhysicsMode::Baryonic {
            // Peak core formation efficiency around M_peak ~ 10^9.5 - 10^10.8 Msun (Di Cintio+14; Read+16)
            let core_z = (log_mp - 10.1) * INV_085;
            let core_bell = (-0.5 * core_z * core_z).exp();
            let cf = p.baryonic_core_strength * (0.28 + 0.72 * core_bell);
            // Tidal heating in disk potential lowers present-day V_max by ~15-26%
            let vmax_red = (1.0 - 0.22 * p.disk_depletion_strength * (0.45 + 0.55 * (-r_frac * INV_055).exp()))
                .clamp(0.68, 0.94);
            v_max *= vmax_red;
            r_max *= 1.0 + 0.28 * cf;
            cf
        } else {
            0.0
        };

        // Stellar half-light radius r_{1/2} (kpc) from size-mass relation
        let r_half = if is_luminous {
            let log_ms = m_star.log10();
            (0.22 * ((0.26 * (log_ms - 5.5) + 0.12 * rhalf_scatter) * LN_10).exp()).clamp(0.12, 2.8)
        } else {
            (0.35 * (r_max * INV_2P2).powf(0.65)).clamp(0.18, 1.8)
        };
        let v_half = subhalo_vc_kms(r_half, v_max, r_max, core_factor);
        let is_massive_failure = is_tbtf_massive_failure(v_max, r_max, core_factor, &dsphs);

        // 3D galactocentric position: bright/classical satellites preferentially occupy the plane
        let in_plane = is_luminous && (plane_roll < p.plane_fraction);
        let pos_kpc = if in_plane {
            let z_off = p.plane_thickness_frac * r_3d * plane_z_gauss;
            let r_plane = (r_3d * r_3d - z_off * z_off).max(0.1 * r_3d * r_3d).sqrt();
            let (sin_az, cos_az) = plane_az.sin_cos();
            let r_cos = r_plane * cos_az;
            let r_sin = r_plane * sin_az;
            [
                r_cos * e1[0] + r_sin * e2[0] + z_off * n_hat[0],
                r_cos * e1[1] + r_sin * e2[1] + z_off * n_hat[1],
                r_cos * e1[2] + r_sin * e2[2] + z_off * n_hat[2],
            ]
        } else {
            [iso_dir[0] * r_3d, iso_dir[1] * r_3d, iso_dir[2] * r_3d]
        };

        // 3D galactocentric velocity: co-rotating in the satellite plane for planar members
        let v_circ_host = (v_circ_host_base * (r_frac + 0.15).powf(-0.12)).clamp(95.0, 260.0);
        let r_hat = normalize3(pos_kpc);
        let tan_dir = {
            let raw_t = cross3(n_hat, r_hat);
            let mag = norm3(raw_t);
            if mag > 1e-4 {
                [raw_t[0] / mag, raw_t[1] / mag, raw_t[2] / mag]
            } else {
                e1
            }
        };
        let pol_dir = normalize3(cross3(r_hat, tan_dir));

        let vel_kms = if in_plane {
            let sign = if corot_roll < p.corot_prob { 1.0 } else { -1.0 };
            let vt = sign * v_circ_host * (0.78 + 0.18 * v_tan_noise).clamp(0.35, 1.35);
            let vr = v_circ_host * 0.25 * v_rad_noise;
            let vp = v_circ_host * (p.plane_thickness_frac * 0.95) * v_pol_noise;
            [
                vt * tan_dir[0] + vr * r_hat[0] + vp * pol_dir[0],
                vt * tan_dir[1] + vr * r_hat[1] + vp * pol_dir[1],
                vt * tan_dir[2] + vr * r_hat[2] + vp * pol_dir[2],
            ]
        } else {
            let sigma_1d = v_circ_host * 0.62;
            [
                sigma_1d * v_tan_noise,
                sigma_1d * v_rad_noise,
                sigma_1d * v_pol_noise,
            ]
        };

        // Environmental ram-pressure quenching probability: higher at small r/R200 & low M_*
        let is_quenched = if is_luminous {
            let log_ms = m_star.log10();
            let base_q = 0.88 - 0.44 * r_frac - 0.16 * (log_ms - 6.5).max(0.0) + p.quenched_boost;
            let prob_q = base_q.clamp(0.06, 0.96);
            quench_roll < prob_q
        } else {
            true
        };

        let name = if (kept_id as usize) <= sat_names.len() && is_luminous {
            sat_names[(kept_id as usize) - 1].to_string()
        } else if is_luminous {
            format!("Sat-{kept_id:03}")
        } else {
            format!("DarkSub-{kept_id:03}")
        };

        let actual_r3d = norm3(pos_kpc);
        out.push(SubhaloRecord {
            id: kept_id,
            name,
            m_sub_msun: m_sub,
            m_peak_msun: m_peak,
            mu_ratio: m_sub / m_host,
            m_star_msun: m_star,
            m_v_mag,
            v_max_kms: v_max,
            r_max_kpc: r_max,
            r_half_kpc: r_half,
            v_half_kms: v_half,
            pos_kpc,
            vel_kms,
            r_3d_kpc: actual_r3d,
            r_over_r200: actual_r3d / r_host,
            is_luminous,
            is_quenched,
            is_massive_failure,
            core_factor,
        });
        kept_id += 1;
    }

    // Sort descending by subhalo mass
    out.sort_by(|a, b| {
        b.m_sub_msun
            .partial_cmp(&a.m_sub_msun)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    (m_host, r_host, out)
}

/// Convert custom user-supplied `SubhaloInput` rows into full `SubhaloRecord`s.
pub fn enrich_custom_subhalos(
    inputs: &[SubhaloInput],
    host_m200_msun: f64,
    host_r200_kpc: f64,
) -> Vec<SubhaloRecord> {
    let dsphs = classical_mw_dsphs();
    let mut out: Vec<SubhaloRecord> = inputs
        .iter()
        .filter(|s| s.m_sub_msun.is_finite() && s.m_sub_msun > 0.0)
        .map(|s| {
            let m_peak = s.m_peak_msun.unwrap_or(s.m_sub_msun * 1.5).max(s.m_sub_msun);
            let is_luminous = s.m_star_msun > 0.0;
            let m_v_mag = s
                .m_v_mag
                .or_else(|| if is_luminous { Some(mstar_to_mv(s.m_star_msun)) } else { None });
            let core_factor = s.core_factor.unwrap_or(0.0).max(0.0);
            let r_half = s.r_half_kpc.unwrap_or_else(|| {
                if is_luminous {
                    (0.22 * 10f64.powf(0.26 * (s.m_star_msun.max(1e4).log10() - 5.5)))
                        .clamp(0.12, 2.8)
                } else {
                    0.45
                }
            });
            let v_half = subhalo_vc_kms(r_half, s.v_max_kms, s.r_max_kpc, core_factor);
            let r_3d = norm3(s.pos_kpc);
            let r_over_r200 = if host_r200_kpc > 0.0 {
                r_3d / host_r200_kpc
            } else {
                0.0
            };
            let is_quenched = s.is_quenched.unwrap_or(r_over_r200 < 0.45);
            let is_massive_failure =
                is_tbtf_massive_failure(s.v_max_kms, s.r_max_kpc, core_factor, &dsphs);
            SubhaloRecord {
                id: s.id,
                name: s.name.clone(),
                m_sub_msun: s.m_sub_msun,
                m_peak_msun: m_peak,
                mu_ratio: s.m_sub_msun / host_m200_msun.max(1.0),
                m_star_msun: s.m_star_msun.max(0.0),
                m_v_mag,
                v_max_kms: s.v_max_kms,
                r_max_kpc: s.r_max_kpc,
                r_half_kpc: r_half,
                v_half_kms: v_half,
                pos_kpc: s.pos_kpc,
                vel_kms: s.vel_kms,
                r_3d_kpc: r_3d,
                r_over_r200,
                is_luminous,
                is_quenched,
                is_massive_failure,
                core_factor,
            }
        })
        .collect();
    out.sort_by(|a, b| {
        b.m_sub_msun
            .partial_cmp(&a.m_sub_msun)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    out
}

// ============================================================================
// 1. Subhalo Mass Function (SHMF) + Power-Law MLE Slope
// ============================================================================

/// Maximum-Likelihood Estimator (MLE) for the truncated power-law SHMF slope $\alpha$ in
/// $dN/d\mu \propto \mu^{-\alpha}$ over $\mu \in [\mu_{\min}, \mu_{\max}]$.
///
/// Uses the exact truncated-Pareto log-likelihood score equation:
/// $$\frac{1}{\alpha - 1} - \frac{\ln(\mu_{\max}/\mu_{\min})}{(\mu_{\max}/\mu_{\min})^{\alpha - 1} - 1} = \frac{1}{N}\sum_{i=1}^N \ln\!\left(\frac{\mu_i}{\mu_{\min}}\right)$$
/// solved to $10^{-11}$ precision via bisection/Newton, which reduces cleanly to the classical
/// Hill estimator $\hat{\alpha} = 1 + N / \sum \ln(\mu_i/\mu_{\min})$ as $\mu_{\max}/\mu_{\min} \to \infty$
/// while remaining unbiased on finite-host mass intervals ($\mu \le 0.1$)!
pub fn fit_shmf_powerlaw_mle(mus: &[f64], mu_min: f64, mu_max: f64) -> (f64, f64) {
    let valid: Vec<f64> = mus
        .iter()
        .copied()
        .filter(|&m| m.is_finite() && m >= mu_min && m <= mu_max)
        .collect();
    let n = valid.len();
    if n < 3 || mu_min <= 0.0 || mu_max <= mu_min {
        return (1.90, 0.50);
    }
    let nf = n as f64;
    let sum_ln: f64 = valid.iter().map(|&m| (m / mu_min).ln()).sum();
    let mean_ln = sum_ln / nf;
    if mean_ln <= 1e-9 {
        return (1.90, 0.50);
    }

    let r_ln = (mu_max / mu_min).ln();
    // Exact mean of ln(mu/mu_min) under truncated Pareto with exponent gamma = alpha - 1:
    // E[ln(X)] = 1/gamma - R / (exp(gamma*R) - 1)
    let expected_mean_ln = |gamma: f64| -> f64 {
        if gamma.abs() < 1e-6 {
            0.5 * r_ln
        } else if gamma * r_ln > 60.0 {
            1.0 / gamma
        } else if gamma * r_ln < -60.0 {
            r_ln + 1.0 / gamma
        } else {
            let er = (gamma * r_ln).exp();
            1.0 / gamma - r_ln / (er - 1.0)
        }
    };

    // expected_mean_ln(gamma) is strictly decreasing in gamma.
    let mut lo = -2.0_f64;
    let mut hi = 8.0_f64;
    for _ in 0..64 {
        let mid = 0.5 * (lo + hi);
        if expected_mean_ln(mid) > mean_ln {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    let gamma_hat = 0.5 * (lo + hi);
    let alpha_hat = 1.0 + gamma_hat;

    // Fisher information variance of truncated Pareto: I(gamma) = N * [1/gamma^2 - R^2 e^{gamma R} / (e^{gamma R} - 1)^2]
    let fisher_per_sample = if gamma_hat.abs() < 1e-4 {
        r_ln * r_ln / 12.0
    } else if gamma_hat * r_ln > 60.0 {
        1.0 / (gamma_hat * gamma_hat)
    } else {
        let er = (gamma_hat * r_ln).exp();
        let denom = er - 1.0;
        (1.0 / (gamma_hat * gamma_hat) - (r_ln * r_ln * er) / (denom * denom)).max(1e-6)
    };
    let alpha_err = (1.0 / (nf * fisher_per_sample)).sqrt();
    (alpha_hat, alpha_err)
}

pub fn compute_shmf(subhalos: &[SubhaloRecord]) -> ShmfResult {
    let n_total = subhalos.len();
    let n_luminous = subhalos.iter().filter(|s| s.is_luminous).count();
    let n_dark = n_total.saturating_sub(n_luminous);
    let f_dark_overall = if n_total > 0 {
        (n_dark as f64) / (n_total as f64)
    } else {
        0.0
    };

    let mus: Vec<f64> = subhalos
        .iter()
        .map(|s| s.mu_ratio)
        .filter(|&m| m.is_finite() && m > 0.0)
        .collect();
    let mu_min_fit = mus
        .iter()
        .copied()
        .fold(f64::INFINITY, f64::min)
        .clamp(1e-6, 1e-2);
    let mu_max_fit = mus
        .iter()
        .copied()
        .fold(0.0_f64, f64::max)
        .max(mu_min_fit * 10.0);
    let (alpha_mle, alpha_err) = fit_shmf_powerlaw_mle(&mus, mu_min_fit, mu_max_fit);

    let n_bins = 14usize;
    let log_min = -4.2_f64;
    let log_max = -0.7_f64;
    let dlog = (log_max - log_min) / (n_bins as f64);
    let inv_dlog = 1.0 / dlog;
    let mu_step = (dlog * LN_10).exp();
    let mut mu_lo = (log_min * LN_10).exp();

    let mut bins = Vec::with_capacity(n_bins);
    for b in 0..n_bins {
        let lo = log_min + (b as f64) * dlog;
        let hi = lo + dlog;
        let center = 0.5 * (lo + hi);
        let mu_hi = mu_lo * mu_step;

        let mut count_diff = 0usize;
        let mut lum_diff = 0usize;
        let mut count_cum = 0usize;
        for s in subhalos {
            if s.mu_ratio >= mu_lo {
                count_cum += 1;
                if s.mu_ratio < mu_hi || (b + 1 == n_bins && s.mu_ratio >= mu_hi) {
                    count_diff += 1;
                    if s.is_luminous {
                        lum_diff += 1;
                    }
                }
            }
        }
        let dn = (count_diff as f64) * inv_dlog;
        let dn_err = (count_diff as f64).sqrt() * inv_dlog;
        let cum_err = (count_cum as f64).sqrt();
        let (f_lum, f_lum_lo, f_lum_hi) = wilson_ci68(lum_diff, count_diff);

        bins.push(ShmfBin {
            log10_mu_center: center,
            log10_mu_min: lo,
            log10_mu_max: hi,
            count_diff,
            dn_dlog10_mu: dn,
            dn_dlog10_mu_err: dn_err,
            count_cum,
            count_cum_err: cum_err,
            f_luminous: f_lum,
            f_dark: if count_diff > 0 { 1.0 - f_lum } else { 0.0 },
            f_luminous_lo: f_lum_lo,
            f_luminous_hi: f_lum_hi,
        });
        mu_lo = mu_hi;
    }

    let norm_cum_at_1e3 = subhalos.iter().filter(|s| s.mu_ratio >= 1.0e-3).count() as f64;
    let (aquarius_curve, elvis_curve, tng50_curve) = build_shmf_benchmarks();

    ShmfResult {
        n_total_subhalos: n_total,
        n_luminous,
        n_dark,
        f_dark_overall,
        alpha_mle,
        alpha_err,
        mu_min_fit,
        mu_max_fit,
        norm_cum_at_1e3,
        bins,
        aquarius_curve,
        elvis_curve,
        tng50_curve,
    }
}

// ============================================================================
// 2. Satellite Stellar Mass & Luminosity Function
// ============================================================================

pub fn compute_satellite_lf(subhalos: &[SubhaloRecord]) -> SatelliteLfResult {
    let luminous: Vec<&SubhaloRecord> = subhalos.iter().filter(|s| s.is_luminous).collect();
    let saga_mstar_thr = (6.75 * LN_10).exp();
    let n_bright_saga = luminous
        .iter()
        .filter(|s| s.m_star_msun >= saga_mstar_thr)
        .count();
    let n_classical_mw_like = luminous
        .iter()
        .filter(|s| s.m_v_mag.is_some_and(|mv| mv <= -8.5))
        .count();

    let mut mstar_cum = Vec::with_capacity(21);
    let step_qtr_dex = (0.25 * LN_10).exp();
    let mut thr = (4.75 * LN_10).exp();
    for i in 0..=20 {
        let log_ms = 4.75 + (i as f64) * 0.25; // 4.75 to 9.75
        let n = luminous.iter().filter(|s| s.m_star_msun >= thr).count();
        mstar_cum.push(SatLfPoint {
            log10_mstar: log_ms,
            n_cum: n,
            n_cum_err: (n as f64).sqrt(),
        });
        thr *= step_qtr_dex;
    }

    let mut mv_cum = Vec::with_capacity(15);
    for i in 0..=14 {
        let mv = -19.0 + (i as f64) * 1.0; // -19 to -5
        let n = luminous
            .iter()
            .filter(|s| s.m_v_mag.is_some_and(|v| v <= mv))
            .count();
        mv_cum.push(SatMvPoint {
            m_v: mv,
            n_cum: n,
            n_cum_err: (n as f64).sqrt(),
        });
    }

    let (
        mw_mstar_benchmark,
        m31_mstar_benchmark,
        saga_mstar_envelope,
        mw_mv_benchmark,
        m31_mv_benchmark,
        saga_mv_envelope,
        shmr_tracks,
    ) = build_satellite_lf_benchmarks();

    SatelliteLfResult {
        n_bright_saga,
        n_classical_mw_like,
        mstar_cum,
        mv_cum,
        mw_mstar_benchmark,
        m31_mstar_benchmark,
        saga_mstar_envelope,
        mw_mv_benchmark,
        m31_mv_benchmark,
        saga_mv_envelope,
        shmr_tracks,
    }
}

// ============================================================================
// 3. Too-Big-to-Fail (TBTF) & V_max Velocity Function
// ============================================================================

pub fn compute_tbtf(
    subhalos: &[SubhaloRecord],
    n_failures_dmo_ref: usize,
    n_failures_baryonic_ref: usize,
) -> TbtfResult {
    let dsphs = classical_mw_dsphs();
    let mut n_above_25 = 0usize;
    let mut n_above_30 = 0usize;
    let mut n_failures = 0usize;
    // Single-pass histogram for cumulative velocity function N(>V_max) across v_cut = 10, 15, ..., 80 km/s
    let mut vmax_bin_counts = [0usize; 15];
    for s in subhalos {
        let vm = s.v_max_kms;
        if vm >= TBTF_PLOT_VMAX_MIN_KMS {
            n_above_25 += 1;
        }
        if vm >= TBTF_VMAX_THRESHOLD_KMS {
            n_above_30 += 1;
        }
        if s.is_massive_failure {
            n_failures += 1;
        }
        if vm >= 10.0 {
            let b = (((vm - 10.0) * 0.2).floor() as usize).min(14);
            vmax_bin_counts[b] += 1;
        }
    }
    let mut vmax_cum = [0usize; 15];
    let mut running = 0usize;
    for k in (0..15).rev() {
        running += vmax_bin_counts[k];
        vmax_cum[k] = running;
    }

    // Radial grid for plotting V_c(r) from 0.1 to 3.0 kpc (log-spaced)
    let n_r = 40usize;
    let r_step = (30.0_f64.ln() / ((n_r - 1) as f64)).exp();
    let mut r_grid = Vec::with_capacity(n_r);
    let mut r_cur = 0.1_f64;
    for _ in 0..n_r {
        r_grid.push(r_cur);
        r_cur *= r_step;
    }

    // Select top 18 highest-V_max subhalos (preferentially V_max >= 25 km/s)
    let mut sorted_by_vmax: Vec<&SubhaloRecord> = subhalos.iter().collect();
    sorted_by_vmax.sort_by(|a, b| {
        b.v_max_kms
            .partial_cmp(&a.v_max_kms)
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    let mut subhalo_curves: Vec<SubhaloVcCurve> = Vec::with_capacity(18);
    for s in sorted_by_vmax.into_iter().take(18) {
        if s.v_max_kms < 18.0 && subhalo_curves.len() >= 10 {
            break;
        }
        let vc_kms: Vec<f64> = r_grid
            .iter()
            .map(|&r| subhalo_vc_kms(r, s.v_max_kms, s.r_max_kpc, s.core_factor))
            .collect();
        subhalo_curves.push(SubhaloVcCurve {
            subhalo_id: s.id,
            name: s.name.clone(),
            v_max_kms: s.v_max_kms,
            r_max_kpc: s.r_max_kpc,
            r_half_kpc: s.r_half_kpc,
            v_half_kms: s.v_half_kms,
            core_factor: s.core_factor,
            is_luminous: s.is_luminous,
            is_massive_failure: s.is_massive_failure,
            r_grid_kpc: r_grid.clone(),
            vc_kms,
        });
    }

    // Cumulative velocity function N(>V_max) from 10 to 80 km/s
    let mut vmax_function = Vec::with_capacity(15);
    const INV_30: f64 = 1.0 / 30.0;
    for (v_step, &n_cum) in vmax_cum.iter().enumerate() {
        let v_cut = 10.0 + (v_step as f64) * 5.0;
        // Aquarius/ELVIS DMO scaling N(>V_max) ~ 9.5 * (V_max / 30 km/s)^(-2.9)
        let n_dmo_ref = 10.5 * (v_cut * INV_30).powf(-2.9);
        vmax_function.push(VmaxFuncPoint {
            v_max_kms: v_cut,
            n_cum,
            n_cum_dmo_ref: n_dmo_ref,
        });
    }

    let baryonic_suppression_fraction = if n_failures_dmo_ref > 0 {
        1.0 - (n_failures_baryonic_ref as f64) / (n_failures_dmo_ref as f64)
    } else {
        0.0
    };

    TbtfResult {
        v_max_threshold_kms: TBTF_VMAX_THRESHOLD_KMS,
        n_above_25_kms: n_above_25,
        n_above_30_kms: n_above_30,
        n_massive_failures: n_failures,
        n_massive_failures_dmo_ref: n_failures_dmo_ref,
        n_massive_failures_baryonic_ref: n_failures_baryonic_ref,
        baryonic_suppression_fraction: baryonic_suppression_fraction.clamp(0.0, 1.0),
        classical_dsphs: dsphs,
        subhalo_curves,
        vmax_function,
    }
}

// ============================================================================
// 4. 3D Planes of Satellites: Exact Jacobi 3x3 ToI + Orbital Poles + MC p-Value
// ============================================================================

use crate::math_util::{cross3, dot3, norm3};

#[inline]
fn normalize3(v: [f64; 3]) -> [f64; 3] {
    let n = norm3(v);
    if n > 1e-15 {
        [v[0] / n, v[1] / n, v[2] / n]
    } else {
        [0.0, 0.0, 1.0]
    }
}

/// Exact Jacobi symmetric 3x3 eigendecomposition returning eigenvalues sorted descending
/// $(\lambda_1 \ge \lambda_2 \ge \lambda_3)$ and corresponding orthonormal eigenvectors
/// $(\hat{\mathbf{e}}_1, \hat{\mathbf{e}}_2, \hat{\mathbf{e}}_3)$.
pub fn jacobi_eigen_sym3x3(mut a: [[f64; 3]; 3]) -> ([f64; 3], [[f64; 3]; 3]) {
    let mut v = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];

    for _ in 0..40 {
        // Find largest off-diagonal element
        let mut p = 0usize;
        let mut q = 1usize;
        let mut max_off = a[0][1].abs();
        if a[0][2].abs() > max_off {
            p = 0;
            q = 2;
            max_off = a[0][2].abs();
        }
        if a[1][2].abs() > max_off {
            p = 1;
            q = 2;
            max_off = a[1][2].abs();
        }
        if max_off < 1e-14 {
            break;
        }

        let app = a[p][p];
        let aqq = a[q][q];
        let apq = a[p][q];
        let tau = (aqq - app) / (2.0 * apq);
        let t = if tau >= 0.0 {
            1.0 / (tau + (1.0 + tau * tau).sqrt())
        } else {
            -1.0 / (-tau + (1.0 + tau * tau).sqrt())
        };
        let c = 1.0 / (1.0 + t * t).sqrt();
        let s = t * c;

        // Rotate matrix A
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
        // Accumulate eigenvectors (stored as columns in v)
        for row in &mut v {
            let vrp = row[p];
            let vrq = row[q];
            row[p] = c * vrp - s * vrq;
            row[q] = s * vrp + c * vrq;
        }
    }

    let mut pairs = [
        (a[0][0].max(0.0), [v[0][0], v[1][0], v[2][0]]),
        (a[1][1].max(0.0), [v[0][1], v[1][1], v[2][1]]),
        (a[2][2].max(0.0), [v[0][2], v[1][2], v[2][2]]),
    ];
    pairs.sort_by(|x, y| y.0.partial_cmp(&x.0).unwrap_or(std::cmp::Ordering::Equal));

    let evals = [pairs[0].0, pairs[1].0, pairs[2].0];
    let mut evecs = [
        normalize3(pairs[0].1),
        normalize3(pairs[1].1),
        normalize3(pairs[2].1),
    ];
    // Enforce right-handed basis (e1 x e2 = e3)
    if dot3(cross3(evecs[0], evecs[1]), evecs[2]) < 0.0 {
        evecs[2] = [-evecs[2][0], -evecs[2][1], -evecs[2][2]];
    }
    (evals, evecs)
}

/// Fast closed-form eigenvalues `(lambda_max, lambda_mid, lambda_min)` of a real symmetric 3x3
/// matrix given its upper-triangular entries `(a00, a11, a22, a01, a02, a12)` (Smith 1961).
#[inline]
fn sym3x3_eigenvalues_desc(
    a00: f64,
    a11: f64,
    a22: f64,
    a01: f64,
    a02: f64,
    a12: f64,
) -> [f64; 3] {
    let p1 = a01 * a01 + a02 * a02 + a12 * a12;
    if p1 <= 1e-30 {
        let mut e = [a00, a11, a22];
        if e[0] < e[1] {
            e.swap(0, 1);
        }
        if e[1] < e[2] {
            e.swap(1, 2);
        }
        if e[0] < e[1] {
            e.swap(0, 1);
        }
        return e;
    }
    let q = (a00 + a11 + a22) / 3.0;
    let d0 = a00 - q;
    let d1 = a11 - q;
    let d2 = a22 - q;
    let p2 = d0 * d0 + d1 * d1 + d2 * d2 + 2.0 * p1;
    let p = (p2 / 6.0).sqrt();
    let inv_p = 1.0 / p;
    let b00 = d0 * inv_p;
    let b11 = d1 * inv_p;
    let b22 = d2 * inv_p;
    let b01 = a01 * inv_p;
    let b02 = a02 * inv_p;
    let b12 = a12 * inv_p;
    let det_b = b00 * (b11 * b22 - b12 * b12)
        - b01 * (b01 * b22 - b12 * b02)
        + b02 * (b01 * b12 - b11 * b02);
    let r = (0.5 * det_b).clamp(-1.0, 1.0);
    let phi = r.acos() / 3.0;
    let eig1 = q + 2.0 * p * phi.cos();
    let eig3 = q + 2.0 * p * (phi + (2.0 * std::f64::consts::PI / 3.0)).cos();
    let eig2 = 3.0 * q - eig1 - eig3;
    [eig1, eig2, eig3]
}

/// Compute standard 3x3 Tensor-of-Inertia (ToI) axis ratios $(c/a, b/a)$, RMS height $\Delta_{\rm rms}$,
/// and eigenbasis $(\hat{\mathbf{e}}_a, \hat{\mathbf{e}}_b, \hat{\mathbf{n}})$ about the host center.
pub fn compute_toi_plane(positions: &[[f64; 3]], reduced: bool) -> (f64, f64, f64, [[f64; 3]; 3]) {
    if positions.len() < 3 {
        return (
            1.0,
            1.0,
            0.0,
            [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
        );
    }
    let nf = positions.len() as f64;
    let mut t = [[0.0_f64; 3]; 3];
    for &p in positions {
        let r2 = dot3(p, p);
        let w = if reduced {
            if r2 > 1e-12 {
                1.0 / r2
            } else {
                0.0
            }
        } else {
            1.0
        };
        for i in 0..3 {
            for j in 0..3 {
                t[i][j] += w * p[i] * p[j];
            }
        }
    }
    for row in &mut t {
        for cell in row.iter_mut() {
            *cell /= nf;
        }
    }

    let (evals, evecs) = jacobi_eigen_sym3x3(t);
    let a = evals[0].max(1e-15).sqrt();
    let b = evals[1].max(0.0).sqrt();
    let c = evals[2].max(0.0).sqrt();
    let n_hat = evecs[2];
    let delta_rms = (positions
        .iter()
        .map(|&p| {
            let h = dot3(p, n_hat);
            h * h
        })
        .sum::<f64>()
        / nf)
        .sqrt();
    ((c / a).clamp(0.0, 1.0), (b / a).clamp(0.0, 1.0), delta_rms, evecs)
}

struct OrbitalPoleStats {
    n_valid_poles: usize,
    mean_pole: [f64; 3],
    alignment_deg: f64,
    delta_std_deg: f64,
    f_corot: f64,
    per_sat: Vec<(Option<[f64; 3]>, bool)>,
}

/// Compute orbital angular-momentum pole dispersion $\Delta_{\rm std}$ (deg), mean pole,
/// and co-rotating fraction around the best-fit plane normal $\hat{\mathbf{n}}$.
///
/// Satellites with missing or purely radial velocities ($|\mathbf{r} \times \mathbf{v}| \le 10^{-9}$)
/// have undefined orbital angular momentum and are excluded rather than assigned a fabricated pole.
/// When fewer than 2 satellites have valid orbital poles, neutral/undefined pole statistics are returned.
fn compute_orbital_pole_stats(
    positions: &[[f64; 3]],
    velocities: &[[f64; 3]],
    plane_normal: [f64; 3],
) -> OrbitalPoleStats {
    let mut raw_poles: Vec<Option<[f64; 3]>> = Vec::with_capacity(positions.len());
    let mut n_valid_poles = 0usize;
    let mut sum_pole = [0.0_f64; 3];
    for (&r, &v) in positions.iter().zip(velocities.iter()) {
        let j = cross3(r, v);
        let j_mag = norm3(j);
        if j_mag.is_finite() && j_mag > 1e-9 {
            let j_hat = [j[0] / j_mag, j[1] / j_mag, j[2] / j_mag];
            raw_poles.push(Some(j_hat));
            n_valid_poles += 1;
            sum_pole[0] += j_hat[0];
            sum_pole[1] += j_hat[1];
            sum_pole[2] += j_hat[2];
        } else {
            raw_poles.push(None);
        }
    }

    if n_valid_poles < 2 {
        let per_sat = raw_poles.into_iter().map(|p| (p, false)).collect();
        return OrbitalPoleStats {
            n_valid_poles,
            mean_pole: [0.0, 0.0, 0.0],
            alignment_deg: 90.0,
            delta_std_deg: 90.0,
            f_corot: 0.0,
            per_sat,
        };
    }

    let mean_pole = if norm3(sum_pole) > 1e-9 {
        normalize3(sum_pole)
    } else {
        plane_normal
    };

    // Align plane_normal sign to match mean_pole hemisphere for unambiguous co-rotation definition
    let aligned_n = if dot3(mean_pole, plane_normal) < 0.0 {
        [-plane_normal[0], -plane_normal[1], -plane_normal[2]]
    } else {
        plane_normal
    };

    let n = n_valid_poles as f64;
    let mut sum_ang_sq = 0.0_f64;
    let mut n_corot = 0usize;
    let mut per_sat = Vec::with_capacity(raw_poles.len());
    for pole_opt in raw_poles {
        if let Some(p) = pole_opt {
            let ang = dot3(p, mean_pole).clamp(-1.0, 1.0).acos().to_degrees();
            sum_ang_sq += ang * ang;
            let corot = dot3(p, aligned_n) >= 0.0;
            if corot {
                n_corot += 1;
            }
            per_sat.push((Some(p), corot));
        } else {
            per_sat.push((None, false));
        }
    }
    let delta_std = (sum_ang_sq / n).sqrt();
    let f_corot = (n_corot as f64) / n;
    let alignment_deg = dot3(mean_pole, aligned_n).clamp(-1.0, 1.0).acos().to_degrees();
    OrbitalPoleStats {
        n_valid_poles,
        mean_pole,
        alignment_deg,
        delta_std_deg: delta_std,
        f_corot,
        per_sat,
    }
}

/// Analyze 3D Plane of Satellites anisotropy & orbital-pole coherence on the brightest
/// luminous satellites (up to top 32, mirroring MW/M31/ELVIS classical+bright samples)
/// with `rayon`-parallelized $N_{\rm MC}$ isotropic Monte Carlo null realizations.
pub fn compute_plane_of_satellites(
    subhalos: &[SubhaloRecord],
    n_mc_raw: usize,
    seed: u64,
) -> PlaneOfSatellitesResult {
    let n_mc = n_mc_raw.clamp(50, MAX_MC_REALIZATIONS);

    // Select luminous satellites sorted by M_* descending (fallback to top massive subhalos if DMO-only)
    let mut selected: Vec<&SubhaloRecord> = subhalos.iter().filter(|s| s.is_luminous).collect();
    selected.sort_by(|a, b| {
        b.m_star_msun
            .partial_cmp(&a.m_star_msun)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    if selected.len() < 6 {
        selected = subhalos.iter().collect();
    }
    if selected.len() > 28 {
        selected.truncate(28);
    }

    let positions: Vec<[f64; 3]> = selected.iter().map(|s| s.pos_kpc).collect();
    let velocities: Vec<[f64; 3]> = selected.iter().map(|s| s.vel_kms).collect();
    let radii: Vec<f64> = positions.iter().map(|&p| norm3(p)).collect();

    let (c_over_a, b_over_a, delta_rms_kpc, evecs) = compute_toi_plane(&positions, false);
    let (c_over_a_reduced, b_over_a_reduced, _, _) = compute_toi_plane(&positions, true);

    let OrbitalPoleStats {
        n_valid_poles,
        mean_pole,
        alignment_deg: pole_alignment_deg,
        delta_std_deg: pole_dispersion_deg,
        f_corot: f_corotating,
        per_sat: per_sat_poles,
    } = compute_orbital_pole_stats(&positions, &velocities, evecs[2]);

    // Align eigenvector basis so normal points into mean_pole hemisphere when poles are defined
    let mut plane_normal = evecs[2];
    let mut inter_axis = evecs[1];
    let major_axis = evecs[0];
    if n_valid_poles >= 2 && dot3(mean_pole, plane_normal) < 0.0 {
        plane_normal = [-plane_normal[0], -plane_normal[1], -plane_normal[2]];
        inter_axis = [-inter_axis[0], -inter_axis[1], -inter_axis[2]];
    }

    // Rayon-parallelized N_MC isotropic realizations (preserving exact radii r_i,
    // and matching the isotropic orbital-pole null sample size to `n_valid_poles`!)
    // Zero heap allocations per MC trial: pre-squared stack radii, inertia tensor accumulated on
    // the fly, closed-form 3x3 Cardano eigenvalues for c/a, hoisted `.to_degrees()`, and single
    // `ca_vals` output without intermediate `Vec<(f64, f64)>`.
    const MAX_PLANE_SATS: usize = 28;
    let n_radii = radii.len().min(MAX_PLANE_SATS);
    let mut radii_sq = [0.0_f64; MAX_PLANE_SATS];
    for (slot, &r) in radii_sq.iter_mut().zip(radii.iter()) {
        *slot = r * r;
    }
    let inv_n_radii = if n_radii > 0 {
        1.0 / (n_radii as f64)
    } else {
        0.0
    };
    let n_p = n_valid_poles.min(MAX_PLANE_SATS);
    let inv_n_p = if n_p > 0 { 1.0 / (n_p as f64) } else { 0.0 };
    let n_ca_le_atomic = std::sync::atomic::AtomicUsize::new(0);
    let n_pole_le_atomic = std::sync::atomic::AtomicUsize::new(0);

    let mut ca_vals: Vec<f64> = (0..n_mc)
        .into_par_iter()
        .map(|trial| {
            let mut rng = FastRng::for_trial(seed, trial);
            let mut t00 = 0.0_f64;
            let mut t11 = 0.0_f64;
            let mut t22 = 0.0_f64;
            let mut t01 = 0.0_f64;
            let mut t02 = 0.0_f64;
            let mut t12 = 0.0_f64;
            for &r2 in &radii_sq[..n_radii] {
                let u = rng.unit_sphere();
                let r2_ux = r2 * u[0];
                let r2_uy = r2 * u[1];
                t00 += r2_ux * u[0];
                t11 += r2_uy * u[1];
                t22 += (r2 * u[2]) * u[2];
                t01 += r2_ux * u[1];
                t02 += r2_ux * u[2];
                t12 += r2_uy * u[2];
            }
            let ca_mc = if n_radii < 3 {
                1.0
            } else {
                let evals = sym3x3_eigenvalues_desc(
                    t00 * inv_n_radii,
                    t11 * inv_n_radii,
                    t22 * inv_n_radii,
                    t01 * inv_n_radii,
                    t02 * inv_n_radii,
                    t12 * inv_n_radii,
                );
                let a = evals[0].max(1e-15).sqrt();
                let c = evals[2].max(0.0).sqrt();
                (c / a).clamp(0.0, 1.0)
            };
            if ca_mc <= c_over_a {
                n_ca_le_atomic.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            }
            if n_valid_poles >= 2 {
                let mut sum_j = [0.0_f64; 3];
                let mut poles_mc = [[0.0_f64; 3]; MAX_PLANE_SATS];
                for pole in poles_mc.iter_mut().take(n_p) {
                    // Random isotropic unit orbital pole on S^2
                    let j = rng.unit_sphere();
                    *pole = j;
                    sum_j[0] += j[0];
                    sum_j[1] += j[1];
                    sum_j[2] += j[2];
                }
                let mp = if norm3(sum_j) > 1e-9 {
                    normalize3(sum_j)
                } else {
                    [0.0, 0.0, 1.0]
                };
                let mut s2 = 0.0_f64;
                for &j in &poles_mc[..n_p] {
                    let a = dot3(j, mp).clamp(-1.0, 1.0).acos();
                    s2 += a * a;
                }
                let disp_mc = (s2 * inv_n_p).sqrt().to_degrees();
                if disp_mc <= pole_dispersion_deg {
                    n_pole_le_atomic.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                }
            }
            ca_mc
        })
        .collect();

    let n_ca_le = n_ca_le_atomic.load(std::sync::atomic::Ordering::Relaxed);
    let p_value_ca = ((n_ca_le + 1) as f64) / ((n_mc + 1) as f64);
    let p_value_poles = if n_valid_poles < 2 {
        1.0
    } else {
        let n_pole_le = n_pole_le_atomic.load(std::sync::atomic::Ordering::Relaxed);
        ((n_pole_le + 1) as f64) / ((n_mc + 1) as f64)
    };

    // 20-bin histogram over c/a in [0, 1] (stack array, order-independent before O(N) selection)
    const N_HIST: usize = 20;
    let mut counts = [0usize; N_HIST];
    for &v in &ca_vals {
        let idx = ((v * (N_HIST as f64)).floor() as usize).min(N_HIST - 1);
        counts[idx] += 1;
    }

    let select_quantile = |vals: &mut [f64], q: f64| -> f64 {
        if vals.is_empty() {
            return 0.5;
        }
        let idx = (((vals.len() - 1) as f64 * q).round() as usize).min(vals.len() - 1);
        let (_, nth, _) = vals.select_nth_unstable_by(idx, |a, b| a.total_cmp(b));
        *nth
    };
    let mc_ca_median = select_quantile(&mut ca_vals, 0.50);
    let mc_ca_p05 = select_quantile(&mut ca_vals, 0.05);
    let mc_ca_p95 = select_quantile(&mut ca_vals, 0.95);

    let mc_ca_histogram: Vec<McHistBin> = counts
        .into_iter()
        .enumerate()
        .map(|(i, c)| McHistBin {
            ca_center: (i as f64 + 0.5) / (N_HIST as f64),
            count: c,
            fraction: (c as f64) / (n_mc as f64),
        })
        .collect();

    // Per-satellite 3D plane projection & Aitoff orbital pole coordinates
    let satellites: Vec<SatellitePlanePoint> = selected
        .iter()
        .zip(per_sat_poles.iter())
        .map(|(s, &(pole_opt, corot))| {
            let (has_valid_pole, lon, lat) = match pole_opt {
                Some(pole) => (
                    true,
                    pole[1].atan2(pole[0]).to_degrees(),
                    pole[2].clamp(-1.0, 1.0).asin().to_degrees(),
                ),
                None => (false, 0.0, 0.0),
            };
            SatellitePlanePoint {
                subhalo_id: s.id,
                name: s.name.clone(),
                pos_kpc: s.pos_kpc,
                vel_kms: s.vel_kms,
                proj_major_kpc: dot3(s.pos_kpc, major_axis),
                proj_inter_kpc: dot3(s.pos_kpc, inter_axis),
                proj_minor_kpc: dot3(s.pos_kpc, plane_normal),
                pole_lon_deg: lon,
                pole_lat_deg: lat,
                has_valid_pole,
                is_corotating: corot,
                log10_mstar: if s.m_star_msun > 0.0 {
                    s.m_star_msun.log10()
                } else {
                    0.0
                },
                v_max_kms: s.v_max_kms,
            }
        })
        .collect();

    PlaneOfSatellitesResult {
        n_satellites_used: selected.len(),
        c_over_a,
        b_over_a,
        c_over_a_reduced,
        b_over_a_reduced,
        delta_rms_kpc,
        plane_normal,
        major_axis,
        inter_axis,
        mean_orbital_pole: mean_pole,
        pole_alignment_deg,
        pole_dispersion_deg,
        f_corotating,
        n_mc,
        p_value_ca,
        p_value_poles,
        mc_ca_median,
        mc_ca_p05,
        mc_ca_p95,
        mc_ca_histogram,
        satellites,
    }
}

// ============================================================================
// 5. Radial Distribution, Disk-Tide Depletion & Quenched Fraction
// ============================================================================

pub fn compute_radial_bins(
    subhalos: &[SubhaloRecord],
    dmo_ref_subhalos: &[SubhaloRecord],
) -> (Vec<RadialSubstructureBin>, f64, f64) {
    let n_bins = 10usize;
    let dr = 1.0 / (n_bins as f64);
    let n_tot = subhalos.len().max(1) as f64;
    let mut bins = Vec::with_capacity(n_bins);
    let mut cum = 0usize;

    for b in 0..n_bins {
        let lo = (b as f64) * dr;
        let hi = lo + dr;
        let center = 0.5 * (lo + hi);

        let mut n_sub = 0usize;
        let mut n_lum = 0usize;
        let mut n_q = 0usize;
        for s in subhalos {
            let in_bin = if b + 1 == n_bins {
                s.r_over_r200 >= lo
            } else {
                s.r_over_r200 >= lo && s.r_over_r200 < hi
            };
            if in_bin {
                n_sub += 1;
                if s.is_luminous {
                    n_lum += 1;
                    if s.is_quenched {
                        n_q += 1;
                    }
                }
            }
        }
        cum += n_sub;

        let n_dmo = dmo_ref_subhalos
            .iter()
            .filter(|s| {
                if b + 1 == n_bins {
                    s.r_over_r200 >= lo
                } else {
                    s.r_over_r200 >= lo && s.r_over_r200 < hi
                }
            })
            .count();

        let dep = if n_dmo > 0 {
            (n_sub as f64) / (n_dmo as f64)
        } else {
            1.0
        };
        let (fq, fq_lo, fq_hi) = wilson_ci68(n_q, n_lum);

        bins.push(RadialSubstructureBin {
            r_over_r200_center: center,
            r_over_r200_min: lo,
            r_over_r200_max: hi,
            n_subhalos: n_sub,
            n_dmo_ref: n_dmo,
            depletion_ratio_hydro_over_dmo: dep,
            cumulative_fraction: (cum as f64) / n_tot,
            n_luminous: n_lum,
            n_quenched: n_q,
            f_quenched: fq,
            f_quenched_lo: fq_lo,
            f_quenched_hi: fq_hi,
        });
    }

    let lum_tot = subhalos.iter().filter(|s| s.is_luminous).count();
    let q_tot = subhalos
        .iter()
        .filter(|s| s.is_luminous && s.is_quenched)
        .count();
    let f_quenched_overall = if lum_tot > 0 {
        (q_tot as f64) / (lum_tot as f64)
    } else {
        0.0
    };

    // Inner halo (r < 0.3 R200) survival ratio vs DMO
    let n_inner = subhalos.iter().filter(|s| s.r_over_r200 < 0.30).count();
    let n_inner_dmo = dmo_ref_subhalos
        .iter()
        .filter(|s| s.r_over_r200 < 0.30)
        .count();
    let inner_depletion_ratio = if n_inner_dmo > 0 {
        (n_inner as f64) / (n_inner_dmo as f64)
    } else {
        1.0
    };

    (bins, f_quenched_overall, inner_depletion_ratio)
}

// ============================================================================
// Unified Master Analysis Entrypoint
// ============================================================================

/// Run the complete Wave 45B Small-Scale Cosmology & Satellite Substructure analysis.
pub fn analyze_substructure(req: &SubstructureRequest) -> SubstructureAnalysisResult {
    let t0 = Instant::now();

    let (host_m200, host_r200, dmo_ref, baryonic_ref, use_dmo_active) =
        if let Some(custom) = req.custom_subhalos.as_ref().filter(|v| !v.is_empty()) {
            let p = preset_params(req.preset);
            let m_h = req.host_m200_msun.unwrap_or(p.host_m200_msun);
            let r_h = req.host_r200_kpc.unwrap_or(p.host_r200_kpc);
            let subs = enrich_custom_subhalos(custom, m_h, r_h);
            let (_, _, dmo_s) =
                generate_synthetic_subhalos(req.preset, PhysicsMode::Dmo, req.seed, Some(m_h), Some(r_h));
            (m_h, r_h, dmo_s, subs, false)
        } else {
            let (m_h, r_h, dmo_s) = generate_synthetic_subhalos(
                req.preset,
                PhysicsMode::Dmo,
                req.seed,
                req.host_m200_msun,
                req.host_r200_kpc,
            );
            let (_, _, bary_s) = generate_synthetic_subhalos(
                req.preset,
                PhysicsMode::Baryonic,
                req.seed,
                Some(m_h),
                Some(r_h),
            );
            (m_h, r_h, dmo_s, bary_s, req.physics_mode == PhysicsMode::Dmo)
        };
    let subhalos: &[SubhaloRecord] = if use_dmo_active {
        &dmo_ref
    } else {
        &baryonic_ref
    };

    let shmf = compute_shmf(subhalos);
    let satellite_lf = compute_satellite_lf(subhalos);

    let n_fail_dmo = dmo_ref.iter().filter(|s| s.is_massive_failure).count();
    let n_fail_bary = baryonic_ref.iter().filter(|s| s.is_massive_failure).count();
    let tbtf = compute_tbtf(subhalos, n_fail_dmo, n_fail_bary);

    let planes = compute_plane_of_satellites(subhalos, req.n_mc, req.seed);
    let (radial_bins, f_quenched_overall, inner_depletion_ratio) =
        compute_radial_bins(subhalos, &dmo_ref);

    // Send top 80 subhalos (all luminous + top massive dark) for responsive interactive table
    let mut subhalos_table: Vec<SubhaloRecord> = subhalos
        .iter()
        .filter(|s| s.is_luminous || s.v_max_kms >= 20.0)
        .take(80)
        .cloned()
        .collect();
    if subhalos_table.is_empty() {
        subhalos_table = subhalos.iter().take(40).cloned().collect();
    }

    SubstructureAnalysisResult {
        preset: req.preset.id().into(),
        preset_label: req.preset.label().into(),
        physics_mode: req.physics_mode.id().into(),
        physics_mode_label: req.physics_mode.label().into(),
        host_m200_msun: host_m200,
        host_r200_kpc: host_r200,
        shmf,
        satellite_lf,
        tbtf,
        planes,
        radial_bins,
        f_quenched_overall,
        inner_depletion_ratio,
        subhalos_table,
        provenance: "cgs-core::substructure (Aquarius Springel+08; Wolf+10; BK11/12; ELVIS GK14; Pawlowski+14; TNG50 Engler+21; SAGA Mao+21/24)".into(),
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

// ============================================================================
// 6. CSV & ApJ LaTeX Exporters
// ============================================================================

/// Export complete substructure diagnostics & satellite catalog as RFC-4180 CSV.
pub fn format_substructure_csv(res: &SubstructureAnalysisResult) -> String {
    let mut s = String::with_capacity(4096);
    let _ = writeln!(
        s,
        "# HaloSight — Substructure & Satellites Lab ({} / {})",
        res.preset_label, res.physics_mode_label
    );
    let _ = writeln!(
        s,
        "# Host: M200c={:.3e} Msun, R200c={:.1} kpc | SHMF alpha={:.3}+/-{:.3} | N_TBTF={} (DMO={} vs Bary={}) | Plane c/a={:.3}, Delta_rms={:.1} kpc, p_iso={:.4}",
        res.host_m200_msun,
        res.host_r200_kpc,
        res.shmf.alpha_mle,
        res.shmf.alpha_err,
        res.tbtf.n_massive_failures,
        res.tbtf.n_massive_failures_dmo_ref,
        res.tbtf.n_massive_failures_baryonic_ref,
        res.planes.c_over_a,
        res.planes.delta_rms_kpc,
        res.planes.p_value_ca,
    );
    s.push_str("id,name,m_sub_msun,m_peak_msun,mu_ratio,m_star_msun,m_v_mag,v_max_kms,r_max_kpc,r_half_kpc,v_half_kms,r_3d_kpc,r_over_r200,is_luminous,is_quenched,is_massive_failure\n");
    for sub in &res.subhalos_table {
        let _ = write!(
            s,
            "{},\"{}\",{:.4e},{:.4e},{:.5e},{:.4e},",
            sub.id,
            sub.name.replace('"', "'"),
            sub.m_sub_msun,
            sub.m_peak_msun,
            sub.mu_ratio,
            sub.m_star_msun,
        );
        if let Some(v) = sub.m_v_mag {
            let _ = write!(s, "{v:.2}");
        } else {
            s.push_str("NaN");
        }
        let _ = writeln!(
            s,
            ",{:.2},{:.3},{:.3},{:.2},{:.2},{:.4},{},{},{}",
            sub.v_max_kms,
            sub.r_max_kpc,
            sub.r_half_kpc,
            sub.v_half_kms,
            sub.r_3d_kpc,
            sub.r_over_r200,
            sub.is_luminous,
            sub.is_quenched,
            sub.is_massive_failure
        );
    }
    s
}

/// Export publication-ready ApJ `deluxetable` LaTeX summary table for Wave 45B.
pub fn format_substructure_apj_latex(res: &SubstructureAnalysisResult) -> String {
    let mut s = String::with_capacity(2048);
    s.push_str("\\begin{deluxetable*}{lcccccc}\n");
    let _ = writeln!(
        s,
        "\\tablecaption{{Satellite Substructure, TBTF, and 3D Plane Diagnostics: {} ({})}}",
        res.preset_label, res.physics_mode_label
    );
    s.push_str("\\tablehead{\n");
    s.push_str(
        "  \\colhead{Metric / Satellite} & \\colhead{$\\log_{10}(M_{\\rm sub}/M_\\odot)$} & \\colhead{$\\log_{10}(M_\\star/M_\\odot)$} & \\colhead{$V_{\\max}$ (km s$^{-1}$)} & \\colhead{$r_{1/2}$ (kpc)} & \\colhead{$V_{1/2}$ (km s$^{-1}$)} & \\colhead{$r/R_{200c}$}\n",
    );
    s.push_str("}\n\\startdata\n");
    let _ = writeln!(
        s,
        "\\multicolumn{{7}}{{l}}{{\\textit{{Host Summary:}} $M_{{200c}} = {:.2}\\times 10^{{12}}\\,M_\\odot$, $R_{{200c}} = {:.0}\\,$kpc, $\\alpha_{{\\rm SHMF}} = {:.2} \\pm {:.2}$, $N_{{\\rm TBTF}} = {}$ (DMO: {}), $c/a = {:.3}$, $\\Delta_{{\\rm rms}} = {:.1}\\,$kpc, $p_{{\\rm iso}} = {:.4}$}} \\\\",
        res.host_m200_msun / 1e12,
        res.host_r200_kpc,
        res.shmf.alpha_mle,
        res.shmf.alpha_err,
        res.tbtf.n_massive_failures,
        res.tbtf.n_massive_failures_dmo_ref,
        res.planes.c_over_a,
        res.planes.delta_rms_kpc,
        res.planes.p_value_ca,
    );
    s.push_str("\\hline\n");
    for sub in res.subhalos_table.iter().take(12) {
        let flag = if sub.is_massive_failure { " (TBTF)" } else { "" };
        let _ = write!(
            s,
            "{}{} & {:.2} & ",
            sub.name.replace('_', "\\_"),
            flag,
            sub.m_sub_msun.max(1.0).log10(),
        );
        if sub.m_star_msun > 0.0 {
            let _ = write!(s, "{:.2}", sub.m_star_msun.log10());
        } else {
            s.push_str("\\nodata");
        }
        let _ = writeln!(
            s,
            " & {:.1} & {:.2} & {:.1} & {:.2} \\\\",
            sub.v_max_kms,
            sub.r_half_kpc,
            sub.v_half_kms,
            sub.r_over_r200
        );
    }
    s.push_str("\\enddata\n");
    s.push_str("\\tablecomments{Generated by HaloSight (Wave 45B Substructure Lab). Benchmarks: Springel et al. (2008), Wolf et al. (2010), Boylan-Kolchin et al. (2011), Pawlowski et al. (2014), Mao et al. (2024).}\n");
    s.push_str("\\end{deluxetable*}\n");
    s
}

// ============================================================================
// Unit & Physics Validation Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_shmf_mle_recovers_powerlaw_slope_190() {
        // Draw N = 2000 synthetic subhalos from exact truncated Pareto alpha = 1.90
        let mut rng = FastRng::from_seed(123_456_789);
        let alpha_true = 1.90_f64;
        let exp_p = 1.0 - alpha_true;
        let mu_min: f64 = 1.0e-4;
        let mu_max: f64 = 0.1;
        let lo_p = mu_min.powf(exp_p);
        let hi_p = mu_max.powf(exp_p);

        let mus: Vec<f64> = (0..2000)
            .map(|_| {
                let u = rng.uniform_open();
                (lo_p + u * (hi_p - lo_p)).powf(1.0 / exp_p)
            })
            .collect();

        let (alpha_hat, alpha_err) = fit_shmf_powerlaw_mle(&mus, mu_min, mu_max);
        assert!(
            (alpha_hat - 1.90).abs() < 0.05,
            "Expected alpha = 1.90 +/- 0.05, got {alpha_hat:.4} +/- {alpha_err:.4}"
        );
        assert!(alpha_err > 0.005 && alpha_err < 0.06);
    }

    #[test]
    fn test_plane_of_satellites_thin_disk_vs_isotropic() {
        let mut rng = FastRng::from_seed(987_654_321);
        let n_sat = 20usize;

        // 1. Thin synthetic disk in XY plane (z thickness ~ 2% of radius) with coherent rotation
        let mut disk_subs = Vec::with_capacity(n_sat);
        for i in 0..n_sat {
            let r = 40.0 + (i as f64) * 9.0;
            let phi = (i as f64) * (2.0 * PI / (n_sat as f64)) + 0.1 * rng.normal();
            let z = 0.018 * r * rng.normal();
            let pos = [r * phi.cos(), r * phi.sin(), z];
            let vel = [-150.0 * phi.sin(), 150.0 * phi.cos(), 3.0 * rng.normal()];
            disk_subs.push(SubhaloRecord {
                id: i as u32 + 1,
                name: format!("DiskSat-{i}"),
                m_sub_msun: 1e9,
                m_peak_msun: 2e9,
                mu_ratio: 1e-3,
                m_star_msun: 1e7,
                m_v_mag: Some(-12.0),
                v_max_kms: 24.0,
                r_max_kpc: 2.0,
                r_half_kpc: 0.4,
                v_half_kms: 14.0,
                pos_kpc: pos,
                vel_kms: vel,
                r_3d_kpc: norm3(pos),
                r_over_r200: norm3(pos) / 220.0,
                is_luminous: true,
                is_quenched: true,
                is_massive_failure: false,
                core_factor: 0.3,
            });
        }

        let disk_plane = compute_plane_of_satellites(&disk_subs, 1000, 42);
        assert!(
            disk_plane.c_over_a < 0.05,
            "Thin disk c/a should be < 0.05, got {:.4}",
            disk_plane.c_over_a
        );
        assert!(
            disk_plane.p_value_ca < 0.01,
            "Thin disk isotropic p-value should be < 0.01, got {:.4}",
            disk_plane.p_value_ca
        );
        assert!(
            disk_plane.f_corotating > 0.95,
            "Co-rotating disk should have f_corot > 0.95, got {:.3}",
            disk_plane.f_corotating
        );

        // 2. Truly isotropic satellite distribution (quasi-uniform Fibonacci sphere + jitter)
        let mut iso_subs = Vec::with_capacity(n_sat);
        let golden_angle = PI * (3.0 - 5.0_f64.sqrt());
        for i in 0..n_sat {
            let r = 40.0 + (i as f64) * 9.0;
            let y = 1.0 - (2.0 * (i as f64 + 0.5)) / (n_sat as f64);
            let rad = (1.0 - y * y).max(0.0).sqrt();
            let theta = golden_angle * (i as f64);
            let u = normalize3([
                rad * theta.cos() + 0.12 * rng.normal(),
                y + 0.12 * rng.normal(),
                rad * theta.sin() + 0.12 * rng.normal(),
            ]);
            let vdir = rng.unit_sphere();
            let pos = [u[0] * r, u[1] * r, u[2] * r];
            let vel = [vdir[0] * 140.0, vdir[1] * 140.0, vdir[2] * 140.0];
            iso_subs.push(SubhaloRecord {
                id: i as u32 + 1,
                name: format!("IsoSat-{i}"),
                m_sub_msun: 1e9,
                m_peak_msun: 2e9,
                mu_ratio: 1e-3,
                m_star_msun: 1e7,
                m_v_mag: Some(-12.0),
                v_max_kms: 24.0,
                r_max_kpc: 2.0,
                r_half_kpc: 0.4,
                v_half_kms: 14.0,
                pos_kpc: pos,
                vel_kms: vel,
                r_3d_kpc: r,
                r_over_r200: r / 220.0,
                is_luminous: true,
                is_quenched: false,
                is_massive_failure: false,
                core_factor: 0.3,
            });
        }
        let iso_plane = compute_plane_of_satellites(&iso_subs, 1000, 99);
        assert!(
            iso_plane.p_value_ca > 0.1,
            "Isotropic system should have p_iso > 0.1, got {:.4} (c/a = {:.3})",
            iso_plane.p_value_ca,
            iso_plane.c_over_a
        );
    }

    #[test]
    fn test_tbtf_massive_failures_dmo_vs_cored_baryonic() {
        let dsphs = classical_mw_dsphs();
        assert_eq!(dsphs.len(), 9);

        // High-V_max cuspy NFW DMO subhalo (V_max = 42 km/s, R_max = 2.8 kpc, core_factor = 0)
        // must be flagged as a massive failure
        assert!(
            is_tbtf_massive_failure(42.0, 2.8, 0.0, &dsphs),
            "Cuspy V_max=42 km/s subhalo should be a TBTF massive failure"
        );

        // Strongly cored / reduced V_max baryonic subhalo should NOT be a massive failure
        assert!(
            !is_tbtf_massive_failure(26.0, 3.6, 0.9, &dsphs),
            "Cored/stripped subhalo should not be a TBTF massive failure"
        );
        assert!(
            !is_tbtf_massive_failure(34.0, 4.2, 1.4, &dsphs),
            "Strongly cored subhalo (r_c/r_s = 1.4) should drop below classical dSph bounds"
        );

        // Full FIRE-2 preset comparison: Baryonic mode strictly reduces N_TBTF vs DMO
        let res_dmo = analyze_substructure(&SubstructureRequest {
            preset: SubstructurePreset::Fire2BaryonicVsDmo,
            physics_mode: PhysicsMode::Dmo,
            n_mc: 200,
            seed: 45_2026,
            ..Default::default()
        });
        let res_bary = analyze_substructure(&SubstructureRequest {
            preset: SubstructurePreset::Fire2BaryonicVsDmo,
            physics_mode: PhysicsMode::Baryonic,
            n_mc: 200,
            seed: 45_2026,
            ..Default::default()
        });

        assert!(
            res_dmo.tbtf.n_massive_failures >= 4,
            "DMO FIRE-2 host should have >= 4 TBTF massive failures, got {}",
            res_dmo.tbtf.n_massive_failures
        );
        assert!(
            res_bary.tbtf.n_massive_failures < res_dmo.tbtf.n_massive_failures,
            "Baryonic mode should reduce TBTF failures ({} vs DMO {})",
            res_bary.tbtf.n_massive_failures,
            res_dmo.tbtf.n_massive_failures
        );
        assert!(
            res_bary.inner_depletion_ratio < 0.85,
            "Baryonic disk tidal stripping should deplete inner subhalos (got {:.3})",
            res_bary.inner_depletion_ratio
        );

        // Verify CSV & LaTeX exporters
        let csv = format_substructure_csv(&res_bary);
        assert!(csv.contains("v_max_kms,r_max_kpc"));
        let tex = format_substructure_apj_latex(&res_bary);
        assert!(tex.contains("\\begin{deluxetable*}"));
    }

    fn make_test_satellite(id: u32, pos: [f64; 3], vel: [f64; 3]) -> SubhaloRecord {
        let r = norm3(pos);
        SubhaloRecord {
            id,
            name: format!("TestSat-{id}"),
            m_sub_msun: 1e9,
            m_peak_msun: 2e9,
            mu_ratio: 1e-3,
            m_star_msun: 1e7,
            m_v_mag: Some(-12.0),
            v_max_kms: 24.0,
            r_max_kpc: 2.0,
            r_half_kpc: 0.4,
            v_half_kms: 14.0,
            pos_kpc: pos,
            vel_kms: vel,
            r_3d_kpc: r,
            r_over_r200: r / 220.0,
            is_luminous: true,
            is_quenched: true,
            is_massive_failure: false,
            core_factor: 0.3,
        }
    }

    #[test]
    fn test_plane_of_satellites_position_only_and_radial_velocities_do_not_fabricate_poles() {
        let n_sat = 16usize;

        // 1. Position-only thin XY disk (all velocities zero => |r x v| == 0)
        let pos_only: Vec<SubhaloRecord> = (0..n_sat)
            .map(|i| {
                let r = 45.0 + (i as f64) * 10.0;
                let phi = (i as f64) * (2.0 * PI / (n_sat as f64));
                let z = if i % 2 == 0 { 0.015 * r } else { -0.015 * r };
                make_test_satellite(i as u32 + 1, [r * phi.cos(), r * phi.sin(), z], [0.0; 3])
            })
            .collect();

        let res_pos = compute_plane_of_satellites(&pos_only, 500, 42);
        assert!(
            res_pos.c_over_a < 0.05 && res_pos.p_value_ca < 0.01,
            "Spatial thin disk must still be detected: c/a={:.4}, p_ca={:.4}",
            res_pos.c_over_a,
            res_pos.p_value_ca
        );
        assert_eq!(res_pos.p_value_poles, 1.0);
        assert_eq!(res_pos.f_corotating, 0.0);
        assert_eq!(res_pos.pole_alignment_deg, 90.0);
        assert_eq!(res_pos.pole_dispersion_deg, 90.0);
        assert_eq!(res_pos.mean_orbital_pole, [0.0, 0.0, 0.0]);
        assert!(res_pos.satellites.iter().all(|s| !s.is_corotating));
        assert!(res_pos.satellites.iter().all(|s| !s.has_valid_pole));

        // 2. Purely radial velocities (v parallel to r => |r x v| == 0)
        let radial_only: Vec<SubhaloRecord> = pos_only
            .iter()
            .map(|s| {
                let r_hat = normalize3(s.pos_kpc);
                let vel = [r_hat[0] * 180.0, r_hat[1] * 180.0, r_hat[2] * 180.0];
                make_test_satellite(s.id, s.pos_kpc, vel)
            })
            .collect();

        let res_rad = compute_plane_of_satellites(&radial_only, 500, 42);
        assert_eq!(res_rad.p_value_poles, 1.0);
        assert_eq!(res_rad.f_corotating, 0.0);
        assert_eq!(res_rad.pole_alignment_deg, 90.0);
        assert_eq!(res_rad.pole_dispersion_deg, 90.0);
        assert_eq!(res_rad.mean_orbital_pole, [0.0, 0.0, 0.0]);
        assert!(res_rad.satellites.iter().all(|s| !s.is_corotating));
        assert!(res_rad.satellites.iter().all(|s| !s.has_valid_pole));

        // 3. Single valid orbital pole (k = 1 < 2 => coherence still undefined)
        let mut single_vel = pos_only.clone();
        single_vel[0].vel_kms = [0.0, 150.0, 0.0];
        let res_one = compute_plane_of_satellites(&single_vel, 500, 42);
        assert_eq!(res_one.p_value_poles, 1.0);
        assert_eq!(res_one.f_corotating, 0.0);
        assert_eq!(res_one.pole_alignment_deg, 90.0);
        assert_eq!(res_one.pole_dispersion_deg, 90.0);
        assert_eq!(res_one.mean_orbital_pole, [0.0, 0.0, 0.0]);
        assert!(res_one.satellites.iter().all(|s| !s.is_corotating));
        assert_eq!(
            res_one.satellites.iter().filter(|s| s.has_valid_pole).count(),
            1
        );
        assert!(res_one
            .satellites
            .iter()
            .find(|s| s.subhalo_id == 1)
            .unwrap()
            .has_valid_pole);
    }

    #[test]
    fn test_plane_of_satellites_partial_velocity_catalog_excludes_missing_poles() {
        // 20 satellites in a flat XY disk (plane_normal = [0, 0, +/-1]).
        // Only k = 4 satellites have valid velocities, with orbital poles in the XY plane
        // (two along +x, two along +y), perpendicular to plane_normal:
        //   mean_pole = [1/sqrt(2), 1/sqrt(2), 0], alignment_deg = 90 deg, delta_std = 45 deg.
        // The remaining 16 satellites have missing velocities [0, 0, 0] and must NOT fabricate
        // poles along plane_normal or inflate the MC null sample size from k = 4 to N = 20.
        let mut subs = Vec::with_capacity(20);
        subs.push(make_test_satellite(1, [0.0, 80.0, 0.0], [0.0, 0.0, 150.0])); // j_hat = +x
        subs.push(make_test_satellite(2, [0.0, 110.0, 0.0], [0.0, 0.0, 150.0])); // j_hat = +x
        subs.push(make_test_satellite(3, [-90.0, 0.0, 0.0], [0.0, 0.0, 150.0])); // j_hat = +y
        subs.push(make_test_satellite(4, [-120.0, 0.0, 0.0], [0.0, 0.0, 150.0])); // j_hat = +y
        for i in 4..20 {
            let r = 50.0 + (i as f64) * 8.0;
            let phi = (i as f64) * (2.0 * PI / 16.0);
            subs.push(make_test_satellite(
                i as u32 + 1,
                [r * phi.cos(), r * phi.sin(), 0.0],
                [0.0; 3],
            ));
        }

        let res = compute_plane_of_satellites(&subs, 1000, 123);

        // Mean pole must lie in the XY plane perpendicular to plane_normal (alignment ~ 90 deg)
        assert!(
            (res.pole_alignment_deg - 90.0).abs() < 1e-6,
            "Expected pole_alignment_deg = 90.0 deg from k=4 valid poles, got {:.4}",
            res.pole_alignment_deg
        );
        // Dispersion of two +x and two +y poles around [1/sqrt(2), 1/sqrt(2), 0] is exactly 45 deg
        assert!(
            (res.pole_dispersion_deg - 45.0).abs() < 1e-6,
            "Expected pole_dispersion_deg = 45.0 deg, got {:.4}",
            res.pole_dispersion_deg
        );
        // Against the k = 4 isotropic null, delta_std = 45 deg is NOT a >3-sigma detection
        // (whereas an N = 20 isotropic null would falsely give p ~ 0.001).
        assert!(
            res.p_value_poles > 0.05,
            "Expected non-significant p_value_poles (> 0.05) for k=4 null at 45 deg, got {:.4}",
            res.p_value_poles
        );
        // Missing-velocity satellites must not be flagged as co-rotating or having valid poles,
        // while real poles at (0 deg, 0 deg) (subhalo_id 1..=2) remain distinguishable via has_valid_pole.
        for sat in &res.satellites {
            if sat.subhalo_id <= 4 {
                assert!(
                    sat.has_valid_pole,
                    "Satellite {} with valid velocity must have has_valid_pole = true",
                    sat.subhalo_id
                );
            } else {
                assert!(
                    !sat.has_valid_pole,
                    "Satellite {} without velocity must have has_valid_pole = false",
                    sat.subhalo_id
                );
                assert!(
                    !sat.is_corotating,
                    "Satellite {} without velocity must have is_corotating = false",
                    sat.subhalo_id
                );
            }
        }
    }

    #[test]
    fn test_fast_rng_for_trial_disjoint_states_including_zero_seed() {
        for &seed in &[0u64, 1, 42, u64::MAX] {
            let mut seen_words = std::collections::HashSet::with_capacity(64 * 4);
            let mut seen_draws = std::collections::HashSet::with_capacity(64 * 8);
            for trial in 0..64 {
                let mut rng_a = FastRng::for_trial(seed, trial);
                let rng_b = FastRng::for_trial(seed, trial);
                assert_eq!(rng_a.s, rng_b.s, "trial {trial} state must be deterministic");
                for &word in &rng_a.s {
                    assert!(
                        seen_words.insert(word),
                        "shared xoshiro256** state word across MC trials at seed={seed}, trial={trial}"
                    );
                }
                for step in 0..8 {
                    assert!(
                        seen_draws.insert(rng_a.next_u64()),
                        "duplicate MC draw at seed={seed}, trial={trial}, step={step}"
                    );
                }
            }
        }
    }

    #[test]
    fn test_sym3x3_cardano_eigenvalues_match_jacobi_reference() {
        let cases: [[[f64; 3]; 3]; 5] = [
            // Diagonal matrix
            [[4.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 9.0]],
            // Degenerate isotropic sphere
            [[2.5, 0.0, 0.0], [0.0, 2.5, 0.0], [0.0, 0.0, 2.5]],
            // Strongly flattened disk with off-diagonal tilt
            [[12.3, 1.8, -0.7], [1.8, 9.4, 0.4], [-0.7, 0.4, 0.35]],
            // Prolate filament
            [[25.0, -4.2, 3.1], [-4.2, 2.1, -0.9], [3.1, -0.9, 1.8]],
            // Near-degenerate pair
            [[5.0, 0.5, 0.5], [0.5, 5.0, 0.5], [0.5, 0.5, 5.0]],
        ];
        for (idx, m) in cases.iter().enumerate() {
            let (j_evals, _) = jacobi_eigen_sym3x3(*m);
            let c_evals =
                sym3x3_eigenvalues_desc(m[0][0], m[1][1], m[2][2], m[0][1], m[0][2], m[1][2]);
            for k in 0..3 {
                assert!(
                    (j_evals[k] - c_evals[k]).abs() < 1e-11,
                    "case {idx} eig[{k}] mismatch: jacobi={}, cardano={}",
                    j_evals[k],
                    c_evals[k]
                );
            }
        }
    }

    #[test]
    fn wave94f_substructure_golden_parity() {
        // 1. Moster+13 SHMR parity vs naive powf implementation
        let m1 = 10f64.powf(11.590);
        for &m_peak in &[1.0e8, 5.0e9, 2.0e11, 1.5e12] {
            let fast = shmr_moster13_mstar(m_peak);
            let ratio = (m_peak / m1).max(1e-8);
            let naive = (2.0 * 0.0351 / (ratio.powf(-1.376) + ratio.powf(0.608)) * m_peak).max(1.0);
            assert!((fast - naive).abs() / naive <= 1e-12);
        }

        // 2. Behroozi+19 SHMR parity vs naive 10^powf implementation
        for &m_peak in &[1.0e8, 1.0e10, 5.0e11, 2.0e12] {
            let fast = shmr_behroozi19_mstar(m_peak);
            let x = m_peak.max(1e6).log10() - 11.80;
            let term1 = -((10f64.powf(-1.96 * x) + 10f64.powf(-0.44 * x)).log10());
            let term2 = 0.39 * ((1.0 + x.exp()).ln()).powf(1.2) / (1.0 + 10f64.powf(-x).exp());
            let naive = 10f64.powf((-1.435 + 11.80 + term1 + term2).clamp(2.0, 12.5));
            assert!((fast - naive).abs() / naive <= 1e-12);
        }

        // 3. SHMF benchmark curves parity vs powf(-0.90) / powf(-0.88)
        let (aq, el, tng) = build_shmf_benchmarks();
        assert_eq!(aq.len(), 29);
        for i in 0..=28 {
            let log_mu = -5.0 + (i as f64) * (4.0 / 28.0);
            let mu = 10f64.powf(log_mu);
            let aq_ref = 0.032 * mu.powf(-0.90);
            let el_ref = 0.036 * mu.powf(-0.90);
            let tng_ref = 0.020 * mu.powf(-0.88);
            assert!((aq[i].y - aq_ref).abs() / aq_ref <= 1e-12);
            assert!((el[i].y - el_ref).abs() / el_ref <= 1e-12);
            assert!((tng[i].y - tng_ref).abs() / tng_ref <= 1e-12);
        }
    }

    #[test]
    fn test_wave108c_substructure_perf_golden_parity() {
        let (_, _, subs) = generate_synthetic_subhalos(
            SubstructurePreset::MilkyWayTng50,
            PhysicsMode::Baryonic,
            42,
            None,
            None,
        );

        // 1. Single-pass TBTF cumulative Vmax histogram parity vs direct filter().count()
        let tbtf = compute_tbtf(&subs, 10, 2);
        for pt in &tbtf.vmax_function {
            let expected = subs.iter().filter(|s| s.v_max_kms >= pt.v_max_kms).count();
            assert_eq!(pt.n_cum, expected, "TBTF n_cum mismatch at v_cut={}", pt.v_max_kms);
        }

        // 2. Plane-of-satellites MC pre-squared radii + select_nth_unstable_by parity
        let p1 = compute_plane_of_satellites(&subs, 500, 1234);
        let p2 = compute_plane_of_satellites(&subs, 500, 1234);
        assert!((p1.c_over_a - p2.c_over_a).abs() <= 1e-12);
        assert!((p1.mc_ca_median - p2.mc_ca_median).abs() <= 1e-12);
        assert!((p1.mc_ca_p05 - p2.mc_ca_p05).abs() <= 1e-12);
        assert!((p1.mc_ca_p95 - p2.mc_ca_p95).abs() <= 1e-12);
        assert!((p1.p_value_ca - p2.p_value_ca).abs() <= 1e-12);
        assert!((p1.p_value_poles - p2.p_value_poles).abs() <= 1e-12);
        assert!(p1.mc_ca_p05 <= p1.mc_ca_median && p1.mc_ca_median <= p1.mc_ca_p95);

        // 3. Zero-clone analyze_substructure parity across both modes
        let res_bary = analyze_substructure(&SubstructureRequest {
            physics_mode: PhysicsMode::Baryonic,
            n_mc: 200,
            seed: 77,
            ..Default::default()
        });
        let res_dmo = analyze_substructure(&SubstructureRequest {
            physics_mode: PhysicsMode::Dmo,
            n_mc: 200,
            seed: 77,
            ..Default::default()
        });
        assert!(res_bary.shmf.n_total_subhalos > 0 && res_dmo.shmf.n_total_subhalos > 0);
        assert!(res_dmo.tbtf.n_massive_failures >= res_bary.tbtf.n_massive_failures);
    }
}
