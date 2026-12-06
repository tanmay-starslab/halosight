//! DSPS / Diffstar — Analytical Preview Differentiable SPS & Star Formation Histories
//! (ArgonneCPAC/dsps, Hearin et al. 2023 MNRAS 521, 1741; Alarcon et al. 2023 MNRAS 518, 562).
//!
//! Provides a self-contained native Rust analytical preview SPS forward model (Diffstar SFH +
//! two-blackbody analytical preview SSP + dust + Madau 1995 IGM + analytic gradients)
//! paired with canonical `run_dsps.py` (JAX + `dsps` + `diffstar`) script export, BibTeX citations,
//! and a safe, cached, bounded-timeout local Python/JAX `dsps` bridge probe via `subprocess_probe`:
//!
//! - **Differentiable Diffstar Parametric SFH(t)**:
//!   Rolling power-law halo mass assembly history $M_{\rm halo}(t)$ combined with a double power-law
//!   main-sequence efficiency $\epsilon_{\rm ms}(M_{\rm halo}; \lg M_{\rm crit})$ and smooth logistic
//!   quenching function $F_q(t; t_{\rm quench}, \Delta t_q, q_{\rm drop})$.
//! - **Analytical Preview SSP Convolution & Chemical Enrichment $Z(t)$**:
//!   Age- and metallicity-dependent two-blackbody analytical preview SSP synthesis across rest-frame
//!   912 A to 50,000 A convolved over the full star formation history with Chabrier mass recycling
//!   (for full FSPS/DSPS SSP template tables, run the exported `run_dsps.py` script in Python/JAX).
//! - **Calzetti (2000) & Charlot-Fall (2000) Dust Attenuation**:
//!   Uniform screen (Calzetti $R_V = 4.05$) or two-component birth-cloud + diffuse ISM
//!   (Charlot-Fall $\tau_V \propto \lambda^{-0.7}$, $\mu_{\rm cf} = 0.3$ for $\tau > 10$ Myr).
//! - **Rest-Frame & Observed-Frame AB Magnitudes**:
//!   Broadband photometry across JWST NIRCam, HST ACS/WFC3, SDSS, and LSST Rubin filter sets,
//!   plus rest-frame $U-V$, $V-J$, and $D_n 4000$ spectral diagnostics.
//! - **Analytic Parameter Gradients (Mirroring JAX Autodiff)**:
//!   Exact forward-mode analytic derivatives $\partial(\log_{10} L_\nu)/\partial(\lg M_{\rm crit}, t_{\rm quench}, A_V)$
//!   and per-filter $\partial m_{\rm AB}/\partial(\lg M_{\rm crit}, t_{\rm quench}, A_V)$.

use serde::{Deserialize, Serialize};
use std::f64::consts::PI;
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

const C_ANGSTROM_PER_S: f64 = 2.997_924_58e18;
const L_SUN_ERG_S: f64 = 3.828e33;
const MPC_TO_CM: f64 = 3.085_677_581_491_367e24;
const PC10_CM: f64 = 3.085_677_581_491_367e19; // 10 pc in cm
const AB_ZERO_FNU: f64 = 3.630_780_547_701_003e-20; // 3631 Jy in erg s^-1 cm^-2 Hz^-1
const LN10: f64 = std::f64::consts::LN_10;

// Planck 2018 flat LambdaCDM constants
const H0_KMS_MPC: f64 = 67.66;
const OMEGA_M: f64 = 0.3111;
const OMEGA_L: f64 = 1.0 - OMEGA_M;
const F_BARYON: f64 = 0.1573; // Omega_b / Omega_m
const H0_PER_GYR: f64 = H0_KMS_MPC * 1.022_712_165e-3; // 1 km/s/Mpc = 1.02271e-3 Gyr^-1

const MIN_TIME_BINS: usize = 32;
const MAX_TIME_BINS: usize = 160;
const MIN_WAVE_BINS: usize = 96;
const MAX_WAVE_BINS: usize = 320;
const MAX_PRESET_ID_LEN: usize = 64;
const PROBE_TIMEOUT: Duration = Duration::from_secs(3);
const BRIDGE_CACHE_TTL: Duration = Duration::from_secs(60);

type BridgeCacheEntry = (Instant, Option<String>, Option<String>, DspsBridgeStatus);
static BRIDGE_CACHE: OnceLock<Mutex<Option<BridgeCacheEntry>>> = OnceLock::new();

/// Supported dust attenuation models.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DustLawKind {
    #[default]
    Calzetti,
    CharlotFall,
}

impl DustLawKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Calzetti => "calzetti",
            Self::CharlotFall => "charlot_fall",
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            Self::Calzetti => "Calzetti (2000)",
            Self::CharlotFall => "Charlot-Fall (2000)",
        }
    }
}

/// Supported filter suite selections.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FilterSuiteKind {
    #[default]
    All,
    Jwst,
    Hst,
    Sdss,
    Lsst,
}

impl FilterSuiteKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::All => "all",
            Self::Jwst => "jwst",
            Self::Hst => "hst",
            Self::Sdss => "sdss",
            Self::Lsst => "lsst",
        }
    }
}

/// Input request for `POST /api/toolkits/dsps/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct DspsToolkitRequest {
    pub preset_id: String,
    /// Observation redshift `z` (range `[0.0, 12.0]`).
    pub redshift: f64,
    /// Log10 halo mass at `t_obs` in `M_sun` (range `[9.0, 15.0]`).
    pub lgm_halo: f64,
    /// Diffstar critical halo mass `log10(M_crit / M_sun)` where SFE peaks (range `[10.0, 13.5]`).
    pub lgm_crit: f64,
    /// Peak main-sequence star-formation efficiency `log10(eps_ms)` (range `[-2.0, 0.0]`).
    pub lg_eps_ms: f64,
    /// Quenching onset cosmic time `t_quench` in Gyr (range `[0.2, 20.0]`; `> t_obs` = unquenched).
    pub t_quench_gyr: f64,
    /// Smooth quenching transition width `dt_quench` in Gyr (range `[0.05, 5.0]`).
    pub dt_quench_gyr: f64,
    /// Post-quenching SFR floor `log10(q_drop)` (range `[-4.0, 0.0]`).
    pub lg_q_drop: f64,
    /// Present-day gas-phase/stellar metallicity `log10(Z / Z_sun)` (range `[-2.2, 0.4]`).
    pub lg_z_solar: f64,
    /// Dust V-band attenuation `A_V` in magnitudes (range `[0.0, 4.0]`).
    pub a_v: f64,
    /// Dust attenuation law (`calzetti` or `charlot_fall`).
    pub dust_law: DustLawKind,
    /// Filter suite to return (`all`, `jwst`, `hst`, `sdss`, `lsst`).
    pub filter_suite: FilterSuiteKind,
    /// Number of cosmic time steps for SFH(t) integration (range `[32, 160]`).
    pub n_time: usize,
    /// Number of rest-frame wavelength grid bins (range `[96, 320]`).
    pub n_wave: usize,
}

impl Default for DspsToolkitRequest {
    fn default() -> Self {
        Self {
            preset_id: "mw_starforming_z0".to_string(),
            redshift: 0.05,
            lgm_halo: 12.0,
            lgm_crit: 11.8,
            lg_eps_ms: -0.60,
            t_quench_gyr: 15.0,
            dt_quench_gyr: 0.65,
            lg_q_drop: -2.0,
            lg_z_solar: 0.0,
            a_v: 0.55,
            dust_law: DustLawKind::Calzetti,
            filter_suite: FilterSuiteKind::All,
            n_time: 80,
            n_wave: 180,
        }
    }
}

/// Single cosmic-time sample along the Diffstar SFH(t).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DspsSfhPoint {
    pub t_gyr: f64,
    pub lookback_gyr: f64,
    pub lgm_halo: f64,
    pub sfr_ms_msun_yr: f64,
    pub quench_factor: f64,
    pub sfr_msun_yr: f64,
    pub lg_mstar_cum: f64,
    pub lg_z_solar: f64,
}

/// Single rest-frame + observed-frame SED sample with analytic parameter gradients.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DspsSedPoint {
    pub wave_rest_a: f64,
    pub wave_obs_a: f64,
    /// Intrinsic (dust-free) `log10(L_nu / [erg s^-1 Hz^-1])`.
    pub log10_lnu_intrinsic: f64,
    /// Dust-attenuated `log10(L_nu / [erg s^-1 Hz^-1])`.
    pub log10_lnu_attenuated: f64,
    /// Observed-frame AB flux density `f_nu` in microJansky (`uJy`).
    pub fnu_obs_ujy: f64,
    /// Dust attenuation curve `A(lambda) / A_V` at this wavelength.
    pub dust_atten_mag: f64,
    /// Analytic gradient `d(log10 L_nu) / d(lgm_crit)`.
    pub dlog10_lnu_dlgm_crit: f64,
    /// Analytic gradient `d(log10 L_nu) / d(t_quench_gyr)` in `Gyr^-1`.
    pub dlog10_lnu_dt_quench: f64,
    /// Analytic gradient `d(log10 L_nu) / d(A_V)` in `mag^-1`.
    pub dlog10_lnu_da_v: f64,
}

/// Broadband filter photometry with rest-frame & observed-frame AB magnitudes and gradients.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DspsPhotometryPoint {
    pub filter_id: String,
    pub survey: String,
    pub band_label: String,
    pub wave_eff_a: f64,
    pub fwhm_a: f64,
    pub rest_ab_mag: f64,
    pub obs_ab_mag: f64,
    pub obs_flux_ujy: f64,
    /// True when the observed-frame filter overlaps the redshifted SED wavelength grid.
    pub obs_covered: bool,
    pub dm_obs_dlgm_crit: f64,
    pub dm_obs_dt_quench: f64,
    pub dm_obs_da_v: f64,
}

/// Integrated galaxy physical & spectral diagnostics.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DspsSummary {
    pub t_obs_gyr: f64,
    pub luminosity_distance_mpc: f64,
    pub distance_modulus: f64,
    pub log10_mstar_formed: f64,
    pub log10_mstar_surviving: f64,
    pub sfr_now_msun_yr: f64,
    pub log10_ssfr_yr: f64,
    pub mass_weighted_age_gyr: f64,
    pub mass_weighted_lg_z_solar: f64,
    pub is_quenched: bool,
    pub quenched_fraction_now: f64,
    pub u_minus_v_rest: f64,
    pub v_minus_j_rest: f64,
    pub dn4000: f64,
    pub log10_lbol_lsun: f64,
    pub f_dust_absorbed: f64,
    pub peak_grad_lgm_crit: f64,
    pub peak_grad_t_quench: f64,
    pub peak_grad_a_v: f64,
}

/// Curated astrophysical preset for DSPS/Diffstar.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DspsPreset {
    pub id: String,
    pub name: String,
    pub summary: String,
    pub request: DspsToolkitRequest,
}

/// Local Python/JAX `dsps` bridge probe status (no raw host filesystem paths).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DspsBridgeStatus {
    pub native_engine: String,
    pub native_available: bool,
    pub python_version: Option<String>,
    pub dsps_available: bool,
    pub dsps_version: Option<String>,
    pub diffstar_available: bool,
    pub diffstar_version: Option<String>,
    pub jax_available: bool,
    pub jax_version: Option<String>,
    pub external_bridge_ready: bool,
    pub install_command: String,
}

/// Complete response payload for `POST /api/toolkits/dsps/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DspsToolkitResult {
    pub engine_mode: String,
    pub preset_id: String,
    pub redshift: f64,
    pub lgm_halo: f64,
    pub lgm_crit: f64,
    pub lg_eps_ms: f64,
    pub t_quench_gyr: f64,
    pub dt_quench_gyr: f64,
    pub lg_q_drop: f64,
    pub lg_z_solar: f64,
    pub a_v: f64,
    pub dust_law: DustLawKind,
    pub filter_suite: FilterSuiteKind,
    pub summary: DspsSummary,
    pub sfh_profile: Vec<DspsSfhPoint>,
    pub sed_profile: Vec<DspsSedPoint>,
    pub photometry: Vec<DspsPhotometryPoint>,
    pub run_dsps_py: String,
    pub bibtex: String,
    pub presets: Vec<DspsPreset>,
    pub elapsed_ms: f64,
}

#[derive(Clone, Copy)]
struct FilterDef {
    id: &'static str,
    survey: &'static str,
    label: &'static str,
    suite: FilterSuiteKind,
    wave_eff_a: f64,
    fwhm_a: f64,
}

const FILTER_DEFS: &[FilterDef] = &[
    // SDSS ugriz
    FilterDef { id: "sdss_u", survey: "SDSS", label: "u", suite: FilterSuiteKind::Sdss, wave_eff_a: 3551.0, fwhm_a: 560.0 },
    FilterDef { id: "sdss_g", survey: "SDSS", label: "g", suite: FilterSuiteKind::Sdss, wave_eff_a: 4686.0, fwhm_a: 1160.0 },
    FilterDef { id: "sdss_r", survey: "SDSS", label: "r", suite: FilterSuiteKind::Sdss, wave_eff_a: 6166.0, fwhm_a: 1110.0 },
    FilterDef { id: "sdss_i", survey: "SDSS", label: "i", suite: FilterSuiteKind::Sdss, wave_eff_a: 7480.0, fwhm_a: 1040.0 },
    FilterDef { id: "sdss_z", survey: "SDSS", label: "z", suite: FilterSuiteKind::Sdss, wave_eff_a: 8932.0, fwhm_a: 1120.0 },
    // LSST ugrizy
    FilterDef { id: "lsst_u", survey: "LSST", label: "u", suite: FilterSuiteKind::Lsst, wave_eff_a: 3671.0, fwhm_a: 580.0 },
    FilterDef { id: "lsst_g", survey: "LSST", label: "g", suite: FilterSuiteKind::Lsst, wave_eff_a: 4827.0, fwhm_a: 1380.0 },
    FilterDef { id: "lsst_r", survey: "LSST", label: "r", suite: FilterSuiteKind::Lsst, wave_eff_a: 6223.0, fwhm_a: 1310.0 },
    FilterDef { id: "lsst_i", survey: "LSST", label: "i", suite: FilterSuiteKind::Lsst, wave_eff_a: 7546.0, fwhm_a: 1220.0 },
    FilterDef { id: "lsst_z", survey: "LSST", label: "z", suite: FilterSuiteKind::Lsst, wave_eff_a: 8691.0, fwhm_a: 1030.0 },
    FilterDef { id: "lsst_y", survey: "LSST", label: "y", suite: FilterSuiteKind::Lsst, wave_eff_a: 9710.0, fwhm_a: 960.0 },
    // HST ACS/WFC3
    FilterDef { id: "hst_f435w", survey: "HST", label: "F435W", suite: FilterSuiteKind::Hst, wave_eff_a: 4329.0, fwhm_a: 940.0 },
    FilterDef { id: "hst_f606w", survey: "HST", label: "F606W", suite: FilterSuiteKind::Hst, wave_eff_a: 5921.0, fwhm_a: 2180.0 },
    FilterDef { id: "hst_f814w", survey: "HST", label: "F814W", suite: FilterSuiteKind::Hst, wave_eff_a: 8057.0, fwhm_a: 1850.0 },
    FilterDef { id: "hst_f125w", survey: "HST", label: "F125W", suite: FilterSuiteKind::Hst, wave_eff_a: 12486.0, fwhm_a: 2845.0 },
    FilterDef { id: "hst_f160w", survey: "HST", label: "F160W", suite: FilterSuiteKind::Hst, wave_eff_a: 15369.0, fwhm_a: 2683.0 },
    // JWST NIRCam
    FilterDef { id: "jwst_f090w", survey: "JWST", label: "F090W", suite: FilterSuiteKind::Jwst, wave_eff_a: 9020.0, fwhm_a: 1940.0 },
    FilterDef { id: "jwst_f150w", survey: "JWST", label: "F150W", suite: FilterSuiteKind::Jwst, wave_eff_a: 15010.0, fwhm_a: 3180.0 },
    FilterDef { id: "jwst_f200w", survey: "JWST", label: "F200W", suite: FilterSuiteKind::Jwst, wave_eff_a: 19890.0, fwhm_a: 4570.0 },
    FilterDef { id: "jwst_f277w", survey: "JWST", label: "F277W", suite: FilterSuiteKind::Jwst, wave_eff_a: 27620.0, fwhm_a: 6830.0 },
    FilterDef { id: "jwst_f356w", survey: "JWST", label: "F356W", suite: FilterSuiteKind::Jwst, wave_eff_a: 35680.0, fwhm_a: 7870.0 },
    FilterDef { id: "jwst_f444w", survey: "JWST", label: "F444W", suite: FilterSuiteKind::Jwst, wave_eff_a: 44210.0, fwhm_a: 10240.0 },
];

/// Curated astrophysical presets for DSPS/Diffstar.
pub fn curated_dsps_presets() -> Vec<DspsPreset> {
    vec![
        DspsPreset {
            id: "mw_starforming_z0".to_string(),
            name: "Milky Way Main-Sequence Spiral (z = 0.05)".to_string(),
            summary: "Unquenched L* disk halo at z = 0.05 with solar metallicity and moderate Calzetti dust (A_V = 0.55).".to_string(),
            request: DspsToolkitRequest::default(),
        },
        DspsPreset {
            id: "quenched_elliptical_z05".to_string(),
            name: "Quenched Massive Elliptical (z = 0.50)".to_string(),
            summary: "Early-forming 10^13 M_sun halo quenched at t = 4.2 Gyr with strong 4000 A break and low dust.".to_string(),
            request: DspsToolkitRequest {
                preset_id: "quenched_elliptical_z05".to_string(),
                redshift: 0.50,
                lgm_halo: 13.0,
                lgm_crit: 11.9,
                lg_eps_ms: -0.52,
                t_quench_gyr: 4.2,
                dt_quench_gyr: 0.45,
                lg_q_drop: -2.4,
                lg_z_solar: 0.15,
                a_v: 0.15,
                dust_law: DustLawKind::Calzetti,
                filter_suite: FilterSuiteKind::All,
                n_time: 80,
                n_wave: 180,
            },
        },
        DspsPreset {
            id: "dusty_starburst_z2".to_string(),
            name: "Cosmic Noon Dusty Starburst (z = 2.0)".to_string(),
            summary: "High-SFR z = 2.0 galaxy with Charlot-Fall two-component birth-cloud + diffuse ISM dust (A_V = 1.65).".to_string(),
            request: DspsToolkitRequest {
                preset_id: "dusty_starburst_z2".to_string(),
                redshift: 2.0,
                lgm_halo: 12.2,
                lgm_crit: 11.7,
                lg_eps_ms: -0.42,
                t_quench_gyr: 12.0,
                dt_quench_gyr: 0.60,
                lg_q_drop: -2.0,
                lg_z_solar: -0.25,
                a_v: 1.65,
                dust_law: DustLawKind::CharlotFall,
                filter_suite: FilterSuiteKind::All,
                n_time: 80,
                n_wave: 180,
            },
        },
        DspsPreset {
            id: "highz_jwst_z6".to_string(),
            name: "High-z JWST Reionization Galaxy (z = 6.0)".to_string(),
            summary: "Young, low-metallicity z = 6.0 Lyman-break galaxy with rising Diffstar SFH and JWST NIRCam photometry.".to_string(),
            request: DspsToolkitRequest {
                preset_id: "highz_jwst_z6".to_string(),
                redshift: 6.0,
                lgm_halo: 11.2,
                lgm_crit: 11.4,
                lg_eps_ms: -0.55,
                t_quench_gyr: 10.0,
                dt_quench_gyr: 0.35,
                lg_q_drop: -2.0,
                lg_z_solar: -1.1,
                a_v: 0.25,
                dust_law: DustLawKind::Calzetti,
                filter_suite: FilterSuiteKind::All,
                n_time: 80,
                n_wave: 180,
            },
        },
    ]
}

/// Resolve a JSON request payload by seeding defaults from `curated_dsps_presets()`
/// whenever `preset_id` matches a curated preset, then overlaying any explicitly
/// supplied fields from `raw`.
pub fn resolve_dsps_request_from_json(
    raw: serde_json::Value,
) -> Result<DspsToolkitRequest, String> {
    let incoming = raw
        .as_object()
        .ok_or_else(|| "DSPS request body must be a JSON object".to_string())?;
    let base = incoming
        .get("preset_id")
        .and_then(|v| v.as_str())
        .and_then(|id| {
            curated_dsps_presets()
                .into_iter()
                .find(|p| p.id == id)
                .map(|p| p.request)
        })
        .unwrap_or_default();
    let mut merged = serde_json::to_value(&base)
        .map_err(|e| format!("failed to serialize base DSPS preset: {e}"))?;
    let merged_obj = merged
        .as_object_mut()
        .ok_or_else(|| "internal error: base DSPS preset is not a JSON object".to_string())?;
    for (k, v) in incoming {
        merged_obj.insert(k.clone(), v.clone());
    }
    serde_json::from_value::<DspsToolkitRequest>(merged)
        .map_err(|e| format!("invalid DSPS request: {e}"))
}

fn validate_preset_id(id: &str) -> Result<(), String> {
    if id.is_empty() || id.len() > MAX_PRESET_ID_LEN {
        return Err(format!(
            "preset_id must be 1..={MAX_PRESET_ID_LEN} characters"
        ));
    }
    if !id
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err(
            "preset_id may contain only ASCII alphanumeric, '_' and '-' characters".to_string(),
        );
    }
    Ok(())
}

/// Validate all DSPS/Diffstar input parameters strictly for finiteness and physical domain.
pub fn validate_dsps_request(req: &DspsToolkitRequest) -> Result<(), String> {
    validate_preset_id(&req.preset_id)?;
    if !req.redshift.is_finite() || !(0.0..=12.0).contains(&req.redshift) {
        return Err("redshift must be finite and in [0.0, 12.0]".to_string());
    }
    if !req.lgm_halo.is_finite() || !(9.0..=15.0).contains(&req.lgm_halo) {
        return Err("lgm_halo must be finite and in [9.0, 15.0]".to_string());
    }
    if !req.lgm_crit.is_finite() || !(10.0..=13.5).contains(&req.lgm_crit) {
        return Err("lgm_crit must be finite and in [10.0, 13.5]".to_string());
    }
    if !req.lg_eps_ms.is_finite() || !(-2.0..=0.0).contains(&req.lg_eps_ms) {
        return Err("lg_eps_ms must be finite and in [-2.0, 0.0]".to_string());
    }
    if !req.t_quench_gyr.is_finite() || !(0.2..=20.0).contains(&req.t_quench_gyr) {
        return Err("t_quench_gyr must be finite and in [0.2, 20.0] Gyr".to_string());
    }
    if !req.dt_quench_gyr.is_finite() || !(0.05..=5.0).contains(&req.dt_quench_gyr) {
        return Err("dt_quench_gyr must be finite and in [0.05, 5.0] Gyr".to_string());
    }
    if !req.lg_q_drop.is_finite() || !(-4.0..=0.0).contains(&req.lg_q_drop) {
        return Err("lg_q_drop must be finite and in [-4.0, 0.0]".to_string());
    }
    if !req.lg_z_solar.is_finite() || !(-2.2..=0.4).contains(&req.lg_z_solar) {
        return Err("lg_z_solar must be finite and in [-2.2, 0.4]".to_string());
    }
    if !req.a_v.is_finite() || !(0.0..=4.0).contains(&req.a_v) {
        return Err("a_v must be finite and in [0.0, 4.0] mag".to_string());
    }
    if !(MIN_TIME_BINS..=MAX_TIME_BINS).contains(&req.n_time) {
        return Err(format!(
            "n_time must be in [{MIN_TIME_BINS}, {MAX_TIME_BINS}]"
        ));
    }
    if !(MIN_WAVE_BINS..=MAX_WAVE_BINS).contains(&req.n_wave) {
        return Err(format!(
            "n_wave must be in [{MIN_WAVE_BINS}, {MAX_WAVE_BINS}]"
        ));
    }
    Ok(())
}

/// Flat LambdaCDM cosmic age `t(z)` in Gyr.
pub fn cosmic_age_gyr(z: f64) -> f64 {
    let zp1 = (1.0 + z).max(1.0);
    let arg = (OMEGA_L / (OMEGA_M * zp1 * zp1 * zp1)).sqrt();
    (2.0 / (3.0 * H0_PER_GYR * OMEGA_L.sqrt())) * arg.asinh()
}

/// Flat LambdaCDM luminosity distance `d_L(z)` in Mpc (with 10 pc floor at `z = 0`).
pub fn luminosity_distance_mpc(z: f64) -> f64 {
    if !z.is_finite() || z <= 1e-6 {
        return 1e-5; // 10 pc so z=0 still yields finite observed AB magnitudes equal to rest-frame
    }
    let n = 128usize;
    let dz = z / (n as f64);
    let mut odd_sum = 0.0;
    let mut even_sum = 0.0;
    for i in 1..n {
        let zp1 = 1.0 + (i as f64) * dz;
        let inv_ez = 1.0 / (OMEGA_M * zp1 * zp1 * zp1 + OMEGA_L).sqrt();
        if i & 1 == 1 {
            odd_sum += inv_ez;
        } else {
            even_sum += inv_ez;
        }
    }
    let zp1_end = 1.0 + z;
    let sum = 1.0 / (OMEGA_M + OMEGA_L).sqrt()
        + 1.0 / (OMEGA_M * zp1_end * zp1_end * zp1_end + OMEGA_L).sqrt()
        + 4.0 * odd_sum
        + 2.0 * even_sum;
    let d_h = 299_792.458 / H0_KMS_MPC; // c / H0 in Mpc
    let d_c = d_h * (dz / 3.0) * sum;
    (1.0 + z) * d_c
}

/// Precomputed per-run Diffmah/Diffstar SFH invariants hoisted out of the time-grid loop.
struct DiffstarTimeInvariants {
    inv_t_obs: f64,
    tau_c: f64,
    k_roll: f64,
    min_dlnm_dt: f64,
    eps_0: f64,
    q_drop: f64,
    one_minus_q_drop: f64,
    inv_dt_quench: f64,
}

impl DiffstarTimeInvariants {
    #[inline]
    fn new(t_obs_gyr: f64, lg_eps_ms: f64, dt_quench_gyr: f64, lg_q_drop: f64) -> Self {
        let t_obs = t_obs_gyr.max(0.15);
        let tau_c = (0.28 * t_obs).clamp(0.4, 3.2);
        let k_roll = 1.6 / tau_c.max(0.25);
        let q_drop = 10.0_f64.powf(lg_q_drop).clamp(1e-4, 1.0);
        Self {
            inv_t_obs: 1.0 / t_obs,
            tau_c,
            k_roll,
            min_dlnm_dt: 0.02 / t_obs,
            eps_0: 10.0_f64.powf(lg_eps_ms),
            q_drop,
            one_minus_q_drop: 1.0 - q_drop,
            inv_dt_quench: 1.0 / dt_quench_gyr,
        }
    }
}

/// Diffmah-style smooth halo mass history `log10(M_halo(t) / M_sun)` and `dM_halo/dt` in `M_sun / yr`.
#[inline]
fn halo_mass_and_accretion(
    t_gyr: f64,
    inv: &DiffstarTimeInvariants,
    lgm_halo_obs: f64,
) -> (f64, f64) {
    const INV_LN10: f64 = 1.0 / LN10;
    let t_safe = t_gyr.max(0.02);
    let alpha_early = 2.6;
    let alpha_late = 0.75;

    let u = (inv.k_roll * (t_safe - inv.tau_c)).clamp(-40.0, 40.0);
    let sig = 1.0 / (1.0 + (-u).exp());
    let alpha = alpha_early + (alpha_late - alpha_early) * sig;
    let dalpha_dt = (alpha_late - alpha_early) * inv.k_roll * sig * (1.0 - sig);

    let x = (t_safe * inv.inv_t_obs).clamp(1e-4, 1.0);
    let lnx = x.ln();
    let lg_x = lnx * INV_LN10;

    let lg_m = (lgm_halo_obs + alpha * lg_x).clamp(6.0, 15.5);
    let m_h = 10.0_f64.powf(lg_m);

    // d(ln M)/dt = dalpha/dt * ln(t/t_obs) + alpha / t
    let dlnm_dt_gyr = (dalpha_dt * lnx + alpha / t_safe).max(inv.min_dlnm_dt);
    let dm_dt_msun_yr = m_h * dlnm_dt_gyr * 1e-9;
    (lg_m, dm_dt_msun_yr)
}

/// Diffstar main-sequence star formation efficiency `eps_ms(M_h; lgm_crit)` and its exact
/// derivative `d(ln eps_ms) / d(lgm_crit)`.
#[inline]
fn diffstar_sfe_and_dln_dlgm_crit(lgm_halo: f64, lgm_crit: f64, eps_0: f64) -> (f64, f64) {
    let beta_low = 1.40;
    let beta_high = 0.72;
    let d_lgm = lgm_halo - lgm_crit;

    let a = 10.0_f64.powf((-beta_low * d_lgm).clamp(-30.0, 30.0));
    let b = 10.0_f64.powf((beta_high * d_lgm).clamp(-30.0, 30.0));
    let denom = a + b;
    let eps_raw = 2.0 * eps_0 / denom;
    let eps = eps_raw.max(1e-12);

    // da/d(lgm_crit) = +beta_low * ln(10) * a
    // db/d(lgm_crit) = -beta_high * ln(10) * b
    // d(ln eps)/d(lgm_crit) = -(da + db) / (a + b) = ln(10) * (beta_high * b - beta_low * a) / (a + b)
    // Zero gradient when floor clamp is active.
    let dln_eps_dlgm_crit = if eps_raw <= 1e-12 {
        0.0
    } else {
        LN10 * (beta_high * b - beta_low * a) / denom
    };
    (eps, dln_eps_dlgm_crit)
}

/// Diffstar smooth quenching factor `F_q(t)` and its exact derivative `dF_q / d(t_quench)`.
#[inline]
fn diffstar_quench_and_dtq(
    t_gyr: f64,
    t_quench_gyr: f64,
    inv: &DiffstarTimeInvariants,
) -> (f64, f64) {
    let arg = ((t_gyr - t_quench_gyr) * inv.inv_dt_quench).clamp(-40.0, 40.0);
    let sig = 1.0 / (1.0 + arg.exp()); // 1 before t_quench, 0 after t_quench
    let f_q = inv.q_drop + inv.one_minus_q_drop * sig;
    // d(sig)/d(t_quench) = +sig * (1 - sig) / dt_quench
    let dfq_dtq = inv.one_minus_q_drop * sig * (1.0 - sig) * inv.inv_dt_quench;
    (f_q, dfq_dtq)
}

/// Chabrier IMF stellar mass return fraction `R(tau_gyr)` (approx. Bruzual & Charlot 2003).
fn chabrier_return_fraction(age_gyr: f64) -> f64 {
    let age_myr = (age_gyr * 1e3).max(0.0);
    (0.05 * (1.0 + age_myr / 1.4).ln()).clamp(0.0, 0.44)
}

/// Calzetti et al. (2000) dust attenuation curve `k(lambda) / R_V` with `R_V = 4.05`.
/// Returns `A(lambda) / A_V` for rest-frame wavelength `wave_a` in Angstroms.
pub fn calzetti_k_over_rv(wave_a: f64) -> f64 {
    let rv = 4.05;
    let lam_um = (wave_a * 1e-4).clamp(0.0912, 5.0);
    let k = if lam_um < 0.63 {
        let inv = 1.0 / lam_um;
        2.659 * (-2.156 + 1.509 * inv - 0.198 * inv * inv + 0.011 * inv * inv * inv) + rv
    } else if lam_um <= 2.20 {
        2.659 * (-1.857 + 1.040 / lam_um) + rv
    } else {
        // Smooth power-law extension into MIR matching k(2.2 um)
        let k_22 = 2.659 * (-1.857 + 1.040 / 2.20) + rv;
        k_22 * (2.20 / lam_um).powf(1.6)
    };
    (k / rv).max(0.0)
}

/// Charlot & Fall (2000) optical depth factor per unit `A_V` for a stellar population of `age_gyr`.
/// Returns `c(lambda, age)` such that `transmission = exp(-c * A_V)`.
#[cfg(test)]
fn charlot_fall_tau_per_av(wave_a: f64, age_gyr: f64) -> f64 {
    let mu_cf = 0.30;
    // Smooth transition around 10 Myr (0.01 Gyr) so age grid discretization is smooth
    let w_young = 1.0 / (1.0 + ((age_gyr - 0.010) / 0.002).clamp(-30.0, 30.0).exp());
    let scale = mu_cf + (1.0 - mu_cf) * w_young;
    let slope = (wave_a / 5500.0).max(0.01).powf(-0.70);
    // tau_V = A_V / 1.0857362047581294
    scale * slope / 1.085_736_204_758_129_4
}

/// Normalized Planck function shape `B_lambda(lambda, T)` peaking at ~1 (dimensionless shape).
/// `peak = peak_x^5 / (exp(peak_x) - 1)` for `peak_x = 4.965114231744276`.
const INV_PLANCK_PEAK: f64 = 1.0 / 21.201_435_651_860_13;

#[cfg(test)]
#[inline]
fn planck_shape_lambda(wave_a: f64, temp_k: f64) -> f64 {
    // h c / k_B = 1.438776877e8 Angstrom * K
    let x = (1.438_776_877e8 / (wave_a.max(200.0) * temp_k.max(1500.0))).clamp(1e-4, 80.0);
    let x2 = x * x;
    let val = (x2 * x2 * x) / x.exp_m1();
    (val * INV_PLANCK_PEAK).max(0.0)
}

/// Precomputed per-time-bin SSP & dust parameters invariant across wavelength bins.
#[derive(Debug, Clone, Copy)]
struct PreparedTimeBin {
    inv_t_hot_hc: f64,
    inv_t_cool_hc: f64,
    w_hot: f64,
    w_cool: f64,
    break_strength: f64,
    is_young: bool,
    young_em_scale: f64,
    old_abs_scale: f64,
    l_bol_erg_s: f64,
    dm: f64,
    ddm_dlgm: f64,
    ddm_dtq: f64,
    cf_scale: f64,
}

impl PreparedTimeBin {
    fn new(
        age_gyr: f64,
        lg_z_solar: f64,
        dm: f64,
        ddm_dlgm: f64,
        ddm_dtq: f64,
    ) -> Self {
        let age = age_gyr.clamp(0.001, 13.8);
        let lg_age = age.log10();
        let z_shift = lg_z_solar.clamp(-2.2, 0.4);

        let l_bol_lsun = if age <= 0.004 {
            760.0
        } else {
            760.0 * (age / 0.004).powf(-0.88)
        } * 10.0_f64.powf(-0.08 * z_shift);

        let t_hot = (34_000.0 * (age / 0.003).powf(-0.27) * 10.0_f64.powf(-0.06 * z_shift))
            .clamp(4_100.0, 42_000.0);
        let t_cool =
            (4_600.0 - 480.0 * z_shift - 280.0 * (lg_age + 1.0).max(0.0)).clamp(2_900.0, 5_200.0);

        let f_cool = (1.0 / (1.0 + (-(lg_age + 0.55) / 0.45).exp())).clamp(0.04, 0.86);
        let f_hot = 1.0 - f_cool;

        let lam_peak_hot = 2.897_771_955e7 / t_hot;
        let lam_peak_cool = 2.897_771_955e7 / t_cool;

        let break_strength = (0.18
            + 0.52 * (1.0 / (1.0 + (-(lg_age + 0.35) / 0.42).exp()))
            + 0.14 * (z_shift + 1.0).max(0.0))
        .clamp(0.10, 0.80);

        let is_young = age < 0.030;
        let young_em_scale = if is_young {
            (-age / 0.008).exp() * 10.0_f64.powf(-0.18 * (z_shift + 0.3).abs())
        } else {
            0.0
        };

        let old_w = 1.0 / (1.0 + (-(lg_age + 0.2) / 0.35).exp());
        let z_abs = (1.0 + 0.35 * z_shift).clamp(0.35, 1.35);

        let mu_cf = 0.30;
        let w_young = 1.0 / (1.0 + ((age_gyr - 0.010) / 0.002).clamp(-30.0, 30.0).exp());
        let cf_scale = mu_cf + (1.0 - mu_cf) * w_young;

        Self {
            inv_t_hot_hc: 1.438_776_877e8 / t_hot.max(1500.0),
            inv_t_cool_hc: 1.438_776_877e8 / t_cool.max(1500.0),
            w_hot: (f_hot / (PLANCK_INT_OVER_PEAK * lam_peak_hot)) * INV_PLANCK_PEAK,
            w_cool: (f_cool / (PLANCK_INT_OVER_PEAK * lam_peak_cool)) * INV_PLANCK_PEAK,
            break_strength,
            is_young,
            young_em_scale,
            old_abs_scale: old_w * z_abs,
            l_bol_erg_s: l_bol_lsun * L_SUN_ERG_S,
            dm,
            ddm_dlgm,
            ddm_dtq,
            cf_scale,
        }
    }
}

/// Exact integral of peak-normalized Planck shape over `(0, inf)` divided by `lam_peak`:
/// `int_0^inf [x^5 / (exp(x) - 1)] / [x_peak^5 / (exp(x_peak) - 1)] d(lambda / lam_peak)`
/// where `x_peak = 4.965114231744276`.
const PLANCK_INT_OVER_PEAK: f64 = 1.520_800_363_655_617_6;

/// Madau (1995, ApJ 441, 18) IGM transmission at rest-frame wavelength `wave_rest_a` (in Angstroms)
/// for a source at redshift `z`, including Lyman-series line blanketing (Ly-alpha through Ly-delta,
/// eq. 15) and Lyman-continuum photoelectric opacity below 911.75 A (eq. 16).
#[inline]
fn igm_transmission_rest_a(wave_rest_a: f64, z: f64) -> f64 {
    if !z.is_finite() || !wave_rest_a.is_finite() || z <= 0.05 || wave_rest_a >= 1215.67 {
        return 1.0;
    }
    let x_em = 1.0 + z;
    let wave_obs_a = wave_rest_a * x_em;

    // Madau (1995) eq. 15: Ly-alpha (n=2) through Ly-delta (n=5) line blanketing
    const LYMAN_LINES: [(f64, f64); 4] = [
        (1215.67, 0.0036),  // Ly-alpha
        (1025.72, 0.0017),  // Ly-beta
        (972.54, 0.0012),   // Ly-gamma
        (949.74, 0.00093),  // Ly-delta
    ];
    let mut tau = 0.0;
    for &(lam_j, coeff_j) in &LYMAN_LINES {
        if wave_rest_a < lam_j {
            let one_plus_z_abs = wave_obs_a / lam_j;
            if one_plus_z_abs > 1.0 {
                tau += coeff_j * one_plus_z_abs.powf(3.46);
            }
        }
    }

    // Madau (1995) eq. 16: Lyman-continuum photoelectric absorption below 911.75 A
    const LYMAN_LIMIT_A: f64 = 911.75;
    if wave_rest_a < LYMAN_LIMIT_A {
        let x_c = wave_obs_a / LYMAN_LIMIT_A;
        let x_lo = x_c.max(1.0);
        if x_em > x_lo {
            let tau_cont = 0.25 * x_c.powi(3) * (x_em.powf(0.46) - x_lo.powf(0.46))
                + 9.4 * x_c.powf(1.5) * (x_em.powf(0.18) - x_lo.powf(0.18))
                - 0.7 * x_c.powi(3) * (x_lo.powf(-1.32) - x_em.powf(-1.32))
                - 0.023 * (x_em.powf(1.68) - x_lo.powf(1.68));
            tau += tau_cont.max(0.0);
        }
    }

    (-tau).exp().clamp(1.0e-6, 1.0)
}

/// Precomputed wavelength-only SSP spectral features invariant across time bins.
#[derive(Debug, Clone, Copy)]
struct PreparedWaveFeatures {
    inv_w_clamped: f64,
    lyman_factor: f64,
    step_4000: f64,
    em_profile: f64,
    abs_profile: f64,
}

impl PreparedWaveFeatures {
    #[inline]
    fn new(wave_a: f64) -> Self {
        let lyman_factor = if wave_a < 912.0 {
            let drop = ((912.0 - wave_a) / 25.0).clamp(0.0, 12.0);
            (-drop).exp()
        } else {
            1.0
        };
        let step_4000 = 1.0 / (1.0 + ((wave_a - 3920.0) / 110.0).clamp(-30.0, 30.0).exp());

        let mut em_profile = 0.0;
        for (lam0, inv_sig, rel) in [
            (6563.0, 1.0 / 55.0, 0.42),
            (5007.0, 1.0 / 42.0, 0.36),
            (4861.0, 1.0 / 40.0, 0.16),
            (3727.0, 1.0 / 36.0, 0.22),
        ] {
            let d = (wave_a - lam0) * inv_sig;
            if d.abs() < 6.0 {
                em_profile += rel * (-0.5 * d * d).exp();
            }
        }

        let mut abs_profile = 0.0;
        for (lam0, inv_sig, rel) in [
            (3950.0, 1.0 / 32.0, 0.22),
            (4304.0, 1.0 / 34.0, 0.12),
            (5175.0, 1.0 / 38.0, 0.14),
        ] {
            let d = (wave_a - lam0) * inv_sig;
            if d.abs() < 5.0 {
                abs_profile += rel * (-0.5 * d * d).exp();
            }
        }

        Self {
            inv_w_clamped: 1.0 / wave_a.max(200.0),
            lyman_factor,
            step_4000,
            em_profile,
            abs_profile,
        }
    }

    #[inline]
    fn eval_ssp(&self, bin: &PreparedTimeBin) -> f64 {
        let x_hot = (bin.inv_t_hot_hc * self.inv_w_clamped).clamp(1e-4, 80.0);
        let xh2 = x_hot * x_hot;
        let p_hot = ((xh2 * xh2 * x_hot) / x_hot.exp_m1()).max(0.0);

        let x_cool = (bin.inv_t_cool_hc * self.inv_w_clamped).clamp(1e-4, 80.0);
        let xc2 = x_cool * x_cool;
        let p_cool = ((xc2 * xc2 * x_cool) / x_cool.exp_m1()).max(0.0);

        let mut sed = (bin.w_hot * p_hot + bin.w_cool * p_cool).max(1e-30);
        sed *= self.lyman_factor;
        sed *= 1.0 - bin.break_strength * self.step_4000;
        if bin.is_young && self.em_profile > 0.0 {
            sed *= 1.0 + bin.young_em_scale * self.em_profile;
        }
        if self.abs_profile > 0.0 {
            let dip = bin.old_abs_scale * self.abs_profile;
            sed *= (1.0 - dip).clamp(0.25, 1.0);
        }
        (sed * bin.l_bol_erg_s).max(1e-30)
    }
}

/// Physically calibrated SSP specific luminosity `L_lambda(lambda; age_gyr, lg_z_solar)`
/// in `erg s^-1 A^-1 M_sun^-1`.
#[cfg(test)]
fn ssp_luminosity_lambda(wave_a: f64, age_gyr: f64, lg_z_solar: f64) -> f64 {
    let age = age_gyr.clamp(0.001, 13.8);
    let lg_age = age.log10(); // -3.0 (1 Myr) to +1.14 (13.8 Gyr)
    let z_shift = lg_z_solar.clamp(-2.2, 0.4);

    let l_bol_lsun = if age <= 0.004 {
        760.0
    } else {
        760.0 * (age / 0.004).powf(-0.88)
    } * 10.0_f64.powf(-0.08 * z_shift);

    let t_hot = (34_000.0 * (age / 0.003).powf(-0.27) * 10.0_f64.powf(-0.06 * z_shift))
        .clamp(4_100.0, 42_000.0);
    let t_cool = (4_600.0 - 480.0 * z_shift - 280.0 * (lg_age + 1.0).max(0.0)).clamp(2_900.0, 5_200.0);

    let f_cool = (1.0 / (1.0 + (-(lg_age + 0.55) / 0.45).exp())).clamp(0.04, 0.86);
    let f_hot = 1.0 - f_cool;

    let lam_peak_hot = 2.897_771_955e7 / t_hot;
    let lam_peak_cool = 2.897_771_955e7 / t_cool;

    let comp_hot =
        f_hot * planck_shape_lambda(wave_a, t_hot) / (PLANCK_INT_OVER_PEAK * lam_peak_hot);
    let comp_cool =
        f_cool * planck_shape_lambda(wave_a, t_cool) / (PLANCK_INT_OVER_PEAK * lam_peak_cool);
    let mut sed = (comp_hot + comp_cool).max(1e-30);

    if wave_a < 912.0 {
        let drop = ((912.0 - wave_a) / 25.0).clamp(0.0, 12.0);
        sed *= (-drop).exp();
    }

    let break_strength =
        (0.18 + 0.52 * (1.0 / (1.0 + (-(lg_age + 0.35) / 0.42).exp())) + 0.14 * (z_shift + 1.0).max(0.0))
            .clamp(0.10, 0.80);
    let step_4000 = 1.0 / (1.0 + ((wave_a - 3920.0) / 110.0).clamp(-30.0, 30.0).exp());
    sed *= 1.0 - break_strength * step_4000;

    if age < 0.030 {
        let young_w = (-age / 0.008).exp();
        let z_em = 10.0_f64.powf(-0.18 * (z_shift + 0.3).abs());
        let lines = [
            (6563.0, 55.0, 0.42 * young_w * z_em),
            (5007.0, 42.0, 0.36 * young_w * z_em),
            (4861.0, 40.0, 0.16 * young_w * z_em),
            (3727.0, 36.0, 0.22 * young_w * z_em),
        ];
        let mut boost = 0.0;
        for (lam0, sigma, amp) in lines {
            let d = (wave_a - lam0) / sigma;
            if d.abs() < 6.0 {
                boost += amp * (-0.5 * d * d).exp();
            }
        }
        sed *= 1.0 + boost;
    }

    let old_w = 1.0 / (1.0 + (-(lg_age + 0.2) / 0.35).exp());
    let z_abs = (1.0 + 0.35 * z_shift).clamp(0.35, 1.35);
    let abs_lines = [
        (3950.0, 32.0, 0.22 * old_w * z_abs),
        (4304.0, 34.0, 0.12 * old_w * z_abs),
        (5175.0, 38.0, 0.14 * old_w * z_abs),
    ];
    let mut dip = 0.0;
    for (lam0, sigma, depth) in abs_lines {
        let d = (wave_a - lam0) / sigma;
        if d.abs() < 5.0 {
            dip += depth * (-0.5 * d * d).exp();
        }
    }
    sed *= (1.0 - dip).clamp(0.25, 1.0);

    (sed * l_bol_lsun * L_SUN_ERG_S).max(1e-30)
}

/// Smooth super-Gaussian filter transmission `T(lambda) in [0, 1]` using precomputed `inv_half = 1 / (0.5 * fwhm)`.
#[inline]
fn filter_transmission_fast(wave_a: f64, wave_eff_a: f64, inv_half: f64) -> f64 {
    let u = ((wave_a - wave_eff_a) * inv_half).abs();
    if u > 2.6 {
        return 0.0;
    }
    let u2 = u * u;
    (-std::f64::consts::LN_2 * (u2 * u2)).exp()
}

/// Integrate band-averaged `L_nu` (rest-frame) or `f_nu` (observed-frame) and its gradients
/// using photon-counting AB bandpass weighting `int f_nu T(lam) dlam/lam / int T(lam) dlam/lam`.
/// Returns `None` when the filter transmission has zero overlap with `wave_grid_a`.
fn integrate_band_fnu_and_grads(
    wave_grid_a: &[f64],
    fnu: &[f64],
    dfnu_dlgm: &[f64],
    dfnu_dtq: &[f64],
    dfnu_dav: &[f64],
    wave_eff_a: f64,
    fwhm_a: f64,
) -> Option<(f64, f64, f64, f64)> {
    let n = wave_grid_a.len();
    if n < 2 {
        return None;
    }
    let half = 0.5 * fwhm_a.max(10.0);
    let inv_half = 1.0 / half;
    let support = 2.6 * half;
    let lam_lo = wave_eff_a - support;
    let lam_hi = wave_eff_a + support;
    let start = wave_grid_a.partition_point(|&w| w < lam_lo).saturating_sub(1);

    let mut num = 0.0;
    let mut num_m = 0.0;
    let mut num_t = 0.0;
    let mut num_a = 0.0;
    let mut den = 0.0;
    let mut t0 = filter_transmission_fast(wave_grid_a[start], wave_eff_a, inv_half);

    for i in start..(n - 1) {
        let w0 = wave_grid_a[i];
        if w0 > lam_hi {
            break;
        }
        let w1 = wave_grid_a[i + 1];
        let t1 = filter_transmission_fast(w1, wave_eff_a, inv_half);
        let tm = 0.5 * (t0 + t1);
        t0 = t1;
        if tm <= 1e-10 {
            continue;
        }
        let dw = w1 - w0;
        let wm = 0.5 * (w0 + w1);
        let weight = tm * dw / wm.max(1.0);
        let half_w = 0.5 * weight;
        num += half_w * (fnu[i] + fnu[i + 1]);
        num_m += half_w * (dfnu_dlgm[i] + dfnu_dlgm[i + 1]);
        num_t += half_w * (dfnu_dtq[i] + dfnu_dtq[i + 1]);
        num_a += half_w * (dfnu_dav[i] + dfnu_dav[i + 1]);
        den += weight;
    }

    if den <= 1e-30 {
        return None;
    }

    let inv_den = 1.0 / den;
    Some((
        (num * inv_den).max(1e-40),
        num_m * inv_den,
        num_t * inv_den,
        num_a * inv_den,
    ))
}

/// Integrate band-averaged `f_nu` only (no gradient arrays needed).
fn integrate_band_fnu_only(
    wave_grid_a: &[f64],
    fnu: &[f64],
    wave_eff_a: f64,
    fwhm_a: f64,
) -> Option<f64> {
    let n = wave_grid_a.len();
    if n < 2 {
        return None;
    }
    let half = 0.5 * fwhm_a.max(10.0);
    let inv_half = 1.0 / half;
    let support = 2.6 * half;
    let lam_lo = wave_eff_a - support;
    let lam_hi = wave_eff_a + support;
    let start = wave_grid_a.partition_point(|&w| w < lam_lo).saturating_sub(1);

    let mut num = 0.0;
    let mut den = 0.0;
    let mut t0 = filter_transmission_fast(wave_grid_a[start], wave_eff_a, inv_half);
    for i in start..(n - 1) {
        let w0 = wave_grid_a[i];
        if w0 > lam_hi {
            break;
        }
        let w1 = wave_grid_a[i + 1];
        let t1 = filter_transmission_fast(w1, wave_eff_a, inv_half);
        let tm = 0.5 * (t0 + t1);
        t0 = t1;
        if tm <= 1e-10 {
            continue;
        }
        let dw = w1 - w0;
        let wm = 0.5 * (w0 + w1);
        let weight = tm * dw / wm.max(1.0);
        num += weight * 0.5 * (fnu[i] + fnu[i + 1]);
        den += weight;
    }
    if den <= 1e-30 {
        None
    } else {
        Some((num / den).max(1e-40))
    }
}

/// Evaluate rest-frame average `f_nu` in a top-hat box `[lam_min, lam_max]` for `D_n 4000` / UVJ.
fn box_average_lnu(wave_rest_a: &[f64], lnu: &[f64], lam_min: f64, lam_max: f64) -> f64 {
    let n = wave_rest_a.len();
    if n < 2 {
        return 1e-30;
    }
    let start = wave_rest_a.partition_point(|&w| w < lam_min).saturating_sub(1);
    let mut num = 0.0;
    let mut den = 0.0;
    for i in start..(n - 1) {
        let w0 = wave_rest_a[i];
        if w0 >= lam_max {
            break;
        }
        let w1 = wave_rest_a[i + 1];
        let lo = w0.max(lam_min);
        let hi = w1.min(lam_max);
        if hi <= lo {
            continue;
        }
        let dw = hi - lo;
        num += dw * 0.5 * (lnu[i] + lnu[i + 1]);
        den += dw;
    }
    if den <= 1e-30 {
        1e-30
    } else {
        (num / den).max(1e-30)
    }
}

/// Run the native Rust Dual-Engine DSPS / Diffstar differentiable SPS forward model.
pub fn run_dsps_toolkit(req: &DspsToolkitRequest) -> Result<DspsToolkitResult, String> {
    let t0 = Instant::now();
    validate_dsps_request(req)?;

    let t_obs = cosmic_age_gyr(req.redshift).max(0.25);
    let d_l_mpc = luminosity_distance_mpc(req.redshift);
    let d_l_cm = d_l_mpc * MPC_TO_CM;
    let dist_mod = 5.0 * (d_l_mpc * 1e5).log10(); // 5 log10(d_L / 10 pc)

    // 1. Build cosmic-time grid and compute differentiable Diffstar SFH(t), Z(t), and prepared SSP bins in a single pass
    let n_time = req.n_time;
    let t_min = (0.04 * t_obs).clamp(0.02, 0.15);
    let dt_grid = (t_obs - t_min) / ((n_time - 1) as f64);

    let mut time_bins = Vec::with_capacity(n_time);
    let mut sfh_profile = Vec::with_capacity(n_time);

    let mut m_total_formed = 0.0;
    let mut m_total_surviving = 0.0;
    let mut age_weighted_sum = 0.0;
    let mut z_weighted_sum = 0.0;
    let mut sfr_now = 1e-8_f64;

    let time_inv = DiffstarTimeInvariants::new(
        t_obs,
        req.lg_eps_ms,
        req.dt_quench_gyr,
        req.lg_q_drop,
    );

    for i in 0..n_time {
        let t_gyr = t_min + (i as f64) * dt_grid;
        let dt_gyr = if i == 0 || i == n_time - 1 {
            0.5 * dt_grid
        } else {
            dt_grid
        };
        let dt_yr = dt_gyr * 1e9;
        let (lgm_h, dm_dt_yr) = halo_mass_and_accretion(t_gyr, &time_inv, req.lgm_halo);
        let (eps_ms, dln_eps_dlgm) =
            diffstar_sfe_and_dln_dlgm_crit(lgm_h, req.lgm_crit, time_inv.eps_0);
        let sfr_ms_raw = F_BARYON * eps_ms * dm_dt_yr;
        let sfr_ms = sfr_ms_raw.max(1e-8);
        let dsfr_ms_dlgm = if sfr_ms_raw <= 1e-8 {
            0.0
        } else {
            sfr_ms * dln_eps_dlgm
        };
        let (f_q, dfq_dtq) = diffstar_quench_and_dtq(t_gyr, req.t_quench_gyr, &time_inv);

        let sfr_raw = sfr_ms * f_q;
        let sfr = sfr_raw.max(1e-10);
        let (dsfr_dlgm, dsfr_dtq) = if sfr_raw <= 1e-10 {
            (0.0, 0.0)
        } else {
            (dsfr_ms_dlgm * f_q, sfr_ms * dfq_dtq)
        };

        let dm_formed = sfr * dt_yr;
        let age_gyr = (t_obs - t_gyr).max(0.001);
        let survive = 1.0 - chabrier_return_fraction(age_gyr);
        m_total_formed += dm_formed;
        m_total_surviving += dm_formed * survive;
        age_weighted_sum += dm_formed * age_gyr;

        // Smooth Diffmah-anchored chemical enrichment history growing to req.lg_z_solar at t_obs
        let lg_z = (req.lg_z_solar + 0.35 * (lgm_h - req.lgm_halo)).clamp(-2.2, 0.4);
        z_weighted_sum += dm_formed * lg_z;
        sfr_now = sfr;

        time_bins.push(PreparedTimeBin::new(
            age_gyr,
            lg_z,
            dm_formed,
            dsfr_dlgm * dt_yr,
            dsfr_dtq * dt_yr,
        ));

        sfh_profile.push(DspsSfhPoint {
            t_gyr,
            lookback_gyr: (t_obs - t_gyr).max(0.0),
            lgm_halo: lgm_h,
            sfr_ms_msun_yr: sfr_ms,
            quench_factor: f_q,
            sfr_msun_yr: sfr,
            lg_mstar_cum: m_total_formed.max(1.0).log10(),
            lg_z_solar: lg_z,
        });
    }

    // 2. Build log-spaced rest-frame wavelength grid [912 A, 50,000 A]
    let n_wave = req.n_wave;
    let lg_w_min = 912.0_f64.log10();
    let lg_w_max = 50_000.0_f64.log10();
    let wave_rest_a: Vec<f64> = (0..n_wave)
        .map(|j| {
            let frac = (j as f64) / ((n_wave - 1) as f64);
            10.0_f64.powf(lg_w_min + frac * (lg_w_max - lg_w_min))
        })
        .collect();
    let zp1 = 1.0 + req.redshift;
    let wave_obs_a: Vec<f64> = wave_rest_a.iter().map(|&w| w * zp1).collect();

    // 3. Fused SSP convolution, dust attenuation, IGM scaling, and SED profile construction
    //    (eliminates 5 intermediate Vec<f64> buffers and fuses 7 wavelength passes into 1)
    let obs_scale = zp1 / (4.0 * PI * d_l_cm * d_l_cm);
    let rest_10pc_scale = 1.0 / (4.0 * PI * PC10_CM * PC10_CM);
    let inv_c_angstrom = 1.0 / C_ANGSTROM_PER_S;

    let mut lnu_att = Vec::with_capacity(n_wave);
    let mut fnu_obs = Vec::with_capacity(n_wave);
    let mut dfnu_obs_dlgm = Vec::with_capacity(n_wave);
    let mut dfnu_obs_dtq = Vec::with_capacity(n_wave);
    let mut dfnu_obs_dav = Vec::with_capacity(n_wave);
    let mut fnu_rest = Vec::with_capacity(n_wave);
    let mut sed_profile = Vec::with_capacity(n_wave);

    let mut lbol_int_erg_s = 0.0;
    let mut lbol_att_erg_s = 0.0;
    let mut l_int_prev_val = 0.0;
    let mut l_att_prev_val = 0.0;
    let mut peak_grad_lgm_crit = 0.0_f64;
    let mut peak_grad_t_quench = 0.0_f64;
    let mut peak_grad_a_v = 0.0_f64;

    for (j, &w_a) in wave_rest_a.iter().enumerate() {
        let wf = PreparedWaveFeatures::new(w_a);
        let mut l_lam_int = 0.0;
        let mut l_lam_att = 0.0;
        let mut dl_dlgm = 0.0;
        let mut dl_dtq = 0.0;
        let mut dl_dav = 0.0;

        match req.dust_law {
            DustLawKind::Calzetti => {
                // Calzetti screen is age-independent: hoist dust transmission outside the time-bin loop
                let coeff = 0.4 * LN10 * calzetti_k_over_rv(w_a);
                let tau = (coeff * req.a_v).clamp(0.0, 60.0);
                let trans = (-tau).exp();
                let dtrans_dav = -coeff * trans;

                let mut sum_dm_ssp = 0.0;
                let mut sum_ddm_dlgm_ssp = 0.0;
                let mut sum_ddm_dtq_ssp = 0.0;
                for bin in &time_bins {
                    let ssp = wf.eval_ssp(bin);
                    sum_dm_ssp += bin.dm * ssp;
                    sum_ddm_dlgm_ssp += bin.ddm_dlgm * ssp;
                    sum_ddm_dtq_ssp += bin.ddm_dtq * ssp;
                }
                l_lam_int = sum_dm_ssp;
                l_lam_att = sum_dm_ssp * trans;
                dl_dlgm = sum_ddm_dlgm_ssp * trans;
                dl_dtq = sum_ddm_dtq_ssp * trans;
                dl_dav = sum_dm_ssp * dtrans_dav;
            }
            DustLawKind::CharlotFall => {
                // Hoist wavelength slope factor outside the time-bin loop
                let slope_over_10857 =
                    (w_a / 5500.0).max(0.01).powf(-0.70) / 1.085_736_204_758_129_4;
                for bin in &time_bins {
                    let ssp = wf.eval_ssp(bin);
                    let coeff = bin.cf_scale * slope_over_10857;
                    let tau = (coeff * req.a_v).clamp(0.0, 60.0);
                    let trans = (-tau).exp();
                    let dtrans_dav = -coeff * trans;

                    let dm_ssp = bin.dm * ssp;
                    l_lam_int += dm_ssp;
                    l_lam_att += dm_ssp * trans;
                    dl_dlgm += bin.ddm_dlgm * ssp * trans;
                    dl_dtq += bin.ddm_dtq * ssp * trans;
                    dl_dav += dm_ssp * dtrans_dav;
                }
            }
        }

        // Convert L_lambda [erg s^-1 A^-1] -> L_nu [erg s^-1 Hz^-1] = L_lambda * lambda^2 / c
        let lam2_over_c = (w_a * w_a) * inv_c_angstrom;
        let lnu_int_j = (l_lam_int * lam2_over_c).max(1e-30);
        let lnu_att_j = (l_lam_att * lam2_over_c).max(1e-30);
        let dlnu_dlgm_j = dl_dlgm * lam2_over_c;
        let dlnu_dtq_j = dl_dtq * lam2_over_c;
        let dlnu_dav_j = dl_dav * lam2_over_c;

        let l_int_cur = lnu_int_j / lam2_over_c;
        let l_att_cur = lnu_att_j / lam2_over_c;
        if j > 0 {
            let dw = w_a - wave_rest_a[j - 1];
            lbol_int_erg_s += 0.5 * (l_int_prev_val + l_lam_int) * dw;
            lbol_att_erg_s += 0.5 * (l_att_prev_val + l_lam_att) * dw;
        }
        l_int_prev_val = l_int_cur;
        l_att_prev_val = l_att_cur;

        // Observed-frame flux density f_nu [erg s^-1 cm^-2 Hz^-1] = (1+z) L_nu T_IGM(lambda_rest, z) / (4 pi d_L^2)
        // Rest-frame lnu_att and fnu_rest remain IGM-free.
        let obs_igm_scale = obs_scale * igm_transmission_rest_a(w_a, req.redshift);
        let fnu_obs_j = lnu_att_j * obs_igm_scale;
        lnu_att.push(lnu_att_j);
        fnu_obs.push(fnu_obs_j);
        dfnu_obs_dlgm.push(dlnu_dlgm_j * obs_igm_scale);
        dfnu_obs_dtq.push(dlnu_dtq_j * obs_igm_scale);
        dfnu_obs_dav.push(dlnu_dav_j * obs_igm_scale);
        fnu_rest.push(lnu_att_j * rest_10pc_scale);

        let inv_lnu_ln10 = 1.0 / (lnu_att_j * LN10);
        let g_lgm = dlnu_dlgm_j * inv_lnu_ln10;
        let g_tq = dlnu_dtq_j * inv_lnu_ln10;
        let g_av = dlnu_dav_j * inv_lnu_ln10;

        if (1200.0..=25_000.0).contains(&w_a) {
            peak_grad_lgm_crit = peak_grad_lgm_crit.max(g_lgm.abs());
            peak_grad_t_quench = peak_grad_t_quench.max(g_tq.abs());
            peak_grad_a_v = peak_grad_a_v.max(g_av.abs());
        }

        let log10_lnu_int = lnu_int_j.log10();
        let log10_lnu_att = lnu_att_j.log10();
        let dust_mag = (-2.5 * (log10_lnu_att - log10_lnu_int)).max(0.0);
        // 1 uJy = 1e-29 erg s^-1 cm^-2 Hz^-1
        let fnu_ujy = (fnu_obs_j * 1e29).clamp(0.0, 1e18);

        sed_profile.push(DspsSedPoint {
            wave_rest_a: w_a,
            wave_obs_a: wave_obs_a[j],
            log10_lnu_intrinsic: log10_lnu_int,
            log10_lnu_attenuated: log10_lnu_att,
            fnu_obs_ujy: fnu_ujy,
            dust_atten_mag: dust_mag,
            dlog10_lnu_dlgm_crit: g_lgm,
            dlog10_lnu_dt_quench: g_tq,
            dlog10_lnu_da_v: g_av,
        });
    }

    // 4. Compute rest-frame & observed-frame AB magnitudes across selected filter suite
    let mut photometry = Vec::with_capacity(FILTER_DEFS.len());
    for fdef in FILTER_DEFS {
        if req.filter_suite != FilterSuiteKind::All && fdef.suite != req.filter_suite {
            continue;
        }
        let rest_ab = match integrate_band_fnu_only(&wave_rest_a, &fnu_rest, fdef.wave_eff_a, fdef.fwhm_a) {
            Some(rest_f) => (-2.5 * (rest_f / AB_ZERO_FNU).log10()).clamp(-35.0, 45.0),
            None => 45.0,
        };
        let (obs_covered, obs_ab, obs_ujy, dm_m, dm_t, dm_a) = match integrate_band_fnu_and_grads(
            &wave_obs_a,
            &fnu_obs,
            &dfnu_obs_dlgm,
            &dfnu_obs_dtq,
            &dfnu_obs_dav,
            fdef.wave_eff_a,
            fdef.fwhm_a,
        ) {
            Some((obs_f, dobs_m, dobs_t, dobs_a)) => {
                let raw_obs_ab = -2.5 * (obs_f / AB_ZERO_FNU).log10();
                let obs_ab = raw_obs_ab.clamp(-35.0, 45.0);
                let obs_ujy = (obs_f * 1e29).clamp(0.0, 1e18);
                if !raw_obs_ab.is_finite() || raw_obs_ab <= -35.0 || raw_obs_ab >= 45.0 {
                    // Clamped magnitude is locally flat: analytic derivatives are zero.
                    (true, obs_ab, obs_ujy, 0.0, 0.0, 0.0)
                } else {
                    // d(m_AB)/dp = -(2.5 / ln(10)) * (1 / f_nu) * df_nu/dp
                    let m_factor = -2.5 / (LN10 * obs_f.max(1e-40));
                    (
                        true,
                        obs_ab,
                        obs_ujy,
                        (m_factor * dobs_m).clamp(-50.0, 50.0),
                        (m_factor * dobs_t).clamp(-50.0, 50.0),
                        (m_factor * dobs_a).clamp(-50.0, 50.0),
                    )
                }
            }
            None => (false, 45.0, 0.0, 0.0, 0.0, 0.0),
        };

        photometry.push(DspsPhotometryPoint {
            filter_id: fdef.id.to_string(),
            survey: fdef.survey.to_string(),
            band_label: fdef.label.to_string(),
            wave_eff_a: fdef.wave_eff_a,
            fwhm_a: fdef.fwhm_a,
            rest_ab_mag: rest_ab,
            obs_ab_mag: obs_ab,
            obs_flux_ujy: obs_ujy,
            obs_covered,
            dm_obs_dlgm_crit: dm_m,
            dm_obs_dt_quench: dm_t,
            dm_obs_da_v: dm_a,
        });
    }

    // 5. Spectral diagnostics: rest-frame U-V, V-J, and D_n 4000
    let f_u = integrate_band_fnu_only(&wave_rest_a, &fnu_rest, 3650.0, 660.0).unwrap_or(1e-40);
    let f_v = integrate_band_fnu_only(&wave_rest_a, &fnu_rest, 5500.0, 880.0).unwrap_or(1e-40);
    let f_j = integrate_band_fnu_only(&wave_rest_a, &fnu_rest, 12500.0, 2100.0).unwrap_or(1e-40);
    let u_minus_v = (-2.5 * (f_u / f_v).log10()).clamp(-5.0, 6.0);
    let v_minus_j = (-2.5 * (f_v / f_j).log10()).clamp(-5.0, 6.0);

    let lnu_blue = box_average_lnu(&wave_rest_a, &lnu_att, 3850.0, 3950.0);
    let lnu_red = box_average_lnu(&wave_rest_a, &lnu_att, 4000.0, 4100.0);
    let dn4000 = (lnu_red / lnu_blue).clamp(0.5, 4.0);

    let ssfr_now = (sfr_now / m_total_surviving.max(1.0)).max(1e-16);
    let q_now = sfh_profile
        .last()
        .map(|p| 1.0 - p.quench_factor)
        .unwrap_or(0.0)
        .clamp(0.0, 1.0);
    let f_dust_abs = (1.0 - lbol_att_erg_s / lbol_int_erg_s.max(1e-30)).clamp(0.0, 0.9999);

    let summary = DspsSummary {
        t_obs_gyr: t_obs,
        luminosity_distance_mpc: d_l_mpc,
        distance_modulus: dist_mod,
        log10_mstar_formed: m_total_formed.max(1.0).log10(),
        log10_mstar_surviving: m_total_surviving.max(1.0).log10(),
        sfr_now_msun_yr: sfr_now,
        log10_ssfr_yr: ssfr_now.log10(),
        mass_weighted_age_gyr: age_weighted_sum / m_total_formed.max(1.0),
        mass_weighted_lg_z_solar: z_weighted_sum / m_total_formed.max(1.0),
        is_quenched: ssfr_now < 1e-11,
        quenched_fraction_now: q_now,
        u_minus_v_rest: u_minus_v,
        v_minus_j_rest: v_minus_j,
        dn4000,
        log10_lbol_lsun: (lbol_int_erg_s / L_SUN_ERG_S).max(1.0).log10(),
        f_dust_absorbed: f_dust_abs,
        peak_grad_lgm_crit,
        peak_grad_t_quench,
        peak_grad_a_v,
    };

    let run_dsps_py = generate_run_dsps_py(req);
    let bibtex = dsps_bibtex().to_string();
    let elapsed_ms = t0.elapsed().as_secs_f64() * 1e3;

    Ok(DspsToolkitResult {
        engine_mode: "native_analytical_preview".to_string(),
        preset_id: req.preset_id.clone(),
        redshift: req.redshift,
        lgm_halo: req.lgm_halo,
        lgm_crit: req.lgm_crit,
        lg_eps_ms: req.lg_eps_ms,
        t_quench_gyr: req.t_quench_gyr,
        dt_quench_gyr: req.dt_quench_gyr,
        lg_q_drop: req.lg_q_drop,
        lg_z_solar: req.lg_z_solar,
        a_v: req.a_v,
        dust_law: req.dust_law,
        filter_suite: req.filter_suite,
        summary,
        sfh_profile,
        sed_profile,
        photometry,
        run_dsps_py,
        bibtex,
        presets: curated_dsps_presets(),
        elapsed_ms,
    })
}

/// Generate a runnable canonical Python/JAX script for `ArgonneCPAC/dsps` + `diffstar`.
pub fn generate_run_dsps_py(req: &DspsToolkitRequest) -> String {
    let dust_comment = match req.dust_law {
        DustLawKind::Calzetti => "Calzetti (2000) uniform screen (R_V = 4.05)",
        DustLawKind::CharlotFall => "Charlot & Fall (2000) two-component birth-cloud + diffuse ISM",
    };
    let t_obs_gyr = cosmic_age_gyr(req.redshift);
    format!(
        r#"#!/usr/bin/env python3
"""Canonical DSPS / Diffstar Differentiable SPS Script
Generated by HaloSight DSPS/Diffstar Toolkit (ArgonneCPAC/dsps).
Preset: {preset} | Dust: {dust_comment}
"""
import os
from typing import NamedTuple

import jax
import jax.numpy as jnp
from dsps import calc_rest_sed_sfh_table_lognormal_mdf
from dsps.dust.att_curves import sbl18_k_lambda
from diffstar import sfh_singlegal, DEFAULT_DIFFSTAR_PARAMS

try:
    from diffmah.defaults import DEFAULT_MAH_PARAMS
except Exception:
    DEFAULT_MAH_PARAMS = None

# HaloSight configuration
REDSHIFT = {z:.4}
T_OBS_GYR = {t_obs:.4}
LGM_HALO = {lgm_halo:.3}
LGM_CRIT = {lgm_crit:.3}
LG_EPS_MS = {lg_eps_ms:.3}
T_QUENCH_GYR = {t_quench:.3}
DT_QUENCH_GYR = {dt_quench:.3}
LG_Q_DROP = {lg_q_drop:.3}
LG_Z_SOLAR = {lg_z:.3}
A_V = {a_v:.3}
DUST_LAW = "{dust_law}"
N_TIME = {n_time}
N_WAVE = {n_wave}


def _replace_if_present(nt, **kwargs):
    fields = getattr(nt, "_fields", ())
    valid = {{k: v for k, v in kwargs.items() if k in fields}}
    return nt._replace(**valid) if valid else nt


def build_diffstar_sfh(
    t_table_gyr,
    lgm_halo=LGM_HALO,
    lgm_crit=LGM_CRIT,
    lg_eps_ms=LG_EPS_MS,
    t_quench=T_QUENCH_GYR,
    dt_quench=DT_QUENCH_GYR,
    lg_q_drop=LG_Q_DROP,
):
    """Evaluate differentiable Diffstar main-sequence + quenching SFH(t)."""
    ms_params = _replace_if_present(
        DEFAULT_DIFFSTAR_PARAMS.ms_params,
        lgmcrit=lgm_crit,
        lgy_at_mcrit=lg_eps_ms,
    )
    q_params = _replace_if_present(
        DEFAULT_DIFFSTAR_PARAMS.q_params,
        lg_qt=jnp.log10(jnp.maximum(t_quench, 0.2)),
        qlglgdt=jnp.log10(jnp.maximum(dt_quench, 0.05)),
        lg_drop=lg_q_drop,
    )
    kwargs = {{"ms_params": ms_params, "q_params": q_params}}
    if DEFAULT_MAH_PARAMS is not None:
        kwargs["mah_params"] = _replace_if_present(DEFAULT_MAH_PARAMS, logm0=lgm_halo)
    return sfh_singlegal(t_table_gyr, **kwargs)


def _dust_transmission(ssp_wave_a, a_v, dust_law=DUST_LAW):
    """Evaluate Calzetti (2000) or Charlot & Fall (2000) dust transmission curve."""
    if dust_law == "charlot_fall":
        # Charlot & Fall (2000) power-law optical depth tau(lambda) ~ (lambda / 5500 A)^(-0.7)
        # with diffuse ISM fraction mu_cf = 0.30 (birth-cloud + diffuse effective attenuation)
        tau_v = a_v / 1.0857362047581294
        tau_lam = tau_v * jnp.power(jnp.maximum(ssp_wave_a / 5500.0, 0.01), -0.7)
        return jnp.exp(-tau_lam)
    k_lam = sbl18_k_lambda(ssp_wave_a / 1e4, 0.0, 0.0)
    return jnp.power(10.0, -0.4 * a_v * k_lam / 4.05)


def forward_sed_and_gradients(ssp_data, t_table_gyr, t_obs_gyr=T_OBS_GYR, dust_law=DUST_LAW):
    """Compute dust-attenuated SED and exact JAX forward-mode gradients."""
    def sed_log10_lnu(params):
        lgm_crit, t_quench, a_v = params
        sfh = build_diffstar_sfh(
            t_table_gyr,
            lgm_halo=LGM_HALO,
            lgm_crit=lgm_crit,
            lg_eps_ms=LG_EPS_MS,
            t_quench=t_quench,
            dt_quench=DT_QUENCH_GYR,
            lg_q_drop=LG_Q_DROP,
        )
        sed_info = calc_rest_sed_sfh_table_lognormal_mdf(
            t_table_gyr,
            sfh,
            LG_Z_SOLAR,
            0.20,
            ssp_data.ssp_lgmet,
            ssp_data.ssp_lg_age_gyr,
            ssp_data.ssp_flux,
            t_obs_gyr,
        )
        if dust_law == "charlot_fall":
            # Two-component Charlot & Fall (2000): young stars (age <= 10 Myr) see full tau_V,
            # older stars see diffuse ISM fraction mu_cf = 0.30.
            age_gyr = jnp.maximum(t_obs_gyr - t_table_gyr, 1e-3)
            w_young = 1.0 / (1.0 + jnp.exp(jnp.clip((age_gyr - 0.010) / 0.002, -30.0, 30.0)))
            f_young = jnp.sum(sfh * w_young) / jnp.maximum(jnp.sum(sfh), 1e-30)
            a_v_eff = a_v * (0.30 + 0.70 * f_young)
            trans = _dust_transmission(ssp_data.ssp_wave, a_v_eff, dust_law="charlot_fall")
        else:
            trans = _dust_transmission(ssp_data.ssp_wave, a_v, dust_law="calzetti")
        return jnp.log10(jnp.maximum(sed_info.rest_sed * trans, 1e-30))

    theta = jnp.array([LGM_CRIT, T_QUENCH_GYR, A_V])
    sed = sed_log10_lnu(theta)
    jac = jax.jacfwd(sed_log10_lnu)(theta)  # shape: (n_wave, 3)
    return sed, jac


class _SyntheticSSPData(NamedTuple):
    ssp_lgmet: jnp.ndarray
    ssp_lg_age_gyr: jnp.ndarray
    ssp_wave: jnp.ndarray
    ssp_flux: jnp.ndarray


def _load_or_build_ssp_data():
    """Load DSPS SSP HDF5 table from DSPS_SSP_H5 env var, or build a minimal synthetic table."""
    ssp_h5 = os.environ.get("DSPS_SSP_H5")
    if ssp_h5:
        from dsps import load_ssp_templates
        return load_ssp_templates(fn=ssp_h5)
    lgmet = jnp.linspace(-2.0, 0.3, 6)
    lg_age = jnp.linspace(-3.0, 1.1, 16)
    wave = jnp.geomspace(912.0, 50000.0, N_WAVE)
    # Minimal smooth blackbody-like placeholder SSP grid when DSPS_SSP_H5 is not provided
    t_eff = 10.0 ** (4.4 - 0.25 * (lg_age + 3.0))[:, None]
    x = jnp.clip(1.438776877e8 / (wave[None, :] * t_eff), 1e-3, 60.0)
    base = (x ** 5) / jnp.expm1(x)
    flux = jnp.broadcast_to(base[None, :, :], (lgmet.size, lg_age.size, wave.size))
    return _SyntheticSSPData(lgmet, lg_age, wave, flux)


if __name__ == "__main__":
    t_table_gyr = jnp.linspace(0.05, T_OBS_GYR, N_TIME)
    sfh = build_diffstar_sfh(t_table_gyr)
    ssp_data = _load_or_build_ssp_data()
    sed, jac = forward_sed_and_gradients(ssp_data, t_table_gyr, T_OBS_GYR, dust_law=DUST_LAW)
    print(
        f"DSPS/Diffstar ({{DUST_LAW}}): z={{REDSHIFT}}, lgM_halo={{LGM_HALO}}, "
        f"lgM_crit={{LGM_CRIT}}, lg_eps_ms={{LG_EPS_MS}}, t_q={{T_QUENCH_GYR}} Gyr, "
        f"dt_q={{DT_QUENCH_GYR}} Gyr, A_V={{A_V}}"
    )
    print(f"SFH shape={{sfh.shape}}, final SFR={{float(sfh[-1]):.4g}} Msun/yr")
    print(f"SED shape={{sed.shape}}, Jacobian shape={{jac.shape}}")
"#,
        preset = req.preset_id,
        dust_comment = dust_comment,
        z = req.redshift,
        t_obs = t_obs_gyr,
        lgm_halo = req.lgm_halo,
        lgm_crit = req.lgm_crit,
        lg_eps_ms = req.lg_eps_ms,
        t_quench = req.t_quench_gyr,
        dt_quench = req.dt_quench_gyr,
        lg_q_drop = req.lg_q_drop,
        lg_z = req.lg_z_solar,
        a_v = req.a_v,
        dust_law = req.dust_law.as_str(),
        n_time = req.n_time,
        n_wave = req.n_wave,
    )
}

/// Canonical BibTeX citations for DSPS (Hearin et al. 2023) and Diffstar (Alarcon et al. 2023).
pub fn dsps_bibtex() -> &'static str {
    r#"@article{Hearin2023DSPS,
  author  = {{Hearin}, Andrew P. and {Chaves-Montero}, Jon{\'a}s and {Alarcon}, Alex and {Becker}, Matthew R. and {Benson}, Andrew},
  title   = "{Differentiable stellar population synthesis with DSPS}",
  journal = {\mnras},
  year    = 2023,
  volume  = {521},
  number  = {2},
  pages   = {1741-1756},
  doi     = {10.1093/mnras/stad456}
}

@article{Alarcon2023Diffstar,
  author  = {{Alarcon}, Alex and {Hearin}, Andrew P. and {Becker}, Matthew R. and {Chaves-Montero}, Jon{\'a}s},
  title   = "{Diffstar: a fully parametric physical model for galaxy star formation history}",
  journal = {\mnras},
  year    = 2023,
  volume  = {518},
  number  = {1},
  pages   = {562-584},
  doi     = {10.1093/mnras/stac3118}
}"#
}

// ============================================================================
// Bounded Local Python/JAX `dsps` Bridge Probe (via `subprocess_probe`)
// ============================================================================

fn probe_local_dsps_bridge_uncached(
    preferred_python: Option<&str>,
    isolate_managed: bool,
) -> DspsBridgeStatus {
    let mut status = DspsBridgeStatus {
        native_engine:
            "cgs-core::dsps_toolkit (Native Rust Analytical Diffstar SFH + Preview SSP + Dust)"
                .to_string(),
        native_available: true,
        python_version: None,
        dsps_available: false,
        dsps_version: None,
        diffstar_available: false,
        diffstar_version: None,
        jax_available: false,
        jax_version: None,
        external_bridge_ready: false,
        install_command: "pip install dsps diffstar jax jaxlib".to_string(),
    };

    let probe_py = r#"
import json, platform
out = {"python": platform.python_version(), "dsps": None, "diffstar": None, "jax": None}
for pkg in ("dsps", "diffstar", "jax"):
    try:
        m = __import__(pkg)
        out[pkg] = getattr(m, "__version__", "installed")
    except Exception:
        out[pkg] = None
print(json.dumps(out))
"#;

    // Candidate order: explicit CGS_PYTHON override -> managed `jax` env Python -> PATH fallbacks.
    let mut candidates: Vec<(String, bool)> = Vec::new();
    if let Ok(cgs_py) = std::env::var("CGS_PYTHON") {
        let trimmed = cgs_py.trim();
        if !trimmed.is_empty() {
            candidates.push((trimmed.to_string(), false));
        }
    }
    if let Some(pref) = preferred_python {
        let trimmed = pref.trim();
        if !trimmed.is_empty() && !candidates.iter().any(|(c, _)| c == trimmed) {
            candidates.push((trimmed.to_string(), isolate_managed));
        }
    }
    for exe in ["python3", "python"] {
        if !candidates.iter().any(|(c, _)| c == exe) {
            candidates.push((exe.to_string(), false));
        }
    }

    for (exe, isolate) in candidates {
        let mut cmd = Command::new(&exe);
        if isolate {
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
        cmd.arg("-c").arg(probe_py);
        if let Ok(output) = crate::subprocess_probe::run_bounded_command_timeout(
            &mut cmd,
            PROBE_TIMEOUT,
            crate::subprocess_probe::DEFAULT_PROBE_MAX_STDOUT_BYTES,
            crate::subprocess_probe::DEFAULT_PROBE_MAX_STDERR_BYTES,
        ) {
            if output.status.success() {
                if let Ok(val) = serde_json::from_slice::<serde_json::Value>(&output.stdout) {
                    status.python_version =
                        val.get("python").and_then(|v| v.as_str()).map(String::from);
                    if let Some(v) = val.get("dsps").and_then(|v| v.as_str()) {
                        status.dsps_available = true;
                        status.dsps_version = Some(v.to_string());
                    }
                    if let Some(v) = val.get("diffstar").and_then(|v| v.as_str()) {
                        status.diffstar_available = true;
                        status.diffstar_version = Some(v.to_string());
                    }
                    if let Some(v) = val.get("jax").and_then(|v| v.as_str()) {
                        status.jax_available = true;
                        status.jax_version = Some(v.to_string());
                    }
                    status.external_bridge_ready = status.dsps_available
                        && status.diffstar_available
                        && status.jax_available;
                    break;
                }
            }
        }
    }

    status
}

/// Detect local Python/JAX `dsps` availability using a 60-second cached bounded subprocess probe.
/// Prefers `CGS_PYTHON`, then an optional `preferred_python` (e.g. HaloSight's managed `jax` env),
/// before falling back to `python3` / `python` on `PATH`.
pub fn detect_local_dsps_bridge_with_python(
    preferred_python: Option<&str>,
    isolate_managed: bool,
) -> DspsBridgeStatus {
    let cgs_py = std::env::var("CGS_PYTHON")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let pref_owned = preferred_python
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let lock = BRIDGE_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = lock.lock() {
        if let Some((ts, ref cached_cgs, ref cached_pref, ref cached)) = *guard {
            if ts.elapsed() < BRIDGE_CACHE_TTL
                && *cached_cgs == cgs_py
                && *cached_pref == pref_owned
            {
                return cached.clone();
            }
        }
    }
    let fresh = probe_local_dsps_bridge_uncached(pref_owned.as_deref(), isolate_managed);
    if let Ok(mut guard) = lock.lock() {
        *guard = Some((Instant::now(), cgs_py, pref_owned, fresh.clone()));
    }
    fresh
}

/// Detect local Python/JAX `dsps` availability using a 60-second cached bounded subprocess probe.
pub fn detect_local_dsps_bridge() -> DspsBridgeStatus {
    detect_local_dsps_bridge_with_python(None, false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_and_all_presets_run_finitely() {
        for preset in curated_dsps_presets() {
            let res = run_dsps_toolkit(&preset.request)
                .unwrap_or_else(|e| panic!("preset {} failed: {e}", preset.id));
            assert_eq!(res.sfh_profile.len(), preset.request.n_time);
            assert_eq!(res.sed_profile.len(), preset.request.n_wave);
            assert_eq!(res.photometry.len(), FILTER_DEFS.len());
            assert!(res.summary.log10_mstar_surviving.is_finite());
            assert!(res.summary.log10_mstar_surviving > 6.0);
            assert!(res.summary.dn4000.is_finite() && res.summary.dn4000 >= 0.5);
            for pt in &res.sed_profile {
                assert!(pt.log10_lnu_intrinsic.is_finite());
                assert!(pt.log10_lnu_attenuated.is_finite());
                assert!(pt.dlog10_lnu_dlgm_crit.is_finite());
                assert!(pt.dlog10_lnu_dt_quench.is_finite());
                assert!(pt.dlog10_lnu_da_v.is_finite());
            }
            for ph in &res.photometry {
                assert!(ph.rest_ab_mag.is_finite());
                assert!(ph.obs_ab_mag.is_finite());
                assert!(ph.dm_obs_dlgm_crit.is_finite());
                assert!(ph.dm_obs_dt_quench.is_finite());
                assert!(ph.dm_obs_da_v.is_finite());
            }
        }
    }

    #[test]
    fn analytic_gradients_match_central_finite_differences() {
        // Test both Calzetti and Charlot-Fall dust laws with an actively quenching galaxy
        for dust_law in [DustLawKind::Calzetti, DustLawKind::CharlotFall] {
            let base = DspsToolkitRequest {
                preset_id: "grad_check".to_string(),
                redshift: 0.45,
                lgm_halo: 12.6,
                lgm_crit: 11.85,
                lg_eps_ms: -0.55,
                t_quench_gyr: 5.5,
                dt_quench_gyr: 0.60,
                lg_q_drop: -2.0,
                lg_z_solar: -0.1,
                a_v: 0.75,
                dust_law,
                filter_suite: FilterSuiteKind::Jwst,
                n_time: 64,
                n_wave: 120,
            };
            let r0 = run_dsps_toolkit(&base).unwrap();

            // 1. Check d(log10 L_nu)/d(A_V) and d(m_obs)/d(A_V)
            let h_av = 1e-4;
            let mut p_hi = base.clone();
            let mut p_lo = base.clone();
            p_hi.a_v += h_av;
            p_lo.a_v -= h_av;
            let r_hi = run_dsps_toolkit(&p_hi).unwrap();
            let r_lo = run_dsps_toolkit(&p_lo).unwrap();

            for j in (10..110).step_by(10) {
                let fd = (r_hi.sed_profile[j].log10_lnu_attenuated
                    - r_lo.sed_profile[j].log10_lnu_attenuated)
                    / (2.0 * h_av);
                let an = r0.sed_profile[j].dlog10_lnu_da_v;
                assert!(
                    (fd - an).abs() < 1e-3,
                    "A_V SED grad mismatch ({dust_law:?}) at j={j}: fd={fd}, an={an}"
                );
            }
            for k in 0..r0.photometry.len() {
                let fd = (r_hi.photometry[k].obs_ab_mag - r_lo.photometry[k].obs_ab_mag)
                    / (2.0 * h_av);
                let an = r0.photometry[k].dm_obs_da_v;
                assert!(
                    (fd - an).abs() < 2e-3,
                    "A_V mag grad mismatch ({dust_law:?}) at band {}: fd={fd}, an={an}",
                    r0.photometry[k].filter_id
                );
            }

            // 2. Check d(log10 L_nu)/d(t_quench)
            let h_tq = 1e-3;
            let mut q_hi = base.clone();
            let mut q_lo = base.clone();
            q_hi.t_quench_gyr += h_tq;
            q_lo.t_quench_gyr -= h_tq;
            let rq_hi = run_dsps_toolkit(&q_hi).unwrap();
            let rq_lo = run_dsps_toolkit(&q_lo).unwrap();
            for j in (15..105).step_by(15) {
                let fd = (rq_hi.sed_profile[j].log10_lnu_attenuated
                    - rq_lo.sed_profile[j].log10_lnu_attenuated)
                    / (2.0 * h_tq);
                let an = r0.sed_profile[j].dlog10_lnu_dt_quench;
                assert!(
                    (fd - an).abs() < 1e-3,
                    "t_quench SED grad mismatch ({dust_law:?}) at j={j}: fd={fd}, an={an}"
                );
            }

            // 3. Check d(log10 L_nu)/d(lgm_crit)
            let h_mc = 1e-3;
            let mut m_hi = base.clone();
            let mut m_lo = base.clone();
            m_hi.lgm_crit += h_mc;
            m_lo.lgm_crit -= h_mc;
            let rm_hi = run_dsps_toolkit(&m_hi).unwrap();
            let rm_lo = run_dsps_toolkit(&m_lo).unwrap();
            for j in (15..105).step_by(15) {
                let fd = (rm_hi.sed_profile[j].log10_lnu_attenuated
                    - rm_lo.sed_profile[j].log10_lnu_attenuated)
                    / (2.0 * h_mc);
                let an = r0.sed_profile[j].dlog10_lnu_dlgm_crit;
                assert!(
                    (fd - an).abs() < 1e-3,
                    "lgm_crit SED grad mismatch ({dust_law:?}) at j={j}: fd={fd}, an={an}"
                );
            }
        }
    }

    #[test]
    fn quenched_elliptical_is_redder_with_higher_dn4000_than_starforming() {
        let presets = curated_dsps_presets();
        let sf = run_dsps_toolkit(&presets[0].request).unwrap();
        let qe = run_dsps_toolkit(&presets[1].request).unwrap();
        assert!(qe.summary.is_quenched);
        assert!(!sf.summary.is_quenched);
        assert!(qe.summary.dn4000 > sf.summary.dn4000);
        assert!(qe.summary.u_minus_v_rest > sf.summary.u_minus_v_rest);
    }

    #[test]
    fn out_of_coverage_filters_report_zero_flux_and_gradients() {
        // z = 6: Lyman limit 912 A shifts to 6384 A -> SDSS u (3551 A) and g (4686 A) are uncovered.
        let presets = curated_dsps_presets();
        let highz = presets
            .iter()
            .find(|p| p.id == "highz_jwst_z6")
            .expect("highz_jwst_z6 preset");
        let res = run_dsps_toolkit(&highz.request).unwrap();
        for fid in ["sdss_u", "sdss_g"] {
            let ph = res
                .photometry
                .iter()
                .find(|p| p.filter_id == fid)
                .expect(fid);
            assert!(!ph.obs_covered, "{fid} at z=6 should be uncovered");
            assert_eq!(ph.obs_flux_ujy, 0.0);
            assert_eq!(ph.dm_obs_dlgm_crit, 0.0);
            assert_eq!(ph.dm_obs_dt_quench, 0.0);
            assert_eq!(ph.dm_obs_da_v, 0.0);
        }
        // JWST F200W (19900 A) at z=6 corresponds to rest 2843 A -> covered
        let f200w = res
            .photometry
            .iter()
            .find(|p| p.filter_id == "jwst_f200w")
            .expect("jwst_f200w");
        assert!(f200w.obs_covered);
        assert!(f200w.obs_flux_ujy > 0.0);

        // z = 12: Lyman limit 912 A shifts to 11856 A -> JWST F090W (9020 A) is uncovered.
        let z12_req = DspsToolkitRequest {
            redshift: 12.0,
            filter_suite: FilterSuiteKind::Jwst,
            ..highz.request.clone()
        };
        let z12_res = run_dsps_toolkit(&z12_req).unwrap();
        let f090w = z12_res
            .photometry
            .iter()
            .find(|p| p.filter_id == "jwst_f090w")
            .expect("jwst_f090w");
        assert!(!f090w.obs_covered, "F090W at z=12 should be uncovered");
        assert_eq!(f090w.obs_flux_ujy, 0.0);
        assert_eq!(f090w.dm_obs_da_v, 0.0);
    }

    #[test]
    fn generated_script_and_bibtex_match_official_dsps_diffstar_metadata() {
        let req = DspsToolkitRequest::default();
        let script = generate_run_dsps_py(&req);
        assert!(script.contains("from dsps import calc_rest_sed_sfh_table_lognormal_mdf"));
        assert!(script.contains("sed_info = calc_rest_sed_sfh_table_lognormal_mdf("));
        assert!(!script.contains("log_normal_mdf"));

        let bib = dsps_bibtex();
        assert!(bib.contains("pages   = {562-584}"));
        assert!(bib.contains("doi     = {10.1093/mnras/stac3118}"));
    }

    #[test]
    fn validation_rejects_non_finite_and_out_of_range_inputs() {
        let bad_cases = [
            DspsToolkitRequest { redshift: -0.1, ..Default::default() },
            DspsToolkitRequest { redshift: f64::NAN, ..Default::default() },
            DspsToolkitRequest { lgm_crit: 15.0, ..Default::default() },
            DspsToolkitRequest { t_quench_gyr: 0.01, ..Default::default() },
            DspsToolkitRequest { a_v: -0.5, ..Default::default() },
            DspsToolkitRequest { n_time: 8, ..Default::default() },
            DspsToolkitRequest { preset_id: "bad\nimport os".to_string(), ..Default::default() },
        ];
        for req in bad_cases {
            assert!(run_dsps_toolkit(&req).is_err());
        }
    }

    #[test]
    fn prepared_ssp_and_dust_match_direct_reference_within_tolerance() {
        let test_waves = [850.0, 912.0, 1500.0, 3727.0, 3950.0, 4304.0, 5007.0, 6563.0, 16000.0, 44000.0];
        let test_bins = [
            (0.003_f64, -1.2_f64),
            (0.012, -0.3),
            (0.5, 0.0),
            (6.0, 0.2),
        ];
        for &(age, lg_z) in &test_bins {
            let bin = PreparedTimeBin::new(age, lg_z, 1.0, 0.0, 0.0);
            for &w in &test_waves {
                let wf = PreparedWaveFeatures::new(w);
                let fast = wf.eval_ssp(&bin);
                let direct = ssp_luminosity_lambda(w, age, lg_z);
                assert!(
                    (fast - direct).abs() <= 1e-12 * direct.abs().max(1.0),
                    "PreparedWaveFeatures SSP mismatch at age={age}, lg_z={lg_z}, w={w}: {fast} vs {direct}"
                );
                // Verify Charlot-Fall factored tau matches direct helper
                let cf_fast = bin.cf_scale * (w / 5500.0).max(0.01).powf(-0.70) / 1.085_736_204_758_129_4;
                let cf_direct = charlot_fall_tau_per_av(w, age);
                assert!(
                    (cf_fast - cf_direct).abs() < 1e-13,
                    "Charlot-Fall tau parity mismatch at age={age}, w={w}: {cf_fast} vs {cf_direct}"
                );
            }
        }
    }

    #[test]
    fn wave79e_clamped_sfr_zeros_analytic_gradients_matching_finite_diff() {
        // Valid inputs where sfr_ms hits the 1e-8 floor: analytic gradients must be 0.0
        let req = DspsToolkitRequest {
            lgm_halo: 9.0,
            lgm_crit: 13.5,
            lg_eps_ms: -2.0,
            ..Default::default()
        };
        let res = run_dsps_toolkit(&req).expect("dsps clamped run");
        for pt in &res.sed_profile {
            assert!(
                pt.dlog10_lnu_dlgm_crit.abs() < 1e-12,
                "clamped SFR must yield zero dlog10_lnu_dlgm_crit, got {}",
                pt.dlog10_lnu_dlgm_crit
            );
        }
        for band in &res.photometry {
            assert!(
                band.dm_obs_dlgm_crit.abs() < 1e-12,
                "clamped SFR must yield zero dm_obs_dlgm_crit for {}, got {}",
                band.filter_id,
                band.dm_obs_dlgm_crit
            );
        }
    }

    #[test]
    fn wave79e_planck_ssp_normalization_matches_exact_bolometric_integral() {
        // Verify int_0^inf planck_shape_lambda(lam, T) / (PLANCK_INT_OVER_PEAK * lam_peak) dlam == 1.0
        let n = 4000usize;
        let lmin = 50.0_f64.ln();
        let lmax = 5.0e6_f64.ln();
        let dl = (lmax - lmin) / (n as f64);
        for &t_k in &[5_000.0_f64, 20_000.0] {
            let lam_peak = 2.897_771_955e7 / t_k;
            let mut integral = 0.0;
            for i in 0..=n {
                let lam = (lmin + (i as f64) * dl).exp();
                let w = if i == 0 || i == n { 0.5 } else { 1.0 };
                integral += w * (planck_shape_lambda(lam, t_k) / (PLANCK_INT_OVER_PEAK * lam_peak)) * lam * dl;
            }
            assert!(
                (integral - 1.0).abs() < 2.0e-3,
                "Planck SSP normalization integral at T={t_k} K should be 1.0, got {integral:.6}"
            );
        }
    }

    #[test]
    fn wave79e_highz_observed_photometry_applies_madau95_igm_dropout() {
        let preset = curated_dsps_presets()
            .into_iter()
            .find(|p| p.id == "highz_jwst_z6")
            .expect("highz_jwst_z6 preset");
        let res = run_dsps_toolkit(&preset.request).expect("dsps z=6 run");
        let sdss_i = res
            .photometry
            .iter()
            .find(|b| b.filter_id == "sdss_i")
            .expect("sdss_i");
        let jwst_f150w = res
            .photometry
            .iter()
            .find(|b| b.filter_id == "jwst_f150w")
            .expect("jwst_f150w");
        // At z=6, sdss_i (7480 A, lam_rest = 1069 A < 1215.67 A) lies in the Ly-alpha forest
        // and must drop out strongly relative to F150W (15010 A, lam_rest = 2144 A).
        assert!(
            sdss_i.obs_ab_mag > jwst_f150w.obs_ab_mag + 1.5,
            "z=6 sdss_i ({:.2}) should drop out relative to jwst_f150w ({:.2})",
            sdss_i.obs_ab_mag,
            jwst_f150w.obs_ab_mag
        );
    }

    #[test]
    fn wave79e_luminosity_distance_guards_nan_and_inf() {
        assert_eq!(luminosity_distance_mpc(f64::NAN), 1e-5);
        assert_eq!(luminosity_distance_mpc(f64::INFINITY), 1e-5);
        assert_eq!(luminosity_distance_mpc(f64::NEG_INFINITY), 1e-5);
    }

    #[test]
    fn wave105e_batch54_dsps_hoisted_sfh_bandpass_and_ssp_golden_parity() {
        // 1. Verify folded INV_PLANCK_PEAK in PreparedTimeBin matches ssp_luminosity_lambda <= 1e-12
        for &age in &[0.002, 0.025, 0.4, 4.5, 11.0] {
            let bin = PreparedTimeBin::new(age, -0.3, 1.0, 0.0, 0.0);
            for &wave in &[950.0, 1500.0, 3950.0, 5007.0, 6563.0, 16_000.0] {
                let wf = PreparedWaveFeatures::new(wave);
                let fast = wf.eval_ssp(&bin);
                let ref_v = ssp_luminosity_lambda(wave, age, -0.3);
                let rel = (fast - ref_v).abs() / ref_v.abs().max(1e-30);
                assert!(rel <= 1e-12, "SSP mismatch age={age} wave={wave}: rel={rel:.3e}");
            }
        }

        // 2. Verify hoisted DiffstarTimeInvariants matches unhoisted equations <= 1e-12
        let t_obs = 8.5;
        let inv = DiffstarTimeInvariants::new(t_obs, -0.7, 1.2, -1.8);
        for &t in &[0.1, 1.5, 4.2, 8.0] {
            let (lgm, dmdt) = halo_mass_and_accretion(t, &inv, 12.2);
            let x = (t.max(0.02) / t_obs).clamp(1e-4, 1.0);
            let tau_c = (0.28 * t_obs).clamp(0.4, 3.2);
            let k_roll = 1.6 / tau_c.max(0.25);
            let sig = 1.0 / (1.0 + (-(k_roll * (t.max(0.02) - tau_c)).clamp(-40.0, 40.0)).exp());
            let alpha = 2.6 + (0.75 - 2.6) * sig;
            let lgm_ref = (12.2 + alpha * x.log10()).clamp(6.0, 15.5);
            assert!((lgm - lgm_ref).abs() <= 1e-12 * lgm_ref.abs());
            assert!(dmdt.is_finite() && dmdt > 0.0);
        }

        // 3. Verify cached-endpoint filter integration matches naive two-eval trapezoid <= 1e-12
        let wave: Vec<f64> = (0..180).map(|i| 1000.0 + (i as f64) * 150.0).collect();
        let fnu: Vec<f64> = wave.iter().map(|&w| 1e-28 * (w / 5000.0).powf(-1.2)).collect();
        let dm: Vec<f64> = fnu.iter().map(|&v| 0.3 * v).collect();
        let dt: Vec<f64> = fnu.iter().map(|&v| -0.15 * v).collect();
        let da: Vec<f64> = fnu.iter().map(|&v| -0.8 * v).collect();

        let (fast_f, fast_m, fast_t, fast_a) =
            integrate_band_fnu_and_grads(&wave, &fnu, &dm, &dt, &da, 6230.0, 1380.0).unwrap();
        let mut ref_num = 0.0;
        let mut ref_den = 0.0;
        let half = 0.5 * 1380.0;
        for i in 0..(wave.len() - 1) {
            let t0 = {
                let u = ((wave[i] - 6230.0) / half).abs();
                if u > 2.6 { 0.0 } else { (-std::f64::consts::LN_2 * u.powi(4)).exp() }
            };
            let t1 = {
                let u = ((wave[i + 1] - 6230.0) / half).abs();
                if u > 2.6 { 0.0 } else { (-std::f64::consts::LN_2 * u.powi(4)).exp() }
            };
            let tm = 0.5 * (t0 + t1);
            if tm <= 1e-10 {
                continue;
            }
            let w = tm * (wave[i + 1] - wave[i]) / (0.5 * (wave[i] + wave[i + 1])).max(1.0);
            ref_num += w * 0.5 * (fnu[i] + fnu[i + 1]);
            ref_den += w;
        }
        let ref_f = (ref_num / ref_den).max(1e-40);
        assert!((fast_f - ref_f).abs() <= 1e-12 * ref_f);
        assert!((fast_m - 0.3 * ref_f).abs() <= 1e-12 * ref_f);
        assert!((fast_t + 0.15 * ref_f).abs() <= 1e-12 * ref_f);
        assert!((fast_a + 0.8 * ref_f).abs() <= 1e-12 * ref_f);

        // 4. Verify luminosity_distance_mpc Simpson parity
        let dl_fast = luminosity_distance_mpc(2.35);
        let dz = 2.35 / 128.0;
        let mut s = 0.0;
        for i in 0..=128 {
            let zi = (i as f64) * dz;
            let ez = (OMEGA_M * (1.0 + zi).powi(3) + OMEGA_L).sqrt();
            let w = if i == 0 || i == 128 { 1.0 } else if i % 2 == 1 { 4.0 } else { 2.0 };
            s += w / ez;
        }
        let dl_ref = (1.0 + 2.35) * (299_792.458 / H0_KMS_MPC) * (dz / 3.0) * s;
        assert!((dl_fast - dl_ref).abs() <= 1e-12 * dl_ref);
    }

    #[test]
    fn r4_resolve_dsps_request_seeds_from_preset_id_and_allows_overrides() {
        let req = resolve_dsps_request_from_json(serde_json::json!({
            "preset_id": "highz_jwst_z6"
        }))
        .expect("preset resolution");
        assert_eq!(req.preset_id, "highz_jwst_z6");
        assert_eq!(req.redshift, 6.0);
        assert_eq!(req.lgm_halo, 11.2);
        assert_eq!(req.lg_z_solar, -1.1);

        let overridden = resolve_dsps_request_from_json(serde_json::json!({
            "preset_id": "dusty_starburst_z2",
            "a_v": 2.25
        }))
        .expect("preset override");
        assert_eq!(overridden.redshift, 2.0);
        assert_eq!(overridden.dust_law, DustLawKind::CharlotFall);
        assert_eq!(overridden.a_v, 2.25);
    }

    #[test]
    fn r4_generated_run_dsps_py_wires_all_config_constants_and_invokes_model() {
        for dust_law in [DustLawKind::Calzetti, DustLawKind::CharlotFall] {
            let req = DspsToolkitRequest {
                dust_law,
                ..Default::default()
            };
            let script = generate_run_dsps_py(&req);
            assert!(!script.contains("calc_obs_mag"), "unused calc_obs_mag import must be removed");
            for sym in ["LGM_HALO", "LG_EPS_MS", "DT_QUENCH_GYR", "DUST_LAW"] {
                let count = script.matches(sym).count();
                assert!(
                    count >= 3,
                    "constant {sym} should be defined and used in build_diffstar_sfh / forward_sed_and_gradients / __main__ (found {count})"
                );
            }
            let main_idx = script.find("if __name__ == \"__main__\":").expect("__main__ block");
            let main_block = &script[main_idx..];
            assert!(main_block.contains("build_diffstar_sfh("));
            assert!(main_block.contains("forward_sed_and_gradients("));
        }
    }

    #[test]
    fn r4_clamped_faint_ab_magnitude_zeros_analytic_gradients() {
        let highz = curated_dsps_presets()
            .into_iter()
            .find(|p| p.id == "highz_jwst_z6")
            .expect("highz_jwst_z6");
        let req = DspsToolkitRequest {
            redshift: 10.0,
            a_v: 4.0,
            ..highz.request
        };
        let res = run_dsps_toolkit(&req).expect("highz clamped run");
        assert_eq!(res.engine_mode, "native_analytical_preview");
        let clamped_bands: Vec<_> = res
            .photometry
            .iter()
            .filter(|b| b.obs_covered && b.obs_ab_mag >= 45.0)
            .collect();
        assert!(
            !clamped_bands.is_empty(),
            "expected at least one covered faint band to clamp at obs_ab_mag == 45.0"
        );
        for band in clamped_bands {
            assert_eq!(band.dm_obs_dlgm_crit, 0.0, "{} clamped dm_obs_dlgm_crit", band.filter_id);
            assert_eq!(band.dm_obs_dt_quench, 0.0, "{} clamped dm_obs_dt_quench", band.filter_id);
            assert_eq!(band.dm_obs_da_v, 0.0, "{} clamped dm_obs_da_v", band.filter_id);
        }
    }

    #[test]
    fn r4_madau95_igm_includes_higher_lyman_lines_and_continuum_slope() {
        let z = 3.0;
        let t_between_lyb_lyg = igm_transmission_rest_a(980.0, z);
        let t_below_lyg = igm_transmission_rest_a(960.0, z);
        let t_below_lyd = igm_transmission_rest_a(935.0, z);
        assert!(
            t_below_lyg < t_between_lyb_lyg,
            "Ly-gamma blanketing should reduce transmission below 972.54 A ({t_below_lyg} vs {t_between_lyb_lyg})"
        );
        assert!(
            t_below_lyd < t_below_lyg,
            "Ly-delta blanketing should reduce transmission below 949.74 A ({t_below_lyd} vs {t_below_lyg})"
        );

        // Below Lyman limit 911.75 A, Madau (1995) eq. 16 varies smoothly with wavelength
        let t_900 = igm_transmission_rest_a(900.0, z);
        let t_750 = igm_transmission_rest_a(750.0, z);
        assert!(t_900 < t_below_lyd && t_900 > 1e-6);
        assert!(
            (t_900 - t_750).abs() > 1e-4,
            "Madau (1995) continuum opacity below 911.75 A must vary with wavelength, not be a flat step ({t_900} vs {t_750})"
        );
    }

    #[cfg(unix)]
    #[test]
    fn r4_bridge_probe_respects_preferred_python_env() {
        use std::os::unix::fs::PermissionsExt;
        if std::env::var_os("CGS_PYTHON").is_some_and(|v| !v.is_empty()) {
            return;
        }
        let tmp = std::env::temp_dir().join(format!(
            "cgs-dsps-probe-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp).unwrap();
        let fake_py = tmp.join("fake_jax_python.sh");
        std::fs::write(
            &fake_py,
            "#!/bin/sh\necho '{\"python\":\"3.12.9-managed\",\"dsps\":\"0.4.8\",\"diffstar\":\"1.0.3\",\"jax\":\"0.5.0\"}'\n",
        )
        .unwrap();
        let mut perms = std::fs::metadata(&fake_py).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&fake_py, perms).unwrap();

        let status = detect_local_dsps_bridge_with_python(Some(fake_py.to_str().unwrap()), true);
        assert!(status.native_available);
        assert!(status.native_engine.contains("Analytical"));
        assert_eq!(status.python_version.as_deref(), Some("3.12.9-managed"));
        assert!(status.dsps_available);
        assert_eq!(status.dsps_version.as_deref(), Some("0.4.8"));
        assert!(status.diffstar_available);
        assert!(status.jax_available);
        assert!(status.external_bridge_ready);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
