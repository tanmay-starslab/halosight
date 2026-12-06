//! GalaPy-Inspired Panchromatic UV-to-Radio SED Modeling & Dust Attenuation Studio
//! (Ronconi et al. 2024, A&A, 685, A161; Pantoni et al. 2019, ApJ, 880, 129;
//!  Charlot & Fall 2000, ApJ, 539, 718).
//!
//! Provides a self-contained native Rust analytical panchromatic SED preview
//! engine paired with canonical `run_galapy.py` script export, BibTeX citations,
//! and a safe, cached, bounded-timeout local Python (`galapy`) detection probe
//! via `crate::subprocess_probe` (honoring `CGS_PYTHON` before `PATH`).
//! Interactive runs execute the built-in Rust analytical preview; the local
//! Python `galapy` package is probed for exported `run_galapy.py` readiness.
//!
//! - **Parametric Star Formation Histories (SFH)**:
//!   In-situ (Lapi et al. 2017 / Pantoni et al. 2019), Delayed-Exponential, and
//!   Log-Normal SFHs with Chabrier (2003) recycling fraction and mass-weighted age.
//! - **Two-Component Dust Attenuation (Charlot & Fall 2000)**:
//!   Young stars ($t < t_{\mathrm{esc}}$) attenuated by both birth clouds (MC)
//!   and diffuse ISM (DD); older stars ($t \ge t_{\mathrm{esc}}$) attenuated by
//!   diffuse ISM only, with optional 2175 A UV bump and Madau (1995) IGM transmission.
//! - **Energy-Balanced Modified-Blackbody + PAH FIR/Sub-mm Dust Re-emission**:
//!   Warm birth-cloud MBB + cold diffuse-ISM MBB (with CMB heating floor
//!   $T_{\mathrm{CMB}}(z) = 2.7255(1+z)\,\mathrm{K}$) + MIR PAH Drude features,
//!   strictly conserving absorbed UV-optical energy ($L_{\mathrm{IR}} = L_{\mathrm{abs}}$).
//! - **Thermal Free-Free + Non-Thermal Synchrotron Radio Continuum**:
//!   SFR-calibrated free-free emission (Condon 1992 / Murphy et al. 2011) and
//!   FIR-radio correlated synchrotron emission with high-frequency aging rolloff.
//! - **Broadband UV-to-Radio Photometry**:
//!   25 canonical bands from GALEX FUV (0.153 um) through SDSS, 2MASS, WISE,
//!   Herschel PACS/SPIRE, ALMA Bands 7/6, and VLA 10/3/1.4 GHz.

use serde::{Deserialize, Serialize};
use std::f64::consts::PI;
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// Speed of light in micrometers per second (`c = 2.99792458e14 um/s`).
const C_UM_S: f64 = 2.997_924_58e14;
/// Planck constant `h` in erg s.
const H_CGS: f64 = 6.626_070_15e-27;
/// Boltzmann constant `k_B` in erg / K.
const K_B_CGS: f64 = 1.380_649e-16;
/// Solar bolometric luminosity in erg / s.
const L_SUN_ERG_S: f64 = 3.828e33;
/// Megaparsec in centimeters.
const MPC_CM: f64 = 3.085_677_581_491_367e24;
/// 1 mJy in erg / s / cm^2 / Hz.
const MJY_CGS: f64 = 1.0e-26;
/// AB magnitude zero-point in mJy (`3631 Jy = 3.631e6 mJy`).
const AB_ZP_MJY: f64 = 3.631e6;
/// Flat LCDM Hubble constant (Planck 2018, km/s/Mpc).
const H0_KMS_MPC: f64 = crate::cosmology::PLANCK18_H0_KMS_MPC;
/// Flat LCDM matter density parameter.
const OMEGA_M: f64 = crate::cosmology::PLANCK18_OMEGA_M;
/// Flat LCDM dark energy density parameter.
const OMEGA_L: f64 = crate::cosmology::PLANCK18_OMEGA_L;
/// CMB temperature at z = 0 in K.
const T_CMB_0_K: f64 = 2.7255;

const MAX_PRESET_ID_LEN: usize = 64;
const PROBE_TIMEOUT: Duration = Duration::from_secs(3);
const BRIDGE_CACHE_TTL: Duration = Duration::from_secs(60);

static BRIDGE_CACHE: OnceLock<Mutex<Option<(Instant, GalapyBridgeStatus)>>> = OnceLock::new();

/// Parametric Star Formation History model supported by GalaPy.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GalapySfhKind {
    /// In-situ galaxy formation SFH (Lapi+17, Pantoni+19, Ronconi+24):
    /// `psi(t) ~ t^0.5 * exp(-t / tau_star)`.
    #[default]
    InSitu,
    /// Delayed exponential SFH: `psi(t) ~ t * exp(-t / tau_star)`.
    DelayedExponential,
    /// Log-normal SFH: `psi(t) ~ (1 / (t * sigma)) * exp(-(ln(t/tau_star))^2 / (2 sigma^2))`.
    LogNormal,
}

impl GalapySfhKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::InSitu => "in_situ",
            Self::DelayedExponential => "delayed_exponential",
            Self::LogNormal => "log_normal",
        }
    }

    pub fn label(&self) -> &'static str {
        match self {
            Self::InSitu => "In-Situ (Lapi/Pantoni)",
            Self::DelayedExponential => "Delayed Exponential",
            Self::LogNormal => "Log-Normal",
        }
    }
}

/// Request payload for `POST /api/toolkits/galapy/run` and `cgs galapy`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct GalapyToolkitRequest {
    /// Named preset identifier (alphanumeric, `_`, `-`).
    pub preset_id: String,
    /// Parametric SFH model.
    pub sfh_kind: GalapySfhKind,
    /// Galaxy age `t_age` in Gyr (`[0.01, 13.5]`).
    pub age_gyr: f64,
    /// Characteristic star-formation timescale `tau_star` in Gyr (`[0.01, 10.0]`).
    pub tau_star_gyr: f64,
    /// Peak star formation rate normalization `psi_max` in M_sun/yr (`[0.01, 5000.0]`).
    pub psi_max_msun_yr: f64,
    /// Dispersion `sigma` for log-normal SFH (`[0.1, 2.5]`).
    pub sigma_lognormal: f64,
    /// Stellar metallicity mass fraction `Z` (`[0.0001, 0.05]`, solar = 0.02).
    pub metallicity_z: f64,
    /// Cosmological redshift `z` (`[0.0, 12.0]`).
    pub redshift: f64,
    /// Molecular birth-cloud escape time `t_esc` in Myr (`[0.5, 100.0]`).
    pub t_esc_myr: f64,
    /// Birth-cloud V-band optical depth `tau_V_BC` (`[0.0, 15.0]`).
    pub tau_v_bc: f64,
    /// Diffuse ISM V-band optical depth `tau_V_ISM` (`[0.0, 10.0]`).
    pub tau_v_ism: f64,
    /// Birth-cloud attenuation power-law slope `delta_BC` (`[0.3, 2.5]`).
    pub slope_bc: f64,
    /// Diffuse ISM attenuation power-law slope `delta_ISM` (`[0.3, 2.5]`).
    pub slope_ism: f64,
    /// 2175 A UV bump amplitude in diffuse ISM (`[0.0, 4.0]`).
    pub uv_bump_amp: f64,
    /// Warm birth-cloud dust temperature `T_BC` in K (`[20.0, 120.0]`).
    pub t_dust_bc_k: f64,
    /// Cold diffuse ISM dust temperature `T_ISM` in K (`[10.0, 60.0]`).
    pub t_dust_ism_k: f64,
    /// Birth-cloud dust emissivity index `beta_BC` (`[1.0, 2.5]`).
    pub beta_bc: f64,
    /// Diffuse ISM dust emissivity index `beta_ISM` (`[1.0, 2.5]`).
    pub beta_ism: f64,
    /// Fraction of diffuse ISM dust luminosity emitted in MIR PAH bands (`[0.0, 0.35]`).
    pub f_pah: f64,
    /// Include thermal free-free + non-thermal synchrotron radio continuum.
    pub include_radio: bool,
    /// Synchrotron spectral index `alpha_sync` (`[0.4, 1.2]`).
    pub alpha_sync: f64,
    /// Offset to the canonical FIR-radio correlation `q_IR` (`[-1.0, 1.0]`).
    pub q_ir_offset: f64,
    /// Apply Madau (1995) IGM Lyman-alpha forest attenuation for `z > 0`.
    pub include_igm: bool,
}

impl Default for GalapyToolkitRequest {
    fn default() -> Self {
        Self {
            preset_id: "highz_dsfg".to_string(),
            sfh_kind: GalapySfhKind::InSitu,
            age_gyr: 0.45,
            tau_star_gyr: 0.30,
            psi_max_msun_yr: 450.0,
            sigma_lognormal: 0.55,
            metallicity_z: 0.02,
            redshift: 2.5,
            t_esc_myr: 12.0,
            tau_v_bc: 2.4,
            tau_v_ism: 0.75,
            slope_bc: 1.3,
            slope_ism: 0.7,
            uv_bump_amp: 0.4,
            t_dust_bc_k: 56.0,
            t_dust_ism_k: 28.0,
            beta_bc: 1.6,
            beta_ism: 1.8,
            f_pah: 0.07,
            include_radio: true,
            alpha_sync: 0.75,
            q_ir_offset: 0.0,
            include_igm: true,
        }
    }
}

/// Local Python `galapy` detection probe result (`GET /api/toolkits/galapy/status`).
/// Deliberately omits raw host filesystem paths.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GalapyBridgeStatus {
    pub toolkit: String,
    pub native_available: bool,
    pub native_engine: String,
    pub python_galapy_available: bool,
    pub python_galapy_version: Option<String>,
    pub python_astropy_available: bool,
    pub active_engine: String,
    pub install_command: String,
    pub probe_notes: String,
}

/// Single point on the star formation history curve.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GalapySfhPoint {
    pub age_gyr: f64,
    pub sfr_msun_yr: f64,
    pub cumulative_mass_msun: f64,
}

/// Single panchromatic wavelength sample in the UV-to-radio SED decomposition.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GalapySedPoint {
    /// Rest-frame wavelength in micrometers.
    pub lambda_rest_um: f64,
    /// Observed-frame wavelength in micrometers.
    pub lambda_obs_um: f64,
    /// Rest-frame frequency in Hz.
    pub nu_rest_hz: f64,
    /// Total observed flux density in mJy.
    pub fnu_total_mjy: f64,
    /// Unattenuated stellar observed flux density in mJy.
    pub fnu_stellar_unatt_mjy: f64,
    /// Dust-attenuated stellar observed flux density in mJy.
    pub fnu_stellar_att_mjy: f64,
    /// Warm birth-cloud dust MBB observed flux density in mJy.
    pub fnu_dust_bc_mjy: f64,
    /// Cold diffuse-ISM dust MBB observed flux density in mJy.
    pub fnu_dust_ism_mjy: f64,
    /// MIR PAH observed flux density in mJy.
    pub fnu_pah_mjy: f64,
    /// Thermal free-free radio observed flux density in mJy.
    pub fnu_radio_ff_mjy: f64,
    /// Non-thermal synchrotron radio observed flux density in mJy.
    pub fnu_radio_sync_mjy: f64,
    /// Total rest-frame `nu * L_nu` in L_sun.
    pub nu_lnu_total_lsun: f64,
    /// Unattenuated stellar rest-frame `nu * L_nu` in L_sun.
    pub nu_lnu_stellar_unatt_lsun: f64,
    /// Attenuated stellar rest-frame `nu * L_nu` in L_sun.
    pub nu_lnu_stellar_att_lsun: f64,
    /// Total dust + PAH rest-frame `nu * L_nu` in L_sun.
    pub nu_lnu_dust_total_lsun: f64,
    /// Total radio (free-free + synchrotron) rest-frame `nu * L_nu` in L_sun.
    pub nu_lnu_radio_total_lsun: f64,
}

/// Broadband UV-to-radio photometric measurement.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GalapyPhotometryBand {
    pub band: String,
    pub facility: String,
    pub regime: String,
    pub lambda_eff_um: f64,
    pub fnu_mjy: f64,
    pub ab_mag: f64,
    pub dominant_component: String,
}

/// Physical & energy-balance summary metrics.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GalapySummary {
    pub redshift: f64,
    pub luminosity_distance_mpc: f64,
    pub sfh_label: String,
    pub stellar_mass_msun: f64,
    pub log10_stellar_mass: f64,
    pub formed_mass_msun: f64,
    pub sfr_inst_msun_yr: f64,
    pub sfr_100myr_msun_yr: f64,
    pub ssfr_gyr_inv: f64,
    pub mass_weighted_age_gyr: f64,
    pub l_bol_unatt_lsun: f64,
    pub l_bol_att_lsun: f64,
    pub l_abs_bc_lsun: f64,
    pub l_abs_ism_lsun: f64,
    pub l_abs_total_lsun: f64,
    pub l_ir_total_lsun: f64,
    pub l_dust_bc_lsun: f64,
    pub l_dust_ism_lsun: f64,
    pub l_pah_lsun: f64,
    pub energy_balance_ratio: f64,
    pub energy_balance_rel_err: f64,
    pub absorbed_fraction: f64,
    pub a_v_eff_mag: f64,
    pub a_fuv_eff_mag: f64,
    pub dust_mass_msun: f64,
    pub log10_dust_mass: f64,
    pub t_dust_bc_eff_k: f64,
    pub t_dust_ism_eff_k: f64,
    pub l_radio_1p4ghz_w_hz: f64,
    pub radio_ff_fraction_1p4ghz: f64,
    pub q_ir: f64,
}

/// Named astrophysical preset bundle.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GalapyPreset {
    pub id: String,
    pub name: String,
    pub summary: String,
    pub request: GalapyToolkitRequest,
}

/// Full result payload returned by `POST /api/toolkits/galapy/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GalapyToolkitResult {
    pub preset_id: String,
    pub engine_used: String,
    pub request: GalapyToolkitRequest,
    pub summary: GalapySummary,
    pub sfh_curve: Vec<GalapySfhPoint>,
    pub sed: Vec<GalapySedPoint>,
    pub photometry: Vec<GalapyPhotometryBand>,
    pub presets: Vec<GalapyPreset>,
    pub run_galapy_py: String,
    pub bibtex: String,
}

/// Return the 5 canonical GalaPy astrophysical presets.
pub fn galapy_presets() -> Vec<GalapyPreset> {
    vec![
        GalapyPreset {
            id: "highz_dsfg".to_string(),
            name: "High-z Dusty Star-Forming Galaxy (z = 2.5)".to_string(),
            summary: "Intense in-situ starburst with heavy birth-cloud attenuation, warm FIR peak, and bright ALMA sub-mm flux.".to_string(),
            request: GalapyToolkitRequest::default(),
        },
        GalapyPreset {
            id: "local_starburst".to_string(),
            name: "Local Starburst (M82-like, z = 0.01)".to_string(),
            summary: "Compact local starburst with strong MIR PAH bands, warm dust, and prominent free-free + synchrotron radio continuum.".to_string(),
            request: GalapyToolkitRequest {
                preset_id: "local_starburst".to_string(),
                sfh_kind: GalapySfhKind::InSitu,
                age_gyr: 0.35,
                tau_star_gyr: 0.25,
                psi_max_msun_yr: 18.0,
                sigma_lognormal: 0.5,
                metallicity_z: 0.025,
                redshift: 0.01,
                t_esc_myr: 15.0,
                tau_v_bc: 2.0,
                tau_v_ism: 0.65,
                slope_bc: 1.3,
                slope_ism: 0.7,
                uv_bump_amp: 0.6,
                t_dust_bc_k: 52.0,
                t_dust_ism_k: 26.0,
                beta_bc: 1.6,
                beta_ism: 1.8,
                f_pah: 0.11,
                include_radio: true,
                alpha_sync: 0.72,
                q_ir_offset: 0.0,
                include_igm: true,
            },
        },
        GalapyPreset {
            id: "mw_spiral".to_string(),
            name: "Milky Way Main-Sequence Spiral (z = 0.05)".to_string(),
            summary: "Extended delayed-exponential disk with balanced optical/NIR stellar light, cold diffuse dust, and rich PAH emission.".to_string(),
            request: GalapyToolkitRequest {
                preset_id: "mw_spiral".to_string(),
                sfh_kind: GalapySfhKind::DelayedExponential,
                age_gyr: 9.0,
                tau_star_gyr: 3.5,
                psi_max_msun_yr: 6.5,
                sigma_lognormal: 0.6,
                metallicity_z: 0.02,
                redshift: 0.05,
                t_esc_myr: 10.0,
                tau_v_bc: 0.9,
                tau_v_ism: 0.35,
                slope_bc: 1.3,
                slope_ism: 0.7,
                uv_bump_amp: 1.2,
                t_dust_bc_k: 42.0,
                t_dust_ism_k: 21.0,
                beta_bc: 1.6,
                beta_ism: 1.9,
                f_pah: 0.14,
                include_radio: true,
                alpha_sync: 0.78,
                q_ir_offset: 0.05,
                include_igm: true,
            },
        },
        GalapyPreset {
            id: "quiescent_etg".to_string(),
            name: "Quiescent Early-Type Galaxy (z = 0.4)".to_string(),
            summary: "Old log-normal stellar population with strong 4000 A break, minimal dust attenuation, and faint cold cirrus.".to_string(),
            request: GalapyToolkitRequest {
                preset_id: "quiescent_etg".to_string(),
                sfh_kind: GalapySfhKind::LogNormal,
                age_gyr: 6.5,
                tau_star_gyr: 1.1,
                psi_max_msun_yr: 95.0,
                sigma_lognormal: 0.42,
                metallicity_z: 0.03,
                redshift: 0.4,
                t_esc_myr: 6.0,
                tau_v_bc: 0.25,
                tau_v_ism: 0.08,
                slope_bc: 1.3,
                slope_ism: 0.7,
                uv_bump_amp: 0.2,
                t_dust_bc_k: 36.0,
                t_dust_ism_k: 18.0,
                beta_bc: 1.6,
                beta_ism: 2.0,
                f_pah: 0.05,
                include_radio: true,
                alpha_sync: 0.85,
                q_ir_offset: 0.0,
                include_igm: true,
            },
        },
        GalapyPreset {
            id: "ulirg_merger".to_string(),
            name: "ULIRG Starburst Merger (z = 0.15)".to_string(),
            summary: "Dust-enshrouded merger where >90% of stellar UV-optical light is reprocessed into warm FIR/sub-mm and radio emission.".to_string(),
            request: GalapyToolkitRequest {
                preset_id: "ulirg_merger".to_string(),
                sfh_kind: GalapySfhKind::InSitu,
                age_gyr: 0.25,
                tau_star_gyr: 0.18,
                psi_max_msun_yr: 320.0,
                sigma_lognormal: 0.45,
                metallicity_z: 0.025,
                redshift: 0.15,
                t_esc_myr: 22.0,
                tau_v_bc: 4.2,
                tau_v_ism: 1.4,
                slope_bc: 1.3,
                slope_ism: 0.75,
                uv_bump_amp: 0.2,
                t_dust_bc_k: 64.0,
                t_dust_ism_k: 32.0,
                beta_bc: 1.5,
                beta_ism: 1.75,
                f_pah: 0.04,
                include_radio: true,
                alpha_sync: 0.74,
                q_ir_offset: -0.1,
                include_igm: true,
            },
        },
    ]
}

fn validate_finite_range(name: &str, val: f64, min: f64, max: f64) -> Result<(), String> {
    if !val.is_finite() {
        return Err(format!("{name} must be a finite number"));
    }
    if val < min || val > max {
        return Err(format!("{name} ({val}) must be within [{min}, {max}]"));
    }
    Ok(())
}

/// Validate all parameters of a `GalapyToolkitRequest` before running physics.
pub fn validate_galapy_request(req: &GalapyToolkitRequest) -> Result<(), String> {
    if req.preset_id.is_empty() || req.preset_id.len() > MAX_PRESET_ID_LEN {
        return Err(format!(
            "preset_id must be 1..={MAX_PRESET_ID_LEN} characters"
        ));
    }
    if !req
        .preset_id
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err(
            "preset_id may contain only ASCII alphanumeric characters, '_' or '-'".to_string(),
        );
    }

    validate_finite_range("age_gyr", req.age_gyr, 0.01, 13.5)?;
    validate_finite_range("tau_star_gyr", req.tau_star_gyr, 0.01, 10.0)?;
    validate_finite_range("psi_max_msun_yr", req.psi_max_msun_yr, 0.01, 5000.0)?;
    validate_finite_range("sigma_lognormal", req.sigma_lognormal, 0.1, 2.5)?;
    validate_finite_range("metallicity_z", req.metallicity_z, 0.0001, 0.05)?;
    validate_finite_range("redshift", req.redshift, 0.0, 12.0)?;
    let t_univ_gyr = cosmic_age_gyr(req.redshift);
    if req.age_gyr > t_univ_gyr {
        return Err(format!(
            "age_gyr ({:.3} Gyr) exceeds cosmic age of the Universe ({:.3} Gyr) at redshift {:.3}",
            req.age_gyr, t_univ_gyr, req.redshift
        ));
    }
    validate_finite_range("t_esc_myr", req.t_esc_myr, 0.5, 100.0)?;
    validate_finite_range("tau_v_bc", req.tau_v_bc, 0.0, 15.0)?;
    validate_finite_range("tau_v_ism", req.tau_v_ism, 0.0, 10.0)?;
    validate_finite_range("slope_bc", req.slope_bc, 0.3, 2.5)?;
    validate_finite_range("slope_ism", req.slope_ism, 0.3, 2.5)?;
    validate_finite_range("uv_bump_amp", req.uv_bump_amp, 0.0, 4.0)?;
    validate_finite_range("t_dust_bc_k", req.t_dust_bc_k, 20.0, 120.0)?;
    validate_finite_range("t_dust_ism_k", req.t_dust_ism_k, 10.0, 60.0)?;
    validate_finite_range("beta_bc", req.beta_bc, 1.0, 2.5)?;
    validate_finite_range("beta_ism", req.beta_ism, 1.0, 2.5)?;
    validate_finite_range("f_pah", req.f_pah, 0.0, 0.35)?;
    validate_finite_range("alpha_sync", req.alpha_sync, 0.4, 1.2)?;
    validate_finite_range("q_ir_offset", req.q_ir_offset, -1.0, 1.0)?;

    Ok(())
}

/// Evaluate the parametric star formation rate `psi(t)` in `M_sun / yr` at time `t_gyr` since onset.
pub fn evaluate_sfh(
    kind: GalapySfhKind,
    t_gyr: f64,
    tau_star_gyr: f64,
    psi_max_msun_yr: f64,
    sigma_lognormal: f64,
) -> f64 {
    if t_gyr <= 0.0 || !t_gyr.is_finite() {
        return 0.0;
    }
    let tau = tau_star_gyr.max(1.0e-4);
    match kind {
        GalapySfhKind::InSitu => {
            // psi(t) = psi_max * (t / t_peak)^0.5 * exp(0.5 - t / tau), peak at t_peak = 0.5 * tau
            let x = t_gyr / tau;
            let raw = x.sqrt() * (-x).exp();
            let peak = 0.5_f64.sqrt() * (-0.5_f64).exp();
            (psi_max_msun_yr * raw / peak).max(0.0)
        }
        GalapySfhKind::DelayedExponential => {
            // psi(t) = psi_max * (t / tau) * exp(1 - t / tau), peak at t = tau
            let x = t_gyr / tau;
            let raw = x * (-x).exp();
            let peak = (-1.0_f64).exp();
            (psi_max_msun_yr * raw / peak).max(0.0)
        }
        GalapySfhKind::LogNormal => {
            // Peak (mode) of 1/t * exp(-(ln(t/tau))^2 / (2 sigma^2)) is at t_mode = tau * exp(-sigma^2)
            let sig = sigma_lognormal.clamp(0.1, 2.5);
            let t_mode = (tau * (-sig * sig).exp()).max(1.0e-5);
            let ln_ratio = (t_gyr / tau).ln();
            let raw = (-0.5 * (ln_ratio / sig).powi(2)).exp() / t_gyr;
            let ln_mode = (t_mode / tau).ln();
            let peak = (-0.5 * (ln_mode / sig).powi(2)).exp() / t_mode;
            if peak > 0.0 {
                (psi_max_msun_yr * raw / peak).max(0.0)
            } else {
                0.0
            }
        }
    }
}

/// Chabrier (2003) surviving stellar mass fraction `1 - R(age)` as a function of SSP age in Gyr.
fn surviving_fraction(ssp_age_gyr: f64) -> f64 {
    let a = ssp_age_gyr.max(1.0e-4);
    if a <= 0.003 {
        1.0
    } else {
        // Smooth fit to Chabrier (2003) BC03 return fraction: ~0.95 at 10 Myr, ~0.68 at 100 Myr, ~0.58 at 10 Gyr
        (1.0 - 0.05 * (a / 0.003).ln().clamp(0.0, 9.0)).clamp(0.55, 1.0)
    }
}

/// Flat LCDM age of the Universe in Gyr at redshift `z` via 64-point Simpson integration:
/// `t(z) = (1 / H0) * integral_0^{1/(1+z)} sqrt(a) / sqrt(Omega_m + Omega_L * a^3) da`.
pub fn cosmic_age_gyr(z: f64) -> f64 {
    let a_max = 1.0 / (1.0 + z.max(0.0));
    let t_h_gyr = 977.792 / H0_KMS_MPC; // 1 / H0 in Gyr
    let n = 64usize;
    let da = a_max / (n as f64);
    let mut sum = 0.0;
    for i in 0..=n {
        let a = (i as f64) * da;
        let integrand = a.sqrt() / (OMEGA_M + OMEGA_L * a.powi(3)).sqrt();
        let w = if i == 0 || i == n {
            1.0
        } else if i % 2 == 1 {
            4.0
        } else {
            2.0
        };
        sum += w * integrand;
    }
    t_h_gyr * sum * da / 3.0
}

/// Flat LCDM luminosity distance in Mpc via 64-point Simpson integration.
/// Uses a continuous `10.0 Mpc` local floor so observed fluxes stay finite and continuous at low `z`.
pub fn luminosity_distance_mpc(z: f64) -> f64 {
    if !z.is_finite() || z <= 0.0 {
        return 10.0;
    }
    let z_pos = z;
    let c_kms = 299_792.458;
    let dh_mpc = c_kms / H0_KMS_MPC;
    let n = 64usize;
    let dz = z_pos / (n as f64);
    let mut sum = 0.0;
    for i in 0..=n {
        let zi = (i as f64) * dz;
        let ez = (OMEGA_M * (1.0 + zi).powi(3) + OMEGA_L).sqrt();
        let w = if i == 0 || i == n {
            1.0
        } else if i % 2 == 1 {
            4.0
        } else {
            2.0
        };
        sum += w / ez;
    }
    let dc_mpc = dh_mpc * sum * dz / 3.0;
    ((1.0 + z_pos) * dc_mpc).max(10.0)
}

/// Speed of light in cm/s.
const C_CGS: f64 = 2.997_924_58e10;
/// `2 * h / c^2` in CGS for Planck function prefactor.
const PLANCK_2H_OVER_C2: f64 = 2.0 * H_CGS / (C_CGS * C_CGS);
/// `h / k_B` in K * s.
const H_OVER_KB: f64 = H_CGS / K_B_CGS;

/// Normalized Planck function `B_nu(T)` in `erg / s / cm^2 / Hz / sr` using precomputed
/// `pre = (2 h / c^2) * nu^3` and `inv_kt = h / (k_B * max(T, 2.7255))`.
#[inline]
fn planck_b_nu_fast(nu_hz: f64, pre: f64, inv_kt: f64) -> f64 {
    let x = nu_hz * inv_kt;
    if x > 700.0 || x <= 0.0 || !x.is_finite() {
        return 0.0;
    }
    let denom = x.exp_m1();
    if denom <= 0.0 || !denom.is_finite() {
        return 0.0;
    }
    let val = pre / denom;
    if val.is_finite() {
        val
    } else {
        0.0
    }
}

/// Normalized Planck function `B_nu(T)` in `erg / s / cm^2 / Hz / sr`.
fn planck_b_nu(nu_hz: f64, temp_k: f64) -> f64 {
    let t = temp_k.max(2.7255);
    let pre = PLANCK_2H_OVER_C2 * nu_hz * nu_hz * nu_hz;
    planck_b_nu_fast(nu_hz, pre, H_OVER_KB / t)
}

/// Precomputed age- and metallicity-dependent SSP blackbody mixture parameters for one SFH bin.
struct SspAgeCache {
    w_hot: f64,
    h_over_kt_hot: f64,
    w_mid: f64,
    h_over_kt_mid: f64,
    w_cool: f64,
    h_over_kt_cool: f64,
    break_drop: f64,
    is_young: bool,
}

impl SspAgeCache {
    fn new(ssp_age_gyr: f64, dm: f64, z_met: f64, is_young: bool) -> Self {
        const SIGMA_SB: f64 = 5.670_374_419e-5; // erg s^-1 cm^-2 K^-4
        const H_OVER_KB: f64 = H_CGS / K_B_CGS;
        let age = ssp_age_gyr.clamp(0.001, 13.8);
        let z_rel = (z_met / 0.02).clamp(0.005, 2.5);
        let z_shift = 1.0 + 0.08 * z_rel.ln();

        let l_bol_per_msun = if age < 0.005 {
            1150.0
        } else {
            1150.0 * (age / 0.005).powf(-1.02)
        };

        let f_hot = (-age / 0.018).exp();
        let t_hot = (32_000.0 * (age / 0.003).powf(-0.18) / z_shift).clamp(11_000.0, 42_000.0);

        let f_mid = (1.0 - f_hot) * (0.65 * (-age / 1.8).exp() + 0.18);
        let t_mid = (9_200.0 * (age / 0.05).powf(-0.14) / z_shift).clamp(4_600.0, 12_000.0);

        let f_cool = (1.0 - f_hot - f_mid).max(0.05);
        let t_cool = (3_900.0 / z_shift.sqrt()).clamp(2_900.0, 4_500.0);

        let scale = dm * l_bol_per_msun * PI / SIGMA_SB;
        let th2 = t_hot * t_hot;
        let tm2 = t_mid * t_mid;
        let tc2 = t_cool * t_cool;
        let w_hot = scale * f_hot / (th2 * th2);
        let w_mid = scale * f_mid / (tm2 * tm2);
        let w_cool = scale * f_cool / (tc2 * tc2);

        let break_strength = (1.0 - 0.62 * (age / (age + 0.35)) * z_shift.clamp(0.7, 1.3))
            .clamp(0.22, 1.0);

        Self {
            w_hot,
            h_over_kt_hot: H_OVER_KB / t_hot.max(2.7255),
            w_mid,
            h_over_kt_mid: H_OVER_KB / t_mid.max(2.7255),
            w_cool,
            h_over_kt_cool: H_OVER_KB / t_cool.max(2.7255),
            break_drop: 1.0 - break_strength,
            is_young,
        }
    }

    /// Evaluate unscaled `sum_c w_c / (exp(h*nu / (k_B*T_c)) - 1)` (missing the wavelength-only
    /// Planck prefactor `2 h nu^3 / c^2`, which is hoisted outside the SFH bin loop).
    #[inline]
    fn eval_lnu_unscaled(
        &self,
        nu_hz: f64,
        has_break: bool,
        break_smooth: f64,
        lyman_edge: f64,
    ) -> f64 {
        #[inline]
        fn inv_expm1(x: f64) -> f64 {
            if x > 700.0 || x <= 0.0 || !x.is_finite() {
                return 0.0;
            }
            let d = x.exp_m1();
            if d > 0.0 && d.is_finite() {
                1.0 / d
            } else {
                0.0
            }
        }
        let mut val = self.w_hot * inv_expm1(nu_hz * self.h_over_kt_hot)
            + self.w_mid * inv_expm1(nu_hz * self.h_over_kt_mid)
            + self.w_cool * inv_expm1(nu_hz * self.h_over_kt_cool);
        if has_break {
            val *= 1.0 - self.break_drop * break_smooth;
        }
        (val * lyman_edge).max(0.0)
    }

    #[cfg(test)]
    #[inline]
    fn eval_lnu(&self, nu_hz: f64, has_break: bool, break_smooth: f64, lyman_edge: f64) -> f64 {
        let pre = PLANCK_2H_OVER_C2 * nu_hz * nu_hz * nu_hz;
        pre * self.eval_lnu_unscaled(nu_hz, has_break, break_smooth, lyman_edge)
    }
}

/// Analytic SSP luminosity per unit solar mass formed, `L_nu / M_formed` in `L_sun / Hz`,
/// for a stellar population of age `ssp_age_gyr` and metallicity `z_met`.
#[cfg(test)]
fn ssp_lnu_per_msun(lambda_um: f64, ssp_age_gyr: f64, z_met: f64) -> f64 {
    if !(0.0912..=30.0).contains(&lambda_um) {
        return 0.0;
    }
    let cache = SspAgeCache::new(ssp_age_gyr, 1.0, z_met, false);
    let nu_hz = C_UM_S / lambda_um;
    let has_break = lambda_um < 0.40;
    let break_smooth = if has_break {
        1.0 / (1.0 + ((lambda_um - 0.385) / 0.015).exp())
    } else {
        0.0
    };
    let lyman_edge = if lambda_um < 0.10 {
        ((lambda_um - 0.0912) / 0.0088).clamp(0.0, 1.0)
    } else {
        1.0
    };
    cache.eval_lnu(nu_hz, has_break, break_smooth, lyman_edge)
}

/// Two-component Charlot & Fall (2000) dust optical depths `(tau_bc, tau_ism)` at rest wavelength `lambda_um`.
fn charlot_fall_optical_depths(lambda_um: f64, req: &GalapyToolkitRequest) -> (f64, f64) {
    if lambda_um <= 0.0 || lambda_um > 100.0 {
        return (0.0, 0.0);
    }
    let ln_x = (lambda_um * (1.0 / 0.55)).ln();
    let tau_bc = req.tau_v_bc * (-req.slope_bc * ln_x).exp();
    let mut tau_ism = req.tau_v_ism * (-req.slope_ism * ln_x).exp();

    // Optional 2175 A Drude UV bump in diffuse ISM
    if req.uv_bump_amp > 0.0 && lambda_um > 0.12 && lambda_um < 0.45 {
        const LAM0_SQ: f64 = 0.2175 * 0.2175;
        const GAMMA_SQ: f64 = 0.035 * 0.035;
        let l2 = lambda_um * lambda_um;
        let d = l2 - LAM0_SQ;
        let l2g2 = l2 * GAMMA_SQ;
        let drude = l2g2 / (d * d + l2g2);
        tau_ism += req.uv_bump_amp * req.tau_v_ism * 0.45 * drude;
    }

    (tau_bc.clamp(0.0, 200.0), tau_ism.clamp(0.0, 200.0))
}

/// Madau (1995, ApJ, 441, 18) IGM Lyman-series line blanketing and Lyman-continuum
/// transmission shortward of rest-frame Ly-alpha (0.121567 um).
fn igm_transmission(lambda_rest_um: f64, z: f64) -> f64 {
    const LYMAN_SERIES: [(f64, f64); 4] = [
        (0.121567, 0.0036),  // Ly-alpha (n=2 -> 1)
        (0.102572, 0.0017),  // Ly-beta  (n=3 -> 1)
        (0.097254, 0.0012),  // Ly-gamma (n=4 -> 1)
        (0.094974, 0.00093), // Ly-delta (n=5 -> 1)
    ];

    if z <= 0.0 || !z.is_finite() || lambda_rest_um >= 0.121567 {
        return 1.0;
    }
    if lambda_rest_um < 0.0912 {
        let zp1 = 1.0 + z;
        return (-2.0 * zp1 * zp1).exp().clamp(0.0, 1.0);
    }

    let lambda_obs_um = lambda_rest_um * (1.0 + z);
    let mut tau_eff = 0.0;
    for (lam_line_um, coeff) in LYMAN_SERIES {
        if lambda_rest_um < lam_line_um && lambda_obs_um > lam_line_um {
            let zp1_abs = lambda_obs_um / lam_line_um;
            tau_eff += coeff * zp1_abs.powf(3.46);
        }
    }
    (-tau_eff).exp().clamp(0.0, 1.0)
}

/// Unnormalized MIR PAH emission template as a sum of Drude profiles (Draine & Li 2007).
fn pah_drude_template(lambda_um: f64) -> f64 {
    if !(2.0..=35.0).contains(&lambda_um) {
        return 0.0;
    }
    // Precomputed (lam0^2, (frac_w * lam0)^2, weight)
    const BANDS: [(f64, f64, f64); 8] = [
        (3.30 * 3.30, (0.030 * 3.30) * (0.030 * 3.30), 0.22),
        (6.22 * 6.22, (0.032 * 6.22) * (0.032 * 6.22), 0.85),
        (7.70 * 7.70, (0.065 * 7.70) * (0.065 * 7.70), 1.85),
        (8.61 * 8.61, (0.040 * 8.61) * (0.040 * 8.61), 0.72),
        (11.27 * 11.27, (0.034 * 11.27) * (0.034 * 11.27), 1.15),
        (12.69 * 12.69, (0.042 * 12.69) * (0.042 * 12.69), 0.68),
        (16.45 * 16.45, (0.030 * 16.45) * (0.030 * 16.45), 0.25),
        (17.04 * 17.04, (0.055 * 17.04) * (0.055 * 17.04), 0.45),
    ];
    let l2 = lambda_um * lambda_um;
    let mut sum = 0.0;
    for (l02, g2, weight) in BANDS {
        let dl = l2 - l02;
        let l2_g2 = l2 * g2;
        sum += weight * (l2_g2 / (dl * dl + l2_g2));
    }
    sum
}

/// Cached immutable rest-frame panchromatic wavelength grid, frequencies, and Planck prefactors.
struct CachedWaveGrid {
    lam_rest: Vec<f64>,
    nu_rest: Vec<f64>,
    planck_pre: Vec<f64>,
}

fn cached_wavelength_grid() -> &'static CachedWaveGrid {
    static WAVE_GRID: OnceLock<CachedWaveGrid> = OnceLock::new();
    WAVE_GRID.get_or_init(|| {
        let lam_rest = build_wavelength_grid();
        let mut nu_rest = Vec::with_capacity(lam_rest.len());
        let mut planck_pre = Vec::with_capacity(lam_rest.len());
        for &l in &lam_rest {
            let nu = C_UM_S / l;
            nu_rest.push(nu);
            planck_pre.push(PLANCK_2H_OVER_C2 * nu * nu * nu);
        }
        CachedWaveGrid {
            lam_rest,
            nu_rest,
            planck_pre,
        }
    })
}

/// Build the panchromatic rest-frame wavelength grid (240 points from 0.0912 um to 1e6 um / 300 MHz).
fn build_wavelength_grid() -> Vec<f64> {
    let mut grid = Vec::with_capacity(240);
    // Segment 1: UV-Optical-NIR (0.0912 to 3.0 um) — 90 points
    let push_log = |g: &mut Vec<f64>, start: f64, end: f64, n: usize, skip_first: bool| {
        let ls = start.ln();
        let le = end.ln();
        let i0 = usize::from(skip_first);
        for i in i0..n {
            let t = (i as f64) / ((n - 1) as f64);
            g.push((ls + t * (le - ls)).exp());
        }
    };
    push_log(&mut grid, 0.0912, 3.0, 90, false);
    // Segment 2: MIR + PAH region (3.0 to 30.0 um) — 60 points (dense to resolve PAH features)
    push_log(&mut grid, 3.0, 30.0, 61, true);
    // Segment 3: FIR + Sub-mm (30.0 to 3000.0 um) — 55 points
    push_log(&mut grid, 30.0, 3000.0, 56, true);
    // Segment 4: mm + Radio (3000.0 to 1_000_000.0 um = 1 m / 300 MHz) — 35 points
    push_log(&mut grid, 3000.0, 1_000_000.0, 36, true);
    grid
}

/// Integrate `y(nu) dnu` using trapezoidal rule over a wavelength-ascending grid
/// (which is frequency-descending, so `|nu[i] - nu[i+1]|` is used).
fn integrate_over_nu(nu_hz: &[f64], y: &[f64]) -> f64 {
    if nu_hz.len() < 2 || nu_hz.len() != y.len() {
        return 0.0;
    }
    let mut sum = 0.0;
    for i in 0..(nu_hz.len() - 1) {
        let dnu = (nu_hz[i] - nu_hz[i + 1]).abs();
        sum += 0.5 * (y[i] + y[i + 1]) * dnu;
    }
    sum.max(0.0)
}

/// Log-log (or linear fallback) interpolation of `y(x)` at `x_target` on an ascending `x` grid.
fn interp_grid(xs: &[f64], ys: &[f64], x_target: f64) -> f64 {
    if xs.is_empty() || xs.len() != ys.len() {
        return 0.0;
    }
    if x_target <= xs[0] {
        return ys[0];
    }
    let last = xs.len() - 1;
    if x_target >= xs[last] {
        return ys[last];
    }
    let idx = xs.partition_point(|&x| x < x_target).clamp(1, last);
    let x0 = xs[idx - 1];
    let x1 = xs[idx];
    let y0 = ys[idx - 1];
    let y1 = ys[idx];
    let t = if (x1 - x0).abs() > 0.0 {
        ((x_target.ln() - x0.ln()) / (x1.ln() - x0.ln())).clamp(0.0, 1.0)
    } else {
        0.0
    };
    if y0 > 0.0 && y1 > 0.0 {
        (y0.ln() + t * (y1.ln() - y0.ln())).exp()
    } else {
        (y0 + t * (y1 - y0)).max(0.0)
    }
}

/// Canonical 25-band UV-to-radio broadband filter definitions with physical
/// passband bounds `[lambda_min_um, lambda_max_um]` for response-weighted
/// photon-counting integration.
struct FilterDef {
    band: &'static str,
    facility: &'static str,
    regime: &'static str,
    lambda_eff_um: f64,
    lambda_min_um: f64,
    lambda_max_um: f64,
}

const PHOTOMETRY_FILTERS: &[FilterDef] = &[
    FilterDef { band: "FUV", facility: "GALEX", regime: "UV", lambda_eff_um: 0.153, lambda_min_um: 0.134, lambda_max_um: 0.179 },
    FilterDef { band: "NUV", facility: "GALEX", regime: "UV", lambda_eff_um: 0.231, lambda_min_um: 0.177, lambda_max_um: 0.283 },
    FilterDef { band: "u", facility: "SDSS", regime: "Optical", lambda_eff_um: 0.355, lambda_min_um: 0.305, lambda_max_um: 0.398 },
    FilterDef { band: "g", facility: "SDSS", regime: "Optical", lambda_eff_um: 0.477, lambda_min_um: 0.401, lambda_max_um: 0.550 },
    FilterDef { band: "r", facility: "SDSS", regime: "Optical", lambda_eff_um: 0.623, lambda_min_um: 0.555, lambda_max_um: 0.695 },
    FilterDef { band: "i", facility: "SDSS", regime: "Optical", lambda_eff_um: 0.762, lambda_min_um: 0.690, lambda_max_um: 0.844 },
    FilterDef { band: "z", facility: "SDSS", regime: "Optical", lambda_eff_um: 0.913, lambda_min_um: 0.828, lambda_max_um: 1.020 },
    FilterDef { band: "J", facility: "2MASS", regime: "NIR", lambda_eff_um: 1.250, lambda_min_um: 1.110, lambda_max_um: 1.390 },
    FilterDef { band: "H", facility: "2MASS", regime: "NIR", lambda_eff_um: 1.650, lambda_min_um: 1.480, lambda_max_um: 1.820 },
    FilterDef { band: "Ks", facility: "2MASS", regime: "NIR", lambda_eff_um: 2.160, lambda_min_um: 1.970, lambda_max_um: 2.350 },
    FilterDef { band: "W1", facility: "WISE", regime: "MIR", lambda_eff_um: 3.368, lambda_min_um: 2.800, lambda_max_um: 3.900 },
    FilterDef { band: "W2", facility: "WISE", regime: "MIR", lambda_eff_um: 4.618, lambda_min_um: 4.000, lambda_max_um: 5.300 },
    FilterDef { band: "W3", facility: "WISE", regime: "MIR", lambda_eff_um: 12.082, lambda_min_um: 7.400, lambda_max_um: 16.600 },
    FilterDef { band: "W4", facility: "WISE", regime: "MIR", lambda_eff_um: 22.194, lambda_min_um: 19.500, lambda_max_um: 26.000 },
    FilterDef { band: "PACS 70", facility: "Herschel", regime: "FIR", lambda_eff_um: 70.0, lambda_min_um: 60.0, lambda_max_um: 85.0 },
    FilterDef { band: "PACS 100", facility: "Herschel", regime: "FIR", lambda_eff_um: 100.0, lambda_min_um: 85.0, lambda_max_um: 125.0 },
    FilterDef { band: "PACS 160", facility: "Herschel", regime: "FIR", lambda_eff_um: 160.0, lambda_min_um: 125.0, lambda_max_um: 210.0 },
    FilterDef { band: "SPIRE 250", facility: "Herschel", regime: "Sub-mm", lambda_eff_um: 250.0, lambda_min_um: 205.0, lambda_max_um: 295.0 },
    FilterDef { band: "SPIRE 350", facility: "Herschel", regime: "Sub-mm", lambda_eff_um: 350.0, lambda_min_um: 290.0, lambda_max_um: 415.0 },
    FilterDef { band: "SPIRE 500", facility: "Herschel", regime: "Sub-mm", lambda_eff_um: 500.0, lambda_min_um: 410.0, lambda_max_um: 610.0 },
    FilterDef { band: "ALMA B7", facility: "ALMA", regime: "Sub-mm", lambda_eff_um: 870.0, lambda_min_um: 810.0, lambda_max_um: 930.0 },
    FilterDef { band: "ALMA B6", facility: "ALMA", regime: "Sub-mm", lambda_eff_um: 1250.0, lambda_min_um: 1130.0, lambda_max_um: 1370.0 },
    FilterDef { band: "VLA 10 GHz", facility: "VLA", regime: "Radio", lambda_eff_um: 29_979.2, lambda_min_um: 24_983.0, lambda_max_um: 37_474.0 },
    FilterDef { band: "VLA 3 GHz", facility: "VLA", regime: "Radio", lambda_eff_um: 99_930.8, lambda_min_um: 74_948.0, lambda_max_um: 149_896.0 },
    FilterDef { band: "VLA 1.4 GHz", facility: "VLA", regime: "Radio", lambda_eff_um: 214_137.5, lambda_min_um: 166_551.0, lambda_max_um: 299_792.0 },
];

/// Smooth flat-topped super-Gaussian filter transmission curve `T(lambda)` over
/// `[f.lambda_min_um, f.lambda_max_um]`, vanishing outside the passband.
#[cfg(test)]
fn filter_transmission(lam: f64, f: &FilterDef) -> f64 {
    if lam <= f.lambda_min_um || lam >= f.lambda_max_um {
        return 0.0;
    }
    let half_w = 0.5 * (f.lambda_max_um - f.lambda_min_um);
    if half_w <= 0.0 {
        return 0.0;
    }
    let mid = 0.5 * (f.lambda_min_um + f.lambda_max_um);
    let u = (lam - mid) / (0.78 * half_w);
    (-0.5 * u.powi(4)).exp()
}

/// Evaluate log-log/linear interpolation at precomputed `(idx, t)` bracket from `lam_obs`.
#[inline]
fn eval_interp_at(ys: &[f64], idx: usize, t: f64, clamped_lo: bool, clamped_hi: bool) -> f64 {
    if ys.is_empty() {
        return 0.0;
    }
    if clamped_lo {
        return ys[0];
    }
    if clamped_hi {
        return ys[ys.len() - 1];
    }
    let y0 = ys[idx - 1];
    let y1 = ys[idx];
    if y0 > 0.0 && y1 > 0.0 {
        (y0.ln() + t * (y1.ln() - y0.ln())).exp()
    } else {
        y0 + t * (y1 - y0)
    }
}

/// Photon-counting response-weighted broadband flux density fused across 5 SED components:
/// uses a monotonic upward cursor on `lam_obs`, precomputed `ln_lam_obs`, and hoisted filter geometry.
fn integrate_bandpass_5(
    lam_obs: &[f64],
    ln_lam_obs: &[f64],
    seds: [&[f64]; 5],
    f: &FilterDef,
) -> [f64; 5] {
    const N_QUAD: usize = 64;
    let half_w = 0.5 * (f.lambda_max_um - f.lambda_min_um);
    if half_w <= 0.0 {
        return [
            interp_grid(lam_obs, seds[0], f.lambda_eff_um).max(0.0),
            interp_grid(lam_obs, seds[1], f.lambda_eff_um).max(0.0),
            interp_grid(lam_obs, seds[2], f.lambda_eff_um).max(0.0),
            interp_grid(lam_obs, seds[3], f.lambda_eff_um).max(0.0),
            interp_grid(lam_obs, seds[4], f.lambda_eff_um).max(0.0),
        ];
    }
    let mid = 0.5 * (f.lambda_min_um + f.lambda_max_um);
    let inv_scale = 1.0 / (0.78 * half_w);
    let ln_min = f.lambda_min_um.ln();
    let ln_max = f.lambda_max_um.ln();
    let d_ln = (ln_max - ln_min) / (N_QUAD as f64);
    let last = lam_obs.len().saturating_sub(1);

    let mut nums = [0.0_f64; 5];
    let mut den = 0.0_f64;
    let mut cursor = lam_obs
        .partition_point(|&x| x < f.lambda_min_um)
        .clamp(1, last.max(1));
    let mut cached_idx = 0usize;
    let mut cached_ln_x0 = 0.0_f64;
    let mut cached_inv_dln_x = 0.0_f64;

    for i in 0..=N_QUAD {
        let w_trap = if i == 0 || i == N_QUAD { 0.5 } else { 1.0 };
        let ln_lam = ln_min + (i as f64) * d_ln;
        let lam = ln_lam.exp();
        if lam <= f.lambda_min_um || lam >= f.lambda_max_um {
            continue;
        }
        let u = (lam - mid) * inv_scale;
        let u2 = u * u;
        let t_val = (-0.5 * (u2 * u2)).exp();
        if t_val > 0.0 {
            let clamped_lo = lam <= lam_obs[0];
            let clamped_hi = lam >= lam_obs[last];
            let (idx, t) = if clamped_lo || clamped_hi {
                (1, 0.0)
            } else {
                while cursor < last && lam_obs[cursor] < lam {
                    cursor += 1;
                }
                if cursor != cached_idx {
                    let x0 = lam_obs[cursor - 1];
                    let x1 = lam_obs[cursor];
                    cached_idx = cursor;
                    cached_ln_x0 = ln_lam_obs[cursor - 1];
                    cached_inv_dln_x = if (x1 - x0).abs() > 0.0 {
                        1.0 / (ln_lam_obs[cursor] - cached_ln_x0)
                    } else {
                        0.0
                    };
                }
                let t = ((ln_lam - cached_ln_x0) * cached_inv_dln_x).clamp(0.0, 1.0);
                (cursor, t)
            };
            let weight = w_trap * t_val * d_ln;
            for k in 0..5 {
                let f_val = eval_interp_at(seds[k], idx, t, clamped_lo, clamped_hi);
                nums[k] += f_val * weight;
            }
            den += weight;
        }
    }
    if den > 0.0 {
        let inv_den = 1.0 / den;
        [
            (nums[0] * inv_den).max(0.0),
            (nums[1] * inv_den).max(0.0),
            (nums[2] * inv_den).max(0.0),
            (nums[3] * inv_den).max(0.0),
            (nums[4] * inv_den).max(0.0),
        ]
    } else {
        [
            interp_grid(lam_obs, seds[0], f.lambda_eff_um).max(0.0),
            interp_grid(lam_obs, seds[1], f.lambda_eff_um).max(0.0),
            interp_grid(lam_obs, seds[2], f.lambda_eff_um).max(0.0),
            interp_grid(lam_obs, seds[3], f.lambda_eff_um).max(0.0),
            interp_grid(lam_obs, seds[4], f.lambda_eff_um).max(0.0),
        ]
    }
}

/// Photon-counting response-weighted broadband flux density:
/// `<F_nu> = int F_nu(lambda) T(lambda) (dlambda / lambda) / int T(lambda) (dlambda / lambda)`.
#[cfg(test)]
fn integrate_bandpass_fnu(lam_obs: &[f64], fnu: &[f64], f: &FilterDef) -> f64 {
    const N_QUAD: usize = 64;
    let ln_min = f.lambda_min_um.ln();
    let ln_max = f.lambda_max_um.ln();
    let d_ln = (ln_max - ln_min) / (N_QUAD as f64);

    let mut num = 0.0;
    let mut den = 0.0;
    for i in 0..=N_QUAD {
        let w_trap = if i == 0 || i == N_QUAD { 0.5 } else { 1.0 };
        let lam = (ln_min + (i as f64) * d_ln).exp();
        let t_val = filter_transmission(lam, f);
        if t_val > 0.0 {
            let f_val = interp_grid(lam_obs, fnu, lam);
            // dlambda / lambda = d(ln lambda)
            let weight = w_trap * t_val * d_ln;
            num += f_val * weight;
            den += weight;
        }
    }
    if den > 0.0 {
        (num / den).max(0.0)
    } else {
        interp_grid(lam_obs, fnu, f.lambda_eff_um).max(0.0)
    }
}

/// Build a piecewise SFH time-edge grid in `[0, age_gyr]` that explicitly resolves
/// both the birth-cloud escape window `[age_gyr - t_esc_gyr, age_gyr]` and the
/// 100 Myr SFR averaging window `[age_gyr - 0.1, age_gyr]`.
fn build_sfh_time_edges(age_gyr: f64, t_esc_gyr: f64) -> Vec<f64> {
    let t_bc_start = (age_gyr - t_esc_gyr).max(0.0);
    let t_100_start = (age_gyr - 0.1).max(0.0);

    let mut breakpoints = vec![0.0, age_gyr];
    if t_bc_start > 1.0e-7 && t_bc_start < age_gyr - 1.0e-7 {
        breakpoints.push(t_bc_start);
    }
    if t_100_start > 1.0e-7 && t_100_start < age_gyr - 1.0e-7 {
        breakpoints.push(t_100_start);
    }
    breakpoints.sort_by(|a, b| a.total_cmp(b));
    breakpoints.dedup_by(|a, b| (*a - *b).abs() < 1.0e-7);

    let mut edges = vec![0.0];
    for pair in breakpoints.windows(2) {
        let a = pair[0];
        let b = pair[1];
        let span = b - a;
        if span <= 0.0 {
            continue;
        }
        let n_seg = if (b - age_gyr).abs() < 1.0e-7 && t_esc_gyr > 0.0 {
            24usize
        } else if span <= 0.15 {
            16usize
        } else {
            80usize
        };
        for j in 1..=n_seg {
            edges.push(a + span * (j as f64) / (n_seg as f64));
        }
    }
    edges
}

/// Run the native Rust analytical GalaPy-inspired panchromatic SED preview model.
pub fn run_galapy_toolkit(req: &GalapyToolkitRequest) -> Result<GalapyToolkitResult, String> {
    validate_galapy_request(req)?;

    // 1. Sample and integrate the Star Formation History on a boundary-aligned grid
    //    that resolves both the birth-cloud escape window (t_esc) and the 100 Myr SFR window.
    let t_esc_gyr = req.t_esc_myr * 1.0e-3;
    let t_bc_start = (req.age_gyr - t_esc_gyr).max(0.0);
    let t_edges = build_sfh_time_edges(req.age_gyr, t_esc_gyr);
    let n_bins = t_edges.len().saturating_sub(1);

    let mut sfh_curve = Vec::with_capacity(n_bins + 1);
    let mut formed_mass_msun = 0.0;
    let mut surviving_mass_msun = 0.0;
    let mut age_weighted_sum = 0.0;
    let mut mass_last_100myr = 0.0;
    let mut dt_last_100myr_yr = 0.0;

    // Bin weights for CSP synthesis: (ssp_age_gyr, dm_formed_msun, is_young_bc)
    let mut age_bins: Vec<(f64, f64, bool)> = Vec::with_capacity(n_bins);

    sfh_curve.push(GalapySfhPoint {
        age_gyr: 0.0,
        sfr_msun_yr: evaluate_sfh(
            req.sfh_kind,
            0.0,
            req.tau_star_gyr,
            req.psi_max_msun_yr,
            req.sigma_lognormal,
        ),
        cumulative_mass_msun: 0.0,
    });

    for pair in t_edges.windows(2) {
        let t_start = pair[0];
        let t_end = pair[1];
        let dt_gyr = t_end - t_start;
        let dt_yr = dt_gyr * 1.0e9;
        let t_mid = 0.5 * (t_start + t_end);
        let sfr_mid = evaluate_sfh(
            req.sfh_kind,
            t_mid,
            req.tau_star_gyr,
            req.psi_max_msun_yr,
            req.sigma_lognormal,
        );
        let sfr_end = evaluate_sfh(
            req.sfh_kind,
            t_end,
            req.tau_star_gyr,
            req.psi_max_msun_yr,
            req.sigma_lognormal,
        );
        let dm = sfr_mid * dt_yr;
        let ssp_age = (req.age_gyr - t_mid).max(1.0e-4);
        let surv = dm * surviving_fraction(ssp_age);

        formed_mass_msun += dm;
        surviving_mass_msun += surv;
        age_weighted_sum += surv * ssp_age;
        if ssp_age <= 0.1 + 1.0e-9 {
            mass_last_100myr += dm;
            dt_last_100myr_yr += dt_yr;
        }
        let is_young_bc = t_esc_gyr > 0.0 && t_mid >= t_bc_start;
        age_bins.push((ssp_age, dm, is_young_bc));

        sfh_curve.push(GalapySfhPoint {
            age_gyr: t_end,
            sfr_msun_yr: sfr_end,
            cumulative_mass_msun: surviving_mass_msun,
        });
    }

    let sfr_inst = evaluate_sfh(
        req.sfh_kind,
        req.age_gyr,
        req.tau_star_gyr,
        req.psi_max_msun_yr,
        req.sigma_lognormal,
    );
    let sfr_100myr = if dt_last_100myr_yr > 0.0 {
        mass_last_100myr / dt_last_100myr_yr
    } else {
        sfr_inst
    };
    let mw_age_gyr = if surviving_mass_msun > 0.0 {
        age_weighted_sum / surviving_mass_msun
    } else {
        req.age_gyr * 0.5
    };
    let ssfr_gyr_inv = if surviving_mass_msun > 0.0 {
        (sfr_100myr * 1.0e9) / surviving_mass_msun
    } else {
        0.0
    };

    // 2. Reuse cached rest-frame wavelength grid and synthesize unattenuated & attenuated stellar SED
    let wave_grid = cached_wavelength_grid();
    let lam_rest = &wave_grid.lam_rest;
    let nu_rest = &wave_grid.nu_rest;
    let planck_pre = &wave_grid.planck_pre;
    let n_lam = lam_rest.len();

    let mut lnu_stellar_unatt = vec![0.0; n_lam];
    let mut lnu_stellar_att = vec![0.0; n_lam];
    let mut lnu_abs_bc_vec = vec![0.0; n_lam];
    let mut lnu_abs_ism_vec = vec![0.0; n_lam];

    // Precompute age/metallicity-dependent SSP blackbody mixture parameters once per SFH age bin
    let ssp_cache: Vec<SspAgeCache> = age_bins
        .iter()
        .map(|&(ssp_age, dm, is_young)| SspAgeCache::new(ssp_age, dm, req.metallicity_z, is_young))
        .collect();

    for (k, &lam) in lam_rest.iter().enumerate() {
        if lam <= 30.0 {
            let mut ly = 0.0;
            let mut lo = 0.0;
            if lam >= 0.0912 {
                let nu_hz = nu_rest[k];
                let pre = planck_pre[k];
                let has_break = lam < 0.40;
                let break_smooth = if has_break {
                    1.0 / (1.0 + ((lam - 0.385) * (1.0 / 0.015)).exp())
                } else {
                    0.0
                };
                let lyman_edge = if lam < 0.10 {
                    ((lam - 0.0912) * (1.0 / 0.0088)).clamp(0.0, 1.0)
                } else {
                    1.0
                };
                for bin in &ssp_cache {
                    let contrib = bin.eval_lnu_unscaled(nu_hz, has_break, break_smooth, lyman_edge);
                    if bin.is_young {
                        ly += contrib;
                    } else {
                        lo += contrib;
                    }
                }
                ly *= pre;
                lo *= pre;
            }
            let (tau_bc, tau_ism) = charlot_fall_optical_depths(lam, req);
            let trans_bc = (-tau_bc).exp();
            let trans_ism = (-tau_ism).exp();

            let ly_after_bc = ly * trans_bc;
            let ly_att = ly_after_bc * trans_ism;
            let lo_att = lo * trans_ism;

            let igm = if req.include_igm {
                igm_transmission(lam, req.redshift)
            } else {
                1.0
            };

            lnu_stellar_unatt[k] = ly + lo;
            lnu_stellar_att[k] = (ly_att + lo_att) * igm;
            // Energy absorbed by dust (independent of foreground IGM absorption)
            lnu_abs_bc_vec[k] = (ly - ly_after_bc).max(0.0);
            lnu_abs_ism_vec[k] = ((ly_after_bc - ly_att) + (lo - lo_att)).max(0.0);
        }
    }

    let l_bol_unatt_lsun = integrate_over_nu(nu_rest, &lnu_stellar_unatt);
    let l_bol_att_lsun = integrate_over_nu(nu_rest, &lnu_stellar_att);
    let l_abs_bc_lsun = integrate_over_nu(nu_rest, &lnu_abs_bc_vec);
    let l_abs_ism_lsun = integrate_over_nu(nu_rest, &lnu_abs_ism_vec);
    let l_abs_total_lsun = l_abs_bc_lsun + l_abs_ism_lsun;

    // Effective V-band (0.55 um) and FUV (0.153 um) dust attenuation in magnitudes
    let calc_a_mag = |lam_target: f64| -> f64 {
        let u = interp_grid(lam_rest, &lnu_stellar_unatt, lam_target);
        let a = interp_grid(lam_rest, &lnu_stellar_att, lam_target);
        if u > 0.0 && a > 0.0 {
            (2.5 * (u / a).log10()).max(0.0)
        } else {
            0.0
        }
    };
    let a_v_eff_mag = calc_a_mag(0.55);
    let a_fuv_eff_mag = calc_a_mag(0.153);

    // 3. Energy-balanced Modified Blackbody (birth-cloud + diffuse ISM) + PAH FIR/sub-mm re-emission
    // Apply CMB heating floor T_eff = (T^(4+beta) + T_CMB(z)^(4+beta))^(1/(4+beta))
    let t_cmb_z = T_CMB_0_K * (1.0 + req.redshift);
    let t_bc_eff = (req.t_dust_bc_k.powf(4.0 + req.beta_bc)
        + t_cmb_z.powf(4.0 + req.beta_bc))
    .powf(1.0 / (4.0 + req.beta_bc));
    let t_ism_eff = (req.t_dust_ism_k.powf(4.0 + req.beta_ism)
        + t_cmb_z.powf(4.0 + req.beta_ism))
    .powf(1.0 / (4.0 + req.beta_ism));

    let inv_nu_ref = 100.0 / C_UM_S; // 1 / (100 um reference frequency)
    let inv_kt_bc = H_OVER_KB / t_bc_eff.max(2.7255);
    let inv_kt_ism = H_OVER_KB / t_ism_eff.max(2.7255);
    let mut lnu_dust_bc = vec![0.0; n_lam];
    let mut lnu_dust_ism = vec![0.0; n_lam];
    let mut lnu_pah = vec![0.0; n_lam];

    for (k, &lam) in lam_rest.iter().enumerate() {
        if lam >= 1.5 {
            let nu = nu_rest[k];
            let pre = planck_pre[k];
            let ln_ratio = (nu * inv_nu_ref).ln();
            lnu_dust_bc[k] = (req.beta_bc * ln_ratio).exp() * planck_b_nu_fast(nu, pre, inv_kt_bc);
            lnu_dust_ism[k] =
                (req.beta_ism * ln_ratio).exp() * planck_b_nu_fast(nu, pre, inv_kt_ism);
        }
        lnu_pah[k] = pah_drude_template(lam);
    }

    let int_mbb_bc = integrate_over_nu(nu_rest, &lnu_dust_bc);
    let int_mbb_ism = integrate_over_nu(nu_rest, &lnu_dust_ism);
    let int_pah = integrate_over_nu(nu_rest, &lnu_pah);

    let l_dust_bc_target = l_abs_bc_lsun;
    let l_pah_target = l_abs_ism_lsun * req.f_pah;
    let l_dust_ism_target = l_abs_ism_lsun * (1.0 - req.f_pah);

    let scale_bc = if int_mbb_bc > 0.0 {
        l_dust_bc_target / int_mbb_bc
    } else {
        0.0
    };
    let scale_ism = if int_mbb_ism > 0.0 {
        l_dust_ism_target / int_mbb_ism
    } else {
        0.0
    };
    let scale_pah = if int_pah > 0.0 {
        l_pah_target / int_pah
    } else {
        0.0
    };

    for k in 0..n_lam {
        lnu_dust_bc[k] *= scale_bc;
        lnu_dust_ism[k] *= scale_ism;
        lnu_pah[k] *= scale_pah;
    }

    let l_dust_bc_lsun = integrate_over_nu(nu_rest, &lnu_dust_bc);
    let l_dust_ism_lsun = integrate_over_nu(nu_rest, &lnu_dust_ism);
    let l_pah_lsun = integrate_over_nu(nu_rest, &lnu_pah);
    let l_ir_total_lsun = l_dust_bc_lsun + l_dust_ism_lsun + l_pah_lsun;

    let energy_balance_ratio = if l_abs_total_lsun > 0.0 {
        l_ir_total_lsun / l_abs_total_lsun
    } else {
        1.0
    };
    let energy_balance_rel_err = (energy_balance_ratio - 1.0).abs();

    // Dust mass estimate from optically-thin 850 um luminosity:
    // M_dust = L_nu(850 um) / (4 * pi * kappa_850 * B_nu(850 um, T_ISM))
    let nu_850 = C_UM_S / 850.0;
    let lnu_850_lsun_hz = interp_grid(lam_rest, &lnu_dust_ism, 850.0)
        + interp_grid(lam_rest, &lnu_dust_bc, 850.0);
    let lnu_850_cgs = lnu_850_lsun_hz * L_SUN_ERG_S;
    let b_850 = planck_b_nu(nu_850, t_ism_eff);
    let kappa_850_cgs = 0.77; // cm^2 / g (0.077 m^2 / kg)
    let m_sun_g = crate::cosmology::MSUN_G;
    let dust_mass_msun = if b_850 > 0.0 {
        (lnu_850_cgs / (4.0 * PI * kappa_850_cgs * b_850) / m_sun_g).max(0.0)
    } else {
        0.0
    };

    // 4. Thermal Free-Free + Non-Thermal Synchrotron Radio Continuum
    let mut lnu_radio_ff = vec![0.0; n_lam];
    let mut lnu_radio_sync = vec![0.0; n_lam];
    let sfr_radio = sfr_100myr.max(0.01 * sfr_inst);
    let nu_1p4 = 1.4e9; // 1.4 GHz
    // Calibrated in L_sun / Hz (1 erg/s/Hz = 1/L_SUN_ERG_S L_sun/Hz)
    let l_ff_1p4_cgs = 2.17e27 * sfr_radio;
    let l_sync_1p4_cgs = 1.57e28 * sfr_radio * 10.0_f64.powf(-req.q_ir_offset);

    if req.include_radio && sfr_radio > 0.0 {
        let te_k = 1.0e4;
        let inv_nu_1p4 = 1.0 / nu_1p4;
        let inv_l_sun = 1.0 / L_SUN_ERG_S;
        let l_ff_1p4_lsun = l_ff_1p4_cgs * inv_l_sun;
        let l_sync_1p4_lsun = l_sync_1p4_cgs * inv_l_sun;
        let neg_h_over_kte = -H_CGS / (K_B_CGS * te_k);
        let inv_8e10 = 1.0 / 8.0e10;
        for (k, &nu) in nu_rest.iter().enumerate() {
            if nu < 5.0e12 {
                let nu_ratio = nu * inv_nu_1p4;
                // Thermal free-free: nu^-0.1 * exp(-h nu / k_B T_e)
                let cutoff_ff = (neg_h_over_kte * nu).exp();
                lnu_radio_ff[k] = (l_ff_1p4_lsun * nu_ratio.powf(-0.1) * cutoff_ff).max(0.0);

                // Non-thermal synchrotron: nu^(-alpha_sync) with high-frequency aging above 50 GHz
                let aging = (-(nu * inv_8e10).powf(0.7)).exp();
                lnu_radio_sync[k] =
                    (l_sync_1p4_lsun * nu_ratio.powf(-req.alpha_sync) * aging).max(0.0);
            }
        }
    }

    let l_ff_1p4_w_hz = if req.include_radio {
        l_ff_1p4_cgs * 1.0e-7
    } else {
        0.0
    };
    let l_sync_1p4_w_hz = if req.include_radio {
        l_sync_1p4_cgs * 1.0e-7
    } else {
        0.0
    };
    let l_radio_1p4ghz_w_hz = l_ff_1p4_w_hz + l_sync_1p4_w_hz;
    let radio_ff_fraction_1p4ghz = if l_radio_1p4ghz_w_hz > 0.0 {
        l_ff_1p4_w_hz / l_radio_1p4ghz_w_hz
    } else {
        0.0
    };
    let q_ir = if l_ir_total_lsun > 0.0 && l_radio_1p4ghz_w_hz > 0.0 {
        let l_ir_watts = l_ir_total_lsun * L_SUN_ERG_S * 1.0e-7;
        (l_ir_watts / (3.75e12 * l_radio_1p4ghz_w_hz)).log10()
    } else {
        0.0
    };

    // 5. Convert rest-frame L_nu (L_sun / Hz) to observed-frame F_nu (mJy)
    let dl_mpc = luminosity_distance_mpc(req.redshift);
    let dl_cm = dl_mpc * MPC_CM;
    let flux_factor = (1.0 + req.redshift) * L_SUN_ERG_S / (4.0 * PI * dl_cm * dl_cm * MJY_CGS);

    let mut sed = Vec::with_capacity(n_lam);
    let mut lam_obs_vec = Vec::with_capacity(n_lam);
    let mut fnu_total_vec = Vec::with_capacity(n_lam);
    let mut fnu_star_vec = Vec::with_capacity(n_lam);
    let mut fnu_dust_vec = Vec::with_capacity(n_lam);
    let mut fnu_pah_vec = Vec::with_capacity(n_lam);
    let mut fnu_radio_vec = Vec::with_capacity(n_lam);

    for k in 0..n_lam {
        let l_r = lam_rest[k];
        let l_o = l_r * (1.0 + req.redshift);
        let nu = nu_rest[k];

        let f_star_unatt = lnu_stellar_unatt[k] * flux_factor;
        let f_star_att = lnu_stellar_att[k] * flux_factor;
        let f_dust_bc = lnu_dust_bc[k] * flux_factor;
        let f_dust_ism = lnu_dust_ism[k] * flux_factor;
        let f_pah = lnu_pah[k] * flux_factor;
        let f_radio_ff = lnu_radio_ff[k] * flux_factor;
        let f_radio_sync = lnu_radio_sync[k] * flux_factor;
        let f_total = f_star_att + f_dust_bc + f_dust_ism + f_pah + f_radio_ff + f_radio_sync;

        let nu_l_unatt = nu * lnu_stellar_unatt[k];
        let nu_l_att = nu * lnu_stellar_att[k];
        let nu_l_dust = nu * (lnu_dust_bc[k] + lnu_dust_ism[k] + lnu_pah[k]);
        let nu_l_radio = nu * (lnu_radio_ff[k] + lnu_radio_sync[k]);
        let nu_l_total = nu_l_att + nu_l_dust + nu_l_radio;

        lam_obs_vec.push(l_o);
        fnu_total_vec.push(f_total);
        fnu_star_vec.push(f_star_att);
        fnu_dust_vec.push(f_dust_bc + f_dust_ism);
        fnu_pah_vec.push(f_pah);
        fnu_radio_vec.push(f_radio_ff + f_radio_sync);

        sed.push(GalapySedPoint {
            lambda_rest_um: l_r,
            lambda_obs_um: l_o,
            nu_rest_hz: nu,
            fnu_total_mjy: f_total,
            fnu_stellar_unatt_mjy: f_star_unatt,
            fnu_stellar_att_mjy: f_star_att,
            fnu_dust_bc_mjy: f_dust_bc,
            fnu_dust_ism_mjy: f_dust_ism,
            fnu_pah_mjy: f_pah,
            fnu_radio_ff_mjy: f_radio_ff,
            fnu_radio_sync_mjy: f_radio_sync,
            nu_lnu_total_lsun: nu_l_total,
            nu_lnu_stellar_unatt_lsun: nu_l_unatt,
            nu_lnu_stellar_att_lsun: nu_l_att,
            nu_lnu_dust_total_lsun: nu_l_dust,
            nu_lnu_radio_total_lsun: nu_l_radio,
        });
    }

    // 6. Compute 25-band UV-to-radio broadband photometry in observed frame
    //    via fused photon-counting filter response integration over each passband.
    let ln_lam_obs_vec: Vec<f64> = lam_obs_vec.iter().map(|&l| l.ln()).collect();
    let mut photometry = Vec::with_capacity(PHOTOMETRY_FILTERS.len());
    let sed_slices: [&[f64]; 5] = [
        &fnu_total_vec,
        &fnu_star_vec,
        &fnu_dust_vec,
        &fnu_pah_vec,
        &fnu_radio_vec,
    ];
    for f in PHOTOMETRY_FILTERS {
        let [f_tot, f_st, f_du, f_pa, f_ra] =
            integrate_bandpass_5(&lam_obs_vec, &ln_lam_obs_vec, sed_slices, f);

        let dominant = if f_ra >= f_du && f_ra >= f_st && f_ra >= f_pa && f_ra > 0.0 {
            "Radio"
        } else if f_pa >= f_du && f_pa >= f_st && f_pa > 0.0 {
            "PAH"
        } else if f_du >= f_st && f_du > 0.0 {
            "Dust MBB"
        } else {
            "Stellar"
        };

        let ab_mag = if f_tot > 1.0e-18 {
            (-2.5 * (f_tot / AB_ZP_MJY).log10()).clamp(-30.0, 50.0)
        } else {
            50.0
        };

        photometry.push(GalapyPhotometryBand {
            band: f.band.to_string(),
            facility: f.facility.to_string(),
            regime: f.regime.to_string(),
            lambda_eff_um: f.lambda_eff_um,
            fnu_mjy: f_tot,
            ab_mag,
            dominant_component: dominant.to_string(),
        });
    }

    let absorbed_fraction = if l_bol_unatt_lsun > 0.0 {
        (l_abs_total_lsun / l_bol_unatt_lsun).clamp(0.0, 1.0)
    } else {
        0.0
    };

    let summary = GalapySummary {
        redshift: req.redshift,
        luminosity_distance_mpc: dl_mpc,
        sfh_label: req.sfh_kind.label().to_string(),
        stellar_mass_msun: surviving_mass_msun,
        log10_stellar_mass: if surviving_mass_msun > 0.0 {
            surviving_mass_msun.log10()
        } else {
            0.0
        },
        formed_mass_msun,
        sfr_inst_msun_yr: sfr_inst,
        sfr_100myr_msun_yr: sfr_100myr,
        ssfr_gyr_inv,
        mass_weighted_age_gyr: mw_age_gyr,
        l_bol_unatt_lsun,
        l_bol_att_lsun,
        l_abs_bc_lsun,
        l_abs_ism_lsun,
        l_abs_total_lsun,
        l_ir_total_lsun,
        l_dust_bc_lsun,
        l_dust_ism_lsun,
        l_pah_lsun,
        energy_balance_ratio,
        energy_balance_rel_err,
        absorbed_fraction,
        a_v_eff_mag,
        a_fuv_eff_mag,
        dust_mass_msun,
        log10_dust_mass: if dust_mass_msun > 0.0 {
            dust_mass_msun.log10()
        } else {
            0.0
        },
        t_dust_bc_eff_k: t_bc_eff,
        t_dust_ism_eff_k: t_ism_eff,
        l_radio_1p4ghz_w_hz,
        radio_ff_fraction_1p4ghz,
        q_ir,
    };

    Ok(GalapyToolkitResult {
        preset_id: req.preset_id.clone(),
        engine_used: "cgs-core native Rust analytical panchromatic SED preview".to_string(),
        request: req.clone(),
        summary,
        sfh_curve,
        sed,
        photometry,
        presets: galapy_presets(),
        run_galapy_py: generate_galapy_python_script(req),
        bibtex: galapy_bibtex().to_string(),
    })
}

/// Generate a canonical, reproducible `run_galapy.py` script using `TommasoRonconi/galapy`.
/// Preserves all HaloSight native model parameters (SFH, metallicity, Charlot & Fall dust,
/// UV 2175 A bump, MBB + PAH, radio synchrotron index / q_IR offset, and IGM transmission).
pub fn generate_galapy_python_script(req: &GalapyToolkitRequest) -> String {
    let sfh_model = match req.sfh_kind {
        GalapySfhKind::InSitu => "insitu",
        GalapySfhKind::DelayedExponential => "delayedexp",
        GalapySfhKind::LogNormal => "lognormal",
    };
    let sfh_sigma_line = if matches!(req.sfh_kind, GalapySfhKind::LogNormal) {
        format!("    \"sfh.sigma\": {:.4},\n", req.sigma_lognormal)
    } else {
        String::new()
    };
    format!(
        r#"#!/usr/bin/env python3
"""Canonical GalaPy panchromatic UV-to-radio SED script generated by HaloSight.

Preset: {preset_id}
Requires: pip install galapy-fit astropy numpy
Docs: https://galapy.readthedocs.io/
"""
import numpy as np
from galapy.Galaxy import GXY

# Full HaloSight request parameters preserved for exact reproducibility
HALOSIGHT_PARAMS = {{
    "preset_id": "{preset_id}",
    "sfh_kind": "{sfh_kind}",
    "age_gyr": {age_gyr:.6},
    "tau_star_gyr": {tau_star_gyr:.6},
    "psi_max_msun_yr": {psi_max:.4},
    "sigma_lognormal": {sigma_lognormal:.4},
    "metallicity_z": {metallicity_z:.5},
    "redshift": {redshift:.4},
    "t_esc_myr": {t_esc_myr:.3},
    "tau_v_bc": {tau_v_bc:.4},
    "tau_v_ism": {tau_v_ism:.4},
    "slope_bc": {slope_bc:.3},
    "slope_ism": {slope_ism:.3},
    "uv_bump_amp": {uv_bump_amp:.4},
    "t_dust_bc_k": {t_bc:.2},
    "t_dust_ism_k": {t_ism:.2},
    "beta_bc": {beta_bc:.3},
    "beta_ism": {beta_ism:.3},
    "f_pah": {f_pah:.4},
    "include_radio": {include_radio_py},
    "alpha_sync": {alpha_sync:.4},
    "q_ir_offset": {q_ir_offset:.4},
    "include_igm": {include_igm_py},
}}

# Initialize GalaPy galaxy model (Ronconi et al. 2024, A&A, 685, A161)
gxy = GXY(
    age={age_yr:.4e},           # Galaxy age [yr]
    redshift={redshift:.4},
    sfh={{"model": "{sfh_model}"}},
    ism={{"f_MC": 0.5, "tau_esc": {t_esc_yr:.4e}}},
    synchrotron={include_radio_py},
    igm={include_igm_py},
)

# Configure SFH, metallicity, Charlot & Fall (2000) dust attenuation, MBB/PAH dust, and radio
params = {{
    "galaxy.age": {age_yr:.4e},
    "galaxy.redshift": {redshift:.4},
    "sfh.psi_max": {psi_max:.4},
    "sfh.tau_star": {tau_star_yr:.4e},
{sfh_sigma_line}    "sfh.Z_star": {metallicity_z:.5},
    "ism.f_PAH": {f_pah:.4},
    "mc.tau_V": {tau_v_bc:.4},
    "mc.delta": {slope_bc:.3},
    "mc.T_dust": {t_bc:.2},
    "mc.beta": {beta_bc:.3},
    "dd.tau_V": {tau_v_ism:.4},
    "dd.delta": {slope_ism:.3},
    "dd.uv_bump_amp": {uv_bump_amp:.4},
    "dd.T_dust": {t_ism:.2},
    "dd.beta": {beta_ism:.3},
    "syn.alpha_syn": {alpha_sync:.4},
    "syn.q_ir_offset": {q_ir_offset:.4},
}}
# Forward all parameters recognized by the installed galapy-fit version
supported = set(getattr(gxy, "par_keys", params.keys()))
gxy.set_parameters(**{{k: v for k, v in params.items() if k in supported}})

# Evaluate panchromatic UV-to-radio SED (wavelength in Angstrom, flux in mJy)
wl_angstrom = gxy.wl(obs=True)
flux_mjy = gxy.get_SED()
print(f"Computed GalaPy SED: {{len(wl_angstrom)}} wavelength points, peak flux = {{np.nanmax(flux_mjy):.4g}} mJy")
"#,
        preset_id = req.preset_id,
        sfh_kind = req.sfh_kind.as_str(),
        age_gyr = req.age_gyr,
        tau_star_gyr = req.tau_star_gyr,
        age_yr = req.age_gyr * 1.0e9,
        redshift = req.redshift,
        sfh_model = sfh_model,
        t_esc_myr = req.t_esc_myr,
        t_esc_yr = req.t_esc_myr * 1.0e6,
        include_radio_py = if req.include_radio { "True" } else { "False" },
        include_igm_py = if req.include_igm { "True" } else { "False" },
        psi_max = req.psi_max_msun_yr,
        tau_star_yr = req.tau_star_gyr * 1.0e9,
        sfh_sigma_line = sfh_sigma_line,
        sigma_lognormal = req.sigma_lognormal,
        metallicity_z = req.metallicity_z,
        f_pah = req.f_pah,
        tau_v_bc = req.tau_v_bc,
        slope_bc = req.slope_bc,
        t_bc = req.t_dust_bc_k,
        beta_bc = req.beta_bc,
        tau_v_ism = req.tau_v_ism,
        slope_ism = req.slope_ism,
        uv_bump_amp = req.uv_bump_amp,
        t_ism = req.t_dust_ism_k,
        beta_ism = req.beta_ism,
        alpha_sync = req.alpha_sync,
        q_ir_offset = req.q_ir_offset,
    )
}

/// Canonical BibTeX entries for GalaPy & Charlot-Fall dust attenuation.
pub fn galapy_bibtex() -> &'static str {
    r#"@article{Ronconi2024galapy,
  author  = {{Ronconi}, T. and {Lapi}, A. and {Torsello}, M. and {Bressan}, A. and {Donevski}, D. and {Pantoni}, L. and {Behiri}, M. and {Boco}, L. and {Cimatti}, A. and {D'Amato}, Q. and {Danese}, L. and {Giulietti}, M. and {Perrotta}, F. and {Silva}, L. and {Talia}, M. and {Massardi}, M.},
  title   = {{GalaPy: A highly optimised C++/Python spectral modelling tool for galaxies}},
  journal = {Astronomy \& Astrophysics},
  year    = {2024},
  volume  = {685},
  pages   = {A161},
  doi     = {10.1051/0004-6361/202346978}
}

@article{Charlot2000dust,
  author  = {{Charlot}, St{\'e}phane and {Fall}, S. Michael},
  title   = {{A Simple Model for the Absorption of Starlight by Dust in Galaxies}},
  journal = {The Astrophysical Journal},
  year    = {2000},
  volume  = {539},
  number  = {2},
  pages   = {718--731},
  doi     = {10.1086/309250}
}"#
}

/// Interpreters the status probe tries, in order: `CGS_PYTHON` (when set and non-empty),
/// then `python3` and `python` on `PATH` (deduplicated).
fn galapy_probe_interpreters(cgs_python: Option<String>) -> Vec<String> {
    let mut list = Vec::with_capacity(3);
    if let Some(py) = cgs_python
        .map(|p| p.trim().to_string())
        .filter(|p| !p.is_empty())
    {
        list.push(py);
    }
    for fallback in ["python3", "python"] {
        if !list.iter().any(|existing| existing == fallback) {
            list.push(fallback.to_string());
        }
    }
    list
}

fn sanitize_probe_version(raw: &str) -> String {
    let trimmed = raw.trim();
    if !trimmed.is_empty()
        && trimmed.len() <= 48
        && !trimmed.contains('/')
        && !trimmed.contains('\\')
    {
        trimmed.to_string()
    } else {
        "installed".to_string()
    }
}

fn probe_galapy_interpreters(interpreters: &[String]) -> GalapyBridgeStatus {
    let probe_script = concat!(
        "import json\n",
        "res = {'galapy': None, 'astropy': False}\n",
        "try:\n",
        "    import galapy\n",
        "    res['galapy'] = getattr(galapy, '__version__', 'installed')\n",
        "except Exception:\n",
        "    pass\n",
        "try:\n",
        "    import astropy\n",
        "    res['astropy'] = True\n",
        "except Exception:\n",
        "    pass\n",
        "print(json.dumps(res))\n"
    );

    let mut galapy_ver: Option<String> = None;
    let mut astropy_ok = false;

    for bin in interpreters {
        let mut cmd = Command::new(bin);
        cmd.arg("-c").arg(probe_script);
        if let Ok(output) = crate::subprocess_probe::run_bounded_command_timeout(
            &mut cmd,
            PROBE_TIMEOUT,
            crate::subprocess_probe::DEFAULT_PROBE_MAX_STDOUT_BYTES,
            crate::subprocess_probe::DEFAULT_PROBE_MAX_STDERR_BYTES,
        ) {
            if output.status.success() {
                if let Ok(text) = std::str::from_utf8(&output.stdout) {
                    if let Ok(val) = serde_json::from_str::<serde_json::Value>(text.trim()) {
                        galapy_ver = val
                            .get("galapy")
                            .and_then(|v| v.as_str())
                            .map(sanitize_probe_version);
                        astropy_ok = val
                            .get("astropy")
                            .and_then(|v| v.as_bool())
                            .unwrap_or(false);
                        break;
                    }
                }
            }
        }
    }

    let python_galapy_available = galapy_ver.is_some();
    let active_engine = if python_galapy_available {
        "Native Rust Analytical Preview (local Python galapy detected for exported scripts)"
            .to_string()
    } else {
        "Native Rust Analytical Preview (built-in GalaPy-inspired SED model)".to_string()
    };
    let probe_notes = if let Some(ref v) = galapy_ver {
        format!(
            "Local Python galapy ({v}) detected for exported run_galapy.py scripts; interactive Run executes the built-in analytical Rust SED preview."
        )
    } else {
        "Interactive Run executes the built-in analytical Rust SED preview; optional local Python galapy not detected (install with pip install galapy-fit to run exported run_galapy.py)."
            .to_string()
    };

    GalapyBridgeStatus {
        toolkit: "galapy".to_string(),
        native_available: true,
        native_engine: "cgs-core::galapy_toolkit".to_string(),
        python_galapy_available,
        python_galapy_version: galapy_ver,
        python_astropy_available: astropy_ok,
        active_engine,
        install_command: "pip install galapy-fit astropy".to_string(),
        probe_notes,
    }
}

/// Safely probe optional local Python `galapy` and `astropy` packages via `subprocess_probe`.
/// Honors `CGS_PYTHON` before `PATH`, caches for 60 seconds, and never leaks host filesystem paths.
pub fn detect_local_galapy_bridge() -> GalapyBridgeStatus {
    let cache = BRIDGE_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cache.lock() {
        if let Some((ts, ref cached)) = *guard {
            if ts.elapsed() < BRIDGE_CACHE_TTL {
                return cached.clone();
            }
        }
    }

    let interpreters = galapy_probe_interpreters(std::env::var("CGS_PYTHON").ok());
    let status = probe_galapy_interpreters(&interpreters);

    if let Ok(mut guard) = cache.lock() {
        *guard = Some((Instant::now(), status.clone()));
    }
    status
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_highz_dsfg_satisfies_strict_energy_balance_and_finite_outputs() {
        let req = GalapyToolkitRequest::default();
        let res = run_galapy_toolkit(&req).expect("default galapy run should succeed");

        assert_eq!(res.preset_id, "highz_dsfg");
        assert!(res.sed.len() >= 200);
        assert_eq!(res.photometry.len(), 25);
        assert!(res.summary.stellar_mass_msun > 1.0e9);
        assert!(res.summary.l_ir_total_lsun > 1.0e11);
        assert!(
            res.summary.energy_balance_rel_err < 1.0e-5,
            "Energy balance error too large: {}",
            res.summary.energy_balance_rel_err
        );
        assert!(res.summary.a_v_eff_mag > 0.5);
        assert!(res.summary.a_fuv_eff_mag > res.summary.a_v_eff_mag);
        assert!(res.summary.q_ir > 1.5 && res.summary.q_ir < 4.0);

        for pt in &res.sed {
            assert!(pt.lambda_rest_um.is_finite() && pt.lambda_rest_um > 0.0);
            assert!(pt.fnu_total_mjy.is_finite() && pt.fnu_total_mjy >= 0.0);
            assert!(pt.nu_lnu_total_lsun.is_finite() && pt.nu_lnu_total_lsun >= 0.0);
        }
        for band in &res.photometry {
            assert!(band.fnu_mjy.is_finite() && band.fnu_mjy >= 0.0);
            assert!(band.ab_mag.is_finite());
        }
    }

    #[test]
    fn all_five_presets_and_three_sfh_kinds_run_cleanly() {
        let presets = galapy_presets();
        assert_eq!(presets.len(), 5);
        for p in presets {
            let res = run_galapy_toolkit(&p.request)
                .unwrap_or_else(|e| panic!("preset {} failed: {e}", p.id));
            assert!(res.summary.energy_balance_rel_err < 1.0e-5);
            assert!(res.summary.stellar_mass_msun.is_finite() && res.summary.stellar_mass_msun > 0.0);
            assert!(res.run_galapy_py.contains("from galapy.Galaxy import GXY"));
            assert!(res.bibtex.contains("Ronconi2024galapy"));
        }
    }

    #[test]
    fn zero_dust_gives_zero_ir_and_exact_stellar_preservation() {
        let req = GalapyToolkitRequest {
            tau_v_bc: 0.0,
            tau_v_ism: 0.0,
            include_igm: false,
            include_radio: false,
            ..Default::default()
        };
        let res = run_galapy_toolkit(&req).expect("dust-free run should succeed");

        assert_eq!(res.summary.l_abs_total_lsun, 0.0);
        assert_eq!(res.summary.l_ir_total_lsun, 0.0);
        assert_eq!(res.summary.a_v_eff_mag, 0.0);
        assert!((res.summary.l_bol_att_lsun - res.summary.l_bol_unatt_lsun).abs() < 1.0e-3);
        assert_eq!(res.summary.l_radio_1p4ghz_w_hz, 0.0);
    }

    #[test]
    fn validation_rejects_non_finite_and_out_of_bounds_inputs() {
        let bad = GalapyToolkitRequest {
            redshift: f64::NAN,
            ..Default::default()
        };
        assert!(validate_galapy_request(&bad).is_err());

        let bad2 = GalapyToolkitRequest {
            tau_v_bc: -1.0,
            ..Default::default()
        };
        assert!(validate_galapy_request(&bad2).is_err());

        let bad3 = GalapyToolkitRequest {
            preset_id: "bad;import os".to_string(),
            ..Default::default()
        };
        assert!(validate_galapy_request(&bad3).is_err());

        let bad4 = GalapyToolkitRequest {
            t_dust_bc_k: 500.0,
            ..Default::default()
        };
        assert!(validate_galapy_request(&bad4).is_err());
    }

    #[test]
    fn bridge_status_never_leaks_host_paths() {
        let status = detect_local_galapy_bridge();
        assert!(status.native_available);
        assert_eq!(status.toolkit, "galapy");
        let serialized = serde_json::to_string(&status).unwrap();
        assert!(
            !serialized.contains("/home/")
                && !serialized.contains("/Users/")
                && !serialized.contains("/usr/bin/")
        );
        assert!(
            !status.active_engine.to_ascii_lowercase().contains("dual-engine"),
            "active_engine must not claim Dual-Engine: {}",
            status.active_engine
        );
    }

    #[test]
    fn galapy_probe_interpreters_honors_cgs_python_first_and_deduplicates() {
        let with_custom = galapy_probe_interpreters(Some("  /opt/custom/bin/python3  ".to_string()));
        assert_eq!(
            with_custom,
            vec!["/opt/custom/bin/python3", "python3", "python"]
        );

        let with_py3 = galapy_probe_interpreters(Some("python3".to_string()));
        assert_eq!(with_py3, vec!["python3", "python"]);

        let with_blank = galapy_probe_interpreters(Some("   ".to_string()));
        assert_eq!(with_blank, vec!["python3", "python"]);

        let with_none = galapy_probe_interpreters(None);
        assert_eq!(with_none, vec!["python3", "python"]);
    }

    #[cfg(unix)]
    #[test]
    fn probe_galapy_interpreters_executes_cgs_python_shim_and_stays_honest() {
        use std::os::unix::fs::PermissionsExt;

        let tmp = std::env::temp_dir().join(format!(
            "cgs-galapy-probe-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp).unwrap();
        let shim = tmp.join("fake_cgs_python.sh");
        std::fs::write(
            &shim,
            "#!/bin/sh\necho '{\"galapy\": \"1.2.3\", \"astropy\": true}'\n",
        )
        .unwrap();
        let mut perms = std::fs::metadata(&shim).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&shim, perms).unwrap();

        let interpreters = galapy_probe_interpreters(Some(shim.to_string_lossy().into_owned()));
        let status = probe_galapy_interpreters(&interpreters);

        assert!(status.native_available);
        assert!(status.python_galapy_available);
        assert_eq!(status.python_galapy_version.as_deref(), Some("1.2.3"));
        assert!(status.python_astropy_available);
        assert!(
            !status.active_engine.to_ascii_lowercase().contains("dual-engine"),
            "must not claim Dual-Engine when Run is native Rust preview: {}",
            status.active_engine
        );
        assert!(
            status.probe_notes.contains("run_galapy.py"),
            "probe_notes should explain exported script vs interactive preview: {}",
            status.probe_notes
        );
        let serialized = serde_json::to_string(&status).unwrap();
        assert!(!serialized.contains(&tmp.to_string_lossy().to_string()));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn igm_transmission_shows_madau1995_lyman_series_steps_at_z3() {
        let z = 3.0;
        let t_above_lya = igm_transmission(0.130, z);
        let t_lya_only = igm_transmission(0.110, z); // between Ly-beta (0.1026) and Ly-alpha (0.1216)
        let t_lya_lyb = igm_transmission(0.100, z); // between Ly-gamma (0.0973) and Ly-beta (0.1026)
        let t_lya_lyb_lyg = igm_transmission(0.096, z); // between Ly-delta (0.0950) and Ly-gamma (0.0973)
        let t_all_four = igm_transmission(0.093, z); // between Lyman limit (0.0912) and Ly-delta (0.0950)
        let t_lyc = igm_transmission(0.085, z); // below Lyman limit (0.0912)

        assert_eq!(t_above_lya, 1.0);
        assert!(
            t_above_lya > t_lya_only
                && t_lya_only > t_lya_lyb
                && t_lya_lyb > t_lya_lyb_lyg
                && t_lya_lyb_lyg > t_all_four
                && t_all_four > t_lyc,
            "Expected strictly decreasing Madau (1995) transmission steps across Lyman series at z=3: above_lya={t_above_lya}, lya={t_lya_only}, lyb={t_lya_lyb}, lyg={t_lya_lyb_lyg}, lyd={t_all_four}, lyc={t_lyc}"
        );
        assert_eq!(igm_transmission(0.100, 0.0), 1.0);
    }

    #[test]
    fn old_spiral_resolves_birth_cloud_escape_timescale() {
        let mw = galapy_presets()
            .into_iter()
            .find(|p| p.id == "mw_spiral")
            .expect("mw_spiral preset must exist");
        let res = run_galapy_toolkit(&mw.request).expect("mw_spiral run should succeed");
        assert!(
            res.summary.l_abs_bc_lsun > 0.0,
            "mw_spiral (age=9 Gyr, t_esc=10 Myr) must resolve young birth-cloud absorption"
        );
        assert!(
            res.summary.l_dust_bc_lsun > 0.0,
            "mw_spiral must emit warm birth-cloud dust luminosity"
        );
        assert!(res.summary.energy_balance_rel_err < 1.0e-5);
    }

    #[test]
    fn python_script_preserves_all_model_parameters() {
        let mut req_a = GalapyToolkitRequest {
            sfh_kind: GalapySfhKind::LogNormal,
            sigma_lognormal: 0.35,
            metallicity_z: 0.005,
            uv_bump_amp: 0.2,
            alpha_sync: 0.65,
            q_ir_offset: -0.25,
            include_igm: false,
            ..Default::default()
        };
        let script_a = generate_galapy_python_script(&req_a);
        assert!(script_a.contains("0.3500"));
        assert!(script_a.contains("0.00500"));
        assert!(script_a.contains("0.2000"));
        assert!(script_a.contains("0.6500"));
        assert!(script_a.contains("-0.2500"));
        assert!(script_a.contains("igm=False"));

        req_a.sigma_lognormal = 1.25;
        let script_b = generate_galapy_python_script(&req_a);
        assert_ne!(script_a, script_b);
    }

    #[test]
    fn luminosity_distance_is_continuous_at_low_z_and_age_cannot_exceed_universe() {
        let d_below = luminosity_distance_mpc(0.99e-6);
        let d_above = luminosity_distance_mpc(1.01e-6);
        assert!(
            (d_below - d_above).abs() < 1.0e-9 && (d_above - 10.0).abs() < 1.0e-9,
            "luminosity_distance_mpc must be continuous across z=1e-6: {d_below} vs {d_above}"
        );
        // Age of Universe at z=12 is ~0.36 Gyr; age_gyr=13.5 must be rejected
        let t_z12 = cosmic_age_gyr(12.0);
        assert!(t_z12 > 0.30 && t_z12 < 0.45, "unexpected cosmic_age_gyr(12)={t_z12}");
        let unphysical = GalapyToolkitRequest {
            redshift: 12.0,
            age_gyr: 13.5,
            ..Default::default()
        };
        let err = run_galapy_toolkit(&unphysical).unwrap_err();
        assert!(
            err.contains("cosmic age"),
            "expected cosmic age validation error, got: {err}"
        );
    }

    #[test]
    fn perf_b19_ssp_cache_and_fused_bandpass_parity() {
        let req = GalapyToolkitRequest::default();
        let res = run_galapy_toolkit(&req).expect("default galapy run should succeed");
        let lam_obs: Vec<f64> = res.sed.iter().map(|p| p.lambda_obs_um).collect();
        let f_tot: Vec<f64> = res.sed.iter().map(|p| p.fnu_total_mjy).collect();
        let f_st: Vec<f64> = res.sed.iter().map(|p| p.fnu_stellar_att_mjy).collect();
        let f_du: Vec<f64> = res
            .sed
            .iter()
            .map(|p| p.fnu_dust_bc_mjy + p.fnu_dust_ism_mjy)
            .collect();
        let f_pa: Vec<f64> = res.sed.iter().map(|p| p.fnu_pah_mjy).collect();
        let f_ra: Vec<f64> = res
            .sed
            .iter()
            .map(|p| p.fnu_radio_ff_mjy + p.fnu_radio_sync_mjy)
            .collect();

        let ln_lam_obs: Vec<f64> = lam_obs.iter().map(|&l| l.ln()).collect();
        for f in PHOTOMETRY_FILTERS {
            let fused =
                integrate_bandpass_5(&lam_obs, &ln_lam_obs, [&f_tot, &f_st, &f_du, &f_pa, &f_ra], f);
            let ref_vals = [
                integrate_bandpass_fnu(&lam_obs, &f_tot, f),
                integrate_bandpass_fnu(&lam_obs, &f_st, f),
                integrate_bandpass_fnu(&lam_obs, &f_du, f),
                integrate_bandpass_fnu(&lam_obs, &f_pa, f),
                integrate_bandpass_fnu(&lam_obs, &f_ra, f),
            ];
            for k in 0..5 {
                assert!(
                    (fused[k] - ref_vals[k]).abs() <= 1.0e-12 * ref_vals[k].abs().max(1.0e-15),
                    "band {} comp {} mismatch: {} vs {}",
                    f.band,
                    k,
                    fused[k],
                    ref_vals[k]
                );
            }
        }

        // Verify SspAgeCache matches ssp_lnu_per_msun across UV/optical/NIR wavelengths
        for &age in &[0.002, 0.05, 1.5, 8.0] {
            let cache = SspAgeCache::new(age, 1.0, 0.015, age < 0.01);
            for &lam in &[0.095, 0.25, 0.39, 0.55, 2.2] {
                let nu_hz = C_UM_S / lam;
                let has_break = lam < 0.40;
                let smooth = if has_break {
                    1.0 / (1.0 + ((lam - 0.385) / 0.015).exp())
                } else {
                    0.0
                };
                let edge = if lam < 0.10 {
                    ((lam - 0.0912) / 0.0088).clamp(0.0, 1.0)
                } else {
                    1.0
                };
                let fast = cache.eval_lnu(nu_hz, has_break, smooth, edge);
                let ref_v = ssp_lnu_per_msun(lam, age, 0.015);
                assert!((fast - ref_v).abs() <= 1.0e-14 * ref_v.abs().max(1.0e-30));
            }
        }
    }

    #[test]
    fn wave79e_luminosity_distance_guards_non_finite_redshift() {
        for &z in &[f64::INFINITY, f64::NEG_INFINITY, f64::NAN, -1.0, 0.0] {
            let dl = luminosity_distance_mpc(z);
            assert!(dl.is_finite() && (dl - 10.0).abs() < 1e-12, "z={z} -> dl={dl}");
        }
    }

    #[test]
    fn wave105e_batch54_galapy_hoisted_planck_pah_and_bandpass_golden_parity() {
        // 1. Verify hoisted-prefactor SspAgeCache::eval_lnu_unscaled matches planck_b_nu <= 1e-12
        const C_CGS: f64 = 2.997_924_58e10;
        for &age in &[0.002, 0.04, 1.2, 7.5] {
            let cache = SspAgeCache::new(age, 1.0e8, 0.014, age < 0.01);
            for &lam in &[0.095, 0.22, 0.39, 0.55, 2.2, 12.0] {
                let nu = C_UM_S / lam;
                let has_break = lam < 0.40;
                let smooth = if has_break {
                    1.0 / (1.0 + ((lam - 0.385) / 0.015).exp())
                } else {
                    0.0
                };
                let edge = if lam < 0.10 {
                    ((lam - 0.0912) / 0.0088).clamp(0.0, 1.0)
                } else {
                    1.0
                };
                let pre = 2.0 * H_CGS * nu.powi(3) / (C_CGS * C_CGS);
                let fast = pre * cache.eval_lnu_unscaled(nu, has_break, smooth, edge);
                let ref_v = 1.0e8 * ssp_lnu_per_msun(lam, age, 0.014);
                let rel = (fast - ref_v).abs() / ref_v.abs().max(1e-30);
                assert!(rel <= 1e-12, "SSP mismatch age={age} lam={lam}: rel={rel:.3e}");
            }
        }

        // 2. Verify precomputed-constant pah_drude_template matches direct Drude formula <= 1e-12
        const REF_BANDS: [(f64, f64, f64); 8] = [
            (3.30, 0.030, 0.22),
            (6.22, 0.032, 0.85),
            (7.70, 0.065, 1.85),
            (8.61, 0.040, 0.72),
            (11.27, 0.034, 1.15),
            (12.69, 0.042, 0.68),
            (16.45, 0.030, 0.25),
            (17.04, 0.055, 0.45),
        ];
        for &lam in &[3.3, 6.22, 7.7, 9.8, 11.27, 17.0, 28.0] {
            let fast = pah_drude_template(lam);
            let mut ref_sum = 0.0;
            for (lam0, fw, w) in REF_BANDS {
                let g = fw * lam0;
                let l2 = lam * lam;
                let l02 = lam0 * lam0;
                ref_sum += w * (l2 * g * g) / ((l2 - l02).powi(2) + l2 * g * g);
            }
            let rel = (fast - ref_sum).abs() / ref_sum.abs().max(1e-30);
            assert!(rel <= 1e-12, "PAH Drude mismatch lam={lam}: rel={rel:.3e}");
        }

        // 3. Verify in-place scaled dust + radio + precomputed ln_lam_obs preserves exact energy balance
        let res = run_galapy_toolkit(&GalapyToolkitRequest::default()).expect("default galapy run");
        assert!(
            res.summary.energy_balance_rel_err <= 1e-12,
            "energy balance rel err too large: {}",
            res.summary.energy_balance_rel_err
        );
    }

    #[test]
    fn wave106a_galapy_toolkit_golden_parity() {
        let rel = |a: f64, b: f64| (a - b).abs() / b.abs().max(1.0e-30);
        // 1. Cached wavelength grid & Planck prefactor parity
        let grid = cached_wavelength_grid();
        let fresh = build_wavelength_grid();
        assert_eq!(grid.lam_rest.len(), fresh.len());
        for (i, (&l_c, &l_f)) in grid.lam_rest.iter().zip(fresh.iter()).enumerate() {
            assert!(rel(l_c, l_f) <= 1.0e-15);
            let nu = C_UM_S / l_f;
            assert!(rel(grid.nu_rest[i], nu) <= 1.0e-15);
            let b_fast = planck_b_nu_fast(nu, grid.planck_pre[i], H_OVER_KB / 45.0);
            let b_ref = planck_b_nu(nu, 45.0);
            assert!(rel(b_fast, b_ref) <= 1.0e-12, "Planck mismatch at i={i}");
        }
        // 2. Charlot & Fall shared-ln optical depths & Drude PAH parity
        let req = GalapyToolkitRequest::default();
        for &lam in &[0.15, 0.2175, 0.35, 0.55, 2.2, 7.7, 11.27, 25.0] {
            let (t_bc, t_ism) = charlot_fall_optical_depths(lam, &req);
            let x = lam / 0.55;
            let t_bc_ref = (req.tau_v_bc * x.powf(-req.slope_bc)).clamp(0.0, 200.0);
            assert!(rel(t_bc, t_bc_ref) <= 1.0e-12, "tau_bc mismatch at lam={lam}");
            assert!(t_ism.is_finite() && t_ism >= 0.0);
        }
        // 3. Full preset runs preserve energy balance & monotonic-cursor bandpass photometry
        for preset in galapy_presets() {
            let res = run_galapy_toolkit(&preset.request).expect("preset must succeed");
            assert!(
                res.summary.energy_balance_rel_err < 1.0e-12,
                "energy balance violated in {}: {}",
                preset.id,
                res.summary.energy_balance_rel_err
            );
            let lam_obs: Vec<f64> = res.sed.iter().map(|p| p.lambda_obs_um).collect();
            let f_tot: Vec<f64> = res.sed.iter().map(|p| p.fnu_total_mjy).collect();
            for (band, f) in res.photometry.iter().zip(PHOTOMETRY_FILTERS.iter()) {
                let ref_fnu = integrate_bandpass_fnu(&lam_obs, &f_tot, f);
                assert!(
                    rel(band.fnu_mjy, ref_fnu) <= 1.0e-12,
                    "band {} mismatch in {}: {} vs {}",
                    f.band,
                    preset.id,
                    band.fnu_mjy,
                    ref_fnu
                );
            }
        }
    }
}
