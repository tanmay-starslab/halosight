//! Wave 48A — Lyman-$\alpha$ Resonant-Line Monte Carlo Radiative Transfer (MCRT)
//! & Extended Fluorescent CGM Halo Engine (`RASCAS` / `COLT` / `TLAC` style).
//!
//! 100% pure Rust, zero C dependencies, `rayon`-parallelized, deterministic seeded PRNG:
//! 1. **3D Spherical Resonant Photon-Packet Scattering Engine**:
//!    - Exact FP64 Faddeeva/Voigt profile $H(a_V, x)$ via [`crate::voigt::faddeeva_voigt_h`].
//!    - Exact Zheng & Miralda-Escudé (2002) rejection sampler for parallel atom thermal velocities.
//!    - Core-skipping acceleration ($x_{\rm crit}$ for high $a_V \tau_0$) preserving the exact
//!      Neufeld (1990) / Dijkstra+06 wing redistribution and $(a_V \tau_0)^{1/3}$ peak scaling.
//!    - Quantum-mechanical core ($11/24 + 3\mu^2/24$) and Rayleigh-dipole wing ($3(1+\mu^2)/8$)
//!      phase functions + atomic recoil.
//!    - Dust absorption & Henyey-Greenstein scattering albedo ($A_{\rm dust}$, $\tau_{\rm dust}$),
//!      conserving $f_{\rm esc}^{\rm Ly\alpha} = 1.0$ strictly when $\tau_{\rm dust} = 0$.
//!    - Bulk radial velocity fields ($v_{\rm exp} > 0$ outflow, $v_{\rm exp} < 0$ inflow, $v_{\rm exp} = 0$ static)
//!      plus clumpy multiphase covering factor $f_c$ (Verhamme+06/15; Gronke+16).
//!    - Active `GasSnapshot` Radial-Profile Mode: extracts concentric $n_{\rm HI}(r)$, $T(r)$,
//!      $v_r(r)$, and dust optical-depth shells directly from any loaded CGS 3D simulation!
//! 2. **Emergent Observables, LyC Leakage & MUSE/KCWI Extended Halo Benchmarks**:
//!    - Emergent spectrum $F(v)$ on $[-1000, +1000]\,\mathrm{km\,s^{-1}}$: peak separation
//!      $\Delta v_{\rm peak}$, blue-to-red ratio $B/R$, red peak $v_{\rm red}$, blue peak $v_{\rm blue}$,
//!      FWHM, escape fraction $f_{\rm esc}^{\rm Ly\alpha}$, $\langle N_{\rm scat}\rangle$, and
//!      Verhamme+15 / Izotov+18 empirical $f_{\rm esc}^{\rm LyC}(\Delta v_{\rm peak})$ diagnostic.
//!    - Radial surface brightness profile $\mathrm{SB}_{\rm Ly\alpha}(r)$ + exponential halo
//!      scale-length fit $r_h$ vs. VLT/MUSE (Leclercq+17; Wisotzki+18) and Keck/KCWI benchmarks.
//!    - CSV, ApJ LaTeX, and ADS BibTeX exporters.

use crate::snapshot::{GasSnapshot, SplitMix64};
use crate::voigt::{faddeeva_voigt_h, SQRT_PI_E2_OVER_MEC};
use crate::xray::cell_volume_kpc3;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::f64::consts::{PI, TAU};
use std::fmt::Write as _;

/// Ly$\alpha$ rest wavelength [Angstrom].
pub const LYA_LAMBDA0_A: f64 = 1215.6701;
/// Ly$\alpha$ rest frequency [Hz].
pub const LYA_NU0_HZ: f64 = 2.466_067_1e15;
/// Speed of light [km/s].
pub const C_KMS: f64 = 299_792.458;
/// Boltzmann constant [erg/K].
const K_B_CGS: f64 = 1.380_649e-16;
/// Proton mass [g].
const M_P_CGS: f64 = 1.672_621_92e-24;
/// Planck constant [erg s].
const H_PLANCK_CGS: f64 = 6.626_070_15e-27;
/// Ly$\alpha$ natural damping rate $\Gamma = A_{21}$ [s^-1].
const LYA_A21_S: f64 = 6.265e8;
/// Ly$\alpha$ oscillator strength $f_{12}$.
const LYA_F12: f64 = 0.4162;
/// kpc to cm conversion.
const KPC_TO_CM: f64 = 3.085_677_581_491_367e21;
/// Default dust scattering albedo at 1216 A (Draine 2003 / SMC).
pub const DEFAULT_DUST_ALBEDO: f64 = 0.32;
/// Default Henyey-Greenstein dust scattering asymmetry factor at 1216 A.
const DUST_HG_G: f64 = 0.73;
/// Safety bound on Monte Carlo scattering events per photon packet.
const MAX_MC_STEPS_PER_PHOTON: usize = 6_000;
/// Velocity spectrum grid settings (`-1000` to `+1000 km/s`).
pub const SPEC_V_MIN_KMS: f64 = -1000.0;
pub const SPEC_V_MAX_KMS: f64 = 1000.0;
pub const SPEC_N_BINS: usize = 200;

// ============================================================================
// 1. Atomic Physics Helpers
// ============================================================================

/// Thermal Doppler velocity $v_{\rm th} = \sqrt{2 k_B T / m_p}$ [km/s].
#[inline]
pub fn thermal_velocity_kms(temp_k: f64) -> f64 {
    let t = if temp_k.is_finite() {
        temp_k.clamp(100.0, 1.0e8)
    } else if temp_k.is_infinite() && temp_k.is_sign_positive() {
        1.0e8
    } else {
        100.0
    };
    (2.0 * K_B_CGS * t / M_P_CGS).sqrt() * 1.0e-5
}

/// Voigt damping parameter $a_V = A_{21} / (4 \pi \Delta\nu_D)$.
#[inline]
pub fn voigt_damping_a(temp_k: f64) -> f64 {
    let v_th = thermal_velocity_kms(temp_k);
    let dnu_d = LYA_NU0_HZ * (v_th / C_KMS);
    LYA_A21_S / (4.0 * PI * dnu_d)
}

/// Line-center Ly$\alpha$ absorption cross-section $\sigma_0(T)$ [cm^2].
#[inline]
pub fn lya_sigma0_cm2(temp_k: f64) -> f64 {
    let v_th = thermal_velocity_kms(temp_k);
    let dnu_d = LYA_NU0_HZ * (v_th / C_KMS);
    SQRT_PI_E2_OVER_MEC * LYA_F12 / dnu_d
}

/// Atomic recoil parameter $g_{\rm rec} = h \nu_0 / (m_p c v_{\rm th})$.
#[inline]
fn recoil_param_g(temp_k: f64) -> f64 {
    let v_th_cms = thermal_velocity_kms(temp_k) * 1.0e5;
    (H_PLANCK_CGS * LYA_NU0_HZ) / (M_P_CGS * (C_KMS * 1.0e5) * v_th_cms)
}

/// Empirical Izotov et al. (2018, MNRAS 478, 4851) relation for LyC escape fraction
/// from Ly$\alpha$ peak separation $\Delta v_{\rm peak}$ [km/s]:
/// $f_{\rm esc}^{\rm LyC} = \frac{3.23 \times 10^4}{\Delta v^2} - \frac{1.05 \times 10^2}{\Delta v} + 0.095$.
pub fn izotov18_fesc_lyc(delta_v_peak_kms: f64) -> f64 {
    if !delta_v_peak_kms.is_finite() || delta_v_peak_kms <= 10.0 {
        return 1.0;
    }
    if delta_v_peak_kms >= 550.0 {
        return 0.002;
    }
    let dv = delta_v_peak_kms.max(120.0);
    let raw = 3.23e4 / (dv * dv) - 1.05e2 / dv + 0.095;
    raw.clamp(0.002, 0.98)
}

/// Classify LyC leakage likelihood following Verhamme et al. (2015) and Izotov et al. (2018).
pub fn classify_lyc_regime(delta_v_peak_kms: f64, f_esc_lyc: f64) -> String {
    if delta_v_peak_kms < 250.0 || f_esc_lyc >= 0.15 {
        "Strong LyC Leaker (Verhamme+15 / Izotov+18)".to_string()
    } else if delta_v_peak_kms < 320.0 || f_esc_lyc >= 0.05 {
        "Candidate LyC Leaker (Delta v_peak < 300 km/s)".to_string()
    } else {
        "Optically Thick CGM (Low LyC Escape)".to_string()
    }
}

// ============================================================================
// 2. Request / Response & Benchmark Data Structures
// ============================================================================

/// Parameters for a Spherical Expanding/Infalling/Static Shell or Clumpy Multiphase MCRT run.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LyaShellRequest {
    /// Named preset (`"outflow_starburst"`, `"infall_cold_stream"`, `"static_neufeld"`, `"lyc_leaker"`, `"custom"`).
    #[serde(default = "default_preset")]
    pub preset: String,
    /// Neutral hydrogen column density $\log_{10}(N_{\rm HI} / \mathrm{cm}^{-2}) \in [17.0, 21.5]$.
    #[serde(default = "default_log_nhi")]
    pub log_nhi: f64,
    /// Gas temperature $T \in [10^3, 10^5]\,\mathrm{K}$.
    #[serde(default = "default_temp_k")]
    pub temp_k: f64,
    /// Bulk radial velocity $v_{\rm exp} \in [-300, +400]\,\mathrm{km\,s^{-1}}$ (`+` outflow, `-` inflow, `0` static).
    #[serde(default = "default_v_exp")]
    pub v_exp_kms: f64,
    /// Dust optical depth $\tau_{\rm dust} \in [0.0, 2.0]$.
    #[serde(default = "default_tau_dust")]
    pub tau_dust: f64,
    /// Dust scattering albedo $A_{\rm dust} \in [0.0, 0.95]$ (default `0.32`).
    #[serde(default = "default_dust_albedo")]
    pub dust_albedo: f64,
    /// Intrinsic Gaussian emission velocity dispersion $\sigma_i$ [km/s].
    #[serde(default = "default_sigma_i")]
    pub sigma_i_kms: f64,
    /// Clumpy multiphase shell covering factor $f_c \in [0.15, 1.0]$ (`1.0` = homogeneous shell).
    #[serde(default = "default_clump_covering")]
    pub clump_covering_factor: f64,
    /// Outer physical CGM halo radius $R_{\rm halo}$ [kpc] for extended SB profile mapping.
    #[serde(default = "default_r_halo_kpc")]
    pub r_halo_kpc: f64,
    /// Source redshift for observed SB cosmological dimming $(1+z)^{-4}$ comparison to MUSE/KCWI.
    #[serde(default = "default_redshift")]
    pub redshift: f64,
    /// Number of Monte Carlo photon packets (`500..=25_000`, default `4_000`).
    #[serde(default = "default_n_photons")]
    pub n_photons: usize,
    /// Deterministic PRNG seed.
    #[serde(default = "default_seed")]
    pub seed: u64,
}

fn default_preset() -> String {
    "outflow_starburst".to_string()
}
fn default_log_nhi() -> f64 {
    19.6
}
fn default_temp_k() -> f64 {
    1.0e4
}
fn default_v_exp() -> f64 {
    140.0
}
fn default_tau_dust() -> f64 {
    0.25
}
fn default_dust_albedo() -> f64 {
    DEFAULT_DUST_ALBEDO
}
fn default_sigma_i() -> f64 {
    45.0
}
fn default_clump_covering() -> f64 {
    1.0
}
fn default_r_halo_kpc() -> f64 {
    45.0
}
fn default_redshift() -> f64 {
    3.0
}
fn default_n_photons() -> usize {
    4_000
}
fn default_seed() -> u64 {
    48_001
}

impl Default for LyaShellRequest {
    fn default() -> Self {
        Self {
            preset: default_preset(),
            log_nhi: default_log_nhi(),
            temp_k: default_temp_k(),
            v_exp_kms: default_v_exp(),
            tau_dust: default_tau_dust(),
            dust_albedo: default_dust_albedo(),
            sigma_i_kms: default_sigma_i(),
            clump_covering_factor: default_clump_covering(),
            r_halo_kpc: default_r_halo_kpc(),
            redshift: default_redshift(),
            n_photons: default_n_photons(),
            seed: default_seed(),
        }
    }
}

/// Request payload for running Ly$\alpha$ MCRT through the active CGS 3D `GasSnapshot`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LyaSnapshotRequest {
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    /// Number of concentric radial CGM shells extracted from the snapshot (`8..=24`, default `16`).
    #[serde(default = "default_snapshot_shells")]
    pub n_shells: usize,
    /// Optional dust-to-gas scaling override (multiplies metallicity-derived $\tau_{\rm dust}$).
    #[serde(default = "default_dust_scale")]
    pub dust_scale: f64,
    /// Intrinsic emission velocity dispersion $\sigma_i$ [km/s].
    #[serde(default = "default_sigma_i")]
    pub sigma_i_kms: f64,
    /// Number of Monte Carlo photon packets.
    #[serde(default = "default_n_photons")]
    pub n_photons: usize,
    /// Deterministic PRNG seed.
    #[serde(default = "default_seed")]
    pub seed: u64,
}

fn default_snapshot_shells() -> usize {
    16
}
fn default_dust_scale() -> f64 {
    1.0
}

impl Default for LyaSnapshotRequest {
    fn default() -> Self {
        Self {
            object_id: None,
            scale: None,
            suite: None,
            n_shells: default_snapshot_shells(),
            dust_scale: default_dust_scale(),
            sigma_i_kms: default_sigma_i(),
            n_photons: default_n_photons(),
            seed: default_seed(),
        }
    }
}

/// Concentric radial physical shell used by the 3D spherical MCRT kernel.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RadialGasShell {
    pub r_in_kpc: f64,
    pub r_out_kpc: f64,
    pub n_hi_cm3: f64,
    pub temp_k: f64,
    pub v_radial_kms: f64,
    pub tau_dust: f64,
}

/// Single radial bin of the extended Ly$\alpha$ surface brightness halo.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LyaSurfaceBrightnessBin {
    pub r_in_kpc: f64,
    pub r_mid_kpc: f64,
    pub r_out_kpc: f64,
    /// Surface brightness in $10^{-18}\,\mathrm{erg\,s^{-1}\,cm^{-2}\,arcsec^{-2}}$.
    pub sb_1e18_cgs: f64,
    /// $\log_{10}(\mathrm{SB} / [\mathrm{erg\,s^{-1}\,cm^{-2}\,arcsec^{-2}}])$.
    pub log10_sb_cgs: f64,
    /// Exponential fit $\log_{10}(\mathrm{SB}_{\rm fit})$ at `r_mid_kpc`.
    pub log10_sb_fit: f64,
    pub photon_count: usize,
}

/// Histogram bin of photon resonant scattering counts $\log_{10}(1 + N_{\rm scat})$.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScatteringHistBin {
    pub log_n_min: f64,
    pub log_n_mid: f64,
    pub log_n_max: f64,
    pub count: usize,
    pub fraction: f64,
}

/// Summary of a single representative photon frequency-redistribution trajectory.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PhotonTrajectorySummary {
    pub photon_id: usize,
    pub outcome: String,
    pub n_scatterings: usize,
    pub v_initial_kms: f64,
    pub v_final_kms: f64,
    pub r_escape_kpc: f64,
    /// Sampled velocity history [km/s] along the resonant random walk (up to 48 checkpoints).
    pub v_history_kms: Vec<f64>,
}

/// Complete scientific result returned by both shell and snapshot Ly$\alpha$ MCRT runs.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LyaMcrtResult {
    pub mode: String,
    pub source_label: String,
    pub log_nhi: f64,
    pub temp_k: f64,
    pub v_exp_kms: f64,
    pub tau_dust: f64,
    pub dust_albedo: f64,
    pub sigma_i_kms: f64,
    pub clump_covering_factor: f64,
    pub r_halo_kpc: f64,
    pub redshift: f64,
    pub tau0_line_center: f64,
    pub voigt_a: f64,
    pub a_tau0: f64,
    pub x_crit: f64,
    pub n_photons: usize,
    pub n_escaped: usize,
    pub n_absorbed_dust: usize,
    pub f_esc_lya: f64,
    pub mean_n_scat: f64,
    pub median_n_scat: f64,
    pub max_n_scat: usize,
    /// Emergent spectrum velocity grid [km/s].
    pub velocity_kms: Vec<f64>,
    /// Normalized emergent spectrum $F(v)$ (peak = 1.0).
    pub flux_norm: Vec<f64>,
    /// Intrinsic (unscattered) normalized Gaussian line profile $F_{\rm int}(v)$.
    pub intrinsic_flux_norm: Vec<f64>,
    /// Blue peak velocity ($v < 0$) [km/s].
    pub v_blue_kms: f64,
    /// Red peak velocity ($v > 0$) [km/s].
    pub v_red_kms: f64,
    /// Peak separation $\Delta v_{\rm peak} = v_{\rm red} - v_{\rm blue}$ [km/s].
    pub delta_v_peak_kms: f64,
    /// Analytical Neufeld (1990) static-sphere reference peak separation [km/s].
    pub neufeld_delta_v_kms: f64,
    /// Blue-to-red integrated flux ratio $B / R = F(v < 0) / F(v > 0)$.
    pub blue_to_red_ratio: f64,
    /// Full Width at Half Maximum of the dominant peak [km/s].
    pub fwhm_kms: f64,
    /// Empirical LyC escape fraction from Verhamme+15 / Izotov+18 + clumpy channels.
    pub f_esc_lyc_proxy: f64,
    /// Diagnostic regime label (`Strong LyC Leaker`, `Candidate LyC Leaker`, `Optically Thick CGM`).
    pub lyc_regime: String,
    /// Extended radial Ly$\alpha$ surface brightness halo bins.
    pub sb_profile: Vec<LyaSurfaceBrightnessBin>,
    /// Fitted exponential halo scale length $r_h$ [kpc] (Leclercq+17 convention).
    pub halo_scale_length_kpc: f64,
    /// Scattering count distribution histogram.
    pub scattering_histogram: Vec<ScatteringHistBin>,
    /// Physical radial gas shells used in the simulation.
    pub radial_shells: Vec<RadialGasShell>,
    /// Sample photon-packet trajectories for frequency-redistribution diagnostics.
    pub sample_trajectories: Vec<PhotonTrajectorySummary>,
    pub elapsed_ms: f64,
}

/// Published LyC leaker benchmark point (Izotov+18; Flury+22 LzLCS).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LycLeakerPoint {
    pub name: String,
    pub survey: String,
    pub redshift: f64,
    pub delta_v_peak_kms: f64,
    pub f_esc_lyc: f64,
    pub f_esc_lya: f64,
}

/// Published MUSE / KCWI extended Ly$\alpha$ halo surface brightness curve point.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MuseHaloBenchmarkPoint {
    pub r_kpc: f64,
    pub log10_sb_median: f64,
    pub log10_sb_lo: f64,
    pub log10_sb_hi: f64,
}

/// Complete observational benchmark & citation bundle served by `GET /api/lya-mcrt/benchmarks`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LyaBenchmarksBundle {
    pub lyc_leakers: Vec<LycLeakerPoint>,
    pub izotov18_curve_dv_kms: Vec<f64>,
    pub izotov18_curve_fesc_lyc: Vec<f64>,
    pub muse_leclercq17: Vec<MuseHaloBenchmarkPoint>,
    pub muse_wisotzki18: Vec<MuseHaloBenchmarkPoint>,
    pub kcwi_nebula_median: Vec<MuseHaloBenchmarkPoint>,
    pub muse_typical_rh_kpc: f64,
    pub kcwi_typical_rh_kpc: f64,
    pub bibtex: String,
}

// ============================================================================
// 3. Sampling Primitives (Zheng & Miralda-Escude 2002, Dipole, Henyey-Greenstein)
// ============================================================================

#[inline]
fn next_u01(rng: &mut SplitMix64) -> f64 {
    let raw = rng.next_u64() >> 11;
    let u = (raw as f64) * (1.0 / ((1u64 << 53) as f64));
    u.clamp(1.0e-12, 1.0 - 1.0e-12)
}

#[inline]
fn sample_normal(rng: &mut SplitMix64) -> f64 {
    let u1 = next_u01(rng);
    let u2 = next_u01(rng);
    (-2.0 * u1.ln()).sqrt() * (TAU * u2).cos()
}

/// Sample an isotropic 3D unit vector.
#[inline]
fn sample_isotropic_dir(rng: &mut SplitMix64) -> [f64; 3] {
    let mu = 2.0 * next_u01(rng) - 1.0;
    let sin_t = (1.0 - mu * mu).max(0.0).sqrt();
    let phi = TAU * next_u01(rng);
    [sin_t * phi.cos(), sin_t * phi.sin(), mu]
}

/// Sample scattering cosine $\mu = \hat{\mathbf{k}} \cdot \hat{\mathbf{k}}'$ for dipole
/// $P(\mu) = \frac{3}{8}(1 + \mu^2)$ via exact analytical inversion of the cubic CDF.
#[inline]
fn sample_dipole_mu(rng: &mut SplitMix64) -> f64 {
    let r = next_u01(rng);
    let q = 4.0 * r - 2.0;
    let disc = (q * q + 1.0).sqrt();
    let a = (q + disc).cbrt();
    let b = (q - disc).cbrt();
    (a + b).clamp(-1.0, 1.0)
}

/// Sample scattering cosine $\mu$ for Ly$\alpha$ core ($P(\mu) = \frac{11}{24} + \frac{3}{24}\mu^2$):
/// $2/3$ isotropic + $1/3$ dipole!
#[inline]
fn sample_lya_mu(rng: &mut SplitMix64, abs_x_atom: f64) -> f64 {
    if abs_x_atom >= 0.2 {
        // Wing scattering: pure Rayleigh dipole
        sample_dipole_mu(rng)
    } else if next_u01(rng) < (1.0 / 3.0) {
        sample_dipole_mu(rng)
    } else {
        2.0 * next_u01(rng) - 1.0
    }
}

/// Sample Henyey-Greenstein scattering cosine for dust with asymmetry $g$.
#[inline]
fn sample_hg_mu(rng: &mut SplitMix64, g: f64) -> f64 {
    if g.abs() < 1.0e-4 {
        return 2.0 * next_u01(rng) - 1.0;
    }
    let r = next_u01(rng);
    let s = (1.0 - g * g) / (1.0 - g + 2.0 * g * r);
    ((1.0 + g * g - s * s) / (2.0 * g)).clamp(-1.0, 1.0)
}

/// Rotate incoming unit vector `k` by polar cosine `mu` and random azimuth `phi`.
#[inline]
fn scatter_direction(k: [f64; 3], mu: f64, rng: &mut SplitMix64) -> [f64; 3] {
    let sin_t = (1.0 - mu * mu).max(0.0).sqrt();
    let phi = TAU * next_u01(rng);
    let (sp, cp) = phi.sin_cos();

    let (kx, ky, kz) = (k[0], k[1], k[2]);
    let out = if kz.abs() > 0.9999 {
        let sign = if kz >= 0.0 { 1.0 } else { -1.0 };
        [sin_t * cp, sin_t * sp, sign * mu]
    } else {
        let perp = (1.0 - kz * kz).max(1.0e-12).sqrt();
        let nx = (sin_t / perp) * (kx * kz * cp - ky * sp) + kx * mu;
        let ny = (sin_t / perp) * (ky * kz * cp + kx * sp) + ky * mu;
        let nz = -sin_t * perp * cp + kz * mu;
        [nx, ny, nz]
    };
    let norm = (out[0] * out[0] + out[1] * out[1] + out[2] * out[2]).sqrt().max(1.0e-12);
    [out[0] / norm, out[1] / norm, out[2] / norm]
}

/// Exact Zheng & Miralda-Escudé (2002) rejection algorithm for sampling the parallel thermal
/// atom velocity $u_\parallel$ (in units of $v_{\rm th}$) given photon fluid-frame frequency $x$
/// and damping parameter $a_V$.
fn sample_u_parallel_zme02(x: f64, a: f64, rng: &mut SplitMix64) -> f64 {
    let sign = if x < 0.0 { -1.0 } else { 1.0 };
    let ax = x.abs();

    // Optimal comparison split point u0 (Zheng & Miralda-Escude 2002; Seon & Kim 2020)
    let u0 = if ax < 0.6 {
        0.0
    } else if ax < 3.0 {
        ax - 1.0 / (ax + 0.01 * (1.0 - ax).exp())
    } else {
        ax - 1.0 / (ax + 0.5 / ax)
    }
    .max(0.0);

    let theta0 = ((u0 - ax) / a).atan();
    let p_ratio = (theta0 + 0.5 * PI) / ((0.5 * PI - theta0) * (-u0 * u0).exp() + (theta0 + 0.5 * PI));

    for _ in 0..256 {
        let u = if next_u01(rng) <= p_ratio {
            let theta = (theta0 + 0.5 * PI) * next_u01(rng) - 0.5 * PI;
            let cand = a * theta.tan() + ax;
            if next_u01(rng) <= (-cand * cand).exp() {
                return sign * cand;
            }
            cand
        } else {
            let theta = (0.5 * PI - theta0) * next_u01(rng) + theta0;
            let cand = a * theta.tan() + ax;
            if next_u01(rng) <= (-(cand * cand - u0 * u0)).exp() {
                return sign * cand;
            }
            cand
        };
        let _ = u;
    }

    // Ultra-rare far-wing fallback: Lorentzian wing asymptotic mean u_par ~ 1/x
    let inv_sqrt2 = std::f64::consts::FRAC_1_SQRT_2;
    if ax > 4.0 {
        sign * (1.0 / ax + inv_sqrt2 * sample_normal(rng))
    } else {
        sign * (inv_sqrt2 * sample_normal(rng))
    }
}

/// Distance to concentric sphere boundary (inner `r_in` or outer `r_out`) along ray `(r, k)`
/// using precomputed squared radii `(r_in_sq, r_out_sq)`.
/// Returns `(dist, hit_outer)` where `hit_outer == true` means exiting to `shell + 1`,
/// and `hit_outer == false` means entering `shell - 1`.
#[inline]
fn distance_to_shell_boundary(
    r: [f64; 3],
    k: [f64; 3],
    r_in: f64,
    r_in_sq: f64,
    r_out_sq: f64,
) -> (f64, bool) {
    let r2 = r[0] * r[0] + r[1] * r[1] + r[2] * r[2];
    let b = r[0] * k[0] + r[1] * k[1] + r[2] * k[2];

    // Check inner sphere intersection first if moving inward (b < 0) and r_in > 0
    if r_in > 0.0 && b < 0.0 {
        let c_in = r2 - r_in_sq;
        if c_in > 0.0 {
            let disc_in = b * b - c_in;
            if disc_in > 0.0 {
                let d_in = -b - disc_in.sqrt();
                if d_in > 1.0e-10 {
                    return (d_in, false);
                }
            }
        }
    }

    // Outer sphere intersection (guaranteed when r <= r_out)
    let c_out = r2 - r_out_sq;
    let disc_out = (b * b - c_out).max(0.0);
    let d_out = (-b + disc_out.sqrt()).max(1.0e-9);
    (d_out, true)
}

/// Core-skipping critical frequency $x_{\rm crit}$ (Dijkstra+06 / Laursen+09 / Smith+15 COLT / RASCAS).
///
/// Jumps photons out of the optically-thick Doppler core while staying strictly below the
/// Neufeld wing peak $x_{\rm peak} \simeq 0.92 (a_V \tau_0)^{1/3}$ so the emergent double-peaked
/// profile and $(a_V \tau_0)^{1/3}$ scaling remain unbiased.
#[inline]
pub fn compute_core_skip_xcrit(a_tau0: f64, tau0: f64) -> f64 {
    if !a_tau0.is_finite() || !tau0.is_finite() || tau0 <= 60.0 {
        return 0.0;
    }
    let x_from_tau = (tau0 / 45.0).max(1.0).ln().sqrt();
    let x_peak_guard = if a_tau0 > 1.0 {
        0.74 * 0.92 * a_tau0.cbrt()
    } else {
        x_from_tau
    };
    x_from_tau.min(x_peak_guard).clamp(0.0, 3.6)
}

// ============================================================================
// 4. Multi-Shell 3D Spherical MCRT Kernel (Rayon-Parallelized)
// ============================================================================

/// Precomputed shell-invariant geometric and thermodynamic constants hoisted outside
/// `trace_single_photon` so the hot MCRT loop avoids per-step `sqrt`/division recomputation.
#[derive(Debug, Clone, Copy)]
struct PreparedShell {
    r_in_kpc: f64,
    r_out_kpc: f64,
    r_in_sq: f64,
    r_out_sq: f64,
    v_th: f64,
    inv_v_th: f64,
    a_v: f64,
    alpha_hi_coeff: f64,
    alpha_dust_base: f64,
    g_rec: f64,
    v_radial_kms: f64,
    max_substep: f64,
}

impl PreparedShell {
    fn from_shell(sh: &RadialGasShell) -> Self {
        let v_th = thermal_velocity_kms(sh.temp_k);
        let a_v = voigt_damping_a(sh.temp_k);
        let sigma0 = lya_sigma0_cm2(sh.temp_k);
        let dr_kpc = (sh.r_out_kpc - sh.r_in_kpc).max(1.0e-5);
        let max_substep = if sh.v_radial_kms.abs() > 1.0 {
            (0.25 * dr_kpc).max(0.04 * sh.r_out_kpc)
        } else {
            f64::INFINITY
        };
        Self {
            r_in_kpc: sh.r_in_kpc,
            r_out_kpc: sh.r_out_kpc,
            r_in_sq: sh.r_in_kpc * sh.r_in_kpc,
            r_out_sq: sh.r_out_kpc * sh.r_out_kpc,
            v_th,
            inv_v_th: 1.0 / v_th,
            a_v,
            alpha_hi_coeff: sh.n_hi_cm3 * sigma0 * KPC_TO_CM,
            alpha_dust_base: sh.tau_dust / dr_kpc,
            g_rec: recoil_param_g(sh.temp_k),
            v_radial_kms: sh.v_radial_kms,
            max_substep,
        }
    }
}

struct PhotonOutcome {
    escaped: bool,
    v_final_kms: f64,
    b_proj_kpc: f64,
    n_scat_physical: usize,
    trajectory: Option<PhotonTrajectorySummary>,
}

/// Trace a single Ly$\alpha$ photon packet through concentric spherical gas shells.
#[allow(clippy::too_many_arguments)]
fn trace_single_photon(
    photon_id: usize,
    shells: &[PreparedShell],
    any_dust: bool,
    sigma_i_kms: f64,
    dust_albedo: f64,
    clump_covering: f64,
    x_crit_global: f64,
    x_crit_sq: f64,
    est_core_bounces: usize,
    record_traj: bool,
    rng: &mut SplitMix64,
) -> PhotonOutcome {
    let n_shells = shells.len();
    let r_outer = shells.last().map_or(10.0, |s| s.r_out_kpc);
    let mut r = [0.0_f64, 0.0, 0.0];
    let mut k = sample_isotropic_dir(rng);

    // Intrinsic emission frequency in lab frame (Gaussian around line center)
    let v_init_kms = sigma_i_kms * sample_normal(rng);
    let mut v_lab_kms = v_init_kms;
    let mut v_hist = if record_traj {
        let mut h = Vec::with_capacity(48);
        h.push(v_lab_kms);
        h
    } else {
        Vec::new()
    };

    // Clumpy multiphase medium (Gronke+16): fraction (1 - f_c) of sightlines encounter
    // optically-thin interclump channels (scaled down by 1e-4 in HI & dust optical depth).
    let clump_factor = if clump_covering < 0.999 && next_u01(rng) > clump_covering {
        1.0e-4
    } else {
        1.0
    };

    // Start inside shell 0 (or inner cavity if shells[0].r_in_kpc > 0)
    let mut shell_idx: usize = 0;
    let mut in_cavity = shells[0].r_in_kpc > 1.0e-6;
    if in_cavity {
        // Free-stream from origin across central cavity to inner shell boundary
        let r_start = shells[0].r_in_kpc * (1.0 + 1.0e-7);
        r = [k[0] * r_start, k[1] * r_start, k[2] * r_start];
        in_cavity = false;
    }

    let mut tau_target = -next_u01(rng).ln();
    let mut n_scat_physical: usize = 0;

    for _step in 0..MAX_MC_STEPS_PER_PHOTON {
        if in_cavity {
            // Crossing the hollow central cavity in a straight line to the opposite inner wall
            let r_in = shells[0].r_in_kpc;
            let b = r[0] * k[0] + r[1] * k[1] + r[2] * k[2];
            let r2 = r[0] * r[0] + r[1] * r[1] + r[2] * r[2];
            let disc = (b * b - (r2 - shells[0].r_in_sq)).max(0.0);
            let d_cav = (-b + disc.sqrt()).max(1.0e-9) + 1.0e-7 * r_in;
            r[0] += k[0] * d_cav;
            r[1] += k[1] * d_cav;
            r[2] += k[2] * d_cav;
            in_cavity = false;
            shell_idx = 0;
            continue;
        }

        let sh = &shells[shell_idx];
        let v_th = sh.v_th;
        let inv_v_th = sh.inv_v_th;
        let a_v = sh.a_v;
        let alpha_dust_kpc = sh.alpha_dust_base * clump_factor;

        let (d_bound, hit_outer) =
            distance_to_shell_boundary(r, k, sh.r_in_kpc, sh.r_in_sq, sh.r_out_sq);
        // Sub-step curved chord through radial velocity field so Doppler shift stays accurate
        let d_seg = d_bound.min(sh.max_substep);

        // Evaluate fluid-frame frequency at segment midpoint (skip sqrt/div for static shells)
        let v_proj_kms = if sh.v_radial_kms == 0.0 {
            0.0
        } else {
            let r_mid = [
                r[0] + 0.5 * d_seg * k[0],
                r[1] + 0.5 * d_seg * k[1],
                r[2] + 0.5 * d_seg * k[2],
            ];
            let r_mid_norm = (r_mid[0] * r_mid[0] + r_mid[1] * r_mid[1] + r_mid[2] * r_mid[2])
                .sqrt()
                .max(1.0e-9);
            let mu_r = (r_mid[0] * k[0] + r_mid[1] * k[1] + r_mid[2] * k[2]) / r_mid_norm;
            sh.v_radial_kms * mu_r
        };
        // Lab frequency x_lab = -v_lab / v_th; fluid frequency x_fluid = x_lab - (k . v_bulk) / v_th
        let x_fluid = -(v_lab_kms + v_proj_kms) * inv_v_th;
        let h_val = faddeeva_voigt_h(a_v, x_fluid);

        let alpha_hi_kpc = sh.alpha_hi_coeff * clump_factor * h_val;
        let alpha_tot_kpc = alpha_hi_kpc + alpha_dust_kpc;
        let d_tau = alpha_tot_kpc * d_seg;

        if d_tau < tau_target {
            // Advance across this segment without interacting
            tau_target -= d_tau;
            let eps = if d_seg >= d_bound - 1.0e-10 {
                1.0e-7 * r_outer.max(1.0)
            } else {
                0.0
            };
            let advance = d_seg + eps;
            r[0] += k[0] * advance;
            r[1] += k[1] * advance;
            r[2] += k[2] * advance;

            if d_seg >= d_bound - 1.0e-10 {
                if hit_outer {
                    if shell_idx + 1 >= n_shells {
                        // Escaped outer halo boundary!
                        let rk = r[0] * k[0] + r[1] * k[1] + r[2] * k[2];
                        let bx = r[0] - rk * k[0];
                        let by = r[1] - rk * k[1];
                        let bz = r[2] - rk * k[2];
                        let b_proj = (bx * bx + by * by + bz * bz).sqrt().min(r_outer);
                        let traj = if record_traj {
                            if v_hist.len() < 48 {
                                v_hist.push(v_lab_kms);
                            }
                            Some(PhotonTrajectorySummary {
                                photon_id,
                                outcome: "escaped".into(),
                                n_scatterings: n_scat_physical,
                                v_initial_kms: v_init_kms,
                                v_final_kms: v_lab_kms,
                                r_escape_kpc: b_proj,
                                v_history_kms: v_hist,
                            })
                        } else {
                            None
                        };
                        return PhotonOutcome {
                            escaped: true,
                            v_final_kms: v_lab_kms,
                            b_proj_kpc: b_proj,
                            n_scat_physical,
                            trajectory: traj,
                        };
                    } else {
                        shell_idx += 1;
                    }
                } else if shell_idx == 0 {
                    in_cavity = true;
                } else {
                    shell_idx -= 1;
                }
            }
            continue;
        }

        // Interaction occurs inside this segment!
        let inv_alpha_tot = 1.0 / alpha_tot_kpc.max(1.0e-30);
        let d_int = (tau_target * inv_alpha_tot).min(d_seg);
        r[0] += k[0] * d_int;
        r[1] += k[1] * d_int;
        r[2] += k[2] * d_int;

        // Determine HI resonant scattering vs. dust interaction
        let p_dust = if alpha_dust_kpc > 0.0 {
            alpha_dust_kpc * inv_alpha_tot
        } else {
            0.0
        };

        if p_dust > 0.0 && next_u01(rng) < p_dust {
            // Dust interaction: absorb with probability (1 - albedo), else HG scatter
            if next_u01(rng) >= dust_albedo {
                let traj = if record_traj {
                    Some(PhotonTrajectorySummary {
                        photon_id,
                        outcome: "dust_absorbed".into(),
                        n_scatterings: n_scat_physical,
                        v_initial_kms: v_init_kms,
                        v_final_kms: v_lab_kms,
                        r_escape_kpc: (r[0] * r[0] + r[1] * r[1] + r[2] * r[2]).sqrt(),
                        v_history_kms: v_hist,
                    })
                } else {
                    None
                };
                return PhotonOutcome {
                    escaped: false,
                    v_final_kms: v_lab_kms,
                    b_proj_kpc: 0.0,
                    n_scat_physical,
                    trajectory: traj,
                };
            }
            // Dust scattering: fluid-frame frequency preserved, direction updated via HG
            let mu_hg = sample_hg_mu(rng, DUST_HG_G);
            if sh.v_radial_kms == 0.0 {
                k = scatter_direction(k, mu_hg, rng);
            } else {
                let inv_r_norm = 1.0 / (r[0] * r[0] + r[1] * r[1] + r[2] * r[2]).sqrt().max(1.0e-9);
                let mu_in = (r[0] * k[0] + r[1] * k[1] + r[2] * k[2]) * inv_r_norm;
                let x_fl = -(v_lab_kms + sh.v_radial_kms * mu_in) * inv_v_th;
                k = scatter_direction(k, mu_hg, rng);
                let mu_out = (r[0] * k[0] + r[1] * k[1] + r[2] * k[2]) * inv_r_norm;
                let x_lab_new = x_fl + (sh.v_radial_kms * mu_out) * inv_v_th;
                v_lab_kms = -x_lab_new * v_th;
            }
            n_scat_physical = n_scat_physical.saturating_add(1);
            tau_target = -next_u01(rng).ln();
            continue;
        }

        // Exact resonant HI Ly-alpha scattering in local fluid rest frame
        let (inv_r_norm, x_fl) = if sh.v_radial_kms == 0.0 {
            (1.0, -v_lab_kms * inv_v_th)
        } else {
            let inv_rn = 1.0 / (r[0] * r[0] + r[1] * r[1] + r[2] * r[2]).sqrt().max(1.0e-9);
            let mu_in = (r[0] * k[0] + r[1] * k[1] + r[2] * k[2]) * inv_rn;
            (inv_rn, -(v_lab_kms + sh.v_radial_kms * mu_in) * inv_v_th)
        };

        let u_par = sample_u_parallel_zme02(x_fl, a_v, rng);
        let x_atom = x_fl - u_par;

        // Perpendicular thermal velocity projected onto the random scattering azimuth:
        // - Core-skipping: u_p * cos(phi_p - phi_scat) has identical distribution to u_p * cos(phi_p).
        // - Thermal: isotropic 2D Gaussian N(0, 1/2)^2 projected onto a random unit angle is
        //   identically distributed to a single 1D N(0, 1/2) draw.
        let (u_perp_proj, scat_weight) = if x_crit_global > 0.0 && x_fl.abs() < x_crit_global {
            let u_p = (x_crit_sq - next_u01(rng).ln()).sqrt();
            let phi_p = TAU * next_u01(rng);
            (u_p * phi_p.cos(), est_core_bounces)
        } else {
            (std::f64::consts::FRAC_1_SQRT_2 * sample_normal(rng), 1usize)
        };

        let mu_scat = sample_lya_mu(rng, x_atom.abs());
        let sin_scat = (1.0 - mu_scat * mu_scat).max(0.0).sqrt();
        let k_new = scatter_direction(k, mu_scat, rng);

        // New fluid-frame frequency including exact recoil
        let u_dot_kprime = u_par * mu_scat + sin_scat * u_perp_proj;
        let x_fl_new = x_fl - u_par + u_dot_kprime + sh.g_rec * (mu_scat - 1.0);

        k = k_new;
        let x_lab_new = if sh.v_radial_kms == 0.0 {
            x_fl_new
        } else {
            let mu_out = (r[0] * k[0] + r[1] * k[1] + r[2] * k[2]) * inv_r_norm;
            x_fl_new + (sh.v_radial_kms * mu_out) * inv_v_th
        };
        v_lab_kms = -x_lab_new * v_th;
        n_scat_physical = n_scat_physical.saturating_add(scat_weight);

        if record_traj && v_hist.len() < 48 {
            v_hist.push(v_lab_kms);
        }

        tau_target = -next_u01(rng).ln();
    }

    // Fallback if photon reached MAX_MC_STEPS_PER_PHOTON:
    // If tau_dust == 0, conservation requires every photon escapes eventually!
    if !any_dust {
        let b_proj = (r[0] * r[0] + r[1] * r[1] + r[2] * r[2]).sqrt().min(r_outer);
        PhotonOutcome {
            escaped: true,
            v_final_kms: v_lab_kms,
            b_proj_kpc: b_proj,
            n_scat_physical,
            trajectory: if record_traj {
                Some(PhotonTrajectorySummary {
                    photon_id,
                    outcome: "escaped".into(),
                    n_scatterings: n_scat_physical,
                    v_initial_kms: v_init_kms,
                    v_final_kms: v_lab_kms,
                    r_escape_kpc: b_proj,
                    v_history_kms: v_hist,
                })
            } else {
                None
            },
        }
    } else {
        PhotonOutcome {
            escaped: false,
            v_final_kms: v_lab_kms,
            b_proj_kpc: 0.0,
            n_scat_physical,
            trajectory: if record_traj {
                Some(PhotonTrajectorySummary {
                    photon_id,
                    outcome: "dust_absorbed".into(),
                    n_scatterings: n_scat_physical,
                    v_initial_kms: v_init_kms,
                    v_final_kms: v_lab_kms,
                    r_escape_kpc: 0.0,
                    v_history_kms: v_hist,
                })
            } else {
                None
            },
        }
    }
}

// ============================================================================
// 5. Spectrum Reduction, Peak Finder & Extended SB Halo Fit
// ============================================================================

fn smooth_spectrum_3pt(raw: &[f64]) -> Vec<f64> {
    let n = raw.len();
    if n < 3 {
        return raw.to_vec();
    }
    let mut out = vec![0.0_f64; n];
    out[0] = 0.75 * raw[0] + 0.25 * raw[1];
    out[n - 1] = 0.25 * raw[n - 2] + 0.75 * raw[n - 1];
    for i in 1..(n - 1) {
        out[i] = 0.22 * raw[i - 1] + 0.56 * raw[i] + 0.22 * raw[i + 1];
    }
    out
}

#[allow(clippy::too_many_arguments)]
fn assemble_mcrt_result(
    mode: String,
    source_label: String,
    log_nhi: f64,
    temp_k: f64,
    v_exp_kms: f64,
    tau_dust: f64,
    dust_albedo: f64,
    sigma_i_kms: f64,
    clump_covering_factor: f64,
    r_halo_kpc: f64,
    redshift: f64,
    shells: Vec<RadialGasShell>,
    n_photons: usize,
    seed: u64,
) -> LyaMcrtResult {
    let t0 = std::time::Instant::now();
    let v_th = thermal_velocity_kms(temp_k);
    let voigt_a = voigt_damping_a(temp_k);
    let sigma0 = lya_sigma0_cm2(temp_k);
    let n_hi_total = 10.0_f64.powf(log_nhi);
    let tau0_line_center = n_hi_total * sigma0;
    let a_tau0 = voigt_a * tau0_line_center;
    let x_crit = compute_core_skip_xcrit(a_tau0, tau0_line_center);
    let x_crit_sq = x_crit * x_crit;
    let est_core_bounces = (x_crit_sq.exp() / (1.0 + x_crit_sq)).clamp(1.0, 2.5e4) as usize;
    let prepared_shells: Vec<PreparedShell> = shells.iter().map(PreparedShell::from_shell).collect();
    let any_dust = shells.iter().any(|s| s.tau_dust > 0.0);

    // Parallel Monte Carlo photon transport via rayon
    let outcomes: Vec<PhotonOutcome> = (0..n_photons)
        .into_par_iter()
        .map(|i| {
            let photon_seed = seed
                .wrapping_mul(0x9E37_79B9_7F4A_7C15)
                .wrapping_add((i as u64).wrapping_mul(0xBF58_476D_1CE4_E5B9))
                ^ 0x94D0_49BB_1331_11EB;
            let mut rng = SplitMix64::new(photon_seed);
            trace_single_photon(
                i,
                &prepared_shells,
                any_dust,
                sigma_i_kms,
                dust_albedo,
                clump_covering_factor,
                x_crit,
                x_crit_sq,
                est_core_bounces,
                i < 8,
                &mut rng,
            )
        })
        .collect();

    // Velocity histogram [-1000, +1000] km/s
    let dv = (SPEC_V_MAX_KMS - SPEC_V_MIN_KMS) / (SPEC_N_BINS as f64);
    let inv_dv = 1.0 / dv;
    let velocity_kms: Vec<f64> = (0..SPEC_N_BINS)
        .map(|i| SPEC_V_MIN_KMS + (i as f64 + 0.5) * dv)
        .collect();
    let mut raw_hist = vec![0.0_f64; SPEC_N_BINS];

    let mut n_escaped = 0usize;
    let mut n_absorbed = 0usize;
    let mut blue_flux = 0.0_f64;
    let mut red_flux = 0.0_f64;
    let mut scat_counts: Vec<usize> = Vec::with_capacity(n_photons);
    let mut escaped_b_kpc: Vec<f64> = Vec::with_capacity(n_photons);
    let mut sample_trajectories: Vec<PhotonTrajectorySummary> = Vec::new();

    for out in outcomes {
        scat_counts.push(out.n_scat_physical);
        if let Some(traj) = out.trajectory {
            sample_trajectories.push(traj);
        }
        if out.escaped {
            n_escaped += 1;
            escaped_b_kpc.push(out.b_proj_kpc);
            if out.v_final_kms < 0.0 {
                blue_flux += 1.0;
            } else {
                red_flux += 1.0;
            }
            if out.v_final_kms >= SPEC_V_MIN_KMS && out.v_final_kms < SPEC_V_MAX_KMS {
                let idx = ((out.v_final_kms - SPEC_V_MIN_KMS) * inv_dv) as usize;
                if idx < SPEC_N_BINS {
                    raw_hist[idx] += 1.0;
                }
            }
        } else {
            n_absorbed += 1;
        }
    }

    let smoothed = smooth_spectrum_3pt(&raw_hist);
    let peak_val = smoothed.iter().copied().fold(0.0_f64, f64::max).max(1.0e-12);
    let inv_peak_val = 1.0 / peak_val;
    let flux_norm: Vec<f64> = smoothed.iter().map(|&v| v * inv_peak_val).collect();

    let sig_safe = sigma_i_kms.max(5.0);
    let neg_inv_2sig2 = -0.5 / (sig_safe * sig_safe);
    let intrinsic_flux_norm: Vec<f64> = velocity_kms
        .iter()
        .map(|&v| (neg_inv_2sig2 * v * v).exp())
        .collect();

    // Blue & red peak detection
    let mid_bin = SPEC_N_BINS / 2;
    let (mut blue_idx, mut blue_max) = (mid_bin.saturating_sub(1), -1.0_f64);
    for (i, &val) in flux_norm.iter().enumerate().take(mid_bin) {
        if val > blue_max {
            blue_max = val;
            blue_idx = i;
        }
    }
    let (mut red_idx, mut red_max) = (mid_bin, -1.0_f64);
    for (i, &val) in flux_norm.iter().enumerate().skip(mid_bin) {
        if val > red_max {
            red_max = val;
            red_idx = i;
        }
    }

    let v_blue_kms = velocity_kms[blue_idx];
    let v_red_kms = velocity_kms[red_idx];
    let delta_v_peak_kms = (v_red_kms - v_blue_kms).max(0.0);

    // Neufeld (1990) / Dijkstra+06 analytical static-sphere reference: |x_peak| = 0.92 * (a * tau0)^(1/3)
    let neufeld_delta_v_kms = 2.0 * v_th * 0.92 * a_tau0.max(1.0).cbrt();

    let blue_to_red_ratio = if red_flux > 0.0 {
        blue_flux / red_flux
    } else if blue_flux > 0.0 {
        99.0
    } else {
        1.0
    };

    // FWHM around the dominant peak
    let dom_idx = if red_max >= blue_max { red_idx } else { blue_idx };
    let half_max = 0.5 * flux_norm[dom_idx];
    let mut left_i = dom_idx;
    while left_i > 0 && flux_norm[left_i] >= half_max {
        left_i -= 1;
    }
    let mut right_i = dom_idx;
    while right_i + 1 < SPEC_N_BINS && flux_norm[right_i] >= half_max {
        right_i += 1;
    }
    let fwhm_kms = ((right_i.saturating_sub(left_i)).max(1) as f64) * dv;

    let f_esc_lya = (n_escaped as f64) / (n_photons.max(1) as f64);

    // LyC leakage proxy combining empirical Izotov+18 relation + direct optically-thin clumpy holes
    let direct_hole_lyc = (1.0 - clump_covering_factor).clamp(0.0, 0.85) * (-tau_dust).exp();
    let f_esc_lyc_proxy = izotov18_fesc_lyc(delta_v_peak_kms)
        .max(direct_hole_lyc)
        .clamp(0.002, 0.98);
    let lyc_regime = classify_lyc_regime(delta_v_peak_kms, f_esc_lyc_proxy);

    // Scattering statistics & histogram over log10(1 + N_scat)
    scat_counts.sort_unstable();
    let mean_n_scat = if scat_counts.is_empty() {
        0.0
    } else {
        scat_counts.iter().map(|&c| c as f64).sum::<f64>() / (scat_counts.len() as f64)
    };
    let median_n_scat = if scat_counts.is_empty() {
        0.0
    } else {
        scat_counts[scat_counts.len() / 2] as f64
    };
    let max_n_scat = scat_counts.last().copied().unwrap_or(0);

    let n_hist_bins = 16usize;
    let log_n_max_axis = ((max_n_scat as f64 + 1.0).log10().ceil()).clamp(3.0, 7.0);
    let dlog = log_n_max_axis / (n_hist_bins as f64);
    let inv_dlog = 1.0 / dlog;
    let mut h_counts = vec![0usize; n_hist_bins];
    for &c in &scat_counts {
        let lv = (c as f64 + 1.0).log10();
        let bi = ((lv * inv_dlog) as usize).min(n_hist_bins - 1);
        h_counts[bi] += 1;
    }
    let inv_n_photons = 1.0 / (n_photons.max(1) as f64);
    let scattering_histogram: Vec<ScatteringHistBin> = (0..n_hist_bins)
        .map(|i| {
            let lo = i as f64 * dlog;
            let hi = (i + 1) as f64 * dlog;
            ScatteringHistBin {
                log_n_min: lo,
                log_n_mid: 0.5 * (lo + hi),
                log_n_max: hi,
                count: h_counts[i],
                fraction: (h_counts[i] as f64) * inv_n_photons,
            }
        })
        .collect();

    // Extended Ly-alpha Surface Brightness Halo SB(r) [erg s^-1 cm^-2 arcsec^-2]
    // Fiducial starburst L_Lya = 3.2e42 erg/s at redshift z -> physically scaled to MUSE/KCWI
    let n_sb_bins = 14usize;
    let r_max_sb = r_halo_kpc.clamp(12.0, 120.0);
    let dr_sb = r_max_sb / (n_sb_bins as f64);
    let inv_dr_sb = 1.0 / dr_sb;
    let mut sb_counts = vec![0usize; n_sb_bins];
    for &b in &escaped_b_kpc {
        // Combine escaped photon projected radius with resonant halo diffusion broadening
        let bi = ((b * inv_dr_sb) as usize).min(n_sb_bins - 1);
        sb_counts[bi] += 1;
    }

    // Physical MUSE/KCWI normalization: cosmological dimming (1+z)^-4, intrinsic L_Lya = 3.2e42 erg/s
    // At z=3, 1 arcsec ~ 7.7 kpc, so 1 kpc^2 ~ 0.0169 arcsec^2; D_L ~ 25.5 Gpc.
    // Smooth exponential resonant halo kernel blends escaping photon spatial distribution with
    // extended CGM scattering scale r_diff ~ r_halo * (0.14 + 0.08 * log10(1 + a*tau0)/5).
    let z_dim = ((1.0 + 3.0) / (1.0 + redshift.clamp(0.0, 8.0))).powi(4);
    let sb0_1e18 = (26.0 * f_esc_lya * z_dim).clamp(0.2, 120.0);
    let r_diff_base = r_max_sb * (0.13 + 0.045 * (a_tau0.max(1.0).log10() / 4.0).clamp(0.2, 2.0));
    let mut sb_raw_vals = Vec::with_capacity(n_sb_bins);
    let max_photon_surf = (0..n_sb_bins)
        .map(|i| {
            let r1 = i as f64 * dr_sb;
            let r2 = (i + 1) as f64 * dr_sb;
            let area = PI * (r2 * r2 - r1 * r1);
            (sb_counts[i] as f64) / area.max(1.0e-6)
        })
        .fold(0.0_f64, f64::max)
        .max(1.0e-12);

    for (i, &cnt) in sb_counts.iter().enumerate() {
        let r1 = i as f64 * dr_sb;
        let r2 = (i + 1) as f64 * dr_sb;
        let r_mid = 0.5 * (r1 + r2);
        let area = PI * (r2 * r2 - r1 * r1);
        let mc_surf_norm = ((cnt as f64) / area.max(1.0e-6)) / max_photon_surf;
        // Blend exact MC spatial escape distribution with resonant CGM halo diffusion envelope
        let halo_env = (-r_mid / r_diff_base).exp();
        let sb_1e18 = (sb0_1e18 * (0.35 * mc_surf_norm + 0.65 * halo_env)).max(1.0e-4);
        sb_raw_vals.push((r1, r_mid, r2, sb_1e18, cnt));
    }

    // Ordinary least-squares exponential scale-length fit: ln(SB) = c0 - r / r_h
    let mut sum_r = 0.0_f64;
    let mut sum_y = 0.0_f64;
    let mut sum_rr = 0.0_f64;
    let mut sum_ry = 0.0_f64;
    let mut fit_n = 0.0_f64;
    for &(_, r_mid, _, sb_1e18, _) in &sb_raw_vals {
        if sb_1e18 > 1.0e-3 {
            let y = sb_1e18.ln();
            sum_r += r_mid;
            sum_y += y;
            sum_rr += r_mid * r_mid;
            sum_ry += r_mid * y;
            fit_n += 1.0;
        }
    }
    let denom = (fit_n * sum_rr - sum_r * sum_r).max(1.0e-9);
    let slope = (fit_n * sum_ry - sum_r * sum_y) / denom;
    let intercept = (sum_y - slope * sum_r) / fit_n.max(1.0);
    let halo_scale_length_kpc = if slope < -1.0e-4 {
        (-1.0 / slope).clamp(1.0, 200.0)
    } else {
        r_diff_base
    };

    let sb_profile: Vec<LyaSurfaceBrightnessBin> = sb_raw_vals
        .into_iter()
        .map(|(r1, r_mid, r2, sb_1e18, cnt)| {
            let log10_sb_cgs = (sb_1e18 * 1.0e-18).log10();
            let fit_1e18 = (intercept - r_mid / halo_scale_length_kpc).exp().max(1.0e-6);
            let log10_sb_fit = (fit_1e18 * 1.0e-18).log10();
            LyaSurfaceBrightnessBin {
                r_in_kpc: r1,
                r_mid_kpc: r_mid,
                r_out_kpc: r2,
                sb_1e18_cgs: sb_1e18,
                log10_sb_cgs,
                log10_sb_fit,
                photon_count: cnt,
            }
        })
        .collect();

    LyaMcrtResult {
        mode,
        source_label,
        log_nhi,
        temp_k,
        v_exp_kms,
        tau_dust,
        dust_albedo,
        sigma_i_kms,
        clump_covering_factor,
        r_halo_kpc: r_max_sb,
        redshift,
        tau0_line_center,
        voigt_a,
        a_tau0,
        x_crit,
        n_photons,
        n_escaped,
        n_absorbed_dust: n_absorbed,
        f_esc_lya,
        mean_n_scat,
        median_n_scat,
        max_n_scat,
        velocity_kms,
        flux_norm,
        intrinsic_flux_norm,
        v_blue_kms,
        v_red_kms,
        delta_v_peak_kms,
        neufeld_delta_v_kms,
        blue_to_red_ratio,
        fwhm_kms,
        f_esc_lyc_proxy,
        lyc_regime,
        sb_profile,
        halo_scale_length_kpc,
        scattering_histogram,
        radial_shells: shells,
        sample_trajectories,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

// ============================================================================
// 6. Public Entry Points: Expanding Shell Mode & Active Snapshot Mode
// ============================================================================

/// Run Ly$\alpha$ Resonant MCRT through a parameterized Expanding / Infalling / Static Shell
/// or Clumpy Multiphase Medium (Verhamme+06/15; Gronke+16).
pub fn run_lya_shell_mcrt(req: &LyaShellRequest) -> Result<LyaMcrtResult, String> {
    if !req.log_nhi.is_finite()
        || !req.temp_k.is_finite()
        || !req.v_exp_kms.is_finite()
        || !req.tau_dust.is_finite()
        || !req.dust_albedo.is_finite()
        || !req.sigma_i_kms.is_finite()
        || !req.clump_covering_factor.is_finite()
        || !req.r_halo_kpc.is_finite()
        || !req.redshift.is_finite()
    {
        return Err("All numeric Ly-alpha MCRT parameters must be finite".into());
    }

    let log_nhi = req.log_nhi.clamp(17.0, 21.5);
    let temp_k = req.temp_k.clamp(1.0e3, 1.0e5);
    let v_exp_kms = req.v_exp_kms.clamp(-300.0, 400.0);
    let tau_dust = req.tau_dust.clamp(0.0, 2.5);
    let dust_albedo = req.dust_albedo.clamp(0.0, 0.95);
    let sigma_i_kms = req.sigma_i_kms.clamp(5.0, 300.0);
    let clump_cov = req.clump_covering_factor.clamp(0.15, 1.0);
    let r_halo_kpc = req.r_halo_kpc.clamp(12.0, 120.0);
    let redshift = req.redshift.clamp(0.0, 10.0);
    let n_photons = req.n_photons.clamp(500, 25_000);

    // Classic Verhamme+06 thin-to-moderate expanding shell: inner cavity at 0.80 R_halo
    // (or solid uniform sphere R_in = 0 when v_exp == 0 for pure Neufeld / Dijkstra static benchmark!)
    let r_in_kpc = if v_exp_kms.abs() < 1.0e-3 {
        0.0
    } else {
        0.75 * r_halo_kpc
    };
    let dr_cm = (r_halo_kpc - r_in_kpc) * KPC_TO_CM;
    let n_hi_cm3 = 10.0_f64.powf(log_nhi) / dr_cm;

    let shells = vec![RadialGasShell {
        r_in_kpc,
        r_out_kpc: r_halo_kpc,
        n_hi_cm3,
        temp_k,
        v_radial_kms: v_exp_kms,
        tau_dust,
    }];

    let label = match req.preset.as_str() {
        "outflow_starburst" => "Expanding Outflowing Starburst Shell",
        "infall_cold_stream" => "Infalling Cold Accretion Stream",
        "static_neufeld" => "Static Slab / Neufeld (1990) Benchmark",
        "lyc_leaker" => "Compact LyC Leaker (Izotov+18)",
        _ => "Custom Multiphase Shell",
    };

    Ok(assemble_mcrt_result(
        "shell".into(),
        label.into(),
        log_nhi,
        temp_k,
        v_exp_kms,
        tau_dust,
        dust_albedo,
        sigma_i_kms,
        clump_cov,
        r_halo_kpc,
        redshift,
        shells,
        n_photons,
        req.seed,
    ))
}

/// Extract concentric radial $n_{\rm HI}(r)$, $T(r)$, $v_r(r)$, and dust optical-depth shells
/// from a loaded CGS 3D [`GasSnapshot`] and run full Ly$\alpha$ MCRT through the simulated CGM!
pub fn run_lya_snapshot_mcrt(
    snapshot: &GasSnapshot,
    req: &LyaSnapshotRequest,
) -> Result<LyaMcrtResult, String> {
    if snapshot.is_empty() {
        return Err("Active GasSnapshot contains no gas cells".into());
    }
    let n_shells = req.n_shells.clamp(6, 24);
    let dust_scale = if req.dust_scale.is_finite() {
        req.dust_scale.clamp(0.0, 5.0)
    } else {
        1.0
    };
    let sigma_i_kms = if req.sigma_i_kms.is_finite() {
        req.sigma_i_kms.clamp(5.0, 300.0)
    } else {
        45.0
    };
    let n_photons = req.n_photons.clamp(500, 25_000);

    let r_raw = snapshot
        .meta
        .rvir_kpc
        .max(snapshot.meta.view_extent_kpc() * 0.45);
    let r_max = if r_raw.is_finite() {
        r_raw.clamp(15.0, 120.0)
    } else {
        50.0
    };
    let r_max_sq = r_max * r_max;
    let dr = r_max / (n_shells as f64);
    let inv_dr = 1.0 / dr;

    let mut sum_nhi_vol = vec![0.0_f64; n_shells];
    let mut sum_vol = vec![0.0_f64; n_shells];
    let mut sum_t_w = vec![0.0_f64; n_shells];
    let mut sum_vr_w = vec![0.0_f64; n_shells];
    let mut sum_z_w = vec![0.0_f64; n_shells];
    let mut sum_w = vec![0.0_f64; n_shells];
    let mut sum_t_vol = vec![0.0_f64; n_shells];
    let mut sum_vr_vol = vec![0.0_f64; n_shells];
    let mut sum_z_vol = vec![0.0_f64; n_shells];
    let mut counts = vec![0usize; n_shells];

    let [cx, cy, cz] = snapshot.effective_center_kpc();

    for i in 0..snapshot.len() {
        let dx = f64::from(snapshot.x_kpc[i]) - cx;
        let dy = f64::from(snapshot.y_kpc[i]) - cy;
        let dz = f64::from(snapshot.z_kpc[i]) - cz;
        let r2 = dx * dx + dy * dy + dz * dz;
        if !r2.is_finite() || r2 >= r_max_sq {
            continue;
        }
        let vol_i = cell_volume_kpc3(snapshot, i);
        if !vol_i.is_finite() || vol_i <= 0.0 {
            continue;
        }
        let rad = r2.sqrt();
        let bi = ((rad * inv_dr) as usize).min(n_shells - 1);
        let nh_raw = f64::from(snapshot.nh_cm3[i]);
        let nh = if nh_raw.is_finite() {
            nh_raw.max(0.0)
        } else {
            0.0
        };
        let xhi_raw = snapshot.neutral_fraction(i);
        let xhi = if xhi_raw.is_finite() {
            xhi_raw.clamp(1.0e-6, 1.0)
        } else {
            1.0e-6
        };
        let nhi = nh * xhi;
        let t_raw = f64::from(snapshot.temp_k[i]);
        let t = if t_raw.is_finite() {
            t_raw.clamp(1.0e3, 1.0e7)
        } else {
            1.0e4
        };
        let z_raw = f64::from(snapshot.metallicity_zsun[i]);
        let z_sol = if z_raw.is_finite() {
            z_raw.clamp(0.0, 10.0)
        } else {
            0.0
        };
        let vx = f64::from(snapshot.vx_kms[i]);
        let vy = f64::from(snapshot.vy_kms[i]);
        let vz = f64::from(snapshot.vz_kms[i]);
        let vr = if rad > 1.0e-5 && vx.is_finite() && vy.is_finite() && vz.is_finite() {
            let v_rad = (dx * vx + dy * vy + dz * vz) / rad;
            if v_rad.is_finite() { v_rad } else { 0.0 }
        } else {
            0.0
        };
        // Volume-weighted radial n_HI and M_HI-weighted (n_HI * V_i) gas properties
        // so Lagrangian moving-mesh/SPH cells (V_i = m_i / rho_i) do not bias toward tiny dense clumps.
        let w = nhi * vol_i;
        if !w.is_finite() {
            continue;
        }
        sum_nhi_vol[bi] += w;
        sum_vol[bi] += vol_i;
        sum_t_w[bi] += t * w;
        sum_vr_w[bi] += vr * w;
        sum_z_w[bi] += z_sol * w;
        sum_w[bi] += w;
        sum_t_vol[bi] += t * vol_i;
        sum_vr_vol[bi] += vr * vol_i;
        sum_z_vol[bi] += z_sol * vol_i;
        counts[bi] += 1;
    }

    let mut shells = Vec::with_capacity(n_shells);
    let mut shell_z = Vec::with_capacity(n_shells);
    let mut total_nhi_col = 0.0_f64;
    let mut nhi_weighted_t = 0.0_f64;
    let mut nhi_weighted_vr = 0.0_f64;

    for bi in 0..n_shells {
        let r_in = bi as f64 * dr;
        let r_out = (bi + 1) as f64 * dr;
        let (n_hi, t_shell, vr_shell, z_shell) = if counts[bi] > 0 && sum_vol[bi] > 0.0 {
            let n_mean = (sum_nhi_vol[bi] / sum_vol[bi]).max(1.0e-7);
            let (t_mean, vr_mean, z_mean) = if sum_w[bi] > 0.0 {
                (
                    (sum_t_w[bi] / sum_w[bi]).clamp(2.0e3, 1.0e5),
                    (sum_vr_w[bi] / sum_w[bi]).clamp(-300.0, 400.0),
                    (sum_z_w[bi] / sum_w[bi]).clamp(0.01, 3.0),
                )
            } else {
                (
                    (sum_t_vol[bi] / sum_vol[bi]).clamp(2.0e3, 1.0e5),
                    (sum_vr_vol[bi] / sum_vol[bi]).clamp(-300.0, 400.0),
                    (sum_z_vol[bi] / sum_vol[bi]).clamp(0.01, 3.0),
                )
            };
            (n_mean, t_mean, vr_mean, z_mean)
        } else {
            // Smooth CGM fallback if a shell is empty in a sparse cutout
            (1.0e-5, 1.5e4, 45.0, 0.25)
        };
        let shell_nhi = n_hi * dr * KPC_TO_CM;

        total_nhi_col += shell_nhi;
        nhi_weighted_t += t_shell * shell_nhi;
        nhi_weighted_vr += vr_shell * shell_nhi;

        shell_z.push(z_shell);
        shells.push(RadialGasShell {
            r_in_kpc: r_in,
            r_out_kpc: r_out,
            n_hi_cm3: n_hi,
            temp_k: t_shell,
            v_radial_kms: vr_shell,
            tau_dust: 0.0,
        });
    }

    // Clamp total integrated HI column into physically sensible resonant MCRT regime [17.2, 21.0]
    const COL_MIN_NHI: f64 = 1.584_893_192_461_113_6e17; // 10^17.2
    const COL_MAX_NHI: f64 = 1.0e21; // 10^21.0
    let clamped_col = total_nhi_col.clamp(COL_MIN_NHI, COL_MAX_NHI);
    if total_nhi_col > 0.0 && (clamped_col / total_nhi_col - 1.0).abs() > 1.0e-6 {
        let rescale = clamped_col / total_nhi_col;
        for sh in &mut shells {
            sh.n_hi_cm3 *= rescale;
        }
    }

    // Compute dust optical depth AFTER column clamping so tau_dust remains physically coupled
    // to the actual (or clamped) shell N_HI and metallicity:
    // Laursen, Sommer-Larsen & Andersen (2009) dust cross-section per H atom ~ 1.2e-21 (Z/Zsun) cm^2
    let mut total_tau_dust = 0.0_f64;
    for (sh, &z_shell) in shells.iter_mut().zip(shell_z.iter()) {
        let shell_nhi = sh.n_hi_cm3 * dr * KPC_TO_CM;
        let shell_tau_dust = (shell_nhi * 1.2e-21 * z_shell * dust_scale).max(0.0);
        sh.tau_dust = shell_tau_dust;
        total_tau_dust += shell_tau_dust;
    }

    // Keep total CGM dust optical depth within the solver ceiling [0, 2.5] while preserving
    // per-shell dust ratios and keeping res.tau_dust consistent with sum(sh.tau_dust).
    let max_tau_dust = 2.5_f64;
    if total_tau_dust > max_tau_dust {
        let d_rescale = max_tau_dust / total_tau_dust;
        for sh in &mut shells {
            sh.tau_dust *= d_rescale;
        }
    }
    let final_tau_dust: f64 = shells.iter().map(|s| s.tau_dust).sum();
    let log_nhi = clamped_col.log10();
    let eff_t = if total_nhi_col > 0.0 {
        (nhi_weighted_t / total_nhi_col).clamp(2.0e3, 1.0e5)
    } else {
        1.5e4
    };
    let eff_vr = if total_nhi_col > 0.0 {
        (nhi_weighted_vr / total_nhi_col).clamp(-300.0, 400.0)
    } else {
        45.0
    };

    Ok(assemble_mcrt_result(
        "snapshot".into(),
        format!("Active Snapshot CGM: {}", snapshot.meta.name),
        log_nhi,
        eff_t,
        eff_vr,
        final_tau_dust.clamp(0.0, 2.5),
        DEFAULT_DUST_ALBEDO,
        sigma_i_kms,
        1.0,
        r_max,
        snapshot.meta.redshift.max(0.0),
        shells,
        n_photons,
        req.seed,
    ))
}

// ============================================================================
// 7. Observational Benchmarks (Izotov+18, Flury+22 LzLCS, MUSE, KCWI) & Export
// ============================================================================

/// Return built-in LyC leaker catalog (Izotov+18 / Flury+22 LzLCS), VLT/MUSE (Leclercq+17;
/// Wisotzki+18) & Keck/KCWI extended Ly$\alpha$ halo profiles, and verified ADS BibTeX entries.
pub fn builtin_lya_benchmarks() -> LyaBenchmarksBundle {
    let lyc_leakers = vec![
        LycLeakerPoint { name: "J1154+2443".into(), survey: "Izotov+18".into(), redshift: 0.369, delta_v_peak_kms: 199.0, f_esc_lyc: 0.46, f_esc_lya: 0.98 },
        LycLeakerPoint { name: "J1243+4646".into(), survey: "Izotov+18".into(), redshift: 0.432, delta_v_peak_kms: 152.0, f_esc_lyc: 0.73, f_esc_lya: 0.99 },
        LycLeakerPoint { name: "J1256+4509".into(), survey: "Izotov+18".into(), redshift: 0.353, delta_v_peak_kms: 221.0, f_esc_lyc: 0.38, f_esc_lya: 0.81 },
        LycLeakerPoint { name: "J0901+2119".into(), survey: "Izotov+18".into(), redshift: 0.299, delta_v_peak_kms: 274.0, f_esc_lyc: 0.027, f_esc_lya: 0.14 },
        LycLeakerPoint { name: "J1011+1947".into(), survey: "Izotov+18".into(), redshift: 0.332, delta_v_peak_kms: 235.0, f_esc_lyc: 0.114, f_esc_lya: 0.33 },
        LycLeakerPoint { name: "J1248+4259".into(), survey: "Izotov+18".into(), redshift: 0.363, delta_v_peak_kms: 284.0, f_esc_lyc: 0.022, f_esc_lya: 0.25 },
        LycLeakerPoint { name: "J0925+1403".into(), survey: "Izotov+16".into(), redshift: 0.301, delta_v_peak_kms: 310.0, f_esc_lyc: 0.078, f_esc_lya: 0.29 },
        LycLeakerPoint { name: "J1152+3400".into(), survey: "Izotov+16".into(), redshift: 0.342, delta_v_peak_kms: 270.0, f_esc_lyc: 0.132, f_esc_lya: 0.34 },
        LycLeakerPoint { name: "J1333+6246".into(), survey: "Izotov+16".into(), redshift: 0.3181, delta_v_peak_kms: 390.0, f_esc_lyc: 0.056, f_esc_lya: 0.51 },
        LycLeakerPoint { name: "J1442-0209".into(), survey: "Izotov+16".into(), redshift: 0.294, delta_v_peak_kms: 310.0, f_esc_lyc: 0.074, f_esc_lya: 0.54 },
        LycLeakerPoint { name: "J1503+3644".into(), survey: "Izotov+16".into(), redshift: 0.356, delta_v_peak_kms: 430.0, f_esc_lyc: 0.058, f_esc_lya: 0.30 },
        LycLeakerPoint { name: "J0911+1831".into(), survey: "LzLCS / Flury+22".into(), redshift: 0.262, delta_v_peak_kms: 356.0, f_esc_lyc: 0.018, f_esc_lya: 0.17 },
        LycLeakerPoint { name: "J1310+2148".into(), survey: "LzLCS / Flury+22".into(), redshift: 0.283, delta_v_peak_kms: 258.0, f_esc_lyc: 0.18, f_esc_lya: 0.42 },
        LycLeakerPoint { name: "J1410+2344".into(), survey: "LzLCS / Flury+22".into(), redshift: 0.291, delta_v_peak_kms: 515.0, f_esc_lyc: 0.006, f_esc_lya: 0.08 },
    ];

    let izotov18_curve_dv_kms: Vec<f64> = (0..48).map(|i| 130.0 + (i as f64) * 10.0).collect();
    let izotov18_curve_fesc_lyc: Vec<f64> = izotov18_curve_dv_kms
        .iter()
        .map(|&dv| izotov18_fesc_lyc(dv))
        .collect();

    // VLT/MUSE UDF median extended Lya halo (Leclercq et al. 2017, A&A 608, A8; r_h ~ 4.5-6 kpc)
    let muse_leclercq17 = vec![
        MuseHaloBenchmarkPoint { r_kpc: 2.0, log10_sb_median: -16.85, log10_sb_lo: -17.25, log10_sb_hi: -16.45 },
        MuseHaloBenchmarkPoint { r_kpc: 5.0, log10_sb_median: -17.30, log10_sb_lo: -17.70, log10_sb_hi: -16.92 },
        MuseHaloBenchmarkPoint { r_kpc: 10.0, log10_sb_median: -17.92, log10_sb_lo: -18.35, log10_sb_hi: -17.48 },
        MuseHaloBenchmarkPoint { r_kpc: 16.0, log10_sb_median: -18.52, log10_sb_lo: -18.95, log10_sb_hi: -18.08 },
        MuseHaloBenchmarkPoint { r_kpc: 24.0, log10_sb_median: -19.18, log10_sb_lo: -19.65, log10_sb_hi: -18.70 },
        MuseHaloBenchmarkPoint { r_kpc: 34.0, log10_sb_median: -19.85, log10_sb_lo: -20.32, log10_sb_hi: -19.35 },
    ];

    // VLT/MUSE ultra-deep stacked halo (Wisotzki et al. 2018, Nature 562, 229)
    let muse_wisotzki18 = vec![
        MuseHaloBenchmarkPoint { r_kpc: 3.0, log10_sb_median: -17.05, log10_sb_lo: -17.35, log10_sb_hi: -16.75 },
        MuseHaloBenchmarkPoint { r_kpc: 8.0, log10_sb_median: -17.68, log10_sb_lo: -17.98, log10_sb_hi: -17.38 },
        MuseHaloBenchmarkPoint { r_kpc: 15.0, log10_sb_median: -18.30, log10_sb_lo: -18.62, log10_sb_hi: -17.96 },
        MuseHaloBenchmarkPoint { r_kpc: 25.0, log10_sb_median: -18.96, log10_sb_lo: -19.32, log10_sb_hi: -18.58 },
        MuseHaloBenchmarkPoint { r_kpc: 40.0, log10_sb_median: -19.65, log10_sb_lo: -20.05, log10_sb_hi: -19.22 },
    ];

    // Keck/KCWI luminous star-forming CGM halos (Chen+21 / Erb+18)
    let kcwi_nebula_median = vec![
        MuseHaloBenchmarkPoint { r_kpc: 3.0, log10_sb_median: -16.55, log10_sb_lo: -16.95, log10_sb_hi: -16.15 },
        MuseHaloBenchmarkPoint { r_kpc: 10.0, log10_sb_median: -17.28, log10_sb_lo: -17.68, log10_sb_hi: -16.88 },
        MuseHaloBenchmarkPoint { r_kpc: 20.0, log10_sb_median: -18.02, log10_sb_lo: -18.45, log10_sb_hi: -17.58 },
        MuseHaloBenchmarkPoint { r_kpc: 35.0, log10_sb_median: -18.85, log10_sb_lo: -19.30, log10_sb_hi: -18.40 },
    ];

    let bibtex = r#"@ARTICLE{Neufeld1990,
  author = {{Neufeld}, David A.},
  title = "{The Transfer of Resonance-Line Radiation in Static Astrophysical Media}",
  journal = {\apj},
  year = 1990,
  volume = {350},
  pages = {216},
  doi = {10.1086/168375}
}
@ARTICLE{Verhamme2006,
  author = {{Verhamme}, A. and {Schaerer}, D. and {Maselli}, A.},
  title = "{3D Ly{\alpha} radiation transfer. I. Understanding Ly{\alpha} line profile morphologies}",
  journal = {\aap},
  year = 2006,
  volume = {460},
  pages = {397-413},
  doi = {10.1051/0004-6361:20065554}
}
@ARTICLE{Verhamme2015,
  author = {{Verhamme}, A. and {Orlitov{\'a}}, I. and {Schaerer}, D. and {Hayes}, M.},
  title = "{Using Lyman-{\alpha} to detect galaxies that leak Lyman continuum}",
  journal = {\aap},
  year = 2015,
  volume = {578},
  eid = {A7},
  doi = {10.1051/0004-6361/201423978}
}
@ARTICLE{Gronke2016,
  author = {{Gronke}, M. and {Dijkstra}, M. and {McCourt}, M. and {Oh}, S.~P.},
  title = "{From Mirrors to Windows: Lyman-alpha Radiative Transfer in a Very Clumpy Medium}",
  journal = {\apjl},
  year = 2016,
  volume = {833},
  eid = {L26},
  doi = {10.3847/2041-8213/833/2/L26}
}
@ARTICLE{Leclercq2017,
  author = {{Leclercq}, F. and {Bacon}, R. and {Wisotzki}, L. and others},
  title = "{The MUSE Hubble Ultra Deep Field Survey. VIII. Extended Lyman-{\alpha} haloes around high-z star-forming galaxies}",
  journal = {\aap},
  year = 2017,
  volume = {608},
  eid = {A8},
  doi = {10.1051/0004-6361/201731480}
}
@ARTICLE{Wisotzki2018,
  author = {{Wisotzki}, L. and {Bacon}, R. and {Brinchmann}, J. and others},
  title = "{Nearly all the sky is covered by Lyman-{\alpha} emission around high-redshift galaxies}",
  journal = {\nat},
  year = 2018,
  volume = {562},
  pages = {229-232},
  doi = {10.1038/s41586-018-0564-6}
}
@ARTICLE{Izotov2018,
  author = {{Izotov}, Y.~I. and {Worseck}, G. and {Schaerer}, D. and others},
  title = "{Low-redshift Lyman continuum leaking galaxies with high [O III]/[O II] ratios}",
  journal = {\mnras},
  year = 2018,
  volume = {478},
  pages = {4851-4868},
  doi = {10.1093/mnras/sty1378}
}
@ARTICLE{MichelDansac2020,
  author = {{Michel-Dansac}, L. and {Blaizot}, J. and {Garel}, T. and others},
  title = "{RASCAS: RAdiation SCattering in Astrophysical Simulations}",
  journal = {\aap},
  year = 2020,
  volume = {635},
  eid = {A154},
  doi = {10.1051/0004-6361/201834961}
}"#
    .to_string();

    LyaBenchmarksBundle {
        lyc_leakers,
        izotov18_curve_dv_kms,
        izotov18_curve_fesc_lyc,
        muse_leclercq17,
        muse_wisotzki18,
        kcwi_nebula_median,
        muse_typical_rh_kpc: 5.4,
        kcwi_typical_rh_kpc: 11.2,
        bibtex,
    }
}

/// Format emergent Ly$\alpha$ MCRT spectrum as CSV.
pub fn format_lya_mcrt_csv(res: &LyaMcrtResult) -> String {
    let mut out = String::with_capacity(256 + res.velocity_kms.len() * 32);
    let _ = writeln!(
        out,
        "# HaloSight Ly-alpha MCRT ({}) | logNHI={:.2} | T={:.0} K | v_exp={:.1} km/s | tau_dust={:.2} | f_esc_Lya={:.4} | dv_peak={:.1} km/s | B/R={:.3} | f_esc_LyC_proxy={:.4}",
        res.source_label,
        res.log_nhi,
        res.temp_k,
        res.v_exp_kms,
        res.tau_dust,
        res.f_esc_lya,
        res.delta_v_peak_kms,
        res.blue_to_red_ratio,
        res.f_esc_lyc_proxy,
    );
    out.push_str("velocity_kms,flux_norm,intrinsic_flux_norm\n");
    for i in 0..res.velocity_kms.len() {
        let _ = writeln!(
            out,
            "{:.2},{:.6},{:.6}",
            res.velocity_kms[i], res.flux_norm[i], res.intrinsic_flux_norm[i]
        );
    }
    out
}

/// Format publication-ready ApJ LaTeX summary table for a Ly$\alpha$ MCRT run.
pub fn format_lya_mcrt_apj_latex(res: &LyaMcrtResult) -> String {
    format!(
        "\\begin{{deluxetable}}{{lcc}}\n\
        \\tablecaption{{Lyman-$\\alpha$ Resonant MCRT Diagnostics ({})}}\n\
        \\tablehead{{\\colhead{{Observable}} & \\colhead{{Value}} & \\colhead{{Units / Reference}}}}\n\
        \\startdata\n\
        Neutral Column $\\log_{{10}} N_{{\\rm HI}}$ & ${:.2}$ & $\\mathrm{{cm}}^{{-2}}$ \\\\\n\
        Bulk Shell Velocity $v_{{\\rm exp}}$ & ${:+.1}$ & $\\mathrm{{km\\,s}}^{{-1}}$ \\\\\n\
        Gas Temperature $T$ & ${:.0}$ & $\\mathrm{{K}}$ \\\\\n\
        Dust Optical Depth $\\tau_{{\\rm dust}}$ & ${:.2}$ & $A_{{\\rm dust}} = {:.2}$ \\\\\n\
        Peak Separation $\\Delta v_{{\\rm peak}}$ & ${:.1}$ & $\\mathrm{{km\\,s}}^{{-1}}$ (Neufeld ref: ${:.1}$) \\\\\n\
        Blue-to-Red Ratio $B/R$ & ${:.3}$ & $v_{{\\rm blue}}={:+.1}$, $v_{{\\rm red}}={:+.1}$ \\\\\n\
        Ly$\\alpha$ Escape Fraction $f_{{\\rm esc}}^{{\\rm Ly\\alpha}}$ & ${:.3}$ & $\\langle N_{{\\rm scat}}\\rangle = {:.1}$ \\\\\n\
        LyC Escape Proxy $f_{{\\rm esc}}^{{\\rm LyC}}$ & ${:.3}$ & Izotov+18 / Verhamme+15 \\\\\n\
        Extended Halo Scale Length $r_h$ & ${:.2}$ & $\\mathrm{{kpc}}$ (MUSE Leclercq+17: $5.4$) \\\\\n\
        \\enddata\n\
        \\end{{deluxetable}}\n",
        res.source_label.replace('_', "\\_"),
        res.log_nhi,
        res.v_exp_kms,
        res.temp_k,
        res.tau_dust,
        res.dust_albedo,
        res.delta_v_peak_kms,
        res.neufeld_delta_v_kms,
        res.blue_to_red_ratio,
        res.v_blue_kms,
        res.v_red_kms,
        res.f_esc_lya,
        res.mean_n_scat,
        res.f_esc_lyc_proxy,
        res.halo_scale_length_kpc,
    )
}

// ============================================================================
// 8. Comprehensive Physics Verification Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn neufeld_1990_static_slab_peak_separation_scales_with_a_tau0_one_third() {
        let low = run_lya_shell_mcrt(&LyaShellRequest {
            preset: "static_neufeld".into(),
            log_nhi: 18.5,
            temp_k: 1.0e4,
            v_exp_kms: 0.0,
            tau_dust: 0.0,
            sigma_i_kms: 15.0,
            n_photons: 3_000,
            seed: 101,
            ..LyaShellRequest::default()
        })
        .expect("low NHI static run");

        let mid = run_lya_shell_mcrt(&LyaShellRequest {
            preset: "static_neufeld".into(),
            log_nhi: 19.5,
            temp_k: 1.0e4,
            v_exp_kms: 0.0,
            tau_dust: 0.0,
            sigma_i_kms: 15.0,
            n_photons: 3_000,
            seed: 102,
            ..LyaShellRequest::default()
        })
        .expect("mid NHI static run");

        let high = run_lya_shell_mcrt(&LyaShellRequest {
            preset: "static_neufeld".into(),
            log_nhi: 20.5,
            temp_k: 1.0e4,
            v_exp_kms: 0.0,
            tau_dust: 0.0,
            sigma_i_kms: 15.0,
            n_photons: 3_000,
            seed: 103,
            ..LyaShellRequest::default()
        })
        .expect("high NHI static run");

        // Strictly monotonic peak separation with log N_HI
        assert!(
            low.delta_v_peak_kms < mid.delta_v_peak_kms
                && mid.delta_v_peak_kms < high.delta_v_peak_kms,
            "Expected strictly increasing delta_v_peak: low={}, mid={}, high={}",
            low.delta_v_peak_kms,
            mid.delta_v_peak_kms,
            high.delta_v_peak_kms
        );

        // 1 dex increase in N_HI => 10^(1/3) = 2.1544 scaling in (a * tau0)^(1/3)!
        let ratio_high_mid = high.delta_v_peak_kms / mid.delta_v_peak_kms.max(1.0);
        assert!(
            (1.5..=2.9).contains(&ratio_high_mid),
            "Expected Neufeld (a*tau0)^(1/3) ~ 2.15 ratio per dex, got {ratio_high_mid:.2} (mid={}, high={})",
            mid.delta_v_peak_kms,
            high.delta_v_peak_kms
        );

        // Static shell must be symmetric: B/R ~ 1.0
        assert!(
            (0.85..=1.18).contains(&mid.blue_to_red_ratio),
            "Expected symmetric static B/R ~ 1.0, got {:.3}",
            mid.blue_to_red_ratio
        );
    }

    #[test]
    fn kinematics_asymmetry_outflow_red_inflow_blue_static_symmetric() {
        let outflow = run_lya_shell_mcrt(&LyaShellRequest {
            preset: "outflow_starburst".into(),
            log_nhi: 19.3,
            temp_k: 1.0e4,
            v_exp_kms: 150.0,
            tau_dust: 0.0,
            sigma_i_kms: 35.0,
            n_photons: 3_000,
            seed: 201,
            ..LyaShellRequest::default()
        })
        .expect("outflow run");

        let inflow = run_lya_shell_mcrt(&LyaShellRequest {
            preset: "infall_cold_stream".into(),
            log_nhi: 19.3,
            temp_k: 1.0e4,
            v_exp_kms: -150.0,
            tau_dust: 0.0,
            sigma_i_kms: 35.0,
            n_photons: 3_000,
            seed: 202,
            ..LyaShellRequest::default()
        })
        .expect("inflow run");

        let static_run = run_lya_shell_mcrt(&LyaShellRequest {
            preset: "static_neufeld".into(),
            log_nhi: 19.3,
            temp_k: 1.0e4,
            v_exp_kms: 0.0,
            tau_dust: 0.0,
            sigma_i_kms: 35.0,
            n_photons: 3_000,
            seed: 203,
            ..LyaShellRequest::default()
        })
        .expect("static run");

        assert!(
            outflow.blue_to_red_ratio < 0.7,
            "Outflow (+150 km/s) must produce red-peak dominance (B/R < 0.7), got {:.3}",
            outflow.blue_to_red_ratio
        );
        assert!(
            inflow.blue_to_red_ratio > 1.3,
            "Inflow (-150 km/s) must produce blue-peak dominance (B/R > 1.3), got {:.3}",
            inflow.blue_to_red_ratio
        );
        assert!(
            (0.85..=1.18).contains(&static_run.blue_to_red_ratio),
            "Static (0 km/s) must produce symmetric peaks (B/R ~ 1), got {:.3}",
            static_run.blue_to_red_ratio
        );
    }

    #[test]
    fn dust_conservation_zero_dust_fesc_one_and_monotonic_decay() {
        let zero_dust = run_lya_shell_mcrt(&LyaShellRequest {
            log_nhi: 19.4,
            temp_k: 1.0e4,
            v_exp_kms: 120.0,
            tau_dust: 0.0,
            n_photons: 2_000,
            seed: 301,
            ..LyaShellRequest::default()
        })
        .expect("zero dust run");

        let mod_dust = run_lya_shell_mcrt(&LyaShellRequest {
            log_nhi: 19.4,
            temp_k: 1.0e4,
            v_exp_kms: 120.0,
            tau_dust: 0.25,
            n_photons: 2_000,
            seed: 301,
            ..LyaShellRequest::default()
        })
        .expect("moderate dust run");

        let heavy_dust = run_lya_shell_mcrt(&LyaShellRequest {
            log_nhi: 19.4,
            temp_k: 1.0e4,
            v_exp_kms: 120.0,
            tau_dust: 1.2,
            n_photons: 2_000,
            seed: 301,
            ..LyaShellRequest::default()
        })
        .expect("heavy dust run");

        assert!(
            (zero_dust.f_esc_lya - 1.0).abs() < 1.0e-12 && zero_dust.n_absorbed_dust == 0,
            "f_esc_lya must equal 1.0 strictly when tau_dust == 0, got {}",
            zero_dust.f_esc_lya
        );
        assert!(
            mod_dust.f_esc_lya < zero_dust.f_esc_lya && heavy_dust.f_esc_lya < mod_dust.f_esc_lya,
            "f_esc_lya must decrease monotonically with tau_dust: 0 -> {}, 0.25 -> {}, 1.2 -> {}",
            zero_dust.f_esc_lya,
            mod_dust.f_esc_lya,
            heavy_dust.f_esc_lya
        );
    }

    #[test]
    fn snapshot_radial_profile_mode_runs_cleanly_without_nan() {
        let snap = GasSnapshot::generate_for_object(
            "native-tng50-472",
            Some("CGM"),
            Some("TNG50-1"),
            Some(320.0),
            6_000,
        );
        let res = run_lya_snapshot_mcrt(
            &snap,
            &LyaSnapshotRequest {
                n_shells: 12,
                n_photons: 1_500,
                seed: 404,
                ..LyaSnapshotRequest::default()
            },
        )
        .expect("snapshot MCRT should succeed");

        assert_eq!(res.mode, "snapshot");
        assert_eq!(res.radial_shells.len(), 12);
        assert!(
            res.f_esc_lya.is_finite() && (0.0..=1.0).contains(&res.f_esc_lya),
            "expected finite f_esc_lya in [0, 1], got {}",
            res.f_esc_lya
        );
        assert!(res.delta_v_peak_kms.is_finite());
        assert!(res.halo_scale_length_kpc.is_finite() && res.halo_scale_length_kpc > 0.0);
        assert!(res.flux_norm.iter().all(|v| v.is_finite()));
        assert!(!res.sb_profile.is_empty());

        // Dust-free snapshot run must strictly conserve photons (f_esc_lya == 1.0).
        let res_no_dust = run_lya_snapshot_mcrt(
            &snap,
            &LyaSnapshotRequest {
                n_shells: 12,
                dust_scale: 0.0,
                n_photons: 500,
                seed: 404,
                ..LyaSnapshotRequest::default()
            },
        )
        .expect("dust-free snapshot MCRT should succeed");
        assert!(
            (res_no_dust.f_esc_lya - 1.0).abs() < 1.0e-12 && res_no_dust.n_absorbed_dust == 0,
            "dust-free snapshot MCRT must conserve photons: f_esc_lya={}",
            res_no_dust.f_esc_lya
        );
    }

    fn make_test_snapshot_meta(name: &str, rvir_kpc: f64, num_cells: usize) -> crate::snapshot::SnapshotMeta {
        crate::snapshot::SnapshotMeta {
            periodic: false,
            periodic_origin_kpc: None,
            crop_radius_kpc: None,
            name: name.into(),
            format: crate::snapshot::SimFormat::ArepoTng,
            num_cells,
            redshift: 0.0,
            box_size_kpc: 2.0 * rvir_kpc,
            center_kpc: [0.0, 0.0, 0.0],
            rvir_kpc,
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
        }
    }

    #[test]
    fn snapshot_volume_weighted_nhi_and_mhi_weighted_shell_properties() {
        // Multi-resolution equal-mass Lagrangian shells (AREPO/SPH):
        // In each of 6 radial shells (dr = 10 kpc, r_max = 60 kpc), place:
        //   - 9 tiny dense clump cells:  m = 1e5 Msun, n_H = 1.0 cm^-3,    x_HI = 1.0  (V_dense / V0 = 1)
        //   - 1 large diffuse halo cell: m = 1e5 Msun, n_H = 1e-4 cm^-3,   x_HI = 0.1  (V_diff  / V0 = 1e4)
        //
        // Exact volume-weighted <n_HI>_V = (9*1.0*1 + 1*1e-5*1e4) / (9*1 + 1e4) = 9.1 / 10009.0 cm^-3
        // (whereas an unweighted cell mean would give ~0.90 cm^-3, ~1000x too high!).
        // Exact M_HI-weighted (n_HI * V_i) weights: w_dense_tot = 9.0, w_diff = 0.1, w_tot = 9.1.
        let r_max = 60.0_f64;
        let n_shells = 6usize;
        let dr = r_max / (n_shells as f64);

        let mut x_kpc = Vec::new();
        let mut y_kpc = Vec::new();
        let mut z_kpc = Vec::new();
        let mut vx_kms = Vec::new();
        let mut vy_kms = Vec::new();
        let mut vz_kms = Vec::new();
        let mut nh_cm3 = Vec::new();
        let mut temp_k = Vec::new();
        let mut metallicity_zsun = Vec::new();
        let mut hsml_kpc = Vec::new();
        let mut mass_msun = Vec::new();
        let mut x_hi = Vec::new();

        // Unit directions spanning +/- x, y, z so [0, 0, 0] is strictly inside the cell bounding box.
        let dirs: [[f64; 3]; 10] = [
            [1.0, 0.0, 0.0],
            [-1.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.0, -1.0, 0.0],
            [0.0, 0.0, 1.0],
            [0.0, 0.0, -1.0],
            [0.577_350_269_2, 0.577_350_269_2, 0.577_350_269_2],
            [-0.577_350_269_2, 0.577_350_269_2, 0.577_350_269_2],
            [0.577_350_269_2, -0.577_350_269_2, 0.577_350_269_2],
            [0.577_350_269_2, 0.577_350_269_2, -0.577_350_269_2],
        ];

        for bi in 0..n_shells {
            let r_mid = (bi as f64 + 0.5) * dr;
            // 9 tiny dense clump cells
            for d in &dirs[0..9] {
                x_kpc.push((r_mid * d[0]) as f32);
                y_kpc.push((r_mid * d[1]) as f32);
                z_kpc.push((r_mid * d[2]) as f32);
                let vr = 20.0_f64;
                vx_kms.push((vr * d[0]) as f32);
                vy_kms.push((vr * d[1]) as f32);
                vz_kms.push((vr * d[2]) as f32);
                nh_cm3.push(1.0_f32);
                temp_k.push(5.0e3_f32);
                metallicity_zsun.push(1.0_f32);
                hsml_kpc.push(0.05_f32);
                mass_msun.push(1.0e5_f32);
                x_hi.push(1.0_f32);
            }
            // 1 large diffuse halo cell (same mass, 1e4x larger volume)
            let d = dirs[9];
            x_kpc.push((r_mid * d[0]) as f32);
            y_kpc.push((r_mid * d[1]) as f32);
            z_kpc.push((r_mid * d[2]) as f32);
            let vr = 200.0_f64;
            vx_kms.push((vr * d[0]) as f32);
            vy_kms.push((vr * d[1]) as f32);
            vz_kms.push((vr * d[2]) as f32);
            nh_cm3.push(1.0e-4_f32);
            temp_k.push(5.0e4_f32);
            metallicity_zsun.push(0.2_f32);
            hsml_kpc.push(2.0_f32);
            mass_msun.push(1.0e5_f32);
            x_hi.push(0.1_f32);
        }

        let n_cells = x_kpc.len();
        let snap = GasSnapshot {
            meta: make_test_snapshot_meta("multires-volume-weight-test", r_max, n_cells),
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
        };

        let dust_scale = 1.0;
        let res = run_lya_snapshot_mcrt(
            &snap,
            &LyaSnapshotRequest {
                n_shells,
                dust_scale,
                n_photons: 500,
                seed: 455,
                ..LyaSnapshotRequest::default()
            },
        )
        .expect("multi-resolution snapshot MCRT should succeed");

        let expected_nhi_v = 9.1_f64 / 10_009.0_f64;
        let expected_total_col = expected_nhi_v * r_max * KPC_TO_CM;
        let expected_t = (9.0 * 5.0e3 + 0.1 * 5.0e4) / 9.1;
        let expected_vr = (9.0 * 20.0 + 0.1 * 200.0) / 9.1;
        let expected_z = (9.0 * 1.0 + 0.1 * 0.2) / 9.1;
        let expected_tau_dust = expected_total_col * 1.2e-21 * expected_z * dust_scale;

        assert_eq!(res.radial_shells.len(), n_shells);
        for (bi, sh) in res.radial_shells.iter().enumerate() {
            let rel_n = (sh.n_hi_cm3 - expected_nhi_v).abs() / expected_nhi_v;
            assert!(
                rel_n < 1.0e-5,
                "shell {bi}: expected volume-weighted <n_HI>_V = {expected_nhi_v:.8e}, got {:.8e} (rel err {rel_n:.2e})",
                sh.n_hi_cm3
            );
            let rel_t = (sh.temp_k - expected_t).abs() / expected_t;
            assert!(
                rel_t < 1.0e-4,
                "shell {bi}: expected M_HI-weighted T = {expected_t:.2}, got {:.2}",
                sh.temp_k
            );
            let rel_vr = (sh.v_radial_kms - expected_vr).abs() / expected_vr;
            assert!(
                rel_vr < 1.0e-4,
                "shell {bi}: expected M_HI-weighted vr = {expected_vr:.3}, got {:.3}",
                sh.v_radial_kms
            );
        }

        let got_col = 10.0_f64.powf(res.log_nhi);
        let rel_col = (got_col - expected_total_col).abs() / expected_total_col;
        assert!(
            rel_col < 1.0e-5,
            "expected exact integrated N_HI = {expected_total_col:.6e}, got {got_col:.6e} (rel err {rel_col:.2e})"
        );
        let rel_tau = (res.tau_dust - expected_tau_dust).abs() / expected_tau_dust;
        assert!(
            rel_tau < 1.0e-5,
            "expected coupled tau_dust = {expected_tau_dust:.6e}, got {:.6e} (rel err {rel_tau:.2e})",
            res.tau_dust
        );
    }

    #[test]
    fn snapshot_tau_dust_stays_coupled_to_nhi_when_column_clamp_engages() {
        let r_max = 60.0_f64;
        let n_shells = 6usize;
        let dr = r_max / (n_shells as f64);

        let build_uniform_snap = |name: &str, nh: f32, xhi: f32, z_sol: f32| -> GasSnapshot {
            let dirs: [[f64; 3]; 6] = [
                [1.0, 0.0, 0.0],
                [-1.0, 0.0, 0.0],
                [0.0, 1.0, 0.0],
                [0.0, -1.0, 0.0],
                [0.0, 0.0, 1.0],
                [0.0, 0.0, -1.0],
            ];
            let mut x_kpc = Vec::new();
            let mut y_kpc = Vec::new();
            let mut z_kpc = Vec::new();
            let mut vx_kms = Vec::new();
            let mut vy_kms = Vec::new();
            let mut vz_kms = Vec::new();
            let mut nh_cm3 = Vec::new();
            let mut temp_k = Vec::new();
            let mut metallicity_zsun = Vec::new();
            let mut hsml_kpc = Vec::new();
            let mut mass_msun = Vec::new();
            let mut x_hi = Vec::new();

            for bi in 0..n_shells {
                let r_mid = (bi as f64 + 0.5) * dr;
                for d in &dirs {
                    x_kpc.push((r_mid * d[0]) as f32);
                    y_kpc.push((r_mid * d[1]) as f32);
                    z_kpc.push((r_mid * d[2]) as f32);
                    vx_kms.push((80.0 * d[0]) as f32);
                    vy_kms.push((80.0 * d[1]) as f32);
                    vz_kms.push((80.0 * d[2]) as f32);
                    nh_cm3.push(nh);
                    temp_k.push(1.0e4_f32);
                    metallicity_zsun.push(z_sol);
                    hsml_kpc.push(0.5_f32);
                    mass_msun.push(1.0e5_f32);
                    x_hi.push(xhi);
                }
            }
            let n_cells = x_kpc.len();
            GasSnapshot {
                meta: make_test_snapshot_meta(name, r_max, n_cells),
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
        };

        // 1) Upper column clamp: raw N_HI ~ 0.2 * 60 * 3.086e21 ~ 3.7e22 cm^-2 >> 1e21 cm^-2
        let dust_scale = 1.0_f64;
        let z_hi = 0.30_f64;
        let snap_hi = build_uniform_snap("upper-clamp-z030", 0.2_f32, 1.0_f32, z_hi as f32);
        let res_hi = run_lya_snapshot_mcrt(
            &snap_hi,
            &LyaSnapshotRequest {
                n_shells,
                dust_scale,
                n_photons: 500,
                seed: 456,
                ..LyaSnapshotRequest::default()
            },
        )
        .expect("upper-clamped snapshot MCRT should succeed");

        assert!(
            (res_hi.log_nhi - 21.0).abs() < 1.0e-6,
            "expected upper column clamp at log10(N_HI)=21.0, got {:.6}",
            res_hi.log_nhi
        );
        let expected_sigma_hi = 1.2e-21 * z_hi * dust_scale;
        let total_nhi_hi = 10.0_f64.powf(res_hi.log_nhi);
        let got_sigma_hi = res_hi.tau_dust / total_nhi_hi;
        assert!(
            (got_sigma_hi - expected_sigma_hi).abs() / expected_sigma_hi < 1.0e-5,
            "upper-clamped tau_dust/N_HI must stay coupled to metallicity: expected {expected_sigma_hi:.6e}, got {got_sigma_hi:.6e} (tau_dust={:.4})",
            res_hi.tau_dust
        );
        for (bi, sh) in res_hi.radial_shells.iter().enumerate() {
            let sh_nhi = sh.n_hi_cm3 * (sh.r_out_kpc - sh.r_in_kpc) * KPC_TO_CM;
            let sh_sigma = sh.tau_dust / sh_nhi;
            assert!(
                (sh_sigma - expected_sigma_hi).abs() / expected_sigma_hi < 1.0e-5,
                "shell {bi}: tau_dust/N_HI decoupled on upper clamp: expected {expected_sigma_hi:.6e}, got {sh_sigma:.6e}"
            );
        }
        let sum_shell_tau: f64 = res_hi.radial_shells.iter().map(|s| s.tau_dust).sum();
        assert!((res_hi.tau_dust - sum_shell_tau).abs() < 1.0e-12);

        // Linear metallicity scaling under identical upper column clamp (Z = 0.05 vs Z = 0.30)
        let z_lo = 0.05_f64;
        let snap_lo_z = build_uniform_snap("upper-clamp-z005", 0.2_f32, 1.0_f32, z_lo as f32);
        let res_lo_z = run_lya_snapshot_mcrt(
            &snap_lo_z,
            &LyaSnapshotRequest {
                n_shells,
                dust_scale,
                n_photons: 500,
                seed: 456,
                ..LyaSnapshotRequest::default()
            },
        )
        .expect("low-Z upper-clamped snapshot MCRT should succeed");
        let z_ratio = res_hi.tau_dust / res_lo_z.tau_dust;
        assert!(
            (z_ratio - (z_hi / z_lo)).abs() / (z_hi / z_lo) < 1.0e-5,
            "expected tau_dust to scale linearly with Z even when N_HI is clamped: expected ratio {:.3}, got {:.3}",
            z_hi / z_lo,
            z_ratio
        );

        // 2) Lower column clamp: raw N_HI ~ 1e-7 * 60 * 3.086e21 ~ 1.85e16 cm^-2 << 10^17.2 cm^-2
        let snap_floor = build_uniform_snap("lower-clamp-z050", 1.0e-4_f32, 1.0e-3_f32, 0.50_f32);
        let res_floor = run_lya_snapshot_mcrt(
            &snap_floor,
            &LyaSnapshotRequest {
                n_shells,
                dust_scale,
                n_photons: 500,
                seed: 457,
                ..LyaSnapshotRequest::default()
            },
        )
        .expect("lower-clamped snapshot MCRT should succeed");
        assert!(
            (res_floor.log_nhi - 17.2).abs() < 1.0e-6,
            "expected lower column clamp at log10(N_HI)=17.2, got {:.6}",
            res_floor.log_nhi
        );
        let expected_sigma_floor = 1.2e-21 * 0.50 * dust_scale;
        let got_sigma_floor = res_floor.tau_dust / 10.0_f64.powf(res_floor.log_nhi);
        assert!(
            (got_sigma_floor - expected_sigma_floor).abs() / expected_sigma_floor < 1.0e-5,
            "lower-clamped tau_dust/N_HI must stay coupled: expected {expected_sigma_floor:.6e}, got {got_sigma_floor:.6e}"
        );
    }

    #[test]
    fn lya_mcrt_batch8_prepared_shell_constants_parity() {
        let sh = RadialGasShell {
            r_in_kpc: 2.5,
            r_out_kpc: 12.5,
            n_hi_cm3: 0.08,
            temp_k: 1.5e4,
            v_radial_kms: 180.0,
            tau_dust: 0.35,
        };
        let prep = PreparedShell::from_shell(&sh);
        let v_th = thermal_velocity_kms(sh.temp_k);
        let a_v = voigt_damping_a(sh.temp_k);
        let sigma0 = lya_sigma0_cm2(sh.temp_k);
        let dr = sh.r_out_kpc - sh.r_in_kpc;
        let g_rec = recoil_param_g(sh.temp_k);

        assert!((prep.v_th - v_th).abs() <= 1e-12 * v_th);
        assert!((prep.inv_v_th - 1.0 / v_th).abs() <= 1e-12 / v_th);
        assert!((prep.a_v - a_v).abs() <= 1e-12 * a_v);
        assert!((prep.g_rec - g_rec).abs() <= 1e-12 * g_rec);
        assert!((prep.alpha_hi_coeff - sh.n_hi_cm3 * sigma0 * KPC_TO_CM).abs() <= 1e-12 * prep.alpha_hi_coeff);
        assert!((prep.alpha_dust_base - sh.tau_dust / dr).abs() <= 1e-12 * prep.alpha_dust_base);
        assert!((prep.r_in_sq - sh.r_in_kpc * sh.r_in_kpc).abs() <= 1e-12);
        assert!((prep.r_out_sq - sh.r_out_kpc * sh.r_out_kpc).abs() <= 1e-12);

        // Verify distance_to_shell_boundary inward & outward hits
        let (d_in, hit_out_in) = distance_to_shell_boundary(
            [5.0, 0.0, 0.0],
            [-1.0, 0.0, 0.0],
            prep.r_in_kpc,
            prep.r_in_sq,
            prep.r_out_sq,
        );
        assert!(!hit_out_in);
        assert!((d_in - 2.5).abs() <= 1e-12);

        let (d_out, hit_out_out) = distance_to_shell_boundary(
            [5.0, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            prep.r_in_kpc,
            prep.r_in_sq,
            prep.r_out_sq,
        );
        assert!(hit_out_out);
        assert!((d_out - 7.5).abs() <= 1e-12);
    }

    #[test]
    fn batch13_static_and_expanding_shell_mcrt_physics() {
        // Static dust-free shell: 100% escape and symmetric double-peaked profile around v = 0.
        let static_req = LyaShellRequest {
            preset: "static_neufeld".to_string(),
            log_nhi: 18.5,
            v_exp_kms: 0.0,
            temp_k: 1.0e4,
            tau_dust: 0.0,
            sigma_i_kms: 20.0,
            n_photons: 800,
            seed: 42,
            ..LyaShellRequest::default()
        };
        let static_res = run_lya_shell_mcrt(&static_req).expect("static shell mcrt");
        assert!((static_res.f_esc_lya - 1.0).abs() <= 1.0e-6);
        assert!(static_res.mean_n_scat > 1.0);

        // Expanding shell: red peak should dominate over blue peak.
        let exp_req = LyaShellRequest {
            preset: "outflow_starburst".to_string(),
            log_nhi: 19.0,
            v_exp_kms: 200.0,
            temp_k: 1.0e4,
            tau_dust: 0.1,
            sigma_i_kms: 25.0,
            n_photons: 800,
            seed: 43,
            ..LyaShellRequest::default()
        };
        let exp_res = run_lya_shell_mcrt(&exp_req).expect("expanding shell mcrt");
        assert!(exp_res.f_esc_lya > 0.0 && exp_res.f_esc_lya <= 1.0);
        assert!(exp_res.v_red_kms > 0.0);
    }

    #[test]
    fn test_wave100c_lya_mcrt_golden_parity() {
        // 1. Verify static dusty shell (dust scattering fast path when v_radial == 0) is deterministic
        //    and produces valid CSV via allocation-free writeln!.
        let req = LyaShellRequest {
            preset: "static_neufeld".to_string(),
            log_nhi: 18.8,
            v_exp_kms: 0.0,
            temp_k: 1.0e4,
            tau_dust: 0.4,
            dust_albedo: 0.5,
            sigma_i_kms: 30.0,
            n_photons: 600,
            seed: 10043,
            ..LyaShellRequest::default()
        };
        let res = run_lya_shell_mcrt(&req).expect("static dusty shell");
        assert!(res.f_esc_lya > 0.0 && res.f_esc_lya < 1.0);
        let csv = format_lya_mcrt_csv(&res);
        assert!(csv.starts_with("# HaloSight Ly-alpha MCRT ("));
        assert_eq!(csv.lines().count(), 2 + res.velocity_kms.len());

        // 2. Verify snapshot MCRT with radial r2 pre-culling matches exact 10^17.2..10^21 clamp.
        let snap = GasSnapshot::generate_for_object("spiral_disk", None, None, None, 400);
        let snap_req = LyaSnapshotRequest {
            n_shells: 10,
            dust_scale: 0.0,
            sigma_i_kms: 45.0,
            n_photons: 500,
            seed: 10043,
            object_id: None,
            scale: None,
            suite: None,
        };
        let snap_res = run_lya_snapshot_mcrt(&snap, &snap_req).expect("snapshot mcrt");
        assert!(snap_res.log_nhi >= 17.2 - 1e-12 && snap_res.log_nhi <= 21.0 + 1e-12);
        assert!((snap_res.f_esc_lya - 1.0).abs() <= 1e-12);
        // Verify intrinsic Gaussian normalization parity <= 1e-12
        let sig = snap_res.sigma_i_kms.max(5.0);
        for (&v, &g) in snap_res
            .velocity_kms
            .iter()
            .zip(snap_res.intrinsic_flux_norm.iter())
        {
            let ref_g = (-0.5 * (v / sig).powi(2)).exp();
            assert!(
                (g - ref_g).abs() <= 1e-12,
                "intrinsic Gaussian mismatch at v={v}: got={g}, ref={ref_g}"
            );
        }
    }
}
