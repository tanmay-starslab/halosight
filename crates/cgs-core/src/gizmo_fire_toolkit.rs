//! GIZMO / FIRE-2 Feedback & Outflow Analysis Studio (`cgs-core::gizmo_fire_toolkit`).
//!
//! Native Rust dual-engine scientific solver implementing calibrated FIRE-2 / GIZMO
//! galaxy-formation and circumgalactic medium (CGM) feedback diagnostics:
//!
//! 1. **Bursty Star Formation History (SFH) & Feedback Loading** (Muratov et al. 2015;
//!    Anglés-Alcázar et al. 2017; Hopkins et al. 2018; Pandya et al. 2021):
//!    - Deterministic log-normal + dynamical-timescale bursty SFH synthesis ($\mathrm{SFR}_{10\,\mathrm{Myr}}$,
//!      $\mathrm{SFR}_{100\,\mathrm{Myr}}$, burstiness $\sigma_{\log\mathrm{SFR}}$).
//!    - Broken power-law mass loading $\eta_M(v_c, z)$, energy-conserving energy loading
//!      $\eta_E \le 1$, and metal-conserving metal loading $\eta_Z \le 1$.
//! 2. **Multiphase CGM Radial Outflow Velocity & Covering-Fraction Profiles** (Muratov et al. 2015;
//!    Ji et al. 2020; Wetzel et al. 2023):
//!    - Cool ($T < 10^{4.5}\,\mathrm{K}$), warm ($10^{4.5\text{--}5.5}\,\mathrm{K}$), and hot
//!      ($T \ge 10^{5.5}\,\mathrm{K}$) radial outflow velocities relative to NFW $v_{\mathrm{esc}}(r)$.
//!    - Monotonic radial covering-fraction profiles for H I, Mg II, C IV, and O VI, with optional
//!      FIRE-2+CR cosmic-ray pressure support.
//! 3. **Kennicutt-Schmidt / GMC Depletion-Time Diagnostics** (Kennicutt 1998; Orr et al. 2018):
//!    - Feedback-regulated $\Sigma_{\mathrm{SFR}}(\Sigma_{\mathrm{gas}})$, molecular fraction
//!      $f_{\mathrm{H}_2}$, gas depletion time $t_{\mathrm{dep}}$, GMC free-fall time $t_{\mathrm{ff}}$,
//!      and star-formation efficiency per free-fall time $\epsilon_{\mathrm{ff}}$.
//! 4. **Reproducible `gizmo_analysis` + `fire_studio` Python Script & BibTeX Exporters**:
//!    - Strict `[A-Za-z0-9_-]` sanitization on all string identifiers to prevent script injection.
//! 5. **Cached, Bounded-Timeout Local Bridge Detector**:
//!    - 60 s TTL cache via `OnceLock`, strict <= 3 s subprocess timeout with kill+reap on timeout,
//!      and zero host filesystem path leakage (booleans + sanitized version strings only).

use serde::{Deserialize, Serialize};
use std::f64::consts::{LN_10, PI};
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

// ============================================================================
// Physical Constants (CGS & Astrophysical Units)
// ============================================================================

/// Gravitational constant in kpc (km/s)^2 / M_sun.
pub const G_KPC_KMS2_MSUN: f64 = crate::cosmology::G_KPC_KMS2_MSUN;
/// Planck18 Hubble constant H0 in km/s/Mpc.
pub const PLANCK18_H0: f64 = crate::cosmology::PLANCK18_H0_KMS_MPC;
/// Planck18 matter density parameter Omega_m0.
pub const PLANCK18_OMEGA_M: f64 = crate::cosmology::PLANCK18_OMEGA_M;
/// Planck18 dark energy density parameter Omega_L0.
pub const PLANCK18_OMEGA_L: f64 = crate::cosmology::PLANCK18_OMEGA_L;
/// Seconds per year.
const SEC_PER_YR: f64 = 3.15576e7;
/// Core-collapse supernova energy in erg.
pub const E_SN_ERG: f64 = 1.0e51;
/// Stellar mass formed per core-collapse supernova in M_sun (Kroupa/Chabrier IMF).
pub const M_STAR_PER_SN_MSUN: f64 = 100.0;
/// FIRE-2 IMF-averaged net metal yield y_Z (Hopkins et al. 2018).
pub const FIRE2_METAL_YIELD: f64 = 0.032;
/// Solar metallicity mass fraction Z_sun (Asplund et al. 2009 photospheric).
pub const Z_SUN_MASS_FRAC: f64 = crate::cosmology::Z_SOLAR_ASPLUND09_PHOTOSPHERIC;
/// Fiducial stellar feedback momentum per unit stellar mass P*/m* in km/s (Orr et al. 2018).
pub const FIDUCIAL_PSTAR_OVER_MSTAR_KMS: f64 = 3000.0;

const PROBE_TIMEOUT: Duration = Duration::from_secs(3);
const STATUS_CACHE_TTL: Duration = Duration::from_secs(60);

#[derive(Debug, Clone)]
struct CachedBridgeEntry {
    cached_at: Instant,
    python_exe: String,
    isolate_managed: bool,
    gizmo_exe: Option<String>,
    path_env: Option<String>,
    status: GizmoFireBridgeStatus,
}

static BRIDGE_STATUS_CACHE: OnceLock<Mutex<Option<CachedBridgeEntry>>> = OnceLock::new();

// ============================================================================
// Presets & Request / Response Types
// ============================================================================

/// Calibrated FIRE-2 / Latte / MassiveFIRE halo presets (Wetzel et al. 2023).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GizmoFirePreset {
    M12iLatteMw,
    M12fBurstyZ2,
    M11qDwarfStarburst,
    M10qIsolatedDwarf,
    M13a1MassiveGroup,
}

impl GizmoFirePreset {
    pub fn id_str(self) -> &'static str {
        match self {
            Self::M12iLatteMw => "m12i_latte_mw",
            Self::M12fBurstyZ2 => "m12f_bursty_z2",
            Self::M11qDwarfStarburst => "m11q_dwarf_starburst",
            Self::M10qIsolatedDwarf => "m10q_isolated_dwarf",
            Self::M13a1MassiveGroup => "m13a1_massive_group",
        }
    }

    pub fn from_id(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "m12i_latte_mw" | "m12i" | "latte" | "mw" => Some(Self::M12iLatteMw),
            "m12f_bursty_z2" | "m12f" | "bursty_z2" | "highz" => Some(Self::M12fBurstyZ2),
            "m11q_dwarf_starburst" | "m11q" | "dwarf" => Some(Self::M11qDwarfStarburst),
            "m10q_isolated_dwarf" | "m10q" | "ufd" => Some(Self::M10qIsolatedDwarf),
            "m13a1_massive_group" | "m13a1" | "massive_group" | "group" => {
                Some(Self::M13a1MassiveGroup)
            }
            _ => None,
        }
    }

    /// Return all 5 calibrated FIRE-2 preset specifications.
    pub fn all() -> [Self; 5] {
        [
            Self::M12iLatteMw,
            Self::M12fBurstyZ2,
            Self::M11qDwarfStarburst,
            Self::M10qIsolatedDwarf,
            Self::M13a1MassiveGroup,
        ]
    }

    pub fn spec(self) -> GizmoFirePresetSpec {
        match self {
            Self::M12iLatteMw => GizmoFirePresetSpec {
                id: "m12i_latte_mw",
                label: "m12i Latte MW (z=0)",
                halo_id: "m12i_res7100",
                log_mvir_msun: 12.06,
                log_mstar_msun: 10.80,
                redshift: 0.0,
                gas_fraction: 0.14,
                metallicity_zsun: 1.00,
                burstiness_dex: 0.22,
                sigma_gas_msun_pc2: 22.0,
                feedback_boost: 1.0,
                cr_feedback: false,
            },
            Self::M12fBurstyZ2 => GizmoFirePresetSpec {
                id: "m12f_bursty_z2",
                label: "m12f High-z Bursty (z=2)",
                halo_id: "m12f_res7100_z2",
                log_mvir_msun: 11.40,
                log_mstar_msun: 9.50,
                redshift: 2.0,
                gas_fraction: 0.48,
                metallicity_zsun: 0.35,
                burstiness_dex: 0.65,
                sigma_gas_msun_pc2: 180.0,
                feedback_boost: 1.0,
                cr_feedback: false,
            },
            Self::M11qDwarfStarburst => GizmoFirePresetSpec {
                id: "m11q_dwarf_starburst",
                label: "m11q Bright Dwarf (z=0)",
                halo_id: "m11q_res880",
                log_mvir_msun: 11.15,
                log_mstar_msun: 8.60,
                redshift: 0.0,
                gas_fraction: 0.55,
                metallicity_zsun: 0.18,
                burstiness_dex: 0.58,
                sigma_gas_msun_pc2: 14.0,
                feedback_boost: 1.0,
                cr_feedback: false,
            },
            Self::M10qIsolatedDwarf => GizmoFirePresetSpec {
                id: "m10q_isolated_dwarf",
                label: "m10q Isolated Dwarf (z=0)",
                halo_id: "m10q_res250",
                log_mvir_msun: 9.90,
                log_mstar_msun: 6.40,
                redshift: 0.0,
                gas_fraction: 0.35,
                metallicity_zsun: 0.04,
                burstiness_dex: 0.85,
                sigma_gas_msun_pc2: 4.5,
                feedback_boost: 1.0,
                cr_feedback: false,
            },
            Self::M13a1MassiveGroup => GizmoFirePresetSpec {
                id: "m13a1_massive_group",
                label: "m13A1 MassiveFIRE (z=0.5)",
                halo_id: "m13A1_res33000",
                log_mvir_msun: 12.60,
                log_mstar_msun: 11.20,
                redshift: 0.5,
                gas_fraction: 0.07,
                metallicity_zsun: 1.40,
                burstiness_dex: 0.15,
                sigma_gas_msun_pc2: 35.0,
                feedback_boost: 1.0,
                cr_feedback: true,
            },
        }
    }
}

/// Static specification of a calibrated FIRE-2 preset.
#[derive(Debug, Clone, Copy, Serialize)]
pub struct GizmoFirePresetSpec {
    pub id: &'static str,
    pub label: &'static str,
    pub halo_id: &'static str,
    pub log_mvir_msun: f64,
    pub log_mstar_msun: f64,
    pub redshift: f64,
    pub gas_fraction: f64,
    pub metallicity_zsun: f64,
    pub burstiness_dex: f64,
    pub sigma_gas_msun_pc2: f64,
    pub feedback_boost: f64,
    pub cr_feedback: bool,
}

/// User request for the GIZMO / FIRE-2 Feedback & Outflow Analysis Studio.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct GizmoFireRequest {
    pub preset: Option<String>,
    pub halo_id: Option<String>,
    pub log_mvir_msun: Option<f64>,
    pub log_mstar_msun: Option<f64>,
    pub redshift: Option<f64>,
    pub gas_fraction: Option<f64>,
    pub metallicity_zsun: Option<f64>,
    pub burstiness_dex: Option<f64>,
    pub sigma_gas_msun_pc2: Option<f64>,
    pub feedback_boost: Option<f64>,
    pub cr_feedback: Option<bool>,
    pub sfh_window_gyr: Option<f64>,
    pub n_sfh_bins: Option<usize>,
    pub n_radial_bins: Option<usize>,
    pub seed: Option<u64>,
}

/// Resolved, clamped, finite-guaranteed configuration echoed back to clients.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GizmoFireResolvedConfig {
    pub preset: String,
    pub halo_id: String,
    pub log_mvir_msun: f64,
    pub log_mstar_msun: f64,
    pub redshift: f64,
    pub gas_fraction: f64,
    pub metallicity_zsun: f64,
    pub burstiness_dex: f64,
    pub sigma_gas_msun_pc2: f64,
    pub feedback_boost: f64,
    pub cr_feedback: bool,
    pub sfh_window_gyr: f64,
    pub n_sfh_bins: usize,
    pub n_radial_bins: usize,
    pub seed: u64,
}

/// Single time bin in the bursty SFH & feedback loading timeline.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GizmoSfhPoint {
    pub lookback_gyr: f64,
    pub sfr_10myr_msun_yr: f64,
    pub sfr_100myr_msun_yr: f64,
    pub burst_ratio: f64,
    pub eta_m: f64,
    pub eta_e: f64,
    pub eta_z: f64,
    pub mdot_out_msun_yr: f64,
    pub edot_out_erg_s: f64,
}

/// Single radial shell in the multiphase CGM outflow velocity & covering-fraction profile.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GizmoRadialProfilePoint {
    pub r_over_rvir: f64,
    pub r_kpc: f64,
    pub v_esc_kms: f64,
    pub v_out_cool_kms: f64,
    pub v_out_warm_kms: f64,
    pub v_out_hot_kms: f64,
    pub v_out_95_kms: f64,
    pub f_cov_hi: f64,
    pub f_cov_mgii: f64,
    pub f_cov_civ: f64,
    pub f_cov_ovi: f64,
    pub mdot_shell_msun_yr: f64,
}

/// Single point on the Kennicutt-Schmidt / GMC depletion-time locus.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GizmoKsPoint {
    pub sigma_gas_msun_pc2: f64,
    pub sigma_sfr_fire_msun_yr_kpc2: f64,
    pub sigma_sfr_ks98_msun_yr_kpc2: f64,
    pub t_dep_gyr: f64,
    pub t_ff_myr: f64,
    pub eps_ff: f64,
    pub f_h2: f64,
}

/// Headline physical KPIs derived from the GIZMO / FIRE-2 model.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GizmoFireSummary {
    pub r_vir_kpc: f64,
    pub v_vir_kms: f64,
    pub v_circ_kms: f64,
    pub t_vir_k: f64,
    pub mean_sfr_msun_yr: f64,
    pub peak_sfr_msun_yr: f64,
    pub burst_duty_cycle: f64,
    pub measured_sigma_sfr_dex: f64,
    pub stellar_mass_formed_msun: f64,
    pub eta_m_025rvir: f64,
    pub eta_e_025rvir: f64,
    pub eta_z_025rvir: f64,
    pub v_out_95_025rvir_kms: f64,
    pub v_esc_025rvir_kms: f64,
    pub f_cov_hi_05rvir: f64,
    pub f_cov_ovi_05rvir: f64,
    pub sigma_sfr_msun_yr_kpc2: f64,
    pub t_dep_gyr: f64,
    pub t_ff_myr: f64,
    pub eps_ff: f64,
    pub f_h2: f64,
    pub feedback_regime: String,
}

/// Complete output payload returned by `POST /api/toolkits/gizmo-fire/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GizmoFireResult {
    pub toolkit_id: String,
    pub engine_mode: String,
    pub engine_used: String,
    pub upstream_executed: bool,
    pub upstream_version: Option<String>,
    pub env_group: Option<String>,
    pub warnings: Vec<String>,
    pub config: GizmoFireResolvedConfig,
    pub summary: GizmoFireSummary,
    pub sfh_timeline: Vec<GizmoSfhPoint>,
    pub radial_profile: Vec<GizmoRadialProfilePoint>,
    pub ks_track: Vec<GizmoKsPoint>,
    pub run_gizmo_analysis_py: String,
    pub run_fire_studio_py: String,
    pub bibtex: String,
}

/// Read-only local bridge status (NO raw host filesystem paths exposed!).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GizmoFireBridgeStatus {
    pub toolkit_id: String,
    pub native_engine: String,
    pub native_available: bool,
    pub python_available: bool,
    pub python_version: Option<String>,
    pub gizmo_analysis_available: bool,
    pub gizmo_analysis_version: Option<String>,
    pub halo_analysis_available: bool,
    pub halo_analysis_version: Option<String>,
    pub fire_studio_available: bool,
    pub fire_studio_version: Option<String>,
    pub h5py_available: bool,
    #[serde(default)]
    pub gizmo_binary_available: bool,
    #[serde(default)]
    pub gizmo_binary_name: Option<String>,
    pub external_bridge_ready: bool,
    pub env_group: Option<String>,
    pub install_command: String,
}

// ============================================================================
// Validation & Sanitization Helpers
// ============================================================================

/// Strictly sanitize any user-supplied identifier for Python script export:
/// keeps only `[A-Za-z0-9_-]`, capped at 64 characters.
pub fn sanitize_identifier(raw: &str, fallback: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .take(64)
        .collect();
    if cleaned.is_empty() {
        fallback.to_string()
    } else {
        cleaned
    }
}

use crate::text_util::sanitize_version_opt as sanitize_version_string;

fn require_finite(opt: Option<f64>, name: &str) -> Result<Option<f64>, String> {
    if let Some(v) = opt {
        if !v.is_finite() {
            return Err(format!("Parameter '{name}' must be finite (got {v})"));
        }
    }
    Ok(opt)
}

/// Deterministic splitmix64 PRNG for reproducible bursty SFH realizations.
#[derive(Debug, Clone)]
struct SplitMix64(u64);

impl SplitMix64 {
    fn new(seed: u64) -> Self {
        Self(seed.wrapping_add(0x9E37_79B9_7F4A_7C15))
    }

    fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    /// Uniform in (0, 1).
    fn next_f64(&mut self) -> f64 {
        let bits = self.next_u64() >> 11;
        ((bits as f64) + 0.5) / ((1u64 << 53) as f64)
    }

    /// Standard normal N(0, 1) via Box-Muller transform.
    fn next_normal(&mut self) -> f64 {
        let u1 = self.next_f64().clamp(1e-12, 1.0 - 1e-12);
        let u2 = self.next_f64();
        (-2.0 * u1.ln()).sqrt() * (2.0 * PI * u2).cos()
    }
}

// ============================================================================
// Core Physics Functions
// ============================================================================

/// Compute Bryan & Norman (1998) virial radius (kpc), virial velocity (km/s),
/// circular velocity (km/s), and virial temperature (K) for a halo of mass M_vir at redshift z.
pub fn compute_virial_properties(log_mvir_msun: f64, redshift: f64) -> (f64, f64, f64, f64) {
    let m_vir = (log_mvir_msun * LN_10).exp();
    let zp1 = 1.0 + redshift.max(0.0);
    let om_zp1_3 = PLANCK18_OMEGA_M * zp1 * zp1 * zp1;
    let e2 = om_zp1_3 + PLANCK18_OMEGA_L;
    let hz_kms_kpc_sq = (PLANCK18_H0 * PLANCK18_H0 * 1.0e-6) * e2;
    let omega_m_z = om_zp1_3 / e2;
    let x = omega_m_z - 1.0;
    let delta_vir = (18.0 * PI * PI + 82.0 * x - 39.0 * x * x).max(100.0);

    // rho_crit in M_sun / kpc^3: 3 H^2 / (8 pi G)
    let rho_crit = 3.0 * hz_kms_kpc_sq / (8.0 * PI * G_KPC_KMS2_MSUN);
    let r_vir_kpc = ((3.0 * m_vir) / (4.0 * PI * delta_vir * rho_crit))
        .cbrt()
        .max(1.0);
    let v_vir_kms = (G_KPC_KMS2_MSUN * m_vir / r_vir_kpc).sqrt().max(5.0);
    let v_circ_kms = 1.15 * v_vir_kms;
    // T_vir = mu m_p v_vir^2 / (2 k_B), mu = 0.59 for fully ionized primordial+metal gas
    let t_vir_k = crate::cosmology::virial_temperature_from_v_kms(v_vir_kms);
    (r_vir_kpc, v_vir_kms, v_circ_kms, t_vir_k)
}

/// Precomputed halo-level NFW escape velocity constants hoisted outside radial profile loops.
#[derive(Debug, Clone, Copy)]
struct NfwEscapeCache {
    c: f64,
    c_over_gc: f64,
    v_vir_kms: f64,
}

impl NfwEscapeCache {
    #[inline]
    fn new(v_vir_kms: f64, log_mvir_msun: f64, redshift: f64) -> Self {
        let c = crate::dm_halos::dutton_maccio14_c200c((log_mvir_msun * LN_10).exp(), redshift);
        let g_c = (1.0 + c).ln() - c / (1.0 + c);
        Self {
            c,
            c_over_gc: c / g_c.max(1e-6),
            v_vir_kms,
        }
    }

    #[inline]
    fn eval(&self, r_over_rvir: f64) -> f64 {
        let x = r_over_rvir.clamp(0.02, 2.0) * self.c;
        let phi_ratio = self.c_over_gc * (1.0 + x).ln() / x.max(1e-6);
        self.v_vir_kms * (2.0 * phi_ratio.max(0.1)).sqrt()
    }
}

/// NFW escape velocity at radius r / R_vir (km/s) using canonical Dutton & Maccio (2014) concentration.
pub fn nfw_escape_velocity_kms(
    r_over_rvir: f64,
    v_vir_kms: f64,
    log_mvir_msun: f64,
    redshift: f64,
) -> f64 {
    NfwEscapeCache::new(v_vir_kms, log_mvir_msun, redshift).eval(r_over_rvir)
}

/// FIRE-2 feedback loading factors (eta_M, eta_E, eta_Z) at 0.25 R_vir
/// (Muratov et al. 2015, 2017; Pandya et al. 2021).
///
/// Enforces physical conservation invariants:
/// - `eta_M >= 0`
/// - `0 < eta_E <= min(0.98, 0.98 * feedback_boost)` (cannot exceed injected SN energy)
/// - `0 < eta_Z <= 1.0` (metal conservation)
pub fn compute_fire2_loading_factors(
    v_circ_kms: f64,
    redshift: f64,
    metallicity_zsun: f64,
    feedback_boost: f64,
    cr_feedback: bool,
) -> (f64, f64, f64) {
    let vc = v_circ_kms.max(15.0);
    let zp1 = 1.0 + redshift.max(0.0);
    let fb = feedback_boost.clamp(0.2, 4.0);

    // Muratov+15 broken power-law mass loading at 0.25 R_vir:
    // alpha = 3.2 for vc < 60 km/s, alpha = 1.0 for vc >= 60 km/s
    let vc_scale = if vc < 60.0 {
        (vc * (1.0 / 60.0)).powf(-3.2)
    } else {
        60.0 / vc
    };
    let cr_mod = if cr_feedback { 1.18 } else { 1.0 };
    let ln_zp1 = zp1.ln();
    let eta_m = (3.6 * vc_scale * (1.3 * ln_zp1).exp() * fb * cr_mod).clamp(0.05, 120.0);

    // Pandya+21 energy loading eta_E = Edot_out / Edot_SN, strictly bounded by energy conservation
    let eta_e_raw = 0.14 * (vc * 0.01).powf(-0.55) * (0.35 * ln_zp1).exp() * fb;
    let eta_e_cap = (0.98 * fb).min(0.98);
    let eta_e = eta_e_raw.clamp(0.005, eta_e_cap);

    // Muratov+17 metal loading eta_Z = Mdot_Z,out / (y_Z * SFR), bounded <= 1.0
    let z_ism = (metallicity_zsun * Z_SUN_MASS_FRAC).clamp(1e-4, 0.08);
    let sn_enrichment_factor = 1.0 + 0.65 / (1.0 + 0.4 * eta_m);
    let eta_z_raw = eta_m * sn_enrichment_factor * (z_ism * (1.0 / FIRE2_METAL_YIELD));
    // Smooth saturation toward 1.0 so metal outflow never exceeds available metal budget
    let eta_z = (eta_z_raw / (1.0 + eta_z_raw)).clamp(0.02, 0.995);

    (eta_m, eta_e, eta_z)
}

/// Precomputed Kennicutt-Schmidt / FIRE-2 track constants hoisted outside `ks_track` loops.
#[derive(Debug, Clone, Copy)]
struct KsTrackParams {
    sigma_crit_pow16: f64,
    dyn_pref_over_fg: f64,
}

impl KsTrackParams {
    const G_PC_KMS2_MSUN: f64 = 4.3009172706e-3;
    // sqrt(3 pi / (32 G)) * 0.9778
    const T_FF_PREF_SQ: f64 = 3.0 * PI / (32.0 * Self::G_PC_KMS2_MSUN);

    #[inline]
    fn new(gas_fraction: f64, metallicity_zsun: f64, feedback_boost: f64) -> Self {
        let fg = gas_fraction.clamp(0.01, 0.95);
        let z_rel = metallicity_zsun.clamp(0.01, 3.0);
        let fb = feedback_boost.clamp(0.2, 4.0);
        let sigma_crit = 12.0 / z_rel.powf(0.75);
        let p_over_m = FIDUCIAL_PSTAR_OVER_MSTAR_KMS * fb;
        let dyn_prefactor = (PI * Self::G_PC_KMS2_MSUN / (2.0 * p_over_m)) * 1.0227;
        let fg_eff = fg.clamp(0.08, 0.85);
        Self {
            sigma_crit_pow16: sigma_crit.powf(1.6),
            dyn_pref_over_fg: dyn_prefactor / fg_eff.powf(0.35),
        }
    }

    #[inline]
    fn eval(&self, sigma_gas_msun_pc2: f64) -> GizmoKsPoint {
        let sg = sigma_gas_msun_pc2.clamp(0.5, 5000.0);
        self.eval_clamped_with_ln(sg, sg.ln())
    }

    #[inline]
    fn eval_clamped_with_ln(&self, sg: f64, ln_sg: f64) -> GizmoKsPoint {
        // Classic Kennicutt (1998) reference relation: Sigma_SFR = 2.5e-4 * Sigma_gas^1.4 [M_sun/yr/kpc^2]
        let sigma_sfr_ks98 = 2.5e-4 * (1.4 * ln_sg).exp();

        // Molecular fraction f_H2 via KMT/BR06-like shielding transition
        let f_h2 = (1.0 / (1.0 + self.sigma_crit_pow16 * (-1.6 * ln_sg).exp())).clamp(0.01, 0.995);

        // FIRE-2 feedback-regulated equilibrium (Orr et al. 2018)
        let sigma_sfr_fb_eq = self.dyn_pref_over_fg * (sg * sg);

        // Smooth blend capturing molecular threshold at low Sigma_gas and feedback regulation at high Sigma_gas
        let weight_hi = sg / (sg + 30.0);
        let sigma_sfr_fire = ((1.0 - weight_hi) * sigma_sfr_ks98 * (0.45 + 0.75 * f_h2)
            + weight_hi * sigma_sfr_fb_eq)
            .max(1.0e-7);

        let t_dep_gyr = (1.0e-3 * sg / sigma_sfr_fire).clamp(0.005, 100.0);

        // GMC free-fall time t_ff [Myr] assuming scale height h ~ 120 pc * (Sigma_gas/20)^(-0.2)
        const LN_20: f64 = 2.995_732_273_553_991;
        let h_pc = (120.0 * (-0.2 * (ln_sg - LN_20)).exp()).clamp(25.0, 350.0);
        let rho_msun_pc3 = (sg / (2.0 * h_pc)).max(1.0e-4);
        let t_ff_myr = ((Self::T_FF_PREF_SQ / rho_msun_pc3).sqrt() * 0.9778).clamp(0.5, 120.0);

        let eps_ff = ((t_ff_myr * 1.0e-3) / t_dep_gyr).clamp(1.0e-4, 0.5);

        GizmoKsPoint {
            sigma_gas_msun_pc2: sg,
            sigma_sfr_fire_msun_yr_kpc2: sigma_sfr_fire,
            sigma_sfr_ks98_msun_yr_kpc2: sigma_sfr_ks98,
            t_dep_gyr,
            t_ff_myr,
            eps_ff,
            f_h2,
        }
    }
}

/// Evaluate Kennicutt-Schmidt / FIRE-2 feedback-regulated star-formation surface density
/// and GMC depletion-time diagnostics (Orr et al. 2018; Kennicutt 1998).
pub fn evaluate_ks_point(
    sigma_gas_msun_pc2: f64,
    gas_fraction: f64,
    metallicity_zsun: f64,
    feedback_boost: f64,
) -> GizmoKsPoint {
    KsTrackParams::new(gas_fraction, metallicity_zsun, feedback_boost).eval(sigma_gas_msun_pc2)
}

/// Compute SFR averaged over an exact centered 100 Myr (`0.10 Gyr`) window via
/// time-weighted bin overlap on a uniform SFH grid of spacing `dt_gyr`.
///
/// On coarse grids where `dt_gyr >= 0.10 Gyr`, the 100 Myr window falls wholly
/// within bin `bin_idx`, returning `raw_sfr[bin_idx]` without smearing across
/// neighboring multi-hundred-Myr bins.
#[cfg(test)]
fn compute_sfr_100myr_overlap(
    raw_sfr: &[f64],
    bin_idx: usize,
    dt_gyr: f64,
    sfh_window_gyr: f64,
) -> f64 {
    const HALF_WINDOW_GYR: f64 = 0.05; // 100 Myr full window
    let n = raw_sfr.len();
    if n == 0 || bin_idx >= n || !dt_gyr.is_finite() || dt_gyr <= 0.0 {
        return 0.0;
    }
    let center_gyr = (bin_idx as f64 + 0.5) * dt_gyr;
    let w_lo = (center_gyr - HALF_WINDOW_GYR).max(0.0);
    let w_hi = (center_gyr + HALF_WINDOW_GYR).min(sfh_window_gyr);
    let j_lo = ((w_lo / dt_gyr).floor().max(0.0) as usize).min(n - 1);
    let j_hi = ((w_hi / dt_gyr).ceil().max(0.0) as usize).min(n);

    let mut weighted_sum = 0.0_f64;
    let mut weight_total = 0.0_f64;
    for (j, &sfr_val) in raw_sfr.iter().enumerate().take(j_hi).skip(j_lo) {
        let bin_lo = (j as f64) * dt_gyr;
        let bin_hi = ((j + 1) as f64) * dt_gyr;
        let overlap = (bin_hi.min(w_hi) - bin_lo.max(w_lo)).max(0.0);
        if overlap > 0.0 {
            weighted_sum += sfr_val * overlap;
            weight_total += overlap;
        }
    }

    if weight_total > 0.0 {
        weighted_sum / weight_total
    } else {
        raw_sfr[bin_idx]
    }
}

/// O(1) prefix-sum accelerated exact 100 Myr (`0.10 Gyr`) centered time-weighted overlap average.
#[inline]
fn compute_sfr_100myr_overlap_prefix(
    raw_sfr: &[f64],
    prefix_sfr: &[f64],
    bin_idx: usize,
    dt_gyr: f64,
    inv_dt_gyr: f64,
    sfh_window_gyr: f64,
) -> f64 {
    const HALF_WINDOW_GYR: f64 = 0.05; // 100 Myr full window
    let n = raw_sfr.len();
    if n == 0 || bin_idx >= n || !dt_gyr.is_finite() || dt_gyr <= 0.0 {
        return 0.0;
    }
    let center_gyr = (bin_idx as f64 + 0.5) * dt_gyr;
    let w_lo = (center_gyr - HALF_WINDOW_GYR).max(0.0);
    let w_hi = (center_gyr + HALF_WINDOW_GYR).min(sfh_window_gyr);
    let j_lo = ((w_lo * inv_dt_gyr).floor().max(0.0) as usize).min(n - 1);
    let j_hi = ((w_hi * inv_dt_gyr).ceil().max(0.0) as usize).min(n);

    if j_lo >= j_hi {
        return raw_sfr[bin_idx];
    }
    if j_lo + 1 == j_hi {
        return raw_sfr[j_lo];
    }

    let first_overlap = (((j_lo + 1) as f64) * dt_gyr - w_lo).max(0.0);
    let last_idx = j_hi - 1;
    let last_overlap = (w_hi - (last_idx as f64) * dt_gyr).max(0.0);
    let interior_count = last_idx.saturating_sub(j_lo + 1);
    let interior_sum = if interior_count > 0 {
        prefix_sfr[last_idx] - prefix_sfr[j_lo + 1]
    } else {
        0.0
    };

    let weighted_sum =
        raw_sfr[j_lo] * first_overlap + interior_sum * dt_gyr + raw_sfr[last_idx] * last_overlap;
    let weight_total = first_overlap + (interior_count as f64) * dt_gyr + last_overlap;

    if weight_total > 0.0 {
        weighted_sum / weight_total
    } else {
        raw_sfr[bin_idx]
    }
}

/// Run the full native Rust GIZMO / FIRE-2 Feedback & Outflow Analysis Studio.
pub fn run_gizmo_fire_toolkit(req: &GizmoFireRequest) -> Result<GizmoFireResult, String> {
    let preset_enum = match req.preset.as_deref() {
        Some(raw) if !raw.trim().is_empty() => GizmoFirePreset::from_id(raw)
            .ok_or_else(|| format!("Unknown FIRE-2 preset '{raw}'"))?,
        _ => GizmoFirePreset::M12iLatteMw,
    };
    let ps = preset_enum.spec();

    // Strict NaN/Inf rejection before clamping
    let log_mvir = require_finite(req.log_mvir_msun, "log_mvir_msun")?
        .unwrap_or(ps.log_mvir_msun)
        .clamp(8.5, 13.5);
    let log_mstar = require_finite(req.log_mstar_msun, "log_mstar_msun")?
        .unwrap_or(ps.log_mstar_msun)
        .clamp(5.0, 12.0);
    let redshift = require_finite(req.redshift, "redshift")?
        .unwrap_or(ps.redshift)
        .clamp(0.0, 6.0);
    let gas_fraction = require_finite(req.gas_fraction, "gas_fraction")?
        .unwrap_or(ps.gas_fraction)
        .clamp(0.01, 0.90);
    let metallicity_zsun = require_finite(req.metallicity_zsun, "metallicity_zsun")?
        .unwrap_or(ps.metallicity_zsun)
        .clamp(0.01, 3.0);
    let burstiness_dex = require_finite(req.burstiness_dex, "burstiness_dex")?
        .unwrap_or(ps.burstiness_dex)
        .clamp(0.05, 1.20);
    let sigma_gas = require_finite(req.sigma_gas_msun_pc2, "sigma_gas_msun_pc2")?
        .unwrap_or(ps.sigma_gas_msun_pc2)
        .clamp(1.0, 2000.0);
    let feedback_boost = require_finite(req.feedback_boost, "feedback_boost")?
        .unwrap_or(ps.feedback_boost)
        .clamp(0.2, 4.0);
    let sfh_window_gyr = require_finite(req.sfh_window_gyr, "sfh_window_gyr")?
        .unwrap_or(2.0)
        .clamp(0.2, 6.0);

    let cr_feedback = req.cr_feedback.unwrap_or(ps.cr_feedback);
    let n_sfh_bins = req.n_sfh_bins.unwrap_or(96).clamp(24, 240);
    let n_radial_bins = req.n_radial_bins.unwrap_or(28).clamp(10, 64);
    let seed = req.seed.unwrap_or(42);
    let halo_id = sanitize_identifier(req.halo_id.as_deref().unwrap_or(ps.halo_id), ps.halo_id);

    let config = GizmoFireResolvedConfig {
        preset: ps.id.to_string(),
        halo_id,
        log_mvir_msun: log_mvir,
        log_mstar_msun: log_mstar,
        redshift,
        gas_fraction,
        metallicity_zsun,
        burstiness_dex,
        sigma_gas_msun_pc2: sigma_gas,
        feedback_boost,
        cr_feedback,
        sfh_window_gyr,
        n_sfh_bins,
        n_radial_bins,
        seed,
    };

    // 1. Virial properties & baseline loading factors
    let (r_vir_kpc, v_vir_kms, v_circ_kms, t_vir_k) =
        compute_virial_properties(log_mvir, redshift);
    let (eta_m_025, eta_e_025, eta_z_025) = compute_fire2_loading_factors(
        v_circ_kms,
        redshift,
        metallicity_zsun,
        feedback_boost,
        cr_feedback,
    );

    // 2. Kennicutt-Schmidt / GMC depletion-time diagnostics (hoist gas/Z/feedback constants)
    let ks_params = KsTrackParams::new(gas_fraction, metallicity_zsun, feedback_boost);
    let ks_operating = ks_params.eval(sigma_gas);
    let n_ks_pts = 32usize;
    let mut ks_track = Vec::with_capacity(n_ks_pts);
    let ks_d_ln = (3.30103 * LN_10) / ((n_ks_pts - 1) as f64);
    let ks_step = ks_d_ln.exp();
    let mut sg = 1.0_f64;
    for i in 0..n_ks_pts {
        let ln_sg = (i as f64) * ks_d_ln;
        ks_track.push(ks_params.eval_clamped_with_ln(sg, ln_sg));
        sg *= ks_step;
    }

    // 3. Bursty SFH & instantaneous feedback loading timeline
    // Baseline SFR from stellar mass + gas fraction + redshift main sequence
    let m_star = (log_mstar * LN_10).exp();
    let ssfr_base_yr_inv = (1.0e-10 * (1.0 + redshift).powf(2.1) * (gas_fraction / 0.15).powf(0.7))
        .clamp(1.0e-12, 2.0e-8);
    let sfr_baseline = (m_star * ssfr_base_yr_inv).clamp(1.0e-4, 500.0);

    let mut rng = SplitMix64::new(seed);
    let dt_gyr = sfh_window_gyr / (n_sfh_bins as f64);
    let dt_yr = dt_gyr * 1.0e9;

    // Ornstein-Uhlenbeck + quasi-periodic burst cycle in log10(SFR)
    let tau_burst_gyr = (0.08 + 0.16 * (r_vir_kpc * (1.0 / 250.0))).clamp(0.05, 0.30);
    let phi = (-dt_gyr / tau_burst_gyr).exp();
    let sigma_innov = burstiness_dex * (1.0 - phi * phi).max(1e-6).sqrt();
    let mut ou_state = 0.0_f64;

    let secular_slope = 0.25 * (0.5 + redshift * 0.2) / sfh_window_gyr;
    let cycle_amp = 0.35 * burstiness_dex;
    let cycle_omega = 2.0 * PI / (1.8 * tau_burst_gyr);

    let mut raw_sfr10 = Vec::with_capacity(n_sfh_bins);
    let mut prefix_sfr = Vec::with_capacity(n_sfh_bins + 1);
    prefix_sfr.push(0.0_f64);
    let mut running_sfr = 0.0_f64;
    for i in 0..n_sfh_bins {
        let lookback = (i as f64 + 0.5) * dt_gyr;
        // Mild secular rise toward higher lookback time
        let secular = 1.0 + secular_slope * lookback;
        let cycle = cycle_amp * (cycle_omega * lookback).sin();
        ou_state = phi * ou_state + sigma_innov * rng.next_normal();
        // Keep bursts finite and physically bounded
        let log_offset = (ou_state + cycle).clamp(-2.0, 2.0);
        let sfr_val = (sfr_baseline * secular * (log_offset * LN_10).exp()).clamp(1.0e-5, 2000.0);
        raw_sfr10.push(sfr_val);
        running_sfr += sfr_val;
        prefix_sfr.push(running_sfr);
    }

    // Exact O(1) prefix-sum time-weighted 100 Myr overlap average for SFR_100
    let inv_dt_gyr = 1.0 / dt_gyr;
    let mut sfh_timeline = Vec::with_capacity(n_sfh_bins);
    let mut total_mass_formed = 0.0_f64;
    let mut sum_sfr = 0.0_f64;
    let mut peak_sfr = 0.0_f64;
    let mut burst_count = 0usize;
    let mut welford_mean = 0.0_f64;
    let mut welford_m2 = 0.0_f64;
    let eta_e_cap = (0.98 * feedback_boost).min(0.98);
    const EDOT_SN_PER_SFR: f64 = (1.0 / M_STAR_PER_SN_MSUN) * (E_SN_ERG / SEC_PER_YR);

    for i in 0..n_sfh_bins {
        let lookback_gyr = (i as f64 + 0.5) * dt_gyr;
        let sfr_100 = compute_sfr_100myr_overlap_prefix(
            &raw_sfr10,
            &prefix_sfr,
            i,
            dt_gyr,
            inv_dt_gyr,
            sfh_window_gyr,
        );
        let sfr_10 = raw_sfr10[i];
        let burst_ratio = (sfr_10 / sfr_100.max(1.0e-6)).clamp(0.05, 30.0);

        // Instantaneous loading responds mildly to starburst intensity (bursts drive stronger winds)
        let burst_mod = burst_ratio.sqrt().sqrt().clamp(0.6, 2.2);
        let ln_br = burst_ratio.ln();
        let eta_m = (eta_m_025 * burst_mod).clamp(0.05, 150.0);
        let eta_e = (eta_e_025 * (0.15 * ln_br).exp()).clamp(0.005, eta_e_cap);
        let eta_z = (eta_z_025 * (0.10 * ln_br).exp()).clamp(0.02, 0.995);

        let mdot_out = eta_m * sfr_10;
        let edot_out = eta_e * (sfr_10 * EDOT_SN_PER_SFR);

        total_mass_formed += sfr_10 * dt_yr;
        sum_sfr += sfr_10;
        if sfr_10 > peak_sfr {
            peak_sfr = sfr_10;
        }
        if burst_ratio >= 1.5 {
            burst_count += 1;
        }
        let log_sfr = sfr_10.max(1e-6).log10();
        let delta = log_sfr - welford_mean;
        welford_mean += delta / ((i + 1) as f64);
        welford_m2 += delta * (log_sfr - welford_mean);

        sfh_timeline.push(GizmoSfhPoint {
            lookback_gyr,
            sfr_10myr_msun_yr: sfr_10,
            sfr_100myr_msun_yr: sfr_100,
            burst_ratio,
            eta_m,
            eta_e,
            eta_z,
            mdot_out_msun_yr: mdot_out,
            edot_out_erg_s: edot_out,
        });
    }

    let inv_n_sfh = 1.0 / (n_sfh_bins as f64);
    let mean_sfr = sum_sfr * inv_n_sfh;
    let burst_duty_cycle = (burst_count as f64) * inv_n_sfh;
    let measured_sigma_sfr_dex = (welford_m2 * inv_n_sfh).max(0.0).sqrt();

    // 4. Multiphase CGM radial outflow velocity & covering-fraction profiles (r/R_vir in [0.05, 1.20])
    let mut radial_profile = Vec::with_capacity(n_radial_bins);
    let v_95_anchor = (0.85 * v_circ_kms.powf(1.1) * feedback_boost.powf(0.35)).clamp(35.0, 1800.0);
    let cr_cool_boost = if cr_feedback { 1.30 } else { 1.0 };
    let cr_warm_boost = if cr_feedback { 1.15 } else { 1.0 };
    let virial_shock_suppression = if log_mvir > 12.0 {
        (1.0 / (1.0 + 1.8 * (log_mvir - 12.0))).clamp(0.25, 1.0)
    } else {
        1.0
    };

    // Hoist halo-level NFW escape cache and covering-fraction scales outside radial loop
    let nfw_escape = NfwEscapeCache::new(v_vir_kms, log_mvir, redshift);
    let inv_hi_scale =
        1.0 / (0.42 * (1.0 + 0.35 * gas_fraction) * cr_cool_boost * virial_shock_suppression).max(0.12);
    let inv_mgii_scale =
        1.0 / (0.30 * metallicity_zsun.sqrt().sqrt() * cr_cool_boost * virial_shock_suppression).max(0.10);
    let inv_civ_scale = 1.0 / (0.55 * metallicity_zsun.powf(0.20) * cr_warm_boost).max(0.15);
    let lstar_arg = log_mvir - 11.9;
    let lstar_match = (-(lstar_arg * lstar_arg) * (1.0 / 1.4)).exp();
    let ovi_amp = (0.35 + 0.58 * lstar_match) * cr_warm_boost;
    let v_hot_pref = 1.15 * v_95_anchor;
    let v_warm_pref = 0.68 * v_95_anchor;
    let v_cool_pref = 0.38 * v_95_anchor * virial_shock_suppression;
    let mdot_pref = eta_m_025 * mean_sfr;
    let dr_step = 1.15 / ((n_radial_bins - 1) as f64);
    // Geometric progression recurrences for exponential covering-fraction profiles
    let mut exp_hi = (-0.05 * inv_hi_scale).exp();
    let step_hi = (-dr_step * inv_hi_scale).exp();
    let mut exp_mgii = (-0.05 * inv_mgii_scale).exp();
    let step_mgii = (-dr_step * inv_mgii_scale).exp();
    let mut exp_civ = (-0.05 * inv_civ_scale).exp();
    let step_civ = (-dr_step * inv_civ_scale).exp();
    let mut exp_ovi = (-0.75 * 0.05_f64).exp();
    let step_ovi = (-0.75 * dr_step).exp();
    let mut idx_025 = 0usize;
    let mut best_d025 = f64::INFINITY;
    let mut idx_050 = 0usize;
    let mut best_d050 = f64::INFINITY;

    for i in 0..n_radial_bins {
        let r_over_rvir = 0.05 + (i as f64) * dr_step;
        let r_kpc = r_over_rvir * r_vir_kpc;
        let v_esc = nfw_escape.eval(r_over_rvir);

        // Radial deceleration of multiphase wind shells (shared ln(0.25 / r_clamped))
        let ln_decel_base = (0.25 / r_over_rvir.max(0.12)).ln();
        let decel_hot = (0.22 * ln_decel_base).exp().clamp(0.45, 1.25);
        let decel_warm = (0.38 * ln_decel_base).exp().clamp(0.30, 1.20);
        let decel_cool = (0.55 * ln_decel_base).exp().clamp(0.18, 1.15);

        let v_out_hot = (v_hot_pref * decel_hot).clamp(20.0, 2200.0);
        let v_out_warm = (v_warm_pref * decel_warm).clamp(15.0, v_out_hot * 0.92);
        let v_out_cool = (v_cool_pref * decel_cool).clamp(8.0, v_out_warm * 0.90);
        let v_out_95 = v_out_hot.max(v_95_anchor * decel_hot);

        // Monotonically declining covering fractions with r/R_vir (bounded strictly in [0, 1])
        let f_cov_hi = (0.96 * exp_hi).clamp(0.01, 0.99);
        let f_cov_mgii = (0.88 * exp_mgii).clamp(0.005, f_cov_hi);
        let f_cov_civ = (0.86 * exp_civ).clamp(0.01, 0.98);
        let f_cov_ovi = (ovi_amp * exp_ovi).clamp(0.01, 0.98);
        exp_hi *= step_hi;
        exp_mgii *= step_mgii;
        exp_civ *= step_civ;
        exp_ovi *= step_ovi;

        // Radial mass outflow rate declines outside 0.25 R_vir due to recycling / halo fallback
        let radial_fallback = if r_over_rvir <= 0.25 {
            0.75 + r_over_rvir
        } else {
            (0.65 * ln_decel_base).exp()
        };
        let mdot_shell = (mdot_pref * radial_fallback).max(0.0);

        let d025 = (r_over_rvir - 0.25).abs();
        if d025 < best_d025 {
            best_d025 = d025;
            idx_025 = i;
        }
        let d050 = (r_over_rvir - 0.50).abs();
        if d050 < best_d050 {
            best_d050 = d050;
            idx_050 = i;
        }

        radial_profile.push(GizmoRadialProfilePoint {
            r_over_rvir,
            r_kpc,
            v_esc_kms: v_esc,
            v_out_cool_kms: v_out_cool,
            v_out_warm_kms: v_out_warm,
            v_out_hot_kms: v_out_hot,
            v_out_95_kms: v_out_95,
            f_cov_hi,
            f_cov_mgii,
            f_cov_civ,
            f_cov_ovi,
            mdot_shell_msun_yr: mdot_shell,
        });
    }

    // Anchor values at 0.25 R_vir and 0.50 R_vir (tracked in single pass above)
    let v_esc_025 = nfw_escape.eval(0.25);
    let p_025 = &radial_profile[idx_025];
    let p_050 = &radial_profile[idx_050];

    let feedback_regime = if eta_m_025 >= 10.0 && burstiness_dex >= 0.45 {
        "Bursty Ejective Superwind".to_string()
    } else if cr_feedback && log_mvir >= 11.7 {
        "CR-Supported Multiphase Fountain".to_string()
    } else if log_mvir >= 12.2 && eta_m_025 < 2.0 {
        "Hot-Halo Virial-Shock Suppressed".to_string()
    } else {
        "Settled Disk Fountain".to_string()
    };

    let summary = GizmoFireSummary {
        r_vir_kpc,
        v_vir_kms,
        v_circ_kms,
        t_vir_k,
        mean_sfr_msun_yr: mean_sfr,
        peak_sfr_msun_yr: peak_sfr,
        burst_duty_cycle,
        measured_sigma_sfr_dex,
        stellar_mass_formed_msun: total_mass_formed,
        eta_m_025rvir: eta_m_025,
        eta_e_025rvir: eta_e_025,
        eta_z_025rvir: eta_z_025,
        v_out_95_025rvir_kms: p_025.v_out_95_kms,
        v_esc_025rvir_kms: v_esc_025,
        f_cov_hi_05rvir: p_050.f_cov_hi,
        f_cov_ovi_05rvir: p_050.f_cov_ovi,
        sigma_sfr_msun_yr_kpc2: ks_operating.sigma_sfr_fire_msun_yr_kpc2,
        t_dep_gyr: ks_operating.t_dep_gyr,
        t_ff_myr: ks_operating.t_ff_myr,
        eps_ff: ks_operating.eps_ff,
        f_h2: ks_operating.f_h2,
        feedback_regime,
    };

    let run_gizmo_analysis_py = generate_gizmo_analysis_script(&config, &summary);
    let run_fire_studio_py = generate_fire_studio_script(&config, &summary);
    let bibtex = gizmo_fire_bibtex();

    Ok(GizmoFireResult {
        toolkit_id: "gizmo-fire".to_string(),
        engine_mode: "analytical_preview".to_string(),
        engine_used: "builtin_rust".to_string(),
        upstream_executed: false,
        upstream_version: None,
        env_group: None,
        warnings: Vec::new(),
        config,
        summary,
        sfh_timeline,
        radial_profile,
        ks_track,
        run_gizmo_analysis_py,
        run_fire_studio_py,
        bibtex,
    })
}

/// Return specifications for all 5 calibrated FIRE-2 / GIZMO halo presets.
pub fn gizmo_fire_presets() -> Vec<GizmoFirePresetSpec> {
    GizmoFirePreset::all().into_iter().map(GizmoFirePreset::spec).collect()
}

// ============================================================================
// Reproducible Script & BibTeX Exporters
// ============================================================================

/// Generate a reproducible `gizmo_analysis` Python script (Wetzel et al. 2023)
/// with strictly sanitized identifiers.
pub fn generate_gizmo_analysis_script(
    cfg: &GizmoFireResolvedConfig,
    summary: &GizmoFireSummary,
) -> String {
    let halo = sanitize_identifier(&cfg.halo_id, "m12i_res7100");
    let preset = sanitize_identifier(&cfg.preset, "m12i_latte_mw");
    format!(
        r#"#!/usr/bin/env python3
"""
HaloSight Dual-Engine Export: GIZMO / FIRE-2 Analysis (`gizmo_analysis`)
Preset: {preset} | Halo: {halo} | z = {z:.3}
Native Rust benchmark: R_vir = {rvir:.1} kpc, eta_M(0.25 R_vir) = {etam:.2}, t_dep = {tdep:.2} Gyr
Requires: pip install gizmo_analysis utilities
"""

import numpy as np
import gizmo_analysis as gizmo

SIMULATION_DIR = "./{halo}"
REDSHIFT_TARGET = {z:.4}
SHELL_CENTER_RVIR = 0.25
SHELL_HALF_WIDTH_RVIR = 0.05

# 1. Load FIRE-2 GIZMO snapshot (gas + star particles)
part = gizmo.io.Read.read_snapshots(
    ["gas", "star"],
    "redshift",
    REDSHIFT_TARGET,
    simulation_directory=SIMULATION_DIR,
    assign_hosts=True,
    assign_hosts_rotation=True,
)

# 2. Compute radial outflow loading (eta_M, eta_E, eta_Z) in 0.25 R_vir shell
r_vir = {rvir:.2}  # kpc (replace with halo catalog R_200m if loaded)
gas_r = part["gas"].prop("host.distance.total")
gas_vr = part["gas"].prop("host.velocity.principal.spherical")[:, 0]
gas_mass = part["gas"]["mass"]  # M_sun
gas_z = part["gas"].prop("massfraction.metals")

shell_mask = (
    (gas_r >= (SHELL_CENTER_RVIR - SHELL_HALF_WIDTH_RVIR) * r_vir)
    & (gas_r <= (SHELL_CENTER_RVIR + SHELL_HALF_WIDTH_RVIR) * r_vir)
    & (gas_vr > 0.0)
)
dr_kpc = 2.0 * SHELL_HALF_WIDTH_RVIR * r_vir
# Convert km/s / kpc -> yr^-1 (1.0227e-9 yr^-1)
kms_per_kpc_to_yr_inv = 1.0227e-9
mdot_out = np.sum(gas_mass[shell_mask] * gas_vr[shell_mask] / dr_kpc) * kms_per_kpc_to_yr_inv
mdot_z_out = np.sum(gas_mass[shell_mask] * gas_z[shell_mask] * gas_vr[shell_mask] / dr_kpc) * kms_per_kpc_to_yr_inv

# 3. 10 Myr & 100 Myr star formation rates from young star particles
star_ages_gyr = part["star"].prop("age")
star_mass = part["star"]["mass"]
sfr_10myr = np.sum(star_mass[star_ages_gyr <= 0.01]) / 1.0e7
sfr_100myr = np.sum(star_mass[star_ages_gyr <= 0.10]) / 1.0e8

eta_m = mdot_out / max(sfr_10myr, 1.0e-6)
eta_z = mdot_z_out / max(0.032 * sfr_10myr, 1.0e-6)

print(f"Halo={halo} z={{REDSHIFT_TARGET:.3f}} SFR_10={{sfr_10myr:.3f}} Msun/yr SFR_100={{sfr_100myr:.3f}} Msun/yr")
print(f"Mdot_out={{mdot_out:.3f}} Msun/yr | eta_M={{eta_m:.2f}} | eta_Z={{eta_z:.3f}}")
"#,
        preset = preset,
        halo = halo,
        z = cfg.redshift,
        rvir = summary.r_vir_kpc,
        etam = summary.eta_m_025rvir,
        tdep = summary.t_dep_gyr,
    )
}

/// Generate a reproducible `fire_studio` visualization script (Gurvich 2022)
/// with strictly sanitized identifiers.
pub fn generate_fire_studio_script(
    cfg: &GizmoFireResolvedConfig,
    summary: &GizmoFireSummary,
) -> String {
    let halo = sanitize_identifier(&cfg.halo_id, "m12i_res7100");
    let frame_half_width = (0.35 * summary.r_vir_kpc).clamp(10.0, 150.0);
    format!(
        r#"#!/usr/bin/env python3
"""
HaloSight Dual-Engine Export: FIRE_studio Multiphase Gas & Star Rendering
Halo: {halo} | z = {z:.3} | R_vir = {rvir:.1} kpc | CR Feedback: {cr}
Requires: pip install gizmo-analysis halo-analysis firestudio h5py
"""

import os
try:
    from firestudio.studios.gas_studio import GasStudio
    from firestudio.studios.star_studio import StarStudio
except ImportError:
    from fire_studio.studios.gas_studio import GasStudio
    from fire_studio.studios.star_studio import StarStudio

SIMULATION_DIR = "./{halo}"
OUTPUT_DIR = "./fire_studio_outputs_{halo}"
SNAPNUM = 600 if {z:.3} < 0.05 else 172
FRAME_HALF_WIDTH_KPC = {fhw:.1}

os.makedirs(OUTPUT_DIR, exist_ok=True)

# 1. Multiphase CGM gas temperature + radial outflow velocity projection
gas_studio = GasStudio(
    snapdir=SIMULATION_DIR,
    snapnum=SNAPNUM,
    sim_name="{halo}",
    datadir=OUTPUT_DIR,
    frame_half_width=FRAME_HALF_WIDTH_KPC,
    frame_depth=FRAME_HALF_WIDTH_KPC,
    quantity_name="Temperature",
    weight_name="Masses",
    min_den=-2.0,
    max_den=1.5,
    min_quan=4.0,
    max_quan=6.8,
)
gas_studio.render(None)

# 2. Mock-Hubble attenuated stellar light projection
star_studio = StarStudio(
    snapdir=SIMULATION_DIR,
    snapnum=SNAPNUM,
    sim_name="{halo}",
    datadir=OUTPUT_DIR,
    frame_half_width=FRAME_HALF_WIDTH_KPC * 0.4,
    frame_depth=FRAME_HALF_WIDTH_KPC * 0.4,
)
star_studio.render(None)
print(f"Rendered FIRE_studio frames for {halo} into {{OUTPUT_DIR}}")
"#,
        halo = halo,
        z = cfg.redshift,
        rvir = summary.r_vir_kpc,
        cr = if cfg.cr_feedback { "True" } else { "False" },
        fhw = frame_half_width,
    )
}

/// Canonical BibTeX citations for GIZMO, FIRE-2, `gizmo_analysis`, and `fire_studio`.
pub fn gizmo_fire_bibtex() -> String {
    r#"@article{Hopkins2015GIZMO,
  author  = {Hopkins, Philip F.},
  title   = {A new class of accurate, mesh-free hydrodynamic simulation methods},
  journal = {MNRAS},
  year    = {2015},
  volume  = {450},
  number  = {1},
  pages   = {53--110},
  doi     = {10.1093/mnras/stv195}
}

@article{Hopkins2018FIRE2,
  author  = {Hopkins, Philip F. and Wetzel, Andrew and Kere{\v{s}}, Du{\v{s}}an and Faucher-Gigu{\`e}re, Claude-Andr{\'e} and Quataert, Eliot and Boylan-Kolchin, Michael and Murray, Norman and Hayward, Christopher C. and Garrison-Kimmel, Shea and Hummels, Cameron and Feldmann, Robert and Torrey, Paul and Ma, Xiangcheng and Angl{\'e}s-Alc{\'a}zar, Daniel and Su, Kung-Yi and Orr, Matthew and Schmitz, Denise and Escala, Ivanna and Sanderson, Robyn and Grudi{\'c}, Michael Y. and Hafen, Zachary and Kim, Ji-Hoon and Fitts, Alex and Bullock, James S. and Wheeler, Coral and Chan, T. K. and Elbert, Oliver D. and Narayanan, Desika},
  title   = {FIRE-2 simulations: physics versus numerics in galaxy formation},
  journal = {MNRAS},
  year    = {2018},
  volume  = {480},
  number  = {1},
  pages   = {800--863},
  doi     = {10.1093/mnras/sty1690}
}

@article{Wetzel2023FIRE2DR1,
  author  = {Wetzel, Andrew and Hayward, Christopher C. and Sanderson, Robyn E. and Ma, Xiangcheng and Angl{\'e}s-Alc{\'a}zar, Daniel and Feldmann, Robert and Chan, T. K. and El-Badry, Kareem and Wheeler, Coral and Garrison-Kimmel, Shea and Nikakhtar, Farnik and Panithanpaisal, Nondh and Arora, Arpit and Gurvich, Alexander B. and Samuel, Jenna and Sameie, Omid and Pandya, Viraj and Hafen, Zachary and Hummels, Cameron and Loebman, Sarah and Boylan-Kolchin, Michael and Bullock, James S. and Faucher-Gigu{\`e}re, Claude-Andr{\'e} and Kere{\v{s}}, Du{\v{s}}an and Quataert, Eliot and Hopkins, Philip F.},
  title   = {Public Data Release of the FIRE-2 Cosmological Zoom-in Simulations of Galaxy Formation},
  journal = {ApJS},
  year    = {2023},
  volume  = {265},
  number  = {2},
  pages   = {44},
  doi     = {10.3847/1538-4365/acb99a}
}

@article{Muratov2015FIREOutflows,
  author  = {Muratov, Alexander L. and Kere{\v{s}}, Du{\v{s}}an and Faucher-Gigu{\`e}re, Claude-Andr{\'e} and Hopkins, Philip F. and Quataert, Eliot and Murray, Norman},
  title   = {Gusty, gaseous flows of FIRE: galactic winds in cosmological simulations with explicit stellar feedback},
  journal = {MNRAS},
  year    = {2015},
  volume  = {454},
  number  = {3},
  pages   = {2691--2713},
  doi     = {10.1093/mnras/stv2126}
}"#
    .to_string()
}

// ============================================================================
// Safe, Cached, Bounded-Timeout Local Bridge Probe (No Host Paths Exposed)
// ============================================================================

#[derive(Debug, Deserialize)]
struct PyBridgeProbeJson {
    python_version: Option<String>,
    gizmo_analysis: Option<String>,
    halo_analysis: Option<String>,
    fire_studio: Option<String>,
    h5py: Option<String>,
}

const GIZMO_INSTALL_CMD: &str = "pip install gizmo-analysis halo-analysis firestudio h5py";

/// Resolve Python executable from environment variables using HaloSight precedence:
/// `CGS_PYTHON` -> `CGS_PYTHON_ENV` -> `VIRTUAL_ENV` -> `CONDA_PREFIX` -> `"python3"`.
pub fn resolve_python_executable_from_env_vars(
    cgs_python: Option<&str>,
    cgs_python_env: Option<&str>,
    virtual_env: Option<&str>,
    conda_prefix: Option<&str>,
) -> String {
    if let Some(py) = cgs_python.map(str::trim).filter(|s| !s.is_empty()) {
        return py.to_string();
    }
    for env_root in [cgs_python_env, virtual_env, conda_prefix]
        .into_iter()
        .flatten()
    {
        let trimmed = env_root.trim();
        if trimmed.is_empty() {
            continue;
        }
        let base = std::path::Path::new(trimmed);
        if base.is_file() {
            return base.to_string_lossy().into_owned();
        }
        for rel in ["bin/python3", "bin/python", "Scripts/python.exe"] {
            let candidate = base.join(rel);
            if candidate.is_file() {
                return candidate.to_string_lossy().into_owned();
            }
        }
    }
    "python3".to_string()
}

fn resolve_python_from_process_env() -> String {
    let cgs_py = std::env::var("CGS_PYTHON").ok();
    let cgs_py_env = std::env::var("CGS_PYTHON_ENV").ok();
    let venv = std::env::var("VIRTUAL_ENV").ok();
    let conda = std::env::var("CONDA_PREFIX").ok();
    resolve_python_executable_from_env_vars(
        cgs_py.as_deref(),
        cgs_py_env.as_deref(),
        venv.as_deref(),
        conda.as_deref(),
    )
}

fn native_only_bridge_status(
    env_group: Option<&str>,
    gizmo_binary_available: bool,
    gizmo_binary_name: Option<String>,
) -> GizmoFireBridgeStatus {
    GizmoFireBridgeStatus {
        toolkit_id: "gizmo-fire".to_string(),
        native_engine: "cgs-core::gizmo_fire_toolkit (Rust)".to_string(),
        native_available: true,
        python_available: false,
        python_version: None,
        gizmo_analysis_available: false,
        gizmo_analysis_version: None,
        halo_analysis_available: false,
        halo_analysis_version: None,
        fire_studio_available: false,
        fire_studio_version: None,
        h5py_available: false,
        gizmo_binary_available,
        gizmo_binary_name,
        external_bridge_ready: gizmo_binary_available,
        env_group: env_group.map(str::to_string),
        install_command: GIZMO_INSTALL_CMD.to_string(),
    }
}

fn run_bounded_python_probe_with_exe(
    python_exe: &str,
    isolate_managed: bool,
    timeout: Duration,
) -> Option<PyBridgeProbeJson> {
    const PROBE_SCRIPT: &str = r#"import importlib.metadata as md, importlib.util as iu, json, platform
def pkg_ver(import_names, dist_names):
    found = False
    for name in import_names:
        try:
            if iu.find_spec(name) is not None:
                found = True
                break
        except Exception:
            continue
    if not found:
        return None
    for dist in dist_names:
        try:
            return md.version(dist)
        except Exception:
            continue
    return "installed"
print(json.dumps({
    "python_version": platform.python_version(),
    "gizmo_analysis": pkg_ver(("gizmo_analysis",), ("gizmo-analysis", "gizmo_analysis")),
    "halo_analysis": pkg_ver(("halo_analysis",), ("halo-analysis", "halo_analysis")),
    "fire_studio": pkg_ver(("firestudio", "fire_studio"), ("firestudio", "fire-studio", "fire_studio")),
    "h5py": pkg_ver(("h5py",), ("h5py",)),
}))"#;

    let mut cmd = Command::new(python_exe);
    cmd.args(["-I", "-c", PROBE_SCRIPT]);
    if isolate_managed {
        for var in [
            "PYTHONPATH",
            "PYTHONHOME",
            "PYTHONSTARTUP",
            "PYTHONUSERBASE",
        ] {
            cmd.env_remove(var);
        }
        cmd.env("PYTHONNOUSERSITE", "1");
    }
    let output = crate::subprocess_probe::run_bounded_command_timeout(
        &mut cmd,
        timeout,
        crate::subprocess_probe::DEFAULT_PROBE_MAX_STDOUT_BYTES,
        0,
    )
    .ok()?;
    if !output.status.success() {
        return None;
    }
    serde_json::from_slice::<PyBridgeProbeJson>(&output.stdout).ok()
}

/// Detect local `gizmo_analysis` / `halo_analysis` / `firestudio` (`fire_studio`) Python
/// availability using an explicit Python executable (or `CGS_PYTHON` / `CGS_PYTHON_ENV` /
/// `VIRTUAL_ENV` / `CONDA_PREFIX` / `python3`), with optional isolation, 60 s TTL cache keyed by
/// `(python_exe, isolate_managed)`, and `?refresh=1` cache bypass. Never exposes `sys.executable`
/// or host paths.
pub fn detect_gizmo_fire_bridge_with_python(
    python_exe: Option<&str>,
    isolate_managed: bool,
    env_group: Option<&str>,
    refresh: bool,
) -> GizmoFireBridgeStatus {
    let resolved_py = python_exe
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(resolve_python_from_process_env);
    let gizmo_exe_env = std::env::var("GIZMO_EXE").ok();
    let path_env = std::env::var("PATH").ok();

    let cache = BRIDGE_STATUS_CACHE.get_or_init(|| Mutex::new(None));
    if !refresh {
        if let Ok(guard) = cache.lock() {
            if let Some(ref entry) = *guard {
                if entry.cached_at.elapsed() < STATUS_CACHE_TTL
                    && entry.python_exe == resolved_py
                    && entry.isolate_managed == isolate_managed
                    && entry.gizmo_exe == gizmo_exe_env
                    && entry.path_env == path_env
                {
                    let mut out = entry.status.clone();
                    if env_group.is_some() {
                        out.env_group = env_group.map(str::to_string);
                    }
                    return out;
                }
            }
        }
    }

    let resolved_gizmo = crate::subprocess_probe::probe_external_binary(
        Some("GIZMO_EXE"),
        &["GIZMO", "gizmo"],
    );
    let gizmo_binary_available = resolved_gizmo.is_some();
    let gizmo_binary_name = resolved_gizmo
        .as_deref()
        .map(|p| crate::subprocess_probe::path_free_binary_label(p, "GIZMO"));

    let status = match run_bounded_python_probe_with_exe(&resolved_py, isolate_managed, PROBE_TIMEOUT)
    {
        Some(p) => {
            let py_ver = sanitize_version_string(p.python_version);
            let gizmo_ver = sanitize_version_string(p.gizmo_analysis);
            let halo_ver = sanitize_version_string(p.halo_analysis);
            let studio_ver = sanitize_version_string(p.fire_studio);
            let h5py_avail = p.h5py.is_some();
            let gizmo_avail = gizmo_ver.is_some();
            let halo_avail = halo_ver.is_some();
            let studio_avail = studio_ver.is_some();
            GizmoFireBridgeStatus {
                toolkit_id: "gizmo-fire".to_string(),
                native_engine: "cgs-core::gizmo_fire_toolkit (Rust)".to_string(),
                native_available: true,
                python_available: py_ver.is_some(),
                python_version: py_ver,
                gizmo_analysis_available: gizmo_avail,
                gizmo_analysis_version: gizmo_ver,
                halo_analysis_available: halo_avail,
                halo_analysis_version: halo_ver,
                fire_studio_available: studio_avail,
                fire_studio_version: studio_ver,
                h5py_available: h5py_avail,
                gizmo_binary_available,
                gizmo_binary_name,
                external_bridge_ready: gizmo_binary_available || (gizmo_avail && studio_avail),
                env_group: env_group.map(str::to_string),
                install_command: GIZMO_INSTALL_CMD.to_string(),
            }
        }
        None => native_only_bridge_status(env_group, gizmo_binary_available, gizmo_binary_name),
    };

    if let Ok(mut guard) = cache.lock() {
        *guard = Some(CachedBridgeEntry {
            cached_at: Instant::now(),
            python_exe: resolved_py,
            isolate_managed,
            gizmo_exe: gizmo_exe_env,
            path_env,
            status: status.clone(),
        });
    }
    status
}

/// Detect local `gizmo_analysis` / `firestudio` Python availability with a 60 s TTL cache
/// and strict <= 3 s bounded subprocess timeout. Respects `CGS_PYTHON`, `CGS_PYTHON_ENV`,
/// `VIRTUAL_ENV`, and `CONDA_PREFIX`, and never exposes `sys.executable` or host paths.
pub fn detect_gizmo_fire_bridge() -> GizmoFireBridgeStatus {
    detect_gizmo_fire_bridge_with_python(None, false, None, false)
}

// ============================================================================
// Unit Tests (Physical Invariants, Conservation Laws, Limits, Sanitization)
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loading_factors_obey_energy_and_metal_conservation_and_mass_scaling() {
        let (eta_m_dwarf, eta_e_dwarf, eta_z_dwarf) =
            compute_fire2_loading_factors(40.0, 0.0, 0.1, 1.0, false);
        let (eta_m_mw, eta_e_mw, eta_z_mw) =
            compute_fire2_loading_factors(220.0, 0.0, 1.0, 1.0, false);

        // Muratov+15 scaling: low-mass dwarfs have much larger mass loading than MW halos
        assert!(
            eta_m_dwarf > 5.0 * eta_m_mw,
            "dwarf eta_M ({eta_m_dwarf}) must greatly exceed MW eta_M ({eta_m_mw})"
        );
        // Energy conservation: eta_E strictly bounded in (0, 1]
        assert!(eta_e_dwarf > 0.0 && eta_e_dwarf <= 1.0);
        assert!(eta_e_mw > 0.0 && eta_e_mw <= 1.0);
        // Metal conservation: eta_Z strictly bounded in (0, 1]
        assert!(eta_z_dwarf > 0.0 && eta_z_dwarf <= 1.0);
        assert!(eta_z_mw > 0.0 && eta_z_mw <= 1.0);
    }

    #[test]
    fn sfh_timeline_conserves_stellar_mass_and_tracks_burstiness() {
        let req_calm = GizmoFireRequest {
            preset: Some("m12i_latte_mw".to_string()),
            burstiness_dex: Some(0.15),
            sfh_window_gyr: Some(2.0),
            n_sfh_bins: Some(100),
            seed: Some(7),
            ..Default::default()
        };
        let req_bursty = GizmoFireRequest {
            preset: Some("m12f_bursty_z2".to_string()),
            burstiness_dex: Some(0.75),
            sfh_window_gyr: Some(2.0),
            n_sfh_bins: Some(100),
            seed: Some(7),
            ..Default::default()
        };
        let res_calm = run_gizmo_fire_toolkit(&req_calm).unwrap();
        let res_bursty = run_gizmo_fire_toolkit(&req_bursty).unwrap();

        // Exact discrete mass conservation: sum(SFR_10 * dt) == stellar_mass_formed_msun
        let dt_yr = (res_calm.config.sfh_window_gyr / (res_calm.sfh_timeline.len() as f64)) * 1.0e9;
        let integrated: f64 = res_calm
            .sfh_timeline
            .iter()
            .map(|p| p.sfr_10myr_msun_yr * dt_yr)
            .sum();
        let rel_err = (integrated - res_calm.summary.stellar_mass_formed_msun).abs()
            / res_calm.summary.stellar_mass_formed_msun.max(1.0);
        assert!(rel_err < 1e-12, "stellar mass conservation failed: rel_err={rel_err}");

        // Bursty preset has strictly higher measured scatter in log10(SFR)
        assert!(
            res_bursty.summary.measured_sigma_sfr_dex > res_calm.summary.measured_sigma_sfr_dex
        );
    }

    #[test]
    fn sfr_100myr_exact_time_weighted_overlap_across_fine_and_coarse_grids() {
        // 1. Coarse grid: sfh_window_gyr = 6.0, n_sfh_bins = 24 => dt_gyr = 250 Myr (> 100 Myr).
        // The centered 100 Myr window lies strictly inside each 250 Myr bin, so SFR_100 must
        // equal SFR_10 with zero smearing across neighboring 250 Myr bins.
        let coarse_req = GizmoFireRequest {
            preset: Some("m12f_bursty_z2".to_string()),
            sfh_window_gyr: Some(6.0),
            n_sfh_bins: Some(24),
            seed: Some(11),
            ..Default::default()
        };
        let coarse_res = run_gizmo_fire_toolkit(&coarse_req).unwrap();
        assert_eq!(coarse_res.sfh_timeline.len(), 24);
        for pt in &coarse_res.sfh_timeline {
            let rel = (pt.sfr_100myr_msun_yr - pt.sfr_10myr_msun_yr).abs()
                / pt.sfr_10myr_msun_yr.max(1.0e-12);
            assert!(
                rel < 1e-12,
                "coarse 250 Myr bin must not smear across neighbors: sfr10={} sfr100={}",
                pt.sfr_10myr_msun_yr,
                pt.sfr_100myr_msun_yr
            );
            assert!((pt.burst_ratio - 1.0).abs() < 1e-12);
        }

        // 2. Intermediate grid: dt = 80 Myr => 100 Myr centered window overlaps
        //    10 Myr of bin (i-1), 80 Myr of bin i, and 10 Myr of bin (i+1).
        let synthetic_mid = [10.0, 50.0, 20.0, 5.0];
        let sfr_mid = compute_sfr_100myr_overlap(&synthetic_mid, 1, 0.08, 0.32);
        let expected_mid = (10.0 * 0.01 + 50.0 * 0.08 + 20.0 * 0.01) / 0.10;
        assert!(
            (sfr_mid - expected_mid).abs() < 1e-12,
            "expected {expected_mid}, got {sfr_mid}"
        );

        // 3. Fine grid: dt = 25 Myr => centered 100 Myr window around bin 2 (center 62.5 Myr)
        //    spans [12.5, 112.5] Myr: 12.5 Myr of bin 0, 25 Myr each of bins 1..=3, 12.5 Myr of bin 4.
        let synthetic_fine = [2.0, 4.0, 10.0, 6.0, 8.0, 100.0];
        let sfr_fine = compute_sfr_100myr_overlap(&synthetic_fine, 2, 0.025, 0.15);
        let expected_fine =
            (2.0 * 0.0125 + 4.0 * 0.025 + 10.0 * 0.025 + 6.0 * 0.025 + 8.0 * 0.0125) / 0.10;
        assert!(
            (sfr_fine - expected_fine).abs() < 1e-12,
            "expected {expected_fine}, got {sfr_fine}"
        );

        // 4. Boundary bin 0 (center 12.5 Myr): window clamped to [0, 62.5] Myr
        //    => 25 Myr of bin 0, 25 Myr of bin 1, 12.5 Myr of bin 2.
        let sfr_edge = compute_sfr_100myr_overlap(&synthetic_fine, 0, 0.025, 0.15);
        let expected_edge = (2.0 * 0.025 + 4.0 * 0.025 + 10.0 * 0.0125) / 0.0625;
        assert!(
            (sfr_edge - expected_edge).abs() < 1e-12,
            "expected {expected_edge}, got {sfr_edge}"
        );
    }

    #[test]
    fn multiphase_radial_profiles_have_ordered_velocities_and_monotonic_covering_fractions() {
        let res = run_gizmo_fire_toolkit(&GizmoFireRequest {
            preset: Some("m11q_dwarf_starburst".to_string()),
            n_radial_bins: Some(32),
            ..Default::default()
        })
        .unwrap();

        assert_eq!(res.radial_profile.len(), 32);
        for p in &res.radial_profile {
            assert!(p.v_out_hot_kms >= p.v_out_warm_kms);
            assert!(p.v_out_warm_kms >= p.v_out_cool_kms);
            assert!(p.f_cov_hi >= 0.0 && p.f_cov_hi <= 1.0);
            assert!(p.f_cov_mgii >= 0.0 && p.f_cov_mgii <= p.f_cov_hi + 1e-12);
            assert!(p.f_cov_civ >= 0.0 && p.f_cov_civ <= 1.0);
            assert!(p.f_cov_ovi >= 0.0 && p.f_cov_ovi <= 1.0);
        }
        // Covering fractions decrease monotonically from inner CGM to outer CGM
        for w in res.radial_profile.windows(2) {
            assert!(w[0].f_cov_hi >= w[1].f_cov_hi);
            assert!(w[0].f_cov_ovi >= w[1].f_cov_ovi);
        }
    }

    #[test]
    fn ks_depletion_time_exact_unit_conversion_and_high_density_limit() {
        let low = evaluate_ks_point(5.0, 0.25, 0.5, 1.0);
        let high = evaluate_ks_point(500.0, 0.25, 0.5, 1.0);

        // Exact unit identity: t_dep [Gyr] == 1e-3 * Sigma_gas / Sigma_SFR
        let expected_low = 1.0e-3 * low.sigma_gas_msun_pc2 / low.sigma_sfr_fire_msun_yr_kpc2;
        assert!((low.t_dep_gyr - expected_low).abs() / expected_low < 1e-10);
        // Starbursts at high Sigma_gas have shorter depletion times and higher molecular fractions
        assert!(high.t_dep_gyr < low.t_dep_gyr);
        assert!(high.f_h2 > low.f_h2);
        assert!(high.eps_ff > 0.0 && high.eps_ff <= 0.5);
    }

    #[test]
    fn rejects_nan_and_infinity_inputs_and_unknown_presets() {
        let nan_req = GizmoFireRequest {
            log_mvir_msun: Some(f64::NAN),
            ..Default::default()
        };
        assert!(run_gizmo_fire_toolkit(&nan_req).is_err());

        let inf_req = GizmoFireRequest {
            sigma_gas_msun_pc2: Some(f64::INFINITY),
            ..Default::default()
        };
        assert!(run_gizmo_fire_toolkit(&inf_req).is_err());

        let bad_preset = GizmoFireRequest {
            preset: Some("nonexistent_halo".to_string()),
            ..Default::default()
        };
        assert!(run_gizmo_fire_toolkit(&bad_preset).is_err());
    }

    #[test]
    fn script_exporters_sanitize_identifiers_against_injection() {
        let res = run_gizmo_fire_toolkit(&GizmoFireRequest {
            halo_id: Some("m12i\"; import os; os.system('id') #".to_string()),
            ..Default::default()
        })
        .unwrap();

        assert!(res
            .config
            .halo_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'));
        assert!(!res.run_gizmo_analysis_py.contains("os.system"));
        assert!(!res.run_fire_studio_py.contains("os.system"));
        assert!(res.run_gizmo_analysis_py.contains("gizmo.io.Read.read_snapshots"));
        assert!(res.run_fire_studio_py.contains("GasStudio("));
        assert!(res.bibtex.contains("Hopkins2015GIZMO"));
        assert!(res.bibtex.contains("Wetzel2023FIRE2DR1"));
    }

    #[test]
    fn bridge_status_never_exposes_filesystem_paths() {
        let status = detect_gizmo_fire_bridge();
        let json = serde_json::to_string(&status).unwrap();
        assert!(status.native_available);
        assert!(!json.contains("python_executable"));
        assert!(!json.contains("/usr/"));
        assert!(!json.contains("/bin/"));
        assert!(!json.contains("/home/"));
    }

    #[test]
    fn wave95a_gizmo_fire_toolkit_golden_parity() {
        let rel = |a: f64, b: f64| (a - b).abs() / b.abs().max(1.0e-30);

        // 1. Virial properties & NfwEscapeCache parity vs explicit formulas
        for &(log_mvir, z) in &[(10.0, 0.0), (12.06, 0.0), (11.4, 2.0), (12.6, 0.5)] {
            let (rvir, vvir, vcirc, _tvir) = compute_virial_properties(log_mvir, z);
            let m_vir = 10.0_f64.powf(log_mvir);
            let zp1 = 1.0 + z;
            let e2 = PLANCK18_OMEGA_M * zp1.powi(3) + PLANCK18_OMEGA_L;
            let hz = (PLANCK18_H0 * e2.sqrt()) / 1000.0;
            let om_z = (PLANCK18_OMEGA_M * zp1.powi(3)) / e2;
            let x = om_z - 1.0;
            let delta = (18.0 * PI * PI + 82.0 * x - 39.0 * x * x).max(100.0);
            let rho_c = 3.0 * hz * hz / (8.0 * PI * G_KPC_KMS2_MSUN);
            let r_ref = ((3.0 * m_vir) / (4.0 * PI * delta * rho_c)).cbrt().max(1.0);
            let v_ref = (G_KPC_KMS2_MSUN * m_vir / r_ref).sqrt().max(5.0);
            assert!(rel(rvir, r_ref) <= 1.0e-12);
            assert!(rel(vvir, v_ref) <= 1.0e-12);
            assert!(rel(vcirc, 1.15 * v_ref) <= 1.0e-12);

            let cache = NfwEscapeCache::new(vvir, log_mvir, z);
            for &r in &[0.05, 0.25, 0.5, 1.0] {
                assert!(rel(cache.eval(r), nfw_escape_velocity_kms(r, vvir, log_mvir, z)) <= 1.0e-12);
            }
        }

        // 2. KsTrackParams parity vs explicit unoptimized KS formula
        let params = KsTrackParams::new(0.25, 0.5, 1.2);
        for &sg in &[1.0_f64, 10.0, 50.0, 500.0] {
            let got = params.eval(sg);
            let ks98_ref = 2.5e-4 * sg.powf(1.4);
            let sc_ref = 12.0 / 0.5_f64.powf(0.75);
            let fh2_ref = (1.0 / (1.0 + (sc_ref / sg).powf(1.6))).clamp(0.01, 0.995);
            assert!(rel(got.sigma_sfr_ks98_msun_yr_kpc2, ks98_ref) <= 1.0e-12);
            assert!(rel(got.f_h2, fh2_ref) <= 1.0e-12);
        }

        // 3. Full pipeline + Welford variance parity
        let res = run_gizmo_fire_toolkit(&GizmoFireRequest {
            preset: Some("m12f_bursty_z2".to_string()),
            seed: Some(42),
            ..Default::default()
        })
        .unwrap();
        let logs: Vec<f64> = res
            .sfh_timeline
            .iter()
            .map(|p| p.sfr_10myr_msun_yr.max(1e-6).log10())
            .collect();
        let mean = logs.iter().sum::<f64>() / logs.len() as f64;
        let std_ref = (logs.iter().map(|v| (v - mean).powi(2)).sum::<f64>() / logs.len() as f64).sqrt();
        assert!(rel(res.summary.measured_sigma_sfr_dex, std_ref) <= 1.0e-12);
    }

    #[test]
    fn wave110b_gizmo_fire_golden_parity() {
        let rel = |a: f64, b: f64| (a - b).abs() / b.abs().max(1.0e-30);

        // 1. O(1) prefix-sum 100 Myr overlap parity vs direct O(W) overlap across fine & coarse grids
        for &(n_bins, window) in &[(24usize, 4.0_f64), (96, 2.0), (200, 1.5)] {
            let dt = window / (n_bins as f64);
            let inv_dt = 1.0 / dt;
            let raw: Vec<f64> = (0..n_bins)
                .map(|i| 0.5 + 3.0 * ((i as f64) * 0.37).sin().abs())
                .collect();
            let mut prefix = Vec::with_capacity(n_bins + 1);
            prefix.push(0.0);
            let mut acc = 0.0;
            for &v in &raw {
                acc += v;
                prefix.push(acc);
            }
            for i in 0..n_bins {
                let fast = compute_sfr_100myr_overlap_prefix(&raw, &prefix, i, dt, inv_dt, window);
                let direct = compute_sfr_100myr_overlap(&raw, i, dt, window);
                assert!(
                    rel(fast, direct) <= 1.0e-12,
                    "100Myr prefix parity mismatch at n={n_bins}, i={i}: {fast} vs {direct}"
                );
            }
        }

        // 2. Geometric-progression KS track & covering-fraction parity vs direct evaluation
        let res = run_gizmo_fire_toolkit(&GizmoFireRequest {
            preset: Some("m13a1_massive_group".to_string()),
            n_radial_bins: Some(40),
            seed: Some(17),
            ..Default::default()
        })
        .unwrap();
        let ks_ref = KsTrackParams::new(
            res.config.gas_fraction,
            res.config.metallicity_zsun,
            res.config.feedback_boost,
        );
        for pt in &res.ks_track {
            let ref_pt = ks_ref.eval(pt.sigma_gas_msun_pc2);
            assert!(rel(pt.sigma_sfr_fire_msun_yr_kpc2, ref_pt.sigma_sfr_fire_msun_yr_kpc2) <= 1.0e-12);
            assert!(rel(pt.f_h2, ref_pt.f_h2) <= 1.0e-12);
            assert!(rel(pt.t_ff_myr, ref_pt.t_ff_myr) <= 1.0e-12);
        }
        // Verify O VI exponential recurrence against direct (-0.75 * r).exp()
        let lstar_arg = res.config.log_mvir_msun - 11.9;
        let ovi_amp = (0.35 + 0.58 * (-(lstar_arg * lstar_arg) / 1.4).exp()) * 1.15;
        for pt in &res.radial_profile {
            let ref_ovi = (ovi_amp * (-0.75 * pt.r_over_rvir).exp()).clamp(0.01, 0.98);
            assert!(rel(pt.f_cov_ovi, ref_ovi) <= 1.0e-12);
        }
    }

    #[test]
    fn all_five_presets_including_m10q_isolated_dwarf_succeed_and_scale_physically() {
        let presets = gizmo_fire_presets();
        assert_eq!(presets.len(), 5);
        let mut by_id = std::collections::BTreeMap::new();
        for p in &presets {
            let res = run_gizmo_fire_toolkit(&GizmoFireRequest {
                preset: Some(p.id.to_string()),
                ..Default::default()
            })
            .unwrap_or_else(|e| panic!("preset '{}' failed: {e}", p.id));
            assert_eq!(res.engine_mode, "analytical_preview");
            assert_eq!(res.engine_used, "builtin_rust");
            assert!(!res.upstream_executed);
            assert!(res.summary.r_vir_kpc.is_finite() && res.summary.r_vir_kpc > 0.0);
            assert!(res.summary.v_vir_kms.is_finite() && res.summary.v_vir_kms > 0.0);
            assert!(res.summary.eta_m_025rvir.is_finite() && res.summary.eta_m_025rvir > 0.0);
            assert!(res.summary.eta_e_025rvir > 0.0 && res.summary.eta_e_025rvir <= 1.0);
            assert!(res.summary.eta_z_025rvir > 0.0 && res.summary.eta_z_025rvir <= 1.0);
            assert!(res.summary.t_dep_gyr.is_finite() && res.summary.t_dep_gyr > 0.0);
            by_id.insert(p.id, res);
        }

        // Specific m10q_isolated_dwarf checks: ultra-faint/low-mass dwarf has high burstiness & eta_M
        let m10q = &by_id["m10q_isolated_dwarf"];
        let m12i = &by_id["m12i_latte_mw"];
        assert!(
            m10q.summary.eta_m_025rvir > 10.0 * m12i.summary.eta_m_025rvir,
            "m10q eta_M ({}) should vastly exceed m12i eta_M ({})",
            m10q.summary.eta_m_025rvir,
            m12i.summary.eta_m_025rvir
        );
        assert!(
            m10q.summary.measured_sigma_sfr_dex > m12i.summary.measured_sigma_sfr_dex,
            "m10q SFH burstiness ({}) should exceed m12i ({})",
            m10q.summary.measured_sigma_sfr_dex,
            m12i.summary.measured_sigma_sfr_dex
        );
    }

    #[test]
    fn exported_python_scripts_pass_python_ast_parse() {
        use std::io::Write;
        let py = resolve_python_from_process_env();
        let probe_ok = Command::new(&py)
            .args(["-I", "-c", "import ast"])
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if !probe_ok {
            return;
        }

        for preset in gizmo_fire_presets() {
            let res = run_gizmo_fire_toolkit(&GizmoFireRequest {
                preset: Some(preset.id.to_string()),
                halo_id: Some(format!("{}\"; os.system('evil') #", preset.halo_id)),
                ..Default::default()
            })
            .unwrap();

            for (kind, script) in [
                ("run_gizmo_analysis_py", &res.run_gizmo_analysis_py),
                ("run_fire_studio_py", &res.run_fire_studio_py),
            ] {
                let mut child = Command::new(&py)
                    .args(["-I", "-c", "import ast, sys; ast.parse(sys.stdin.read())"])
                    .stdin(std::process::Stdio::piped())
                    .stdout(std::process::Stdio::piped())
                    .stderr(std::process::Stdio::piped())
                    .spawn()
                    .expect("spawn python ast.parse");
                child
                    .stdin
                    .as_mut()
                    .unwrap()
                    .write_all(script.as_bytes())
                    .unwrap();
                let out = child.wait_with_output().unwrap();
                assert!(
                    out.status.success(),
                    "{kind} for preset {} failed ast.parse: {}",
                    preset.id,
                    String::from_utf8_lossy(&out.stderr)
                );
            }
        }
    }

    #[test]
    fn resolve_python_executable_respects_env_precedence() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-gf-py-resolve-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp);
        let venv_dir = tmp.join("venv");
        let conda_dir = tmp.join("conda");
        let cgs_env_dir = tmp.join("cgs_env");
        std::fs::create_dir_all(venv_dir.join("bin")).unwrap();
        std::fs::create_dir_all(conda_dir.join("bin")).unwrap();
        std::fs::create_dir_all(cgs_env_dir.join("bin")).unwrap();
        std::fs::write(venv_dir.join("bin/python3"), "").unwrap();
        std::fs::write(conda_dir.join("bin/python3"), "").unwrap();
        std::fs::write(cgs_env_dir.join("bin/python3"), "").unwrap();

        assert_eq!(
            resolve_python_executable_from_env_vars(
                Some("/custom/cgs_py"),
                Some(cgs_env_dir.to_str().unwrap()),
                Some(venv_dir.to_str().unwrap()),
                Some(conda_dir.to_str().unwrap()),
            ),
            "/custom/cgs_py"
        );
        assert_eq!(
            resolve_python_executable_from_env_vars(
                None,
                Some(cgs_env_dir.to_str().unwrap()),
                Some(venv_dir.to_str().unwrap()),
                Some(conda_dir.to_str().unwrap()),
            ),
            cgs_env_dir.join("bin/python3").to_string_lossy()
        );
        assert_eq!(
            resolve_python_executable_from_env_vars(
                None,
                None,
                Some(venv_dir.to_str().unwrap()),
                Some(conda_dir.to_str().unwrap()),
            ),
            venv_dir.join("bin/python3").to_string_lossy()
        );
        assert_eq!(
            resolve_python_executable_from_env_vars(
                None,
                None,
                None,
                Some(conda_dir.to_str().unwrap()),
            ),
            conda_dir.join("bin/python3").to_string_lossy()
        );
        assert_eq!(
            resolve_python_executable_from_env_vars(None, None, None, None),
            "python3"
        );
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[cfg(unix)]
    static PROBE_TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    #[cfg(unix)]
    #[test]
    fn bridge_probe_respects_python_override_and_refresh_bypass() {
        let _lock = PROBE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        use std::os::unix::fs::PermissionsExt;

        let tmp = std::env::temp_dir().join(format!(
            "cgs-gf-bridge-probe-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp).unwrap();
        let fake_py = tmp.join("fake_python.sh");
        let counter_file = tmp.join("calls.txt");

        let script = format!(
            "#!/usr/bin/env sh\necho 1 >> \"{}\"\ncount=$(wc -l < \"{}\")\necho '{{\"python_version\":\"3.12.9\",\"gizmo_analysis\":\"1.1\",\"halo_analysis\":\"1.1\",\"fire_studio\":\"2.1.'$count'\",\"h5py\":\"3.16.0\"}}'\n",
            counter_file.display(),
            counter_file.display(),
        );
        std::fs::write(&fake_py, script).unwrap();
        std::fs::set_permissions(&fake_py, std::fs::Permissions::from_mode(0o755)).unwrap();

        let py_str = fake_py.to_str().unwrap();
        let s1 = detect_gizmo_fire_bridge_with_python(Some(py_str), true, Some("cgm"), true);
        assert!(s1.external_bridge_ready);
        assert_eq!(s1.gizmo_analysis_version.as_deref(), Some("1.1"));
        assert_eq!(s1.halo_analysis_version.as_deref(), Some("1.1"));
        assert_eq!(s1.fire_studio_version.as_deref(), Some("2.1.1"));
        assert_eq!(s1.env_group.as_deref(), Some("cgm"));

        // Cached within 60s TTL for the same (python, isolate_managed)
        let s2 = detect_gizmo_fire_bridge_with_python(Some(py_str), true, Some("cgm"), false);
        assert_eq!(s2.fire_studio_version.as_deref(), Some("2.1.1"));

        // refresh=true bypasses cache and re-runs the probe
        let s3 = detect_gizmo_fire_bridge_with_python(Some(py_str), true, Some("cgm"), true);
        assert_eq!(s3.fire_studio_version.as_deref(), Some("2.1.2"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[cfg(unix)]
    #[test]
    fn gizmo_exe_env_override_discovers_binary_and_rejects_missing_path() {
        let _lock = PROBE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        use std::os::unix::fs::PermissionsExt;

        struct EnvReset(Option<std::ffi::OsString>);
        impl Drop for EnvReset {
            fn drop(&mut self) {
                match self.0.as_ref() {
                    Some(v) => std::env::set_var("GIZMO_EXE", v),
                    None => std::env::remove_var("GIZMO_EXE"),
                }
            }
        }
        let _guard = EnvReset(std::env::var_os("GIZMO_EXE"));

        let tmp = std::env::temp_dir().join(format!(
            "cgs-gizmo-exe-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp).unwrap();
        let fake_gizmo = tmp.join("GIZMO");
        std::fs::write(&fake_gizmo, "#!/bin/sh\necho 'GIZMO 2024'\n").unwrap();
        std::fs::set_permissions(&fake_gizmo, std::fs::Permissions::from_mode(0o755)).unwrap();

        std::env::set_var("GIZMO_EXE", &fake_gizmo);
        let st_ok =
            detect_gizmo_fire_bridge_with_python(Some("/nonexistent/python"), true, None, true);
        assert!(st_ok.gizmo_binary_available);
        assert_eq!(st_ok.gizmo_binary_name.as_deref(), Some("GIZMO"));
        assert!(st_ok.external_bridge_ready);

        let missing = tmp.join("missing_gizmo");
        std::env::set_var("GIZMO_EXE", &missing);
        let st_missing =
            detect_gizmo_fire_bridge_with_python(Some("/nonexistent/python"), true, None, false);
        if crate::subprocess_probe::probe_external_binary(None, &["GIZMO", "gizmo"]).is_none() {
            assert!(!st_missing.gizmo_binary_available);
            assert!(st_missing.gizmo_binary_name.is_none());
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
