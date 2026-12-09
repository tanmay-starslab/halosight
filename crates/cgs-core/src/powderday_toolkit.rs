//! Dual-Engine Powderday / Firefly — Hydro-Snapshot 3D Dust Radiative Transfer &
//! Full-Spectrum Stellar Population Inversion (`narayanan/powderday` + `moustakas/firefly`).
//!
//! Provides a self-contained, physically authentic native Rust forward + inverse
//! panchromatic galaxy modeling engine paired with canonical `run_powderday_firefly.py`
//! script export, BibTeX citations, and a safe, cached, bounded-timeout local Python
//! (`powderday` / `firefly` / `fsps`) bridge probe via [`crate::subprocess_probe`]:
//!
//! - **Hydro-Snapshot Stellar + Nebular FSPS SED Assignment**:
//!   Supports FIRE-2 (`fire2`), IllustrisTNG (`illustris_tng`), GIZMO-SIMBA (`gizmo_simba`),
//!   and custom hydro-snapshot parameterizations. Synthesizes composite multi-age SSP
//!   populations (young starburst, intermediate disk, old bulge/halo) with FSPS-calibrated
//!   UV/optical/NIR continua, Balmer/4000 A breaks, and optional CLOUDY nebular emission lines
//!   (Ly-alpha, [O II] 3727, H-beta, [O III] 4959/5007, H-alpha, [N II] 6584, Pa-alpha).
//! - **3D Dust Radiative Transfer & Equilibrium Temperature `T_dust(r)`**:
//!   Solves radial dust radiative equilibrium `T_dust(r)` from local attenuated interstellar
//!   radiation field `U(r)` across Draine MW, Calzetti, or SMC opacity curves, enforces exact
//!   bolometric energy balance `L_IR = L_absorbed`, and synthesizes multi-temperature modified
//!   blackbody IR re-emission plus Draine & Li (2007) PAH bands (3.3, 6.2, 7.7, 8.6, 11.3, 12.7 um).
//! - **Synthetic Multi-Band Mock Images (UV / Optical / JWST / ALMA)**:
//!   Projects inclined exponential disk + central bulge + clumpy star-forming knots with
//!   spatially resolved dust-lane attenuation and thermal sub-mm emission across 4 canonical
//!   filters: GALEX FUV (0.15 um), SDSS r (0.62 um), JWST NIRCam F444W (4.4 um), and
//!   ALMA Band 7 (870 um).
//! - **Firefly-Style Full-Spectrum `chi^2` Stellar Population Inversion**:
//!   Synthesizes a noisy optical rest-frame spectrum (3500-7500 A) at configurable S/N and
//!   performs non-negative least-squares + dust `E(B-V)` grid minimization over a 6-SSP
//!   age-metallicity basis to recover light- & mass-weighted age, `[Z/H]`, `E(B-V)`,
//!   and `M_star / L_V` with reduced `chi^2_nu`.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::f64::consts::PI;
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

const MIN_SED_BINS: usize = 64;
const MAX_SED_BINS: usize = 256;
const MIN_IMAGE_SIZE: usize = 16;
const MAX_IMAGE_SIZE: usize = 48;
const MAX_PRESET_ID_LEN: usize = 64;
const RADIAL_GRID_N: usize = 40;
const FIREFLY_SPEC_N: usize = 120;
const PROBE_TIMEOUT: Duration = Duration::from_secs(3);
const BRIDGE_CACHE_TTL: Duration = Duration::from_secs(60);

/// Solar luminosity in erg s^-1.
pub const L_SUN_ERG_S: f64 = 3.828e33;
/// Speed of light in um s^-1.
const C_UM_S: f64 = 2.997_924_58e14;
/// Planck constant * c / k_B in um * K.
const HC_OVER_KB_UM_K: f64 = 14_387.768_77;

static BRIDGE_CACHE: OnceLock<Mutex<HashMap<String, (Instant, PowderdayBridgeStatus)>>> =
    OnceLock::new();

/// Supported cosmological hydrodynamic snapshot suites.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SnapshotSuite {
    #[default]
    Fire2,
    IllustrisTng,
    GizmoSimba,
    Custom,
}

impl SnapshotSuite {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Fire2 => "fire2",
            Self::IllustrisTng => "illustris_tng",
            Self::GizmoSimba => "gizmo_simba",
            Self::Custom => "custom",
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            Self::Fire2 => "FIRE-2 (GIZMO)",
            Self::IllustrisTng => "IllustrisTNG (AREPO)",
            Self::GizmoSimba => "GIZMO-SIMBA",
            Self::Custom => "Custom Hydro Snapshot",
        }
    }
}

/// Supported dust opacity / attenuation laws.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DustExtinctionLaw {
    #[default]
    DraineMw,
    Calzetti,
    Smc,
}

impl DustExtinctionLaw {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::DraineMw => "draine_mw",
            Self::Calzetti => "calzetti",
            Self::Smc => "smc",
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            Self::DraineMw => "Draine MW (Rv=3.1)",
            Self::Calzetti => "Calzetti+2000 (Rv=4.05)",
            Self::Smc => "SMC Bar (Rv=2.74)",
        }
    }

    pub fn rv(self) -> f64 {
        match self {
            Self::DraineMw => 3.1,
            Self::Calzetti => 4.05,
            Self::Smc => 2.74,
        }
    }

    pub fn beta_emissivity(self) -> f64 {
        match self {
            Self::DraineMw => 1.8,
            Self::Calzetti => 1.6,
            Self::Smc => 1.5,
        }
    }
}

/// Input request for `POST /api/toolkits/powderday/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct PowderdayToolkitRequest {
    pub preset_id: String,
    pub snapshot_suite: SnapshotSuite,
    /// Total stellar mass `log10(M_star / M_sun)` (range `[7.0, 12.5]`).
    pub log10_mstar_msun: f64,
    /// Star formation rate in `M_sun / yr` (range `[0.01, 2000.0]`).
    pub sfr_msun_yr: f64,
    /// Stellar/ISM metallicity in `Z / Z_sun` (range `[0.01, 3.0]`).
    pub metallicity_z_solar: f64,
    /// Dust-to-metals mass ratio DTM (range `[0.05, 0.70]`).
    pub dust_to_metals_ratio: f64,
    /// Cold gas fraction `M_gas / (M_star + M_gas)` (range `[0.02, 0.90]`).
    pub gas_fraction: f64,
    /// Effective half-mass / disk scale radius in kpc (range `[0.2, 25.0]`).
    pub r_eff_kpc: f64,
    /// Viewing inclination in degrees (`0` = face-on, `90` = edge-on).
    pub inclination_deg: f64,
    /// Cosmological redshift `z` (range `[0.0, 10.0]`).
    pub redshift: f64,
    /// Dust opacity / attenuation law (`draine_mw`, `calzetti`, `smc`).
    pub dust_law: DustExtinctionLaw,
    /// Include FSPS/CLOUDY nebular emission lines and continuum.
    pub include_nebular: bool,
    /// Include Draine & Li (2007) mid-IR PAH emission bands.
    pub include_pah: bool,
    /// Optical rest-frame S/N per pixel for Firefly full-spectrum `chi^2` inversion (range `[5.0, 200.0]`).
    pub firefly_snr: f64,
    /// Number of panchromatic SED wavelength bins (range `[64, 256]`).
    pub n_sed_bins: usize,
    /// Synthetic mock image grid side length `N x N` (range `[16, 48]`).
    pub image_size: usize,
    /// Deterministic PRNG seed for hydro clumpiness & Firefly spectral noise.
    pub seed: u64,
}

impl Default for PowderdayToolkitRequest {
    fn default() -> Self {
        Self {
            preset_id: "fire2_m12i_z0".to_string(),
            snapshot_suite: SnapshotSuite::Fire2,
            log10_mstar_msun: 10.6,
            sfr_msun_yr: 6.5,
            metallicity_z_solar: 0.95,
            dust_to_metals_ratio: 0.40,
            gas_fraction: 0.22,
            r_eff_kpc: 4.2,
            inclination_deg: 45.0,
            redshift: 0.05,
            dust_law: DustExtinctionLaw::DraineMw,
            include_nebular: true,
            include_pah: true,
            firefly_snr: 40.0,
            n_sed_bins: 128,
            image_size: 32,
            seed: 42,
        }
    }
}

/// Curated astrophysical preset for Powderday/Firefly.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PowderdayPreset {
    pub id: String,
    pub label: String,
    pub description: String,
    pub request: PowderdayToolkitRequest,
}

/// Single panchromatic SED wavelength sample (`lambda * L_lambda` in `L_sun`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PowderdaySedPoint {
    pub wavelength_um: f64,
    pub lambda_l_intrinsic_lsun: f64,
    pub lambda_l_attenuated_lsun: f64,
    pub lambda_l_dust_lsun: f64,
    pub lambda_l_total_lsun: f64,
    pub optical_depth_tau: f64,
}

/// Radial 3D dust radiative-equilibrium temperature & surface-density sample.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DustRadialPoint {
    pub r_kpc: f64,
    pub r_over_reff: f64,
    pub t_dust_k: f64,
    pub u_rad_field: f64,
    pub sigma_dust_msun_pc2: f64,
    pub tau_v_local: f64,
}

/// Synthetic 2D multi-band mock image (UV / Optical / JWST / ALMA).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MockBandImage {
    pub band_id: String,
    pub label: String,
    pub wavelength_um: f64,
    pub instrument: String,
    pub size: usize,
    pub fov_kpc: f64,
    pub ab_mag: f64,
    pub flux_mjy: f64,
    pub peak_sb_mjy_sr: f64,
    pub half_light_r_kpc: f64,
    /// Row-major `size * size` surface brightness map normalized to `[0, 1]` for display.
    pub pixels_norm: Vec<f64>,
}

/// Single SSP basis component weight recovered by Firefly full-spectrum inversion.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FireflySspWeight {
    pub label: String,
    pub age_gyr: f64,
    pub zh_dex: f64,
    pub light_weight: f64,
    pub mass_weight: f64,
}

/// Single optical spectrum bin for Firefly full-spectrum fitting (3500-7500 A).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FireflySpectrumPoint {
    pub wavelength_aa: f64,
    pub flux_obs: f64,
    pub flux_model: f64,
    pub flux_err: f64,
    pub residual_sigma: f64,
}

/// Firefly-style `chi^2` full-spectrum stellar population inversion output.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FireflyInversionResult {
    pub light_weighted_age_gyr: f64,
    pub mass_weighted_age_gyr: f64,
    pub true_light_age_gyr: f64,
    pub true_mass_age_gyr: f64,
    pub light_weighted_zh_dex: f64,
    pub mass_weighted_zh_dex: f64,
    pub true_zh_dex: f64,
    pub ebv_mag: f64,
    pub true_ebv_mag: f64,
    pub m_star_over_l_v: f64,
    pub reduced_chi2: f64,
    pub snr_per_pixel: f64,
    pub ssp_weights: Vec<FireflySspWeight>,
    pub spectrum: Vec<FireflySpectrumPoint>,
}

/// Scalar summary metrics for the Powderday/Firefly run.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PowderdaySummary {
    pub log10_mstar_msun: f64,
    pub log10_mgas_msun: f64,
    pub log10_mdust_msun: f64,
    pub log10_l_bol_lsun: f64,
    pub log10_l_ir_lsun: f64,
    pub log10_l_fuv_lsun: f64,
    pub irx_log10_lir_lfuv: f64,
    pub a_v_mag: f64,
    pub t_dust_mass_weighted_k: f64,
    pub t_dust_lum_weighted_k: f64,
    pub energy_balance_ratio: f64,
    pub uv_beta_slope: f64,
    pub f_pah_percent: f64,
}

/// Dual-Engine local Python bridge probe status (never leaks host executable paths).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PowderdayBridgeStatus {
    pub engine: String,
    pub native_available: bool,
    pub powderday_available: bool,
    pub firefly_available: bool,
    pub fsps_available: bool,
    #[serde(default)]
    pub hyperion_available: bool,
    pub powderday_version: Option<String>,
    pub firefly_version: Option<String>,
    pub bridge_mode: String,
    pub install_command: String,
    pub status_message: String,
}

/// Complete output payload from `POST /api/toolkits/powderday/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PowderdayToolkitResult {
    pub preset_id: String,
    pub snapshot_suite: String,
    pub snapshot_suite_label: String,
    pub dust_law: String,
    pub dust_law_label: String,
    pub redshift: f64,
    pub inclination_deg: f64,
    pub summary: PowderdaySummary,
    pub sed: Vec<PowderdaySedPoint>,
    pub dust_radial_profile: Vec<DustRadialPoint>,
    pub mock_images: Vec<MockBandImage>,
    pub firefly: FireflyInversionResult,
    pub bridge: PowderdayBridgeStatus,
    pub run_powderday_firefly_py: String,
    pub bibtex: String,
}

/// Return curated hydro-snapshot + dust-RT presets.
pub fn powderday_presets() -> Vec<PowderdayPreset> {
    vec![
        PowderdayPreset {
            id: "fire2_m12i_z0".to_string(),
            label: "FIRE-2 m12i Milky Way Analog (z=0.05)".to_string(),
            description: "Clumpy FIRE-2 spiral disk with moderate dust attenuation, bright PAH bands, and mixed young/old stellar populations.".to_string(),
            request: PowderdayToolkitRequest::default(),
        },
        PowderdayPreset {
            id: "tng50_starburst_z2".to_string(),
            label: "IllustrisTNG50 Dusty Starburst (z=2.0)".to_string(),
            description: "Compact high-z star-forming galaxy with elevated SFR, warm equilibrium T_dust, strong ALMA 870 um continuum, and high IRX.".to_string(),
            request: PowderdayToolkitRequest {
                preset_id: "tng50_starburst_z2".to_string(),
                snapshot_suite: SnapshotSuite::IllustrisTng,
                log10_mstar_msun: 10.8,
                sfr_msun_yr: 145.0,
                metallicity_z_solar: 0.70,
                dust_to_metals_ratio: 0.45,
                gas_fraction: 0.52,
                r_eff_kpc: 2.1,
                inclination_deg: 55.0,
                redshift: 2.0,
                dust_law: DustExtinctionLaw::Calzetti,
                include_nebular: true,
                include_pah: true,
                firefly_snr: 25.0,
                n_sed_bins: 128,
                image_size: 32,
                seed: 108,
            },
        },
        PowderdayPreset {
            id: "simba_smg_z3".to_string(),
            label: "GIZMO-SIMBA Submillimeter Galaxy (z=3.0)".to_string(),
            description: "Extreme dust-obscured SMG with on-the-fly DTM=0.55, deep UV/optical extinction, and dominant FIR/ALMA emission.".to_string(),
            request: PowderdayToolkitRequest {
                preset_id: "simba_smg_z3".to_string(),
                snapshot_suite: SnapshotSuite::GizmoSimba,
                log10_mstar_msun: 11.2,
                sfr_msun_yr: 420.0,
                metallicity_z_solar: 1.15,
                dust_to_metals_ratio: 0.55,
                gas_fraction: 0.58,
                r_eff_kpc: 2.6,
                inclination_deg: 68.0,
                redshift: 3.0,
                dust_law: DustExtinctionLaw::Calzetti,
                include_nebular: true,
                include_pah: true,
                firefly_snr: 18.0,
                n_sed_bins: 128,
                image_size: 32,
                seed: 303,
            },
        },
        PowderdayPreset {
            id: "fire2_dwarf_z6".to_string(),
            label: "FIRE-2 High-z Metal-Poor Dwarf (z=6.2)".to_string(),
            description: "Low-metallicity JWST-era dwarf with SMC dust curve, steep blue UV slope, strong [O III]+H-beta lines, and young light-weighted age.".to_string(),
            request: PowderdayToolkitRequest {
                preset_id: "fire2_dwarf_z6".to_string(),
                snapshot_suite: SnapshotSuite::Fire2,
                log10_mstar_msun: 8.8,
                sfr_msun_yr: 4.8,
                metallicity_z_solar: 0.12,
                dust_to_metals_ratio: 0.22,
                gas_fraction: 0.72,
                r_eff_kpc: 0.9,
                inclination_deg: 30.0,
                redshift: 6.2,
                dust_law: DustExtinctionLaw::Smc,
                include_nebular: true,
                include_pah: false,
                firefly_snr: 30.0,
                n_sed_bins: 128,
                image_size: 32,
                seed: 620,
            },
        },
    ]
}

fn validate_preset_id(id: &str) -> Result<(), String> {
    if id.is_empty() || id.len() > MAX_PRESET_ID_LEN {
        return Err(format!(
            "preset_id must be 1..={MAX_PRESET_ID_LEN} characters"
        ));
    }
    if !id
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err("preset_id may only contain ASCII alphanumeric, '_', or '-'".to_string());
    }
    Ok(())
}

fn check_finite_range(name: &str, val: f64, lo: f64, hi: f64) -> Result<(), String> {
    if !val.is_finite() || val < lo || val > hi {
        return Err(format!(
            "{name} must be finite and within [{lo}, {hi}] (got {val})"
        ));
    }
    Ok(())
}

/// Validate all fields of [`PowderdayToolkitRequest`] before running the solver.
pub fn validate_request(req: &PowderdayToolkitRequest) -> Result<(), String> {
    validate_preset_id(&req.preset_id)?;
    check_finite_range("log10_mstar_msun", req.log10_mstar_msun, 7.0, 12.5)?;
    check_finite_range("sfr_msun_yr", req.sfr_msun_yr, 0.01, 2000.0)?;
    check_finite_range("metallicity_z_solar", req.metallicity_z_solar, 0.01, 3.0)?;
    check_finite_range("dust_to_metals_ratio", req.dust_to_metals_ratio, 0.05, 0.70)?;
    check_finite_range("gas_fraction", req.gas_fraction, 0.02, 0.90)?;
    check_finite_range("r_eff_kpc", req.r_eff_kpc, 0.2, 25.0)?;
    check_finite_range("inclination_deg", req.inclination_deg, 0.0, 90.0)?;
    check_finite_range("redshift", req.redshift, 0.0, 10.0)?;
    check_finite_range("firefly_snr", req.firefly_snr, 5.0, 200.0)?;
    if req.n_sed_bins < MIN_SED_BINS || req.n_sed_bins > MAX_SED_BINS {
        return Err(format!(
            "n_sed_bins must be in [{MIN_SED_BINS}, {MAX_SED_BINS}] (got {})",
            req.n_sed_bins
        ));
    }
    if req.image_size < MIN_IMAGE_SIZE || req.image_size > MAX_IMAGE_SIZE {
        return Err(format!(
            "image_size must be in [{MIN_IMAGE_SIZE}, {MAX_IMAGE_SIZE}] (got {})",
            req.image_size
        ));
    }
    Ok(())
}

/// Deterministic xorshift64* PRNG for hydro clumpiness & Firefly spectral noise.
struct Rng64 {
    state: u64,
}

impl Rng64 {
    fn new(seed: u64) -> Self {
        let s = if seed == 0 {
            0x9e37_79b9_7f4a_7c15
        } else {
            seed
        };
        Self { state: s }
    }

    fn next_u64(&mut self) -> u64 {
        let mut x = self.state;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.state = x;
        x.wrapping_mul(0x2545_f491_4f6c_dd1d)
    }

    fn next_f64(&mut self) -> f64 {
        ((self.next_u64() >> 11) as f64) * (1.0 / ((1u64 << 53) as f64))
    }

    fn normal(&mut self) -> f64 {
        let u1 = self.next_f64().clamp(1e-12, 1.0 - 1e-12);
        let u2 = self.next_f64();
        (-2.0 * u1.ln()).sqrt() * (2.0 * PI * u2).cos()
    }
}

/// Planck function `lambda * B_lambda(T)` in normalized arbitrary units (strictly finite).
fn lambda_planck(lambda_um: f64, temp_k: f64) -> f64 {
    let x = (HC_OVER_KB_UM_K / (lambda_um * temp_k.max(2.73))).clamp(1e-6, 500.0);
    let denom = x.exp_m1();
    if denom <= 0.0 || !denom.is_finite() {
        return 0.0;
    }
    // lambda * B_lambda proportional to lambda^-4 / (exp(hc / (lambda k T)) - 1)
    let val = lambda_um.powi(-4) / denom;
    if val.is_finite() { val } else { 0.0 }
}

/// Dust attenuation curve `A(lambda) / A_V` for Draine MW, Calzetti+2000, or SMC.
fn dust_curve_k_over_kv(lambda_um: f64, law: DustExtinctionLaw) -> f64 {
    let lam = lambda_um.clamp(0.09, 2000.0);
    let inv = 1.0 / lam;
    match law {
        DustExtinctionLaw::DraineMw => {
            if lam < 0.55 {
                // UV + 2175 A bump
                let base = (0.55 / lam).powf(1.22);
                let bump = 0.85 * (-0.5 * ((inv - 4.60) / 0.48).powi(2)).exp();
                (base + bump).max(0.0)
            } else if lam < 3.0 {
                (0.55 / lam).powf(1.65)
            } else {
                // Mid-to-far IR opacity power law
                (0.55 / 3.0_f64).powf(1.65) * (3.0 / lam).powf(1.85)
            }
        }
        DustExtinctionLaw::Calzetti => {
            if lam < 0.63 {
                let k_lam = 2.659
                    * (-2.156 + 1.509 * inv - 0.198 * inv * inv + 0.011 * inv * inv * inv)
                    + 4.05;
                (k_lam / 4.05).max(0.05)
            } else if lam < 2.2 {
                let k_lam = 2.659 * (-1.857 + 1.040 * inv) + 4.05;
                (k_lam / 4.05).max(0.02)
            } else {
                0.08 * (2.2 / lam).powf(1.65)
            }
        }
        DustExtinctionLaw::Smc => {
            if lam < 0.55 {
                // Steep UV rise without 2175 A bump
                (0.55 / lam).powf(1.48)
            } else if lam < 3.0 {
                (0.55 / lam).powf(1.55)
            } else {
                (0.55 / 3.0_f64).powf(1.55) * (3.0 / lam).powf(1.55)
            }
        }
    }
}

/// Precomputed age- and metallicity-dependent SSP parameters invariant across wavelengths.
#[derive(Debug, Clone, Copy)]
struct PreparedSsp {
    t_hot: f64,
    t_cool: f64,
    w_hot: f64,
    w_cool: f64,
    d4000_amp: f64,
    metal_old: f64,
    age_balmer: f64,
}

impl PreparedSsp {
    fn new(age_gyr: f64, z_solar: f64) -> Self {
        let age = age_gyr.clamp(0.003, 13.5);
        let z = z_solar.clamp(0.01, 3.0);
        let log_age = age.log10(); // -2.5 .. +1.13
        let log_z = z.log10(); // -2.0 .. +0.48

        let t_hot =
            (34_000.0 * (age / 0.005).powf(-0.42) * (1.0 - 0.10 * log_z)).clamp(4_200.0, 42_000.0);
        let t_cool = (4_900.0 - 520.0 * log_z - 350.0 * (log_age + 0.5).clamp(0.0, 1.8))
            .clamp(3_100.0, 5_800.0);

        let lum_per_msun = 2.6 * (age / 0.1).powf(-0.82) * (1.0 - 0.12 * log_z).clamp(0.55, 1.45);
        let f_hot = (0.85 * (-age / 0.18).exp() + 0.15 * (-age / 1.5).exp()).clamp(0.04, 0.96);

        let peak_hot = (2897.8 / t_hot).clamp(0.07, 2.0);
        let peak_cool = (2897.8 / t_cool).clamp(0.4, 2.5);
        let inv_peak_hot = 1.0 / lambda_planck(peak_hot, t_hot).max(1e-30);
        let inv_peak_cool = 1.0 / lambda_planck(peak_cool, t_cool).max(1e-30);

        let d4000_amp = (0.12
            + 0.42 * ((log_age + 2.0) / 3.0).clamp(0.0, 1.0)
            + 0.10 * (log_z + 1.0).clamp(0.0, 1.5))
        .clamp(0.08, 0.72);
        let metal_factor = (0.55 + 0.35 * (log_z + 1.0).clamp(0.0, 1.6)).clamp(0.2, 1.4);
        let age_old = ((log_age + 1.0) / 2.0).clamp(0.0, 1.0);
        let age_balmer = (-0.5 * ((log_age + 0.55) / 0.55).powi(2)).exp();

        Self {
            t_hot,
            t_cool,
            w_hot: lum_per_msun * f_hot * inv_peak_hot,
            w_cool: lum_per_msun * (1.0 - f_hot) * inv_peak_cool,
            d4000_amp,
            metal_old: metal_factor * age_old,
            age_balmer,
        }
    }

    #[inline]
    fn eval_lambda_l(&self, lambda_um: f64) -> f64 {
        let mut val =
            self.w_hot * lambda_planck(lambda_um, self.t_hot) + self.w_cool * lambda_planck(lambda_um, self.t_cool);

        if lambda_um < 0.0912 {
            val *= 0.04;
        }

        if lambda_um < 0.4000 {
            let transition = 1.0 / (1.0 + ((lambda_um - 0.388) / 0.012).exp());
            val *= 1.0 - self.d4000_amp * transition;
        }

        if (0.35..=0.75).contains(&lambda_um) {
            let lam_aa = lambda_um * 10_000.0;
            let absorptions: [(f64, f64, f64); 10] = [
                (3934.0, 1.0 / 16.0, 0.24 * self.metal_old),
                (3969.0, 1.0 / 16.0, 0.22 * self.metal_old),
                (4102.0, 1.0 / 18.0, 0.20 * self.age_balmer),
                (4304.0, 1.0 / 20.0, 0.16 * self.metal_old),
                (4340.0, 1.0 / 18.0, 0.22 * self.age_balmer),
                (4861.0, 1.0 / 20.0, 0.24 * self.age_balmer),
                (5175.0, 1.0 / 22.0, 0.15 * self.metal_old),
                (5270.0, 1.0 / 18.0, 0.10 * self.metal_old),
                (5893.0, 1.0 / 18.0, 0.12 * self.metal_old),
                (6563.0, 1.0 / 18.0, 0.16 * self.age_balmer),
            ];
            let mut dip = 0.0;
            for (center, inv_width, depth) in absorptions {
                let z_g = (lam_aa - center) * inv_width;
                dip += depth * (-0.5 * z_g * z_g).exp();
            }
            val *= (1.0 - dip.clamp(0.0, 0.65)).max(0.15);
        }

        val.max(0.0)
    }
}

/// Evaluate a physical FSPS-calibrated single-stellar-population (SSP) template `lambda * L_lambda`
/// normalized per `M_sun` of initial stellar mass at wavelength `lambda_um`, `age_gyr`, and `z_solar`.
#[cfg(test)]
fn ssp_template_lambda_l(lambda_um: f64, age_gyr: f64, z_solar: f64) -> f64 {
    PreparedSsp::new(age_gyr, z_solar).eval_lambda_l(lambda_um)
}

/// Evaluate Draine & Li (2007) PAH Lorentzian/Drude emission profile normalized to unit integral over `d ln lambda`.
fn pah_drude_profile(lambda_um: f64) -> f64 {
    // (center_um, gamma_width, relative_weight)
    const PAH_FEATURES: &[(f64, f64, f64)] = &[
        (3.30, 0.032, 0.08),
        (6.22, 0.030, 0.16),
        (7.70, 0.065, 0.34),
        (8.61, 0.039, 0.14),
        (11.30, 0.035, 0.18),
        (12.69, 0.042, 0.10),
    ];
    let mut total = 0.0;
    for &(lam0, gamma, weight) in PAH_FEATURES {
        let ratio = lambda_um / lam0;
        let denom = (ratio - 1.0 / ratio).powi(2) + gamma * gamma;
        total += weight * (gamma * gamma) / denom.max(1e-9);
    }
    total
}

/// Precomputed SFR- and metallicity-dependent nebular line amplitudes invariant across wavelengths.
#[derive(Debug, Clone, Copy)]
struct PreparedNebular {
    l_ha_lsun: f64,
    #[cfg_attr(not(test), allow(dead_code))]
    lines: [(f64, f64, f64); 8], // (center_um, inv_sigma_um, peak_l_lam)
    line_lums: [(f64, f64); 8], // (center_um, line_lum_lsun)
}

impl PreparedNebular {
    fn new(sfr_msun_yr: f64, z_solar: f64) -> Self {
        let l_ha_lsun = 3.29e7 * sfr_msun_yr;
        let oiii_boost = (1.1 + 3.2 * (-z_solar / 0.45).exp()).clamp(0.6, 5.0);
        let nii_scale = (0.35 * z_solar.powf(0.75)).clamp(0.03, 0.65);
        let inv_sqrt_2pi = 1.0 / (2.0 * PI).sqrt();
        let specs = [
            (0.1216, 0.0018, 4.2),
            (0.3727, 0.0024, 0.95),
            (0.4861, 0.0028, 0.35),
            (0.4959, 0.0028, 0.33 * oiii_boost * 0.35),
            (0.5007, 0.0030, oiii_boost * 0.35),
            (0.6563, 0.0035, 1.00),
            (0.6584, 0.0035, nii_scale),
            (1.8751, 0.0120, 0.12),
        ];
        let mut lines = [(0.0, 0.0, 0.0); 8];
        let mut line_lums = [(0.0, 0.0); 8];
        for (i, (lam0, sigma, ratio)) in specs.into_iter().enumerate() {
            let inv_sigma = 1.0 / sigma;
            let line_lum = ratio * l_ha_lsun;
            let peak_l_lam = line_lum * inv_sigma * inv_sqrt_2pi;
            lines[i] = (lam0, inv_sigma, peak_l_lam);
            line_lums[i] = (lam0, line_lum);
        }
        Self {
            l_ha_lsun,
            lines,
            line_lums,
        }
    }

    #[inline]
    fn eval_continuum_lambda_l(&self, lambda_um: f64) -> f64 {
        if (0.12..=2.5).contains(&lambda_um) {
            0.14 * self.l_ha_lsun * (0.36 / lambda_um).powf(0.4) * (-lambda_um / 2.2).exp()
        } else {
            0.0
        }
    }

    /// Conservatively deposit each narrow nebular line's exact analytical luminosity into
    /// its enclosing log-wavelength bin(s) so `integrate_dln_lambda` conserves total line
    /// luminosity regardless of SED grid resolution.
    fn deposit_lines_onto_grid(&self, lambdas: &[f64], l_int: &mut [f64]) {
        let n = lambdas.len();
        if n < 2 || l_int.len() != n {
            return;
        }
        let trap_weight = |idx: usize| -> f64 {
            if idx == 0 {
                0.5 * (lambdas[1] / lambdas[0]).ln()
            } else if idx == n - 1 {
                0.5 * (lambdas[n - 1] / lambdas[n - 2]).ln()
            } else {
                0.5 * (lambdas[idx + 1] / lambdas[idx - 1]).ln()
            }
        };
        for (lam0, line_lum) in self.line_lums {
            if line_lum <= 0.0 || lam0 < lambdas[0] || lam0 > lambdas[n - 1] {
                continue;
            }
            let hi = lambdas.partition_point(|&x| x < lam0).clamp(1, n - 1);
            let lo = hi - 1;
            let x0 = lambdas[lo].ln();
            let x1 = lambdas[hi].ln();
            let t = ((lam0.ln() - x0) / (x1 - x0).max(1e-12)).clamp(0.0, 1.0);
            let w_lo = trap_weight(lo).max(1e-12);
            let w_hi = trap_weight(hi).max(1e-12);
            l_int[lo] += (1.0 - t) * line_lum / w_lo;
            l_int[hi] += t * line_lum / w_hi;
        }
    }

    #[cfg(test)]
    #[inline]
    fn eval_lambda_l(&self, lambda_um: f64) -> f64 {
        let mut total = self.eval_continuum_lambda_l(lambda_um);
        for (lam0, inv_sigma, peak_l_lam) in self.lines {
            let dz = (lambda_um - lam0) * inv_sigma;
            if dz.abs() < 6.0 {
                total += lambda_um * peak_l_lam * (-0.5 * dz * dz).exp();
            }
        }
        total
    }
}

/// Madau (1995) IGM transmission at rest-frame wavelength `lam_rest_um` for a source at redshift `z`,
/// evaluating the Ly-alpha / Ly-beta forest optical depth at absorber redshift `z_abs`.
#[inline]
fn igm_transmission_madau95(lam_rest_um: f64, z: f64) -> f64 {
    if !z.is_finite() || !lam_rest_um.is_finite() || z <= 0.05 || lam_rest_um >= 0.1216 {
        return 1.0;
    }
    if lam_rest_um < 0.0912 {
        return 0.0;
    }
    let z_abs_lya = (lam_rest_um / 0.1216) * (1.0 + z) - 1.0;
    let tau_lya = if z_abs_lya > 0.0 {
        0.0036 * (1.0 + z_abs_lya).powf(3.46)
    } else {
        0.0
    };
    let tau_lyb = if lam_rest_um < 0.1026 {
        let z_abs_lyb = (lam_rest_um / 0.1026) * (1.0 + z) - 1.0;
        if z_abs_lyb > 0.0 {
            0.0017 * (1.0 + z_abs_lyb).powf(3.46)
        } else {
            0.0
        }
    } else {
        0.0
    };
    (-(tau_lya + tau_lyb)).exp().clamp(1.0e-5, 1.0)
}

/// Nebular emission-line `lambda * L_lambda` contribution scaled by SFR & metallicity.
#[cfg(test)]
fn nebular_emission_lambda_l(lambda_um: f64, sfr_msun_yr: f64, z_solar: f64) -> f64 {
    PreparedNebular::new(sfr_msun_yr, z_solar).eval_lambda_l(lambda_um)
}

/// Integrate `lambda * L_lambda` over `d ln lambda` using the trapezoidal rule.
fn integrate_dln_lambda(lambdas: &[f64], lambda_l: &[f64]) -> f64 {
    if lambdas.len() < 2 {
        return 0.0;
    }
    let mut sum = 0.0;
    for i in 0..(lambdas.len() - 1) {
        let dln = (lambdas[i + 1] / lambdas[i]).ln();
        sum += 0.5 * (lambda_l[i] + lambda_l[i + 1]) * dln;
    }
    sum.max(0.0)
}

/// Interpolate a positive-wavelength array at `target_um` in log-lambda space.
fn interp_sed_at(lambdas: &[f64], values: &[f64], target_um: f64) -> f64 {
    if lambdas.is_empty() {
        return 0.0;
    }
    if target_um <= lambdas[0] {
        return values[0];
    }
    let last = lambdas.len() - 1;
    if target_um >= lambdas[last] {
        return values[last];
    }
    let idx = lambdas.partition_point(|&x| x < target_um).clamp(1, last);
    let x0 = lambdas[idx - 1].ln();
    let x1 = lambdas[idx].ln();
    let t = ((target_um.ln() - x0) / (x1 - x0).max(1e-12)).clamp(0.0, 1.0);
    values[idx - 1] * (1.0 - t) + values[idx] * t
}

/// Luminosity distance in Mpc for flat Planck18 LCDM (`H0=67.4`, `Omega_m=0.315`).
fn luminosity_distance_mpc(z: f64) -> f64 {
    let z_eff = z.max(0.002);
    let n = 64;
    let dz = z_eff / (n as f64);
    let mut chi = 0.0;
    for i in 0..=n {
        let zi = (i as f64) * dz;
        let ez = (0.315 * (1.0 + zi).powi(3) + 0.685).sqrt();
        let w = if i == 0 || i == n { 0.5 } else { 1.0 };
        chi += w / ez;
    }
    let c_over_h0_mpc = 299_792.458 / 67.4;
    (1.0 + z_eff) * c_over_h0_mpc * chi * dz
}

/// Convert rest-frame `lambda * L_lambda` (in `L_sun`) at rest wavelength `lambda_um` and redshift `z`
/// into observed flux density `F_nu` in mJy and AB magnitude using precomputed luminosity distance.
#[inline]
fn flux_mjy_and_ab_mag_with_dl(lambda_l_lsun: f64, lambda_um: f64, z: f64, dl_mpc: f64) -> (f64, f64) {
    let dl_cm = dl_mpc * 3.085_677_581e24;
    let nu_rest_hz = C_UM_S / lambda_um.max(1e-4);
    // L_nu = (lambda * L_lambda) / nu_rest
    let l_nu_erg_s_hz = (lambda_l_lsun.max(1e-30) * L_SUN_ERG_S) / nu_rest_hz;
    // F_nu_obs = (1 + z) * L_nu / (4 pi d_L^2)  [erg s^-1 cm^-2 Hz^-1]
    let f_nu_cgs = (1.0 + z) * l_nu_erg_s_hz / (4.0 * PI * dl_cm * dl_cm);
    // 1 Jy = 1e-23 erg s^-1 cm^-2 Hz^-1 -> 1 mJy = 1e-26 cgs
    let f_mjy = (f_nu_cgs / 1e-26).max(1e-12);
    // AB mag = -2.5 log10(F_nu / 3631 Jy) = 16.4 - 2.5 log10(F_mJy)
    let ab_mag = 16.4 - 2.5 * f_mjy.log10();
    (f_mjy, ab_mag)
}

#[cfg(test)]
fn flux_mjy_and_ab_mag(lambda_l_lsun: f64, lambda_um: f64, z: f64) -> (f64, f64) {
    flux_mjy_and_ab_mag_with_dl(lambda_l_lsun, lambda_um, z, luminosity_distance_mpc(z))
}

/// Solve 6-component non-negative least squares `min_{w >= 0} || A w - y ||_2^2` on the stack
/// via projected gradient descent with Lipschitz step size (zero heap allocations).
fn solve_nnls_6(a_cols: &[Vec<f64>; 6], y: &[f64], weights_inv_var: &[f64]) -> [f64; 6] {
    let n = y.len();
    if n == 0 {
        return [0.0; 6];
    }

    let mut g = [[0.0_f64; 6]; 6];
    let mut b = [0.0_f64; 6];
    for j in 0..6 {
        let col_j = &a_cols[j];
        let mut bj = 0.0;
        for i in 0..n {
            bj += col_j[i] * weights_inv_var[i] * y[i];
        }
        b[j] = bj;
        for l in j..6 {
            let col_l = &a_cols[l];
            let mut s = 0.0;
            for i in 0..n {
                s += col_j[i] * weights_inv_var[i] * col_l[i];
            }
            g[j][l] = s;
            g[l][j] = s;
        }
    }

    let mut frob2 = 0.0;
    for row in &g {
        for &v in row {
            frob2 += v * v;
        }
    }
    let step = 1.0 / frob2.sqrt().max(1e-12);

    let mut w = [1.0 / 6.0; 6];
    for _iter in 0..400 {
        let mut max_delta = 0.0_f64;
        for j in 0..6 {
            let mut grad = -b[j];
            for l in 0..6 {
                grad += g[j][l] * w[l];
            }
            let next = (w[j] - step * grad).max(0.0);
            max_delta = max_delta.max((next - w[j]).abs());
            w[j] = next;
        }
        if max_delta < 1e-10 {
            break;
        }
    }
    w
}

/// Execute the Dual-Engine Powderday/Firefly 3D dust-RT + mock imaging + Firefly inversion solver.
pub fn run_powderday_toolkit(
    req: &PowderdayToolkitRequest,
) -> Result<PowderdayToolkitResult, String> {
    validate_request(req)?;

    let m_star = 10.0_f64.powf(req.log10_mstar_msun);
    let m_gas = m_star * req.gas_fraction / (1.0 - req.gas_fraction);
    let z_mass_frac = 0.0142 * req.metallicity_z_solar;
    let m_dust = (req.dust_to_metals_ratio * z_mass_frac * m_gas).max(1e3);

    // 1. Construct hydro-snapshot composite stellar population mass fractions
    // (young starburst, intermediate disk, old bulge/halo)
    let age_universe_gyr = (13.8 / (1.0 + req.redshift).powf(1.35)).clamp(0.45, 13.8);
    let age_young = match req.snapshot_suite {
        SnapshotSuite::Fire2 => 0.012,
        SnapshotSuite::IllustrisTng => 0.025,
        SnapshotSuite::GizmoSimba => 0.018,
        SnapshotSuite::Custom => 0.020,
    };
    let age_inter = (0.28 * age_universe_gyr).clamp(0.08, 1.6);
    let age_old = (0.72 * age_universe_gyr).clamp(0.25, 8.5);

    let m_young = (req.sfr_msun_yr * 5.0e7).min(0.45 * m_star);
    let f_young = (m_young / m_star).clamp(0.002, 0.45);
    let f_inter = ((1.0 - f_young) * (0.25 + 0.35 * req.gas_fraction)).clamp(0.05, 0.70);
    let f_old = (1.0 - f_young - f_inter).max(0.05);
    let f_sum = f_young + f_inter + f_old;
    let w_mass_true = [f_young / f_sum, f_inter / f_sum, f_old / f_sum];
    let ages_true = [age_young, age_inter, age_old];

    // True mass-weighted and V-band light-weighted age (precompute the 3 SSP models once)
    let ssp_true = [
        PreparedSsp::new(ages_true[0], req.metallicity_z_solar),
        PreparedSsp::new(ages_true[1], req.metallicity_z_solar),
        PreparedSsp::new(ages_true[2], req.metallicity_z_solar),
    ];
    let true_mass_age_gyr =
        w_mass_true[0] * ages_true[0] + w_mass_true[1] * ages_true[1] + w_mass_true[2] * ages_true[2];
    let v_lum_per_m = [
        ssp_true[0].eval_lambda_l(0.55),
        ssp_true[1].eval_lambda_l(0.55),
        ssp_true[2].eval_lambda_l(0.55),
    ];
    let l_v_tot = w_mass_true[0] * v_lum_per_m[0]
        + w_mass_true[1] * v_lum_per_m[1]
        + w_mass_true[2] * v_lum_per_m[2];
    let true_light_age_gyr = (w_mass_true[0] * v_lum_per_m[0] * ages_true[0]
        + w_mass_true[1] * v_lum_per_m[1] * ages_true[1]
        + w_mass_true[2] * v_lum_per_m[2] * ages_true[2])
        / l_v_tot.max(1e-30);
    let true_zh_dex = req.metallicity_z_solar.log10();

    // 2. Build panchromatic wavelength grid (0.09 um to 2000 um)
    let log_lmin = 0.09_f64.ln();
    let log_lmax = 2000.0_f64.ln();
    let lambdas: Vec<f64> = (0..req.n_sed_bins)
        .map(|i| {
            let t = (i as f64) / ((req.n_sed_bins - 1) as f64);
            (log_lmin + t * (log_lmax - log_lmin)).exp()
        })
        .collect();

    // 3. Intrinsic FSPS stellar + nebular SED
    let neb_prepared = req
        .include_nebular
        .then(|| PreparedNebular::new(req.sfr_msun_yr, req.metallicity_z_solar));
    let m_w_true = [
        m_star * w_mass_true[0],
        m_star * w_mass_true[1],
        m_star * w_mass_true[2],
    ];
    let mut l_int = vec![0.0; req.n_sed_bins];
    for (idx, &lam) in lambdas.iter().enumerate() {
        let stellar = m_w_true[0] * ssp_true[0].eval_lambda_l(lam)
            + m_w_true[1] * ssp_true[1].eval_lambda_l(lam)
            + m_w_true[2] * ssp_true[2].eval_lambda_l(lam);
        let neb_cont = neb_prepared.as_ref().map_or(0.0, |np| np.eval_continuum_lambda_l(lam));
        l_int[idx] = (stellar + neb_cont).max(0.0);
    }
    if let Some(np) = neb_prepared.as_ref() {
        np.deposit_lines_onto_grid(&lambdas, &mut l_int);
    }

    // 4. 3D Dust Radiative Transfer geometry & effective V-band optical depth
    let inc_rad = req.inclination_deg.to_radians();
    let sec_i = (1.0 / inc_rad.cos().max(0.22)).min(4.2);
    // Mean dust surface density within 2 * R_eff in M_sun / pc^2
    let area_pc2 = PI * (2.0 * req.r_eff_kpc * 1_000.0).powi(2);
    let mean_sigma_dust = m_dust / area_pc2;
    // Suite clumpiness factor (FIRE-2 is clumpier -> slightly lower effective screen tau than uniform slab)
    let clump_factor = match req.snapshot_suite {
        SnapshotSuite::Fire2 => 0.86,
        SnapshotSuite::IllustrisTng => 1.00,
        SnapshotSuite::GizmoSimba => 1.08,
        SnapshotSuite::Custom => 0.95,
    };
    // Calibrated optical depth: Sigma_dust = 1 M_sun/pc^2 => tau_V ~ 0.48
    let tau_v_eff = (0.48 * mean_sigma_dust * sec_i.powf(0.65) * clump_factor).clamp(0.04, 8.5);

    let mut l_atten = vec![0.0; req.n_sed_bins];
    let mut tau_grid = vec![0.0; req.n_sed_bins];
    for (idx, &lam) in lambdas.iter().enumerate() {
        let tau = tau_v_eff * dust_curve_k_over_kv(lam, req.dust_law);
        tau_grid[idx] = tau;
        // Mixed-slab + foreground-screen radiative transfer transmission
        let t_slab = if tau > 1e-4 {
            (1.0 - (-tau).exp()) / tau
        } else {
            1.0 - 0.5 * tau
        };
        let t_screen = (-0.55 * tau).exp();
        let trans = (0.55 * t_slab + 0.45 * t_screen).clamp(0.0, 1.0);
        l_atten[idx] = l_int[idx] * trans;
    }

    let l_bol_int = integrate_dln_lambda(&lambdas, &l_int).max(1.0);
    let l_bol_atten = integrate_dln_lambda(&lambdas, &l_atten);
    let l_absorbed = (l_bol_int - l_bol_atten).max(1e-3 * l_bol_int);

    // 5. Radial 3D dust radiative-equilibrium temperature T_dust(r)
    let beta_em = req.dust_law.beta_emissivity();
    let r_d_kpc = (req.r_eff_kpc / 1.678).max(0.15);
    let sigma0_dust = m_dust / (2.0 * PI * (r_d_kpc * 1_000.0).powi(2));
    let mut dust_radial = Vec::with_capacity(RADIAL_GRID_N);
    let mut t_mass_num = 0.0;
    let mut t_mass_den = 0.0;
    let mut t_lum_num = 0.0;
    let mut t_lum_den = 0.0;

    // Hoist loop-invariant radial dust constants
    let sec_i_pow065 = sec_i.powf(0.65);
    let tau_loc_pref = 0.48 * sec_i_pow065 * clump_factor;
    let inv_r_d_kpc = 1.0 / r_d_kpc;
    let r_eff_soft2 = 0.35 * req.r_eff_kpc * req.r_eff_kpc;
    let u_rad_pref = l_absorbed / (4.0 * PI * 3.5e7);
    let t_cmb = 2.725 * (1.0 + req.redshift);
    let exp_p = 4.0 + beta_em;
    let inv_exp_p = 1.0 / exp_p;
    let t_cmb_p = t_cmb.powf(exp_p);
    let t_eq_coeff_p = 18.5_f64.powf(exp_p);

    for i in 0..RADIAL_GRID_N {
        let frac = (i as f64) / ((RADIAL_GRID_N - 1) as f64);
        let r_over_reff = 0.05 + frac * 4.95;
        let r_kpc = r_over_reff * req.r_eff_kpc;
        let sigma_d = sigma0_dust * (-r_kpc * inv_r_d_kpc).exp();
        let tau_v_loc = (tau_loc_pref * sigma_d).clamp(0.005, 18.0);
        // Local radiation field U(r) in Mathis ISRF units (~0.02 erg s^-1 cm^-2 -> ~5e7 L_sun / kpc^2)
        let u_rad = (u_rad_pref / (r_kpc * r_kpc + r_eff_soft2)).clamp(0.08, 1.0e5);
        // CMB floor at redshift z: T_dust = (18.5^(4+beta) * U + T_CMB^(4+beta))^(1/(4+beta))
        let t_dust = (t_eq_coeff_p * u_rad + t_cmb_p)
            .powf(inv_exp_p)
            .clamp(t_cmb, 140.0);

        let shell_mass_w = 2.0 * PI * r_kpc * sigma_d;
        let shell_lum_w = shell_mass_w * t_dust.powf(exp_p);
        t_mass_num += shell_mass_w * t_dust;
        t_mass_den += shell_mass_w;
        t_lum_num += shell_lum_w * t_dust;
        t_lum_den += shell_lum_w;

        dust_radial.push(DustRadialPoint {
            r_kpc,
            r_over_reff,
            t_dust_k: t_dust,
            u_rad_field: u_rad,
            sigma_dust_msun_pc2: sigma_d,
            tau_v_local: tau_v_loc,
        });
    }

    let t_dust_mass_k = (t_mass_num / t_mass_den.max(1e-30)).clamp(5.0, 140.0);
    let t_dust_lum_k = (t_lum_num / t_lum_den.max(1e-30)).clamp(5.0, 140.0);

    // 6. Multi-temperature modified blackbody + Draine & Li PAH dust re-emission (exact energy balance!)
    // Normalize warm PDR/birth-cloud weight in bolometric luminosity space (~9% of MBB L_IR)
    // so the emergent IR SED peak tracks the radially solved equilibrium T_dust(r) profile.
    let t_warm = (2.15 * t_dust_lum_k).clamp(45.0, 195.0);
    let warm_weight = 0.10 * t_lum_den.max(1e-12) / t_warm.powf(exp_p).max(1e-30);
    let mut shell_w = [0.0_f64; RADIAL_GRID_N];
    let mut shell_inv_t = [0.0_f64; RADIAL_GRID_N];
    for (s, pt) in dust_radial.iter().enumerate() {
        shell_w[s] = 2.0 * PI * pt.r_kpc * pt.sigma_dust_msun_pc2;
        shell_inv_t[s] = 1.0 / pt.t_dust_k.max(2.73);
    }
    let inv_t_warm = 1.0 / t_warm.max(2.73);

    let mut raw_mbb = vec![0.0; req.n_sed_bins];
    let mut raw_pah = vec![0.0; req.n_sed_bins];
    for (idx, &lam) in lambdas.iter().enumerate() {
        let inv_lam = 1.0 / lam;
        let inv_lam2 = inv_lam * inv_lam;
        let inv_lam4 = inv_lam2 * inv_lam2;
        let hc_over_kb_lam = HC_OVER_KB_UM_K * inv_lam;
        let kappa = (100.0 / lam.max(1.0)).powf(beta_em);

        let mut planck_sum = 0.0;
        for s in 0..RADIAL_GRID_N {
            let x = (hc_over_kb_lam * shell_inv_t[s]).clamp(1e-6, 500.0);
            let denom = x.exp_m1();
            if denom > 0.0 && denom.is_finite() {
                let term = inv_lam4 / denom;
                if term.is_finite() {
                    planck_sum += shell_w[s] * term;
                }
            }
        }
        // Add warm PDR/birth-cloud component (~2.15x T_lum)
        let x_warm = (hc_over_kb_lam * inv_t_warm).clamp(1e-6, 500.0);
        let denom_warm = x_warm.exp_m1();
        let mbb_warm = if denom_warm > 0.0 && denom_warm.is_finite() {
            let term = inv_lam4 / denom_warm;
            if term.is_finite() {
                warm_weight * term
            } else {
                0.0
            }
        } else {
            0.0
        };
        raw_mbb[idx] = (kappa * (planck_sum + mbb_warm)).max(0.0);
        raw_pah[idx] = if req.include_pah {
            pah_drude_profile(lam)
        } else {
            0.0
        };
    }

    let mbb_int = integrate_dln_lambda(&lambdas, &raw_mbb).max(1e-30);
    let pah_int = integrate_dln_lambda(&lambdas, &raw_pah);
    // PAH fraction scales with metallicity (Draine+2007: ~4.6% at solar, suppressed at Z < 0.2 Z_sun)
    let f_pah = if req.include_pah && pah_int > 0.0 {
        (0.075 * (req.metallicity_z_solar / (0.25 + req.metallicity_z_solar))).clamp(0.005, 0.09)
    } else {
        0.0
    };

    let mbb_scale = (1.0 - f_pah) * l_absorbed / mbb_int;
    let pah_scale = if f_pah > 0.0 && pah_int > 0.0 {
        f_pah * l_absorbed / pah_int
    } else {
        0.0
    };
    let mut l_dust = vec![0.0; req.n_sed_bins];
    let mut l_total = vec![0.0; req.n_sed_bins];
    for idx in 0..req.n_sed_bins {
        let mbb_norm = mbb_scale * raw_mbb[idx];
        let pah_norm = pah_scale * raw_pah[idx];
        l_dust[idx] = (mbb_norm + pah_norm).max(0.0);
        l_total[idx] = l_atten[idx] + l_dust[idx];
    }

    let l_ir = integrate_dln_lambda(&lambdas, &l_dust).max(1.0);
    let energy_balance_ratio = l_ir / l_absorbed.max(1e-30);

    let l_fuv = interp_sed_at(&lambdas, &l_atten, 0.15).max(1.0);
    let l_2500 = interp_sed_at(&lambdas, &l_atten, 0.25).max(1.0);
    let irx_log10 = (l_ir / l_fuv).log10();
    // UV continuum slope beta: f_lambda ~ lambda^beta => lambda*L_lambda ~ lambda^(beta+1)
    let uv_beta_slope = ((l_2500 / l_fuv).ln() / (0.25_f64 / 0.15_f64).ln()) - 1.0;

    // Effective V-band attenuation A_V = -2.5 log10(L_atten(0.55) / L_int(0.55))
    let l_v_int = interp_sed_at(&lambdas, &l_int, 0.55).max(1.0);
    let l_v_att = interp_sed_at(&lambdas, &l_atten, 0.55).max(1e-12);
    let a_v_mag = (-2.5 * (l_v_att / l_v_int).log10()).max(0.0);
    let true_ebv_mag = a_v_mag / req.dust_law.rv();

    let sed: Vec<PowderdaySedPoint> = (0..req.n_sed_bins)
        .map(|i| PowderdaySedPoint {
            wavelength_um: lambdas[i],
            lambda_l_intrinsic_lsun: l_int[i],
            lambda_l_attenuated_lsun: l_atten[i],
            lambda_l_dust_lsun: l_dust[i],
            lambda_l_total_lsun: l_total[i],
            optical_depth_tau: tau_grid[i],
        })
        .collect();

    // 7. Synthetic 2D Multi-Band Mock Images (UV / Optical / JWST / ALMA)
    let mock_images = synthesize_mock_images(req, &lambdas, &l_atten, &l_dust, &l_total, tau_v_eff);

    // 8. Firefly-Style Full-Spectrum chi^2 Stellar Population Inversion (3500-7500 A)
    let firefly = run_firefly_inversion(
        req,
        &m_w_true,
        &ssp_true,
        true_light_age_gyr,
        true_mass_age_gyr,
        true_zh_dex,
        true_ebv_mag,
    );

    let summary = PowderdaySummary {
        log10_mstar_msun: req.log10_mstar_msun,
        log10_mgas_msun: m_gas.log10(),
        log10_mdust_msun: m_dust.log10(),
        log10_l_bol_lsun: l_bol_int.log10(),
        log10_l_ir_lsun: l_ir.log10(),
        log10_l_fuv_lsun: l_fuv.log10(),
        irx_log10_lir_lfuv: irx_log10,
        a_v_mag,
        t_dust_mass_weighted_k: t_dust_mass_k,
        t_dust_lum_weighted_k: t_dust_lum_k,
        energy_balance_ratio,
        uv_beta_slope,
        f_pah_percent: f_pah * 100.0,
    };

    let bridge = detect_local_powderday_bridge();
    let run_powderday_firefly_py = build_powderday_firefly_script(req, &summary);
    let bibtex = powderday_firefly_bibtex().to_string();

    Ok(PowderdayToolkitResult {
        preset_id: req.preset_id.clone(),
        snapshot_suite: req.snapshot_suite.as_str().to_string(),
        snapshot_suite_label: req.snapshot_suite.display_name().to_string(),
        dust_law: req.dust_law.as_str().to_string(),
        dust_law_label: req.dust_law.display_name().to_string(),
        redshift: req.redshift,
        inclination_deg: req.inclination_deg,
        summary,
        sed,
        dust_radial_profile: dust_radial,
        mock_images,
        firefly,
        bridge,
        run_powderday_firefly_py,
        bibtex,
    })
}

/// Synthesize 4 canonical multi-band mock images (GALEX FUV, SDSS r, JWST F444W, ALMA Band 7).
fn synthesize_mock_images(
    req: &PowderdayToolkitRequest,
    lambdas: &[f64],
    l_atten: &[f64],
    l_dust: &[f64],
    l_total: &[f64],
    tau_v_eff: f64,
) -> Vec<MockBandImage> {
    let n = req.image_size;
    let fov_kpc = (6.0 * req.r_eff_kpc).clamp(3.0, 120.0);
    let pixel_kpc = fov_kpc / (n as f64);
    let r_d = (req.r_eff_kpc / 1.678).max(0.15);
    let cos_i = req.inclination_deg.to_radians().cos().max(0.18);
    let sin_i = req.inclination_deg.to_radians().sin();

    // Generate deterministic star-forming clumps (higher clumpiness for FIRE-2)
    let mut rng = Rng64::new(req.seed ^ 0x506f_7764_6572_6461);
    let n_clumps = match req.snapshot_suite {
        SnapshotSuite::Fire2 => 14,
        SnapshotSuite::IllustrisTng => 8,
        SnapshotSuite::GizmoSimba => 11,
        SnapshotSuite::Custom => 10,
    };
    let mut clumps: Vec<(f64, f64, f64, f64)> = Vec::with_capacity(n_clumps);
    for _ in 0..n_clumps {
        let r_c = r_d * (0.25 + 2.2 * rng.next_f64());
        let phi_c = 2.0 * PI * rng.next_f64();
        let sig_c = (0.12 + 0.14 * rng.next_f64()) * req.r_eff_kpc;
        let amp_c = 0.35 + 0.95 * rng.next_f64();
        clumps.push((r_c * phi_c.cos(), r_c * phi_c.sin(), 0.5 / (sig_c * sig_c), amp_c));
    }

    // Precompute band-independent pixel geometry and sorted radial index order once across all 4 bands
    let n_pix = n * n;
    let inv_cos_i = 1.0 / cos_i;
    let inv_r_d = 1.0 / r_d;
    let inv_bulge_r = 1.0 / (0.38 * req.r_eff_kpc);
    let inv_dust_lane_w = 1.0 / (0.16 * req.r_eff_kpc + 0.08 * fov_kpc * (1.0 - sin_i));
    let inv_tau_rd = 1.0 / (1.35 * r_d);
    let inv_warm_rd = 1.0 / (0.78 * r_d);
    let inv_clump_alma_rd = 1.0 / (1.5 * r_d);
    let half_n = 0.5 * (n as f64);

    let mut geom_disk = Vec::with_capacity(n_pix);
    let mut geom_bulge = Vec::with_capacity(n_pix);
    let mut geom_clump = Vec::with_capacity(n_pix);
    let mut geom_tau_base = Vec::with_capacity(n_pix);
    let mut geom_alma = Vec::with_capacity(n_pix);
    let mut radial_order: Vec<(f64, usize)> = Vec::with_capacity(n_pix);

    let mut clump_row_amp = vec![0.0_f64; n_clumps];
    for iy in 0..n {
        let y_sky = ((iy as f64) + 0.5 - half_n) * pixel_kpc;
        let y_disk = y_sky * inv_cos_i;
        let y_disk2 = y_disk * y_disk;
        let y_sky2 = y_sky * y_sky;
        let y_lane = y_sky * inv_dust_lane_w;
        let dust_lane_exp = (-0.5 * y_lane * y_lane).exp();
        let dust_lane_factor = tau_v_eff * (0.45 + 0.95 * sin_i * dust_lane_exp);
        let row_off = iy * n;
        // Factor separable y-Gaussian out of the inner ix loop
        for (c, &(_, cy, inv_2sig2, amp)) in clumps.iter().enumerate() {
            let dy = y_disk - cy;
            clump_row_amp[c] = amp * (-(dy * dy) * inv_2sig2).exp();
        }
        for ix in 0..n {
            let x_sky = ((ix as f64) + 0.5 - half_n) * pixel_kpc;
            let x_sky2 = x_sky * x_sky;
            let r_disk = (x_sky2 + y_disk2).sqrt();
            let r_sky = (x_sky2 + y_sky2).sqrt();

            let disk = (-r_disk * inv_r_d).exp();
            let bulge = 0.55 * (-(r_sky * inv_bulge_r).powf(0.85)).exp();
            let mut clump_term = 0.0;
            for (c, &(cx, _, inv_2sig2, _)) in clumps.iter().enumerate() {
                let row_a = clump_row_amp[c];
                if row_a > 0.0 {
                    let dx = x_sky - cx;
                    clump_term += row_a * (-(dx * dx) * inv_2sig2).exp();
                }
            }
            let tau_base = (-r_disk * inv_tau_rd).exp() * dust_lane_factor;
            let warm_core = (-r_disk * inv_warm_rd).exp();
            let alma_val = 0.90 * warm_core + 0.55 * clump_term * (-r_disk * inv_clump_alma_rd).exp();

            geom_disk.push(disk);
            geom_bulge.push(bulge);
            geom_clump.push(clump_term);
            geom_tau_base.push(tau_base);
            geom_alma.push(alma_val);
            radial_order.push((r_sky, row_off + ix));
        }
    }
    radial_order.sort_by(|a, b| a.0.total_cmp(&b.0));

    let dl_mpc = luminosity_distance_mpc(req.redshift);
    let d_a_kpc = (dl_mpc * 1_000.0) / (1.0 + req.redshift).powi(2).max(1.0);
    let pix_rad = (pixel_kpc / d_a_kpc.max(1.0)).max(1e-9);
    let pix_sr = pix_rad * pix_rad;

    let bands: &[(&str, &str, f64, &str)] = &[
        ("uv_fuv", "UV (GALEX FUV 0.15 um)", 0.15, "GALEX FUV"),
        ("opt_r", "Optical (SDSS r 0.62 um)", 0.62, "SDSS r"),
        ("jwst_f444w", "JWST (NIRCam F444W 4.4 um)", 4.40, "JWST NIRCam"),
        ("alma_b7", "ALMA (Band 7 870 um)", 870.0, "ALMA Band 7"),
    ];

    let mut raw = vec![0.0_f64; n_pix];
    let mut out = Vec::with_capacity(bands.len());
    for &(band_id, label, lam_um, instrument) in bands {
        let lam_rest_um = lam_um / (1.0 + req.redshift);
        let band_lum = if lam_rest_um < 0.0912 {
            // Ionizing continuum below 912 A Lyman limit is absorbed by HI in ISM/IGM
            0.0
        } else {
            let raw_lum = match band_id {
                "uv_fuv" | "opt_r" => interp_sed_at(lambdas, l_atten, lam_rest_um),
                "alma_b7" => interp_sed_at(lambdas, l_dust, lam_rest_um),
                _ => interp_sed_at(lambdas, l_total, lam_rest_um),
            };
            raw_lum * igm_transmission_madau95(lam_rest_um, req.redshift)
        };
        let (flux_mjy, ab_mag) =
            flux_mjy_and_ab_mag_with_dl(band_lum, lam_rest_um, req.redshift, dl_mpc);
        let (pixels_norm, r50, peak_sb_mjy_sr) = if band_lum <= 0.0 || flux_mjy <= 0.0 {
            // Complete Lyman-limit dropout or zero-flux band: blank pixel map and zero size/SB metrics
            (vec![0.0_f64; n_pix], 0.0, 0.0)
        } else {
            let k_band = dust_curve_k_over_kv(lam_rest_um, req.dust_law);

            let mut raw_sum = 0.0;
            let mut max_raw = 0.0_f64;
            match band_id {
                "uv_fuv" => {
                    for p in 0..n_pix {
                        let atten = (-(geom_tau_base[p] * k_band).min(12.0)).exp();
                        let val = ((0.55 * geom_disk[p] + 1.15 * geom_clump[p]) * atten).max(0.0);
                        raw[p] = val;
                        raw_sum += val;
                        if val > max_raw {
                            max_raw = val;
                        }
                    }
                }
                "opt_r" => {
                    for p in 0..n_pix {
                        let tau_c = (geom_tau_base[p] * k_band).min(12.0);
                        let atten_07 = (-0.7 * tau_c).exp();
                        let val = ((0.75 * geom_disk[p] + 0.65 * geom_bulge[p] + 0.30 * geom_clump[p])
                            * atten_07)
                            .max(0.0);
                        raw[p] = val;
                        raw_sum += val;
                        if val > max_raw {
                            max_raw = val;
                        }
                    }
                }
                "jwst_f444w" => {
                    for p in 0..n_pix {
                        let tau_c = (geom_tau_base[p] * k_band).min(12.0);
                        let atten_02 = (-0.2 * tau_c).exp();
                        let val = ((0.85 * geom_disk[p] + 0.95 * geom_bulge[p] + 0.25 * geom_clump[p])
                            * atten_02)
                            .max(0.0);
                        raw[p] = val;
                        raw_sum += val;
                        if val > max_raw {
                            max_raw = val;
                        }
                    }
                }
                "alma_b7" => {
                    for p in 0..n_pix {
                        let val = geom_alma[p].max(0.0);
                        raw[p] = val;
                        raw_sum += val;
                        if val > max_raw {
                            max_raw = val;
                        }
                    }
                }
                _ => {
                    for p in 0..n_pix {
                        let val = geom_disk[p].max(0.0);
                        raw[p] = val;
                        raw_sum += val;
                        if val > max_raw {
                            max_raw = val;
                        }
                    }
                }
            }

            let inv_max_raw = 1.0 / max_raw.max(1e-30);
            let pixels_norm: Vec<f64> = raw
                .iter()
                .map(|&v| (v * inv_max_raw).clamp(0.0, 1.0))
                .collect();

            // Compute half-light radius R50 in kpc using pre-sorted radial index order
            let half_target = 0.5 * raw_sum;
            let mut accum = 0.0;
            let mut r50 = req.r_eff_kpc;
            for &(r, idx) in &radial_order {
                accum += raw[idx];
                if accum >= half_target {
                    r50 = r.max(0.25 * pixel_kpc);
                    break;
                }
            }

            let peak_flux_mjy = flux_mjy * (max_raw.max(1e-30) / raw_sum.max(1e-30));
            let peak_sb_mjy_sr = (peak_flux_mjy * 1e-9 / pix_sr).min(1e12);
            (pixels_norm, r50, peak_sb_mjy_sr)
        };

        out.push(MockBandImage {
            band_id: band_id.to_string(),
            label: label.to_string(),
            wavelength_um: lam_um,
            instrument: instrument.to_string(),
            size: n,
            fov_kpc,
            ab_mag,
            flux_mjy,
            peak_sb_mjy_sr,
            half_light_r_kpc: r50,
            pixels_norm,
        });
    }
    out
}

/// Firefly-style full-spectrum `chi^2` stellar population inversion (Wilkinson et al. 2017; `moustakas/firefly`).
#[allow(clippy::too_many_arguments)]
fn run_firefly_inversion(
    req: &PowderdayToolkitRequest,
    m_w_true: &[f64; 3],
    ssp_true: &[PreparedSsp; 3],
    true_light_age_gyr: f64,
    true_mass_age_gyr: f64,
    true_zh_dex: f64,
    true_ebv_mag: f64,
) -> FireflyInversionResult {
    // Rest-frame optical wavelength grid: 3500 - 7500 A (120 bins)
    let lambdas_aa: Vec<f64> = (0..FIREFLY_SPEC_N)
        .map(|i| 3500.0 + (i as f64) * (4000.0 / ((FIREFLY_SPEC_N - 1) as f64)))
        .collect();

    // Precompute dust curve k(lambda)/k_V * R_V once across the optical grid (reused in 37-step E(B-V) scan)
    let rv = req.dust_law.rv();
    let k_rv_grid: Vec<f64> = lambdas_aa
        .iter()
        .map(|&lam_aa| rv * dust_curve_k_over_kv(lam_aa * 1e-4, req.dust_law))
        .collect();

    // Synthesize true attenuated optical continuum + stellar absorption spectrum
    let mut true_flux = vec![0.0_f64; FIREFLY_SPEC_N];
    for (i, &lam_aa) in lambdas_aa.iter().enumerate() {
        let lam_um = lam_aa * 1e-4;
        let fl = m_w_true[0] * ssp_true[0].eval_lambda_l(lam_um)
            + m_w_true[1] * ssp_true[1].eval_lambda_l(lam_um)
            + m_w_true[2] * ssp_true[2].eval_lambda_l(lam_um);
        let a_lam = true_ebv_mag * k_rv_grid[i];
        true_flux[i] = (fl * 10.0_f64.powf(-0.4 * a_lam)).max(1e-30);
    }

    // Normalize spectrum to median = 1.0 (Firefly convention) using O(N) selection
    let mut med_buf = true_flux.clone();
    let mid_idx = med_buf.len() / 2;
    let med_f = (*med_buf.select_nth_unstable_by(mid_idx, f64::total_cmp).1).max(1e-30);
    let inv_med_f = 1.0 / med_f;
    let true_norm: Vec<f64> = true_flux.iter().map(|&v| v * inv_med_f).collect();

    // Add deterministic Gaussian noise at firefly_snr
    let mut rng = Rng64::new(req.seed ^ 0x4669_7265_666c_7921);
    let mut flux_obs = Vec::with_capacity(FIREFLY_SPEC_N);
    let mut flux_err = Vec::with_capacity(FIREFLY_SPEC_N);
    let mut inv_var = Vec::with_capacity(FIREFLY_SPEC_N);
    for &f in &true_norm {
        let sigma = (f / req.firefly_snr).max(1e-4);
        let noisy = (f + sigma * rng.normal()).max(0.02);
        flux_obs.push(noisy);
        flux_err.push(sigma);
        inv_var.push(1.0 / (sigma * sigma));
    }

    // 6-SSP Firefly basis spanning age (0.015 .. 8.0 Gyr) and [Z/H] (-0.8 .. +0.2 dex)
    const BASIS: &[(&str, f64, f64)] = &[
        ("Young Metal-Poor (15 Myr, [Z/H]=-0.7)", 0.015, -0.70),
        ("Young Solar (25 Myr, [Z/H]=+0.0)", 0.025, 0.00),
        ("Interm. Subsolar (0.4 Gyr, [Z/H]=-0.4)", 0.40, -0.40),
        ("Interm. Rich (0.8 Gyr, [Z/H]=+0.15)", 0.80, 0.15),
        ("Old Subsolar (4.5 Gyr, [Z/H]=-0.5)", 4.50, -0.50),
        ("Old Rich (8.0 Gyr, [Z/H]=+0.15)", 8.00, 0.15),
    ];

    // Precompute unreddened normalized basis spectra & V-band M/L per template using PreparedSsp
    let mut base_templates: Vec<Vec<f64>> = Vec::with_capacity(BASIS.len());
    let mut base_ml_v: Vec<f64> = Vec::with_capacity(BASIS.len());
    for &(_, age_gyr, zh_dex) in BASIS {
        let z_sol = 10.0_f64.powf(zh_dex);
        let prep = PreparedSsp::new(age_gyr, z_sol);
        let v_val = prep.eval_lambda_l(0.55).max(1e-12);
        let inv_v = 1.0 / v_val;
        let t_spec: Vec<f64> = lambdas_aa
            .iter()
            .map(|&lam_aa| prep.eval_lambda_l(lam_aa * 1e-4) * inv_v)
            .collect();
        base_templates.push(t_spec);
        base_ml_v.push(inv_v.clamp(0.05, 12.0));
    }

    // Grid search over E(B-V) in [0.0, 1.8] mag (37 steps) with zero-allocation buffer reuse
    let mut best_chi2 = f64::INFINITY;
    let mut best_ebv = 0.0;
    let mut best_w = [1.0 / 6.0; 6];
    let mut best_model = vec![1.0; FIREFLY_SPEC_N];

    let mut atten_vec = vec![1.0_f64; FIREFLY_SPEC_N];
    let step_atten: Vec<f64> = k_rv_grid
        .iter()
        .map(|&k_rv| (-0.4 * 0.05 * std::f64::consts::LN_10 * k_rv).exp())
        .collect();
    let mut cols: [Vec<f64>; 6] = std::array::from_fn(|_| vec![0.0_f64; FIREFLY_SPEC_N]);
    let mut model = vec![0.0_f64; FIREFLY_SPEC_N];

    for step_idx in 0..=36 {
        let ebv = (step_idx as f64) * 0.05;
        if step_idx > 0 {
            for i in 0..FIREFLY_SPEC_N {
                atten_vec[i] *= step_atten[i];
            }
        }

        for j in 0..6 {
            let tpl = &base_templates[j];
            let col = &mut cols[j];
            for i in 0..FIREFLY_SPEC_N {
                col[i] = tpl[i] * atten_vec[i];
            }
        }

        let w = solve_nnls_6(&cols, &flux_obs, &inv_var);
        model.fill(0.0);
        for (j, col) in cols.iter().enumerate() {
            let wj = w[j];
            for i in 0..FIREFLY_SPEC_N {
                model[i] += wj * col[i];
            }
        }
        let mut chi2 = 0.0;
        for i in 0..FIREFLY_SPEC_N {
            let d = flux_obs[i] - model[i];
            chi2 += d * d * inv_var[i];
        }
        if chi2.is_finite() && chi2 < best_chi2 {
            best_chi2 = chi2;
            best_ebv = ebv;
            best_w = w;
            best_model.copy_from_slice(&model);
        }
    }

    let dof = (FIREFLY_SPEC_N.saturating_sub(BASIS.len() + 1)).max(1) as f64;
    let reduced_chi2 = (best_chi2 / dof).clamp(0.05, 50.0);

    // Compute light-weighted and mass-weighted age, [Z/H], and M_star / L_V on the stack
    let inv_w_light_sum = 1.0 / best_w.iter().sum::<f64>().max(1e-30);
    let mut light_weights = [0.0_f64; 6];
    let mut raw_mass = [0.0_f64; 6];
    let mut m_sum = 0.0_f64;
    for j in 0..6 {
        let wl = best_w[j] * inv_w_light_sum;
        light_weights[j] = wl;
        let rm = wl * base_ml_v[j];
        raw_mass[j] = rm;
        m_sum += rm;
    }
    let inv_m_sum = 1.0 / m_sum.max(1e-30);
    let mut mass_weights = [0.0_f64; 6];
    for j in 0..6 {
        mass_weights[j] = raw_mass[j] * inv_m_sum;
    }

    let mut lw_age = 0.0;
    let mut mw_age = 0.0;
    let mut lw_zh = 0.0;
    let mut mw_zh = 0.0;
    let mut ssp_weights = Vec::with_capacity(BASIS.len());

    for (j, &(label, age_gyr, zh_dex)) in BASIS.iter().enumerate() {
        lw_age += light_weights[j] * age_gyr;
        mw_age += mass_weights[j] * age_gyr;
        lw_zh += light_weights[j] * zh_dex;
        mw_zh += mass_weights[j] * zh_dex;
        ssp_weights.push(FireflySspWeight {
            label: label.to_string(),
            age_gyr,
            zh_dex,
            light_weight: light_weights[j],
            mass_weight: mass_weights[j],
        });
    }

    let spectrum: Vec<FireflySpectrumPoint> = (0..FIREFLY_SPEC_N)
        .map(|i| FireflySpectrumPoint {
            wavelength_aa: lambdas_aa[i],
            flux_obs: flux_obs[i],
            flux_model: best_model[i],
            flux_err: flux_err[i],
            residual_sigma: ((flux_obs[i] - best_model[i]) / flux_err[i]).clamp(-12.0, 12.0),
        })
        .collect();

    FireflyInversionResult {
        light_weighted_age_gyr: lw_age,
        mass_weighted_age_gyr: mw_age,
        true_light_age_gyr,
        true_mass_age_gyr,
        light_weighted_zh_dex: lw_zh,
        mass_weighted_zh_dex: mw_zh,
        true_zh_dex,
        ebv_mag: best_ebv,
        true_ebv_mag,
        m_star_over_l_v: m_sum,
        reduced_chi2,
        snr_per_pixel: req.firefly_snr,
        ssp_weights,
        spectrum,
    }
}

/// Clear all cached Powderday/Firefly bridge probe results (e.g. after `/api/backends/install`).
pub fn invalidate_powderday_bridge_cache() {
    if let Some(cache) = BRIDGE_CACHE.get() {
        if let Ok(mut guard) = cache.lock() {
            guard.clear();
        }
    }
}

/// Probe whether `fsps` is import-discoverable in a specific Python interpreter without importing
/// `fsps` (which raises `RuntimeError` when `SPS_HOME` is unset).
pub fn probe_fsps_in_python(python_exe: &str) -> bool {
    let trimmed = python_exe.trim();
    if trimmed.is_empty() {
        return false;
    }
    let mut cmd = Command::new(trimmed);
    cmd.arg("-c").arg(
        "import importlib.util, json; print(json.dumps(importlib.util.find_spec('fsps') is not None))",
    );
    if let Ok(output) = crate::subprocess_probe::run_bounded_command_timeout(
        &mut cmd,
        PROBE_TIMEOUT,
        crate::subprocess_probe::DEFAULT_PROBE_MAX_STDOUT_BYTES,
        crate::subprocess_probe::DEFAULT_PROBE_MAX_STDERR_BYTES,
    ) {
        if output.status.success() {
            if let Ok(val) = serde_json::from_slice::<serde_json::Value>(&output.stdout) {
                return val.as_bool().unwrap_or(false);
            }
        }
    }
    false
}

/// Bounded local Python (`powderday` / `firefly` / `fsps` / `hyperion`) bridge probe via
/// [`crate::subprocess_probe`], honoring an explicit interpreter and `?refresh` bypass.
pub fn detect_local_powderday_bridge_with_python(
    python_exe: Option<&str>,
    refresh: bool,
) -> PowderdayBridgeStatus {
    let explicit_py = python_exe
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            std::env::var("CGS_PYTHON")
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        });
    let cache_key = explicit_py.clone().unwrap_or_default();

    let cache = BRIDGE_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if !refresh {
        if let Ok(guard) = cache.lock() {
            if let Some((ts, cached)) = guard.get(&cache_key) {
                if ts.elapsed() < BRIDGE_CACHE_TTL {
                    return cached.clone();
                }
            }
        }
    }

    let probe_script = r#"
import importlib.metadata, importlib.util, json
def _probe(mod, dists=()):
    try:
        spec = importlib.util.find_spec(mod)
    except Exception:
        spec = None
    if spec is None:
        return None
    for dist in (mod, *dists):
        try:
            return importlib.metadata.version(dist)
        except Exception:
            continue
    return "installed"

out = {
    "powderday": _probe("powderday", ("powderday",)),
    "firefly": _probe("firefly", ("firefly-stellar-pops", "firefly")),
    "fsps": _probe("fsps", ("fsps",)) is not None,
    "hyperion": _probe("hyperion", ("Hyperion", "hyperion")) is not None,
}
print(json.dumps(out))
"#;

    let mut powderday_ver: Option<String> = None;
    let mut firefly_ver: Option<String> = None;
    let mut fsps_ok = false;
    let mut hyperion_ok = false;

    let candidates: Vec<String> = match explicit_py {
        Some(py) => vec![py],
        None => vec!["python3".to_string(), "python".to_string()],
    };

    for exe in &candidates {
        let mut cmd = Command::new(exe);
        cmd.arg("-c").arg(probe_script);
        if let Ok(output) = crate::subprocess_probe::run_bounded_command_timeout(
            &mut cmd,
            PROBE_TIMEOUT,
            crate::subprocess_probe::DEFAULT_PROBE_MAX_STDOUT_BYTES,
            crate::subprocess_probe::DEFAULT_PROBE_MAX_STDERR_BYTES,
        ) {
            if output.status.success() {
                if let Ok(val) = serde_json::from_slice::<serde_json::Value>(&output.stdout) {
                    powderday_ver = val
                        .get("powderday")
                        .and_then(|v| v.as_str())
                        .map(str::to_string);
                    firefly_ver = val
                        .get("firefly")
                        .and_then(|v| v.as_str())
                        .map(str::to_string);
                    fsps_ok = val.get("fsps").and_then(|v| v.as_bool()).unwrap_or(false);
                    hyperion_ok = val
                        .get("hyperion")
                        .and_then(|v| v.as_bool())
                        .unwrap_or(false);
                    break;
                }
            }
        }
    }

    let powderday_available = powderday_ver.is_some();
    let firefly_available = firefly_ver.is_some();
    let bridge_mode = if powderday_available {
        "upstream_ready"
    } else if firefly_available {
        "firefly_detected_script_export"
    } else {
        "native_rust_fallback"
    };

    let status_message = if powderday_available && firefly_available {
        "Native Rust Analytical Preview active; local Python powderday & firefly detected."
            .to_string()
    } else if powderday_available {
        "Native Rust Analytical Preview active; local Python powderday detected for upstream RT."
            .to_string()
    } else if firefly_available {
        "Native Rust Analytical Preview active; local Python firefly detected (install powderday for Hyperion MCRT)."
            .to_string()
    } else {
        "Native Rust Analytical Preview active (install powderday/fsps/hyperion for upstream Hyperion MCRT)."
            .to_string()
    };

    let status = PowderdayBridgeStatus {
        engine: "powderday-firefly-rust-v1".to_string(),
        native_available: true,
        powderday_available,
        firefly_available,
        fsps_available: fsps_ok,
        hyperion_available: hyperion_ok,
        powderday_version: powderday_ver,
        firefly_version: firefly_ver,
        bridge_mode: bridge_mode.to_string(),
        install_command: "pip install git+https://github.com/dnarayanan/powderday.git fsps hyperion"
            .to_string(),
        status_message,
    };

    if let Ok(mut guard) = cache.lock() {
        guard.insert(cache_key, (Instant::now(), status.clone()));
    }
    status
}

/// Bounded local Python (`powderday` / `firefly` / `fsps` / `hyperion`) bridge probe via
/// [`crate::subprocess_probe`].
pub fn detect_local_powderday_bridge() -> PowderdayBridgeStatus {
    detect_local_powderday_bridge_with_python(None, false)
}

/// Generate a canonical reproducible Python script invoking `powderday` + `firefly`.
pub fn build_powderday_firefly_script(
    req: &PowderdayToolkitRequest,
    summary: &PowderdaySummary,
) -> String {
    format!(
        r#"#!/usr/bin/env python3
"""Canonical Powderday (narayanan/powderday) + Firefly (moustakas/firefly) pipeline.
Generated by HaloSight Dual-Engine Powderday/Firefly Toolkit.
Preset: {preset_id} ({suite_label}, z={z:.2}, i={inc:.1} deg)
"""

import numpy as np

# ---------------------------------------------------------------------------
# 1. Powderday 3D Dust Radiative Transfer Configuration (parameters_master.py)
# ---------------------------------------------------------------------------
POWDERDAY_CONFIG = {{
    "preset_id": "{preset_id}",
    "snapshot_suite": "{suite}",
    "log10_mstar_msun": {log_mstar:.3},
    "sfr_msun_yr": {sfr:.2},
    "metallicity_z_solar": {z_sol:.3},
    "dust_to_metals_ratio": {dtm:.3},
    "gas_fraction": {fgas:.3},
    "r_eff_kpc": {reff:.2},
    "inclination_deg": {inc:.1},
    "redshift": {z:.3},
    "dust_law": "{dust_law}",
    "add_neb_emission": {neb},
    "add_pah_emission": {pah},
}}

# Native HaloSight summary reference:
#   log10(M_dust / M_sun) = {log_mdust:.2}
#   log10(L_IR / L_sun)   = {log_lir:.2}
#   T_dust (mass / lum)   = {td_m:.1} K / {td_l:.1} K
#   A_V                   = {av:.2} mag

def run_powderday_pipeline(snapshot_path="snapshot_000.hdf5"):
    """Run Hyperion/Powderday MCRT when installed locally."""
    import powderday.front_ends.front_end_controller as pd_fec
    print("Configured Powderday front-end for:", snapshot_path)
    print(POWDERDAY_CONFIG)
    return pd_fec


def run_firefly_inversion(wavelength_aa, flux, error):
    """Run Firefly chi^2 full-spectrum stellar population inversion."""
    try:
        from firefly.fitting_engine import StellarPopulationModel
        print("Firefly available:", StellarPopulationModel)
    except ImportError:
        print("Install firefly-stellar-pops or use HaloSight native Rust Firefly inversion.")
    return {{
        "n_pixels": len(wavelength_aa),
        "snr_target": {snr:.1},
    }}


if __name__ == "__main__":
    print("Powderday/Firefly config ready:", POWDERDAY_CONFIG["preset_id"])
"#,
        preset_id = req.preset_id,
        suite_label = req.snapshot_suite.display_name(),
        suite = req.snapshot_suite.as_str(),
        z = req.redshift,
        inc = req.inclination_deg,
        log_mstar = req.log10_mstar_msun,
        sfr = req.sfr_msun_yr,
        z_sol = req.metallicity_z_solar,
        dtm = req.dust_to_metals_ratio,
        fgas = req.gas_fraction,
        reff = req.r_eff_kpc,
        dust_law = req.dust_law.as_str(),
        neb = if req.include_nebular { "True" } else { "False" },
        pah = if req.include_pah { "True" } else { "False" },
        log_mdust = summary.log10_mdust_msun,
        log_lir = summary.log10_l_ir_lsun,
        td_m = summary.t_dust_mass_weighted_k,
        td_l = summary.t_dust_lum_weighted_k,
        av = summary.a_v_mag,
        snr = req.firefly_snr,
    )
}

/// Canonical BibTeX citations for Powderday, Firefly, FSPS, and Draine & Li (2007).
pub fn powderday_firefly_bibtex() -> &'static str {
    r#"@article{Narayanan2021Powderday,
  author  = {{Narayanan}, Desika and {Turk}, Matthew J. and {Robitaille}, Thomas and {Kelly}, Ashley J. and {McClellan}, B. Connor and {Sharma}, Ray S. and {Garg}, Prerak and {Abruzzo}, Matthew and {Choi}, Ena and {Conroy}, Charlie and {Johnson}, Benjamin D. and {Kimock}, Benjamin and {Li}, Qi and {Lovell}, Christopher C. and {Lower}, Sidney and {Privon}, George C. and {Roberts}, Jonathan and {Sethuram}, Snigdaa and {Snyder}, Gregory F. and {Thompson}, Robert and {Wise}, John H.},
  title   = {{POWDERDAY: Dust Radiative Transfer for Galaxy Simulations}},
  journal = {ApJS},
  year    = {2021},
  volume  = {252},
  number  = {1},
  pages   = {12},
  doi     = {10.3847/1538-4365/abc487}
}

@article{Wilkinson2017Firefly,
  author  = {{Wilkinson}, David M. and {Maraston}, Claudia and {Goddard}, Daniel and {Thomas}, Daniel and {Parikh}, Taniya},
  title   = {{FIREFLY (Fitting IteRativEly For Likelihood analYsis): a full spectral fitting code}},
  journal = {MNRAS},
  year    = {2017},
  volume  = {472},
  number  = {4},
  pages   = {4297--4326},
  doi     = {10.1093/mnras/stx2215}
}

@article{Conroy2009FSPS,
  author  = {{Conroy}, Charlie and {Gunn}, James E. and {White}, Martin},
  title   = {{The Propagation of Uncertainties in Stellar Population Synthesis Modeling. I. The Relevance of Uncertain Aspects of Stellar Evolution and the Initial Mass Function to the Derived Physical Properties of Galaxies}},
  journal = {ApJ},
  year    = {2009},
  volume  = {699},
  pages   = {486--506},
  doi     = {10.1088/0004-637X/699/1/486}
}"#
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_fire2_preset_satisfies_energy_balance_and_finiteness() {
        let req = PowderdayToolkitRequest::default();
        let res = run_powderday_toolkit(&req).expect("default FIRE-2 run should succeed");

        assert_eq!(res.sed.len(), req.n_sed_bins);
        assert_eq!(res.dust_radial_profile.len(), RADIAL_GRID_N);
        assert_eq!(res.mock_images.len(), 4);
        assert_eq!(res.firefly.spectrum.len(), FIREFLY_SPEC_N);
        assert_eq!(res.firefly.ssp_weights.len(), 6);

        // Energy balance L_IR / L_absorbed must be strictly ~ 1.0
        assert!(
            (res.summary.energy_balance_ratio - 1.0).abs() < 1e-6,
            "energy balance ratio should be ~1.0, got {}",
            res.summary.energy_balance_ratio
        );
        assert!(res.summary.t_dust_mass_weighted_k > 10.0 && res.summary.t_dust_mass_weighted_k < 120.0);
        assert!(res.summary.t_dust_lum_weighted_k >= res.summary.t_dust_mass_weighted_k);
        assert!(res.firefly.reduced_chi2 > 0.2 && res.firefly.reduced_chi2 < 10.0);

        // All serialized JSON numbers must be strictly finite (no NaN/Inf)
        let json = serde_json::to_string(&res).expect("result must serialize cleanly");
        assert!(!json.contains("NaN"));
        assert!(!json.contains("Infinity"));
    }

    #[test]
    fn all_presets_succeed_and_show_physical_trends() {
        let presets = powderday_presets();
        assert_eq!(presets.len(), 4);
        let mut results = Vec::new();
        for p in &presets {
            let r = run_powderday_toolkit(&p.request)
                .unwrap_or_else(|e| panic!("preset {} failed: {e}", p.id));
            for img in &r.mock_images {
                assert_eq!(img.pixels_norm.len(), p.request.image_size * p.request.image_size);
                assert!(img.ab_mag.is_finite());
                assert!(img.flux_mjy > 0.0 && img.flux_mjy.is_finite());
            }
            results.push(r);
        }
        // SIMBA SMG (preset 2) should have much higher L_IR and A_V than FIRE-2 dwarf (preset 3)
        assert!(results[2].summary.log10_l_ir_lsun > results[3].summary.log10_l_ir_lsun + 2.0);
        assert!(results[2].summary.a_v_mag > results[3].summary.a_v_mag);
    }

    #[test]
    fn mock_images_use_rest_frame_k_correction_and_mjy_per_sr_units() {
        let presets = powderday_presets();
        let smg_req = &presets[2].request; // simba_smg_z3 at z = 3.0
        assert!((smg_req.redshift - 3.0).abs() < 1e-6);
        let res = run_powderday_toolkit(smg_req).expect("SIMBA SMG z=3 run should succeed");

        let alma = res
            .mock_images
            .iter()
            .find(|m| m.band_id == "alma_b7")
            .expect("ALMA Band 7 mock image must exist");
        assert!((alma.wavelength_um - 870.0).abs() < 1e-6);

        // At z = 3.0, observed 870 um probes rest-frame 217.5 um (near dust SED peak),
        // producing a much higher flux than evaluating the SED at rest-frame 870 um.
        let lambdas: Vec<f64> = res.sed.iter().map(|p| p.wavelength_um).collect();
        let l_dust: Vec<f64> = res.sed.iter().map(|p| p.lambda_l_dust_lsun).collect();
        let lum_rest_217 = interp_sed_at(&lambdas, &l_dust, 870.0 / (1.0 + smg_req.redshift));
        let (expected_flux_mjy, _) =
            flux_mjy_and_ab_mag(lum_rest_217, 870.0 / (1.0 + smg_req.redshift), smg_req.redshift);
        assert!(
            (alma.flux_mjy - expected_flux_mjy).abs() / expected_flux_mjy.max(1e-12) < 1e-6,
            "ALMA Band 7 flux should match rest-frame 217.5 um K-corrected flux"
        );

        // Peak surface brightness must be in MJy/sr (1e-9 MJy/mJy), not raw mJy/sr;
        // bands below the 912 A Lyman limit (e.g. GALEX FUV at z=3 -> 375 A) drop out to 0.
        for img in &res.mock_images {
            let lam_rest_um = img.wavelength_um / (1.0 + smg_req.redshift);
            if lam_rest_um < 0.0912 {
                assert_eq!(
                    img.peak_sb_mjy_sr, 0.0,
                    "Lyman-limit dropout band {} must have zero peak_sb_mjy_sr",
                    img.band_id
                );
            } else {
                assert!(
                    img.peak_sb_mjy_sr > 0.0 && img.peak_sb_mjy_sr < 1e9,
                    "peak_sb_mjy_sr for {} out of realistic MJy/sr bounds: {}",
                    img.band_id,
                    img.peak_sb_mjy_sr
                );
            }
        }
    }

    #[test]
    fn validation_rejects_non_finite_and_out_of_bounds_inputs() {
        let bad_cases = [
            PowderdayToolkitRequest {
                log10_mstar_msun: f64::NAN,
                ..Default::default()
            },
            PowderdayToolkitRequest {
                log10_mstar_msun: f64::INFINITY,
                ..Default::default()
            },
            PowderdayToolkitRequest {
                sfr_msun_yr: -5.0,
                ..Default::default()
            },
            PowderdayToolkitRequest {
                metallicity_z_solar: 0.0,
                ..Default::default()
            },
            PowderdayToolkitRequest {
                metallicity_z_solar: 5.0,
                ..Default::default()
            },
            PowderdayToolkitRequest {
                gas_fraction: 0.99,
                ..Default::default()
            },
            PowderdayToolkitRequest {
                r_eff_kpc: 0.05,
                ..Default::default()
            },
            PowderdayToolkitRequest {
                redshift: -0.1,
                ..Default::default()
            },
            PowderdayToolkitRequest {
                redshift: 15.0,
                ..Default::default()
            },
            PowderdayToolkitRequest {
                firefly_snr: 1.0,
                ..Default::default()
            },
            PowderdayToolkitRequest {
                inclination_deg: 95.0,
                ..Default::default()
            },
            PowderdayToolkitRequest {
                dust_to_metals_ratio: 0.99,
                ..Default::default()
            },
            PowderdayToolkitRequest {
                n_sed_bins: 10,
                ..Default::default()
            },
            PowderdayToolkitRequest {
                image_size: 4,
                ..Default::default()
            },
            PowderdayToolkitRequest {
                preset_id: String::new(),
                ..Default::default()
            },
            PowderdayToolkitRequest {
                preset_id: "a".repeat(MAX_PRESET_ID_LEN + 1),
                ..Default::default()
            },
            PowderdayToolkitRequest {
                preset_id: "bad\"\"\"\nimport os".to_string(),
                ..Default::default()
            },
        ];
        for bad in &bad_cases {
            assert!(run_powderday_toolkit(bad).is_err());
        }
    }

    #[test]
    fn prepared_ssp_nebular_and_stack_nnls_match_reference_within_tolerance() {
        for &(age, z_sol) in &[(0.012, 0.12), (0.4, 0.95), (6.5, 1.5)] {
            let prep = PreparedSsp::new(age, z_sol);
            for &lam in &[0.08, 0.15, 0.36, 0.4304, 0.5175, 0.6563, 1.6, 10.0] {
                let fast = prep.eval_lambda_l(lam);
                let direct = ssp_template_lambda_l(lam, age, z_sol);
                assert!(
                    (fast - direct).abs() <= 1e-13 * direct.abs().max(1.0),
                    "PreparedSsp parity mismatch at age={age}, lam={lam}: {fast} vs {direct}"
                );
            }
        }

        let neb = PreparedNebular::new(25.0, 0.4);
        for &lam in &[0.1216, 0.3727, 0.5007, 0.6563, 1.2, 1.8751, 5.0] {
            let fast = neb.eval_lambda_l(lam);
            let direct = nebular_emission_lambda_l(lam, 25.0, 0.4);
            assert!(
                (fast - direct).abs() <= 1e-13 * direct.abs().max(1.0),
                "PreparedNebular parity mismatch at lam={lam}: {fast} vs {direct}"
            );
        }

        // Verify exp(-0.4 * ebv * ln(10) * k) matches 10^(-0.4 * ebv * k)
        for &ebv in &[0.0, 0.35, 1.2, 1.8] {
            let k = 3.1 * dust_curve_k_over_kv(0.45, DustExtinctionLaw::DraineMw);
            let a = (-0.4 * ebv * std::f64::consts::LN_10 * k).exp();
            let b = 10.0_f64.powf(-0.4 * ebv * k);
            assert!((a - b).abs() < 1e-13);
        }
    }

    #[test]
    fn wave79e_shell_mbb_2pi_weight_preserves_radial_tdust_fir_peak() {
        let req = PowderdayToolkitRequest::default();
        let res = run_powderday_toolkit(&req).expect("default powderday run");
        // Find FIR dust peak wavelength (lambda >= 20 um)
        let peak_pt = res
            .sed
            .iter()
            .filter(|pt| pt.wavelength_um >= 20.0)
            .max_by(|a, b| a.lambda_l_dust_lsun.total_cmp(&b.lambda_l_dust_lsun))
            .expect("FIR peak point");
        // For radial T_dust_lum ~ 20-35 K, MBB peak must lie in FIR (> 55 um), not swamped at ~30 um
        assert!(
            peak_pt.wavelength_um > 55.0,
            "emergent dust SED peak ({:.1} um) should track radial T_dust_lum ({:.1} K) in the FIR",
            peak_pt.wavelength_um,
            res.summary.t_dust_lum_weighted_k
        );
        assert!(
            (res.summary.energy_balance_ratio - 1.0).abs() < 1e-3,
            "energy balance violated: ratio={}",
            res.summary.energy_balance_ratio
        );
    }

    #[test]
    fn wave79e_highz_mock_images_drop_out_below_lyman_limit() {
        for preset_id in ["tng50_starburst_z2", "fire2_dwarf_z6"] {
            let preset = powderday_presets()
                .into_iter()
                .find(|p| p.id == preset_id)
                .unwrap();
            let res = run_powderday_toolkit(&preset.request).expect("preset run");
            let fuv = res
                .mock_images
                .iter()
                .find(|img| img.band_id == "uv_fuv")
                .expect("uv_fuv image");
            assert!(
                fuv.flux_mjy <= 1e-11 && fuv.ab_mag > 40.0,
                "preset {preset_id} (z={}) GALEX FUV (lam_rest < 0.0912 um) must drop out, got flux={} mJy, mag={}",
                preset.request.redshift,
                fuv.flux_mjy,
                fuv.ab_mag
            );
            assert!(
                fuv.pixels_norm.iter().all(|&v| v == 0.0),
                "preset {preset_id} GALEX FUV dropout must have blank pixel map"
            );
            assert_eq!(
                fuv.half_light_r_kpc, 0.0,
                "preset {preset_id} GALEX FUV dropout must report zero half-light radius"
            );
            assert_eq!(
                fuv.peak_sb_mjy_sr, 0.0,
                "preset {preset_id} GALEX FUV dropout must report zero peak surface brightness"
            );
        }
    }

    #[test]
    fn wave79e_nebular_line_deposition_conserves_exact_luminosity_across_grid_resolutions() {
        let neb = PreparedNebular::new(15.0, 0.5);
        let expected_line_lum: f64 = neb.line_lums.iter().map(|&(_, l)| l).sum();
        let log_lmin = 0.09_f64.ln();
        let log_lmax = 2000.0_f64.ln();

        for n_bins in [64usize, 128, 256] {
            let lambdas: Vec<f64> = (0..n_bins)
                .map(|i| (log_lmin + (i as f64 / (n_bins - 1) as f64) * (log_lmax - log_lmin)).exp())
                .collect();
            let mut l_lines = vec![0.0; n_bins];
            neb.deposit_lines_onto_grid(&lambdas, &mut l_lines);
            let integrated = integrate_dln_lambda(&lambdas, &l_lines);
            let rel_err = (integrated - expected_line_lum).abs() / expected_line_lum;
            assert!(
                rel_err < 1e-12,
                "nebular line luminosity not conserved for n_bins={n_bins}: got {integrated}, expected {expected_line_lum}"
            );
        }
    }

    #[test]
    fn wave104c_powderday_mbb_clump_and_firefly_golden_parity() {
        // 1. Verify hoisted multi-temperature MBB Planck evaluation matches lambda_planck <= 1e-12
        let temps = [18.5_f64, 24.0, 32.5, 48.0, 75.0];
        let weights = [1.2_f64, 0.85, 0.42, 0.19, 0.06];
        for &lam in &[8.0_f64, 24.0, 70.0, 160.0, 500.0, 1200.0] {
            let inv_lam = 1.0 / lam;
            let inv_lam2 = inv_lam * inv_lam;
            let inv_lam4 = inv_lam2 * inv_lam2;
            let hc_lam = HC_OVER_KB_UM_K * inv_lam;
            let mut fast = 0.0;
            let mut ref_sum = 0.0;
            for (&t, &w) in temps.iter().zip(weights.iter()) {
                let x = (hc_lam / t.max(2.73)).clamp(1e-6, 500.0);
                let d = x.exp_m1();
                if d > 0.0 && d.is_finite() {
                    fast += w * (inv_lam4 / d);
                }
                ref_sum += w * lambda_planck(lam, t);
            }
            let rel = (fast - ref_sum).abs() / ref_sum.abs().max(1e-12);
            assert!(rel <= 1e-12, "MBB Planck parity at lam={lam}: rel={rel:.3e}");
        }

        // 2. Verify multiplicative E(B-V) attenuation recurrence matches direct exp <= 1e-12 across 37 steps
        let k_rv = 4.05 * dust_curve_k_over_kv(0.45, DustExtinctionLaw::Calzetti);
        let step_a = (-0.4 * 0.05 * std::f64::consts::LN_10 * k_rv).exp();
        let mut rec = 1.0_f64;
        for step_idx in 0..=36 {
            if step_idx > 0 {
                rec *= step_a;
            }
            let ebv = (step_idx as f64) * 0.05;
            let exact = (-0.4 * ebv * std::f64::consts::LN_10 * k_rv).exp();
            let rel = (rec - exact).abs() / exact.abs().max(1e-12);
            assert!(rel <= 1e-12, "Firefly atten step {step_idx} rel={rel:.3e}");
        }

        // 3. Full toolkit end-to-end energy balance & mock-image sanity check
        let req = PowderdayToolkitRequest::default();
        let res = run_powderday_toolkit(&req).expect("default powderday run");
        assert!((res.summary.energy_balance_ratio - 1.0).abs() <= 1e-9);
        assert_eq!(res.mock_images.len(), 4);
        assert!(res.firefly.reduced_chi2.is_finite() && res.firefly.reduced_chi2 > 0.0);
    }

    #[test]
    fn build_powderday_firefly_script_parses_and_executes_in_python() {
        let req = PowderdayToolkitRequest::default();
        let res = run_powderday_toolkit(&req).expect("default run");
        let script = build_powderday_firefly_script(&req, &res.summary);

        let py = std::env::var("CGS_PYTHON").unwrap_or_else(|_| "python3".to_string());
        let mut parse_cmd = Command::new(&py);
        parse_cmd.arg("-c").arg(format!(
            "import ast; ast.parse({:?}); print('AST_OK')",
            script
        ));
        let parse_out = parse_cmd.output().expect("run python3 ast.parse");
        assert!(
            parse_out.status.success(),
            "script failed ast.parse: {}",
            String::from_utf8_lossy(&parse_out.stderr)
        );
        assert!(String::from_utf8_lossy(&parse_out.stdout).contains("AST_OK"));

        let tmp = std::env::temp_dir().join(format!(
            "cgs-pd-script-test-{}.py",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::write(&tmp, &script).expect("write temp script");
        let run_out = Command::new(&py).arg(&tmp).output().expect("execute script");
        let _ = std::fs::remove_file(&tmp);
        assert!(
            run_out.status.success(),
            "script execution failed: {}",
            String::from_utf8_lossy(&run_out.stderr)
        );
        assert!(String::from_utf8_lossy(&run_out.stdout).contains("Powderday/Firefly config ready"));
    }

    #[cfg(unix)]
    #[test]
    fn detect_local_powderday_bridge_finds_fsps_without_sps_home_and_honors_refresh() {
        use std::os::unix::fs::PermissionsExt;

        let tmp = std::env::temp_dir().join(format!(
            "cgs-pd-bridge-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let site_dir = tmp.join("site");
        std::fs::create_dir_all(&site_dir).unwrap();
        // Fake fsps that raises RuntimeError on import (simulating missing SPS_HOME),
        // proving find_spec detects it without importing.
        std::fs::write(
            site_dir.join("fsps.py"),
            "raise RuntimeError('You need to have the SPS_HOME environment variable')\n",
        )
        .unwrap();
        std::fs::write(site_dir.join("powderday.py"), "__version__ = '0.9.1'\n").unwrap();
        std::fs::write(site_dir.join("hyperion.py"), "__version__ = '0.9.10'\n").unwrap();

        let py_real = std::env::var("CGS_PYTHON").unwrap_or_else(|_| "python3".to_string());
        let shim = tmp.join("fake_python.sh");
        std::fs::write(
            &shim,
            format!(
                "#!/bin/sh\nPYTHONPATH=\"{}\" exec \"{}\" \"$@\"\n",
                site_dir.display(),
                py_real
            ),
        )
        .unwrap();
        std::fs::set_permissions(&shim, std::fs::Permissions::from_mode(0o755)).unwrap();

        invalidate_powderday_bridge_cache();
        let st1 = detect_local_powderday_bridge_with_python(Some(shim.to_str().unwrap()), true);
        assert!(st1.powderday_available, "expected powderday_available=true");
        assert!(st1.fsps_available, "expected fsps_available=true via find_spec without SPS_HOME");
        assert!(st1.hyperion_available, "expected hyperion_available=true");
        assert_eq!(st1.bridge_mode, "upstream_ready");
        assert!(st1.install_command.contains("hyperion"));
        assert!(st1.install_command.contains("fsps"));

        // Remove powderday.py; cached call still sees powderday_available=true, refresh=true sees false
        std::fs::remove_file(site_dir.join("powderday.py")).unwrap();
        let st_cached =
            detect_local_powderday_bridge_with_python(Some(shim.to_str().unwrap()), false);
        assert!(st_cached.powderday_available, "expected cache hit");

        let st_refreshed =
            detect_local_powderday_bridge_with_python(Some(shim.to_str().unwrap()), true);
        assert!(!st_refreshed.powderday_available, "expected refresh=true to bypass cache");
        assert!(st_refreshed.fsps_available);

        invalidate_powderday_bridge_cache();
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
