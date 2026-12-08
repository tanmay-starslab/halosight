//! CLOUDY Photoionization & Cooling Studio (`cloudy_toolkit`).
//!
//! Provides:
//! 1. Visual `.in` input-deck generator supporting HM12, FG20, AGN power-law,
//!    and Blackbody SEDs, `hden`, `metals`, `stop column density`, `CMB z`,
//!    cosmic rays, and ISM dust grains (Ferland et al. 2017; Chatzikos et al. 2023).
//! 2. Instant native Rust 10-ion ionization-fraction evaluator
//!    (`H I`, `C II`, `C IV`, `Si II`, `Si IV`, `Mg II`, `N V`, `O VI`, `O VII`, `O VIII`)
//!    backed by HaloSight's embedded CLOUDY 4D lookup tables (`ionization.rs`),
//!    with guaranteed per-element ion-fraction sum bounds $\le 1$.
//! 3. Net radiative cooling and photoionization/CR/Compton heating curve
//!    $\Lambda(T, n_{\mathrm{H}}, Z, U)$ evaluator with thermal equilibrium
//!    temperature $T_{\mathrm{eq}}$ and cooling time $t_{\mathrm{cool}}$.
//! 4. Canonical `halosight_cloudy.in` deck, `run_cloudy.sh` launcher script,
//!    and BibTeX (`Chatzikos2023RMxAA..59..327C`).

use crate::ionization::{
    ion_fraction_cloudy_with_model, IonId, IonizationModel, NH_MAX, NH_MIN, T_MAX, T_MIN, Z_MAX,
    Z_MIN,
};
use crate::subprocess_probe::{
    path_free_binary_label, probe_external_binary, read_confined_text_file,
    run_bounded_command_timeout, sanitized_stderr_snippet, BoundedProbeError, IsolatedTempDir,
    DEFAULT_CONFINED_OUTPUT_MAX_BYTES, DEFAULT_PROBE_MAX_STDERR_BYTES,
    DEFAULT_PROBE_MAX_STDOUT_BYTES,
};
use crate::volume::cooling_lambda_cgs;
use serde::{Deserialize, Serialize};
use std::ffi::OsString;
use std::fmt::Write as _;
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// Default wall-clock timeout for local CLOUDY binary execution.
pub const CLOUDY_UPSTREAM_TIMEOUT: Duration = Duration::from_secs(30);

const LN_10: f64 = std::f64::consts::LN_10;
const INV_0P7: f64 = 1.0 / 0.7;
const INV_0P55: f64 = 1.0 / 0.55;
const INV_0P45: f64 = 1.0 / 0.45;

const BRIDGE_CACHE_TTL: Duration = Duration::from_secs(60);
type BridgeCacheKey = (Option<OsString>, Option<OsString>);
type BridgeCacheEntry = (BridgeCacheKey, Instant, CloudyExternalBridgeStatus);
static CLOUDY_BRIDGE_CACHE: OnceLock<Mutex<Option<BridgeCacheEntry>>> = OnceLock::new();

/// Clamp `val` into `[min, max]`, substituting `fallback` if `val` is `NaN` or infinite.
use crate::math_util::finite_clamp;

/// Boltzmann constant [erg K^-1].
const K_B_CGS: f64 = 1.380_649e-16;
/// Seconds per megayear.
const SEC_PER_MYR: f64 = 3.155_76e13;

/// Canonical 10 ions tracked by the CLOUDY Photoionization & Cooling Studio.
pub const STUDIO_IONS: [IonId; 10] = [
    IonId::HI,
    IonId::CII,
    IonId::CIV,
    IonId::SiII,
    IonId::SiIV,
    IonId::MgII,
    IonId::NV,
    IonId::OVI,
    IonId::OVII,
    IonId::OVIII,
];

/// Display names for [`STUDIO_IONS`] in standard spectroscopic notation.
pub const STUDIO_ION_LABELS: [&str; 10] = [
    "H I", "C II", "C IV", "Si II", "Si IV", "Mg II", "N V", "O VI", "O VII", "O VIII",
];

/// Canonical BibTeX citation for CLOUDY c23.01 (Chatzikos et al. 2023) and c17 (Ferland et al. 2017).
pub const CLOUDY_BIBTEX: &str = r#"@ARTICLE{Chatzikos2023RMxAA..59..327C,
       author = {{Chatzikos}, M. and {Bianchi}, S. and {Camilloni}, F. and {Chakraborty}, P. and {Gunasekera}, C.~M. and {Guzm{\'a}n}, F. and {Milby}, J.~S. and {Sarkar}, A. and {Shaw}, G. and {van Hoof}, P.~A.~M. and {Ferland}, G.~J.},
        title = "{The 2023 Release of Cloudy}",
      journal = {Revista Mexicana de Astronom{\'\i}a y Astrof{\'\i}sica},
         year = 2023,
        month = oct,
       volume = {59},
        pages = {327-343},
          doi = {10.22201/ia.01851101p.2023.59.02.12}
}

@ARTICLE{Ferland2017RMxAA..53..385F,
       author = {{Ferland}, G.~J. and {Chatzikos}, M. and {Guzm{\'a}n}, F. and {Lykins}, M.~L. and {van Hoof}, P.~A.~M. and {Williams}, R.~J.~R. and {Abel}, N.~P. and {Badnell}, N.~R. and {Keenan}, F.~P. and {Porter}, R.~L. and {Stancil}, P.~C.},
        title = "{The 2017 Release Cloudy}",
      journal = {Revista Mexicana de Astronom{\'\i}a y Astrof{\'\i}sica},
         year = 2017,
        month = oct,
       volume = {53},
        pages = {385-438}
}"#;

/// Supported incident Spectral Energy Distribution (SED) shapes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CloudySedKind {
    /// Faucher-Giguere et al. (2009, Dec 2011 update) extragalactic UV/X-ray background.
    #[default]
    Fg11,
    /// Haardt & Madau (2012) extragalactic UV/X-ray background (`.in` deck uses `table HM12`).
    Hm12,
    /// Faucher-Giguere (2020) extragalactic UV/X-ray background.
    Fg20,
    /// Active Galactic Nucleus power-law / Mathews-Ferland continuum.
    AgnPowerLaw,
    /// Single-temperature stellar Blackbody continuum.
    Blackbody,
    /// Pure Collisional Ionization Equilibrium (no incident photoionizing radiation).
    Cie,
}

impl CloudySedKind {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Fg11 => "FG11 UVB (Faucher-Giguere et al. 2009 / Dec 2011)",
            Self::Hm12 => "HM12 UVB (Haardt & Madau 2012)",
            Self::Fg20 => "FG20 UVB (Faucher-Giguere 2020)",
            Self::AgnPowerLaw => "AGN Power-Law Continuum",
            Self::Blackbody => "Stellar Blackbody",
            Self::Cie => "CIE (Collisional Ionization Equilibrium)",
        }
    }

    pub const fn short_id(self) -> &'static str {
        match self {
            Self::Fg11 => "fg11",
            Self::Hm12 => "hm12",
            Self::Fg20 => "fg20",
            Self::AgnPowerLaw => "agn_power_law",
            Self::Blackbody => "blackbody",
            Self::Cie => "cie",
        }
    }
}

/// Request payload for `POST /api/toolkits/cloudy/run` and native evaluation.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct CloudyToolkitRequest {
    /// Model title written to the CLOUDY `.in` deck header.
    pub title: String,
    /// Incident radiation field shape.
    pub sed: CloudySedKind,
    /// Cosmological redshift z (used by HM12/FG20 UVB and CMB).
    pub redshift: f64,
    /// Hydrogen number density log10(n_H / cm^-3) -> `hden`.
    pub log_nh: f64,
    /// Gas metallicity log10(Z / Z_sun) -> `metals ... log`.
    pub log_z_sun: f64,
    /// Reference temperature log10(T / K) for point ionization and cooling readout.
    pub log_t_eval: f64,
    /// Optional explicit ionization parameter log10(U). If None, derived from UVB(z) and n_H.
    pub log_u: Option<f64>,
    /// Stopping hydrogen column density log10(N_H / cm^-2) -> `stop column density`.
    pub stop_column_density: f64,
    /// Stopping temperature [K] -> `stop temperature ... linear`.
    pub stop_temperature_k: f64,
    /// Include Cosmic Microwave Background radiation at `redshift`.
    pub include_cmb: bool,
    /// Include Galactic background cosmic-ray ionization and heating.
    pub cosmic_rays: bool,
    /// Include ISM silicate + graphite dust grains.
    pub grains: bool,
    /// Blackbody effective temperature [K] (used when `sed == Blackbody`).
    pub blackbody_temp_k: f64,
    /// AGN optical-to-X-ray spectral slope alpha_ox (used when `sed == AgnPowerLaw`).
    pub agn_alpha_ox: f64,
    /// Optional constant temperature log10(T / K) for isothermal CLOUDY runs.
    pub constant_temperature_log: Option<f64>,
    /// Number of temperature grid points across log10(T / K) in [3.5, 8.5].
    pub t_grid_points: usize,
    /// When true, attempt bounded local execution of an installed `cloudy`/`cloudy.exe` binary
    /// on the generated `halosight_cloudy.in` deck instead of returning only the Analytical Preview.
    #[serde(default)]
    pub prefer_upstream: bool,
}

impl Default for CloudyToolkitRequest {
    fn default() -> Self {
        Self {
            title: "HaloSight CGM Photoionization Model".to_string(),
            sed: CloudySedKind::Fg11,
            redshift: 0.2,
            log_nh: -3.0,
            log_z_sun: -0.5,
            log_t_eval: 4.3,
            log_u: None,
            stop_column_density: 19.0,
            stop_temperature_k: 100.0,
            include_cmb: true,
            cosmic_rays: false,
            grains: false,
            blackbody_temp_k: 45_000.0,
            agn_alpha_ox: -1.4,
            constant_temperature_log: None,
            t_grid_points: 61,
            prefer_upstream: false,
        }
    }
}

/// Curated scientific preset for the CLOUDY Studio.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudyPreset {
    pub id: String,
    pub name: String,
    pub regime: String,
    pub params: CloudyToolkitRequest,
}

/// Ionization fraction at a single point for one ion.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudyIonPoint {
    pub id: String,
    pub label: String,
    pub fraction: f64,
    pub log10_fraction: f64,
    pub log10_column_density: f64,
}

/// Ionization fraction curve across the temperature grid for one ion.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudyIonCurve {
    pub id: String,
    pub label: String,
    pub fractions: Vec<f64>,
}

/// Radiative cooling and heating evaluation at a single temperature.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudyCoolingPoint {
    pub log_t: f64,
    /// Total radiative cooling Lambda_cool [erg cm^3 s^-1].
    pub lambda_cool: f64,
    /// Total heating rate Gamma / n_H^2 [erg cm^3 s^-1].
    pub gamma_heat: f64,
    /// Net cooling rate Lambda_net = Lambda_cool - Gamma / n_H^2 [erg cm^3 s^-1].
    pub lambda_net: f64,
    /// Electron fraction x_e = n_e / n_H.
    pub electron_fraction: f64,
}

/// Status of an optional local CLOUDY installation (Dual-Engine bridge pattern).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudyExternalBridgeStatus {
    /// True when a local `cloudy` or `cloudy.exe` executable is detected via `CLOUDY_EXE` or `PATH`.
    pub available: bool,
    /// Detected executable path on the local machine (`None` when running native-only).
    pub binary_path: Option<String>,
    /// Human-readable active engine label.
    pub engine_mode: String,
    /// Canonical installation reference for full local CLOUDY c23.01 runs.
    pub install_hint: String,
    /// True ONLY when this response incorporated results computed by a local CLOUDY binary.
    #[serde(default)]
    pub upstream_executed: bool,
    /// Detected local CLOUDY version string when available.
    #[serde(default)]
    pub upstream_version: Option<String>,
    /// Optional provenance detail explaining upstream execution or fallback.
    #[serde(default)]
    pub upstream_note: Option<String>,
}

/// Safely detect a local CLOUDY executable from `CLOUDY_EXE` or `PATH` without spawning processes
/// (cached for 60 s per `(CLOUDY_EXE, PATH)` to avoid repeated `$PATH` filesystem scans while
/// immediately reflecting environment changes).
pub fn detect_local_cloudy_bridge() -> CloudyExternalBridgeStatus {
    let key: BridgeCacheKey = (std::env::var_os("CLOUDY_EXE"), std::env::var_os("PATH"));
    let lock = CLOUDY_BRIDGE_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = lock.lock() {
        if let Some((cached_key, ts, cached)) = guard.as_ref() {
            if *cached_key == key && ts.elapsed() < BRIDGE_CACHE_TTL {
                return cached.clone();
            }
        }
    }
    let status = detect_local_cloudy_bridge_uncached();
    if let Ok(mut guard) = lock.lock() {
        *guard = Some((key, Instant::now(), status.clone()));
    }
    status
}

fn detect_local_cloudy_bridge_uncached() -> CloudyExternalBridgeStatus {
    let found = probe_external_binary(Some("CLOUDY_EXE"), &["cloudy", "cloudy.exe"]);

    match found {
        Some(path) => CloudyExternalBridgeStatus {
            available: true,
            binary_path: Some(path.to_string_lossy().into_owned()),
            engine_mode: "Analytical Preview (CLOUDY detected)".to_string(),
            install_hint: "Local CLOUDY binary detected; run local CLOUDY or export halosight_cloudy.in + run_cloudy.sh for full 1D radiative transfer.".to_string(),
            upstream_executed: false,
            upstream_version: None,
            upstream_note: None,
        },
        None => CloudyExternalBridgeStatus {
            available: false,
            binary_path: None,
            engine_mode: "Analytical Preview".to_string(),
            install_hint: "Install CLOUDY c23.01 (mamba install -c conda-forge cloudy or https://gitlab.nublado.org/cloudy/cloudy) or set CLOUDY_EXE to enable local runs.".to_string(),
            upstream_executed: false,
            upstream_version: None,
            upstream_note: None,
        },
    }
}

/// Complete response returned by [`run_cloudy_toolkit`] and `POST /api/toolkits/cloudy/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudyToolkitResponse {
    pub sed_label: String,
    pub ionization_model: String,
    pub redshift: f64,
    pub log_nh: f64,
    pub log_z_sun: f64,
    pub log_t_eval: f64,
    pub log_u_effective: f64,
    pub stop_column_density: f64,
    /// Thermal equilibrium temperature log10(T_eq / K) where Lambda_net crosses from <= 0 to > 0,
    /// or `None` if no thermal equilibrium crossing exists on the sampled temperature grid.
    pub log_t_eq: Option<f64>,
    /// Cooling time [Myr] at `log_t_eval`.
    pub t_cool_myr: f64,
    /// Net cooling rate at `log_t_eval` [erg cm^3 s^-1].
    pub lambda_net_eval: f64,
    /// Electron fraction n_e / n_H at `log_t_eval`.
    pub electron_fraction_eval: f64,
    /// Point readout for all 10 studio ions at `log_t_eval`.
    pub ions_at_eval: Vec<CloudyIonPoint>,
    /// Shared log10(T / K) temperature axis for curves.
    pub log_t_grid: Vec<f64>,
    /// 10 ionization fraction curves over `log_t_grid`.
    pub ion_curves: Vec<CloudyIonCurve>,
    /// Cooling / heating curve over `log_t_grid`.
    pub cooling_curve: Vec<CloudyCoolingPoint>,
    /// Canonical `halosight_cloudy.in` input deck.
    pub cloudy_in_deck: String,
    /// Companion `run_cloudy.sh` execution script.
    pub run_cloudy_sh: String,
    /// BibTeX citations (`Chatzikos2023RMxAA..59..327C` and `Ferland2017RMxAA..53..385F`).
    pub bibtex: String,
    /// Curated presets for quick switching.
    pub presets: Vec<CloudyPreset>,
    /// Local external CLOUDY binary bridge availability.
    pub external_bridge: CloudyExternalBridgeStatus,
    pub elapsed_ms: f64,
}

/// Extragalactic UVB ionizing photon number density log10(n_gamma / cm^-3)
/// = log10(Phi_H / c) derived from the exact integrated UVB photon fluxes in
/// [`crate::bayesian_absorber::log10_uvb_phi_h`] (`FG11` for `c17-fg11`, `FG20` for `c23-fg20`).
fn uvb_log10_n_gamma(redshift: f64, sed: CloudySedKind) -> f64 {
    let z = finite_clamp(redshift, 0.0, 6.0, 0.2);
    let model = match sed {
        CloudySedKind::Fg20 => IonizationModel::Cloudy23Fg20,
        _ => IonizationModel::Cloudy17Fg11,
    };
    crate::bayesian_absorber::log10_ionization_param(0.0, z, model)
}

/// Sanitize a request title for safe inclusion inside a CLOUDY `title "..."` card.
fn sanitize_deck_title(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '"' | '\\'))
        .take(72)
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        "HaloSight CLOUDY Model".to_string()
    } else {
        trimmed.to_string()
    }
}

/// Return the curated presets for the CLOUDY Photoionization & Cooling Studio.
pub fn cloudy_presets() -> Vec<CloudyPreset> {
    vec![
        CloudyPreset {
            id: "cgm_cool_cloud".to_string(),
            name: "Cool CGM Absorber".to_string(),
            regime: "Photoionized CGM (z = 0.2, FG11)".to_string(),
            params: CloudyToolkitRequest {
                title: "HaloSight Cool CGM Absorber (FG11 z=0.2)".to_string(),
                sed: CloudySedKind::Fg11,
                redshift: 0.2,
                log_nh: -3.0,
                log_z_sun: -0.5,
                log_t_eval: 4.2,
                log_u: None,
                stop_column_density: 19.0,
                stop_temperature_k: 100.0,
                include_cmb: true,
                cosmic_rays: false,
                grains: false,
                blackbody_temp_k: 45_000.0,
                agn_alpha_ox: -1.4,
                constant_temperature_log: None,
                t_grid_points: 61,
                prefer_upstream: false,
            },
        },
        CloudyPreset {
            id: "cgm_warm_hot".to_string(),
            name: "Warm-Hot O VI Halo".to_string(),
            regime: "Diffuse CGM / WHIM (z = 0.2, FG20)".to_string(),
            params: CloudyToolkitRequest {
                title: "HaloSight Warm-Hot O VI Halo (FG20 z=0.2)".to_string(),
                sed: CloudySedKind::Fg20,
                redshift: 0.2,
                log_nh: -4.5,
                log_z_sun: -0.5,
                log_t_eval: 5.4,
                log_u: None,
                stop_column_density: 18.5,
                stop_temperature_k: 100.0,
                include_cmb: true,
                cosmic_rays: false,
                grains: false,
                blackbody_temp_k: 45_000.0,
                agn_alpha_ox: -1.4,
                constant_temperature_log: None,
                t_grid_points: 61,
                prefer_upstream: false,
            },
        },
        CloudyPreset {
            id: "agn_nlr".to_string(),
            name: "AGN Narrow-Line Cloud".to_string(),
            regime: "AGN Power-Law + Grains".to_string(),
            params: CloudyToolkitRequest {
                title: "HaloSight AGN Narrow-Line Region".to_string(),
                sed: CloudySedKind::AgnPowerLaw,
                redshift: 0.1,
                log_nh: 2.0,
                log_z_sun: 0.0,
                log_t_eval: 4.1,
                log_u: Some(-2.0),
                stop_column_density: 21.0,
                stop_temperature_k: 100.0,
                include_cmb: true,
                cosmic_rays: true,
                grains: true,
                blackbody_temp_k: 45_000.0,
                agn_alpha_ox: -1.4,
                constant_temperature_log: None,
                t_grid_points: 61,
                prefer_upstream: false,
            },
        },
        CloudyPreset {
            id: "hii_starburst".to_string(),
            name: "Starburst H II Region".to_string(),
            regime: "O-Star Blackbody + CR + Grains".to_string(),
            params: CloudyToolkitRequest {
                title: "HaloSight Starburst H II Region".to_string(),
                sed: CloudySedKind::Blackbody,
                redshift: 0.0,
                log_nh: 2.0,
                log_z_sun: 0.0,
                log_t_eval: 4.0,
                log_u: Some(-2.5),
                stop_column_density: 21.5,
                stop_temperature_k: 100.0,
                include_cmb: true,
                cosmic_rays: true,
                grains: true,
                blackbody_temp_k: 45_000.0,
                agn_alpha_ox: -1.4,
                constant_temperature_log: None,
                t_grid_points: 61,
                prefer_upstream: false,
            },
        },
        CloudyPreset {
            id: "high_z_dla".to_string(),
            name: "High-z Lyman Limit / DLA".to_string(),
            regime: "Cosmic Noon (z = 2.5, FG20)".to_string(),
            params: CloudyToolkitRequest {
                title: "HaloSight High-z DLA (FG20 z=2.5)".to_string(),
                sed: CloudySedKind::Fg20,
                redshift: 2.5,
                log_nh: -1.5,
                log_z_sun: -1.5,
                log_t_eval: 4.0,
                log_u: None,
                stop_column_density: 20.5,
                stop_temperature_k: 50.0,
                include_cmb: true,
                cosmic_rays: false,
                grains: false,
                blackbody_temp_k: 45_000.0,
                agn_alpha_ox: -1.4,
                constant_temperature_log: None,
                t_grid_points: 61,
                prefer_upstream: false,
            },
        },
    ]
}

/// Write inline CLOUDY `interpolate` + `continue` continuum cards for the
/// Faucher-Giguere et al. (2009, ApJ 703, 1416; Dec 2011 update) extragalactic UV/X-ray
/// background at redshift `z` directly into `out`.
fn write_fg11_interpolate_cards(out: &mut String, z: f64) {
    let z_c = finite_clamp(z, 0.0, 6.0, 0.2);
    let z4 = z_c.min(4.0);
    let f_101 = -(0.06 + 0.09 * z4);
    let f_200 = -(0.52 + 0.15 * z4);
    let f_395 = -(1.02 + 0.23 * z4);
    let he2_drop = 0.40 + 0.35 * z_c.clamp(0.0, 4.5);
    let f_405 = f_395 - he2_drop;
    let f_10 = f_405 - 0.68;
    let f_30 = f_405 - 1.35;
    let f_100 = f_405 - 1.95;
    let f_735 = f_405 - 2.70;
    let f_7350 = f_405 - 4.00;

    let _ = writeln!(
        out,
        "# FG11 extragalactic UVB continuum at z = {z_c:.3} (Faucher-Giguere et al. 2009, ApJ 703, 1416; Dec 2011 update)"
    );
    let _ = writeln!(
        out,
        "# Inline SED table (Ryd, log10 f_nu); or substitute: table SED \"fg_uvb_dec11_z_{z_c:.2}.dat\""
    );
    out.push_str("interpolate (0.0001 -5.00) (0.10 0.40) (0.75 0.15) (0.99 0.05)\n");
    let _ = writeln!(
        out,
        "continue (1.01 {f_101:.2}) (2.00 {f_200:.2}) (3.95 {f_395:.2}) (4.05 {f_405:.2})"
    );
    let _ = writeln!(
        out,
        "continue (10.0 {f_10:.2}) (30.0 {f_30:.2}) (100.0 {f_100:.2}) (735.0 {f_735:.2}) (7350.0 {f_7350:.2})"
    );
}

/// Write inline CLOUDY `interpolate` + `continue` continuum cards for the
/// Faucher-Giguere (2020, MNRAS 493, 1614) extragalactic UV/X-ray background at redshift `z`
/// directly into `out` without intermediate `String` allocations.
fn write_fg20_interpolate_cards(out: &mut String, z: f64) {
    let z_c = finite_clamp(z, 0.0, 6.0, 0.2);
    let z4 = z_c.min(4.0);
    // H I Lyman-limit (1 Ryd) and He II (4 Ryd) breaks deepen with redshift as IGM opacity increases.
    let f_101 = -(0.05 + 0.08 * z4);
    let f_200 = -(0.48 + 0.14 * z4);
    let f_395 = -(0.95 + 0.22 * z4);
    let he2_drop = 0.35 + 0.35 * z_c.clamp(0.0, 4.5);
    let f_405 = f_395 - he2_drop;
    let f_10 = f_405 - 0.65;
    let f_30 = f_405 - 1.30;
    let f_100 = f_405 - 1.90;
    let f_735 = f_405 - 2.65;
    let f_7350 = f_405 - 3.95;

    let _ = writeln!(
        out,
        "# FG20 extragalactic UVB continuum at z = {z_c:.3} (Faucher-Giguere 2020, MNRAS 493, 1614)"
    );
    let _ = writeln!(
        out,
        "# Inline SED table (Ryd, log10 f_nu); or substitute: table SED \"fg20_z{z_c:.2}.sed\""
    );
    out.push_str("interpolate (0.0001 -5.00) (0.10 0.40) (0.75 0.15) (0.99 0.05)\n");
    let _ = writeln!(
        out,
        "continue (1.01 {f_101:.2}) (2.00 {f_200:.2}) (3.95 {f_395:.2}) (4.05 {f_405:.2})"
    );
    let _ = writeln!(
        out,
        "continue (10.0 {f_10:.2}) (30.0 {f_30:.2}) (100.0 {f_100:.2}) (735.0 {f_735:.2}) (7350.0 {f_7350:.2})"
    );
}

/// Generate a canonical, syntactically valid CLOUDY c23.01 `.in` input deck
/// (`halosight_cloudy.in`) from the studio parameters.
pub fn generate_cloudy_in_deck(req: &CloudyToolkitRequest, log_u_effective: f64) -> String {
    let title = sanitize_deck_title(&req.title);
    let z = finite_clamp(req.redshift, 0.0, 6.0, 0.2);
    let log_nh = finite_clamp(req.log_nh, NH_MIN, NH_MAX, -3.0);
    let log_z = finite_clamp(req.log_z_sun, Z_MIN, Z_MAX, -0.5);
    let stop_nh = finite_clamp(req.stop_column_density, 14.0, 24.0, 19.0);
    let stop_t = finite_clamp(req.stop_temperature_k, 10.0, 1.0e5, 100.0);
    let bb_t = finite_clamp(req.blackbody_temp_k, 5_000.0, 500_000.0, 45_000.0);
    let alpha_ox = finite_clamp(req.agn_alpha_ox, -2.2, -0.8, -1.4);
    let log_u_eff = finite_clamp(log_u_effective, -6.0, 2.0, -2.0);

    let mut out = String::with_capacity(1024);
    let _ = writeln!(out, "title \"{title}\"");
    out.push_str("# Generated by HaloSight CLOUDY Photoionization & Cooling Studio\n");
    out.push_str("# Reference: Chatzikos et al. (2023), RMxAA 59, 327; Ferland et al. (2017)\n\n");

    // Incident continuum / SED
    match req.sed {
        CloudySedKind::Fg11 => {
            write_fg11_interpolate_cards(&mut out, z);
            let _ = writeln!(out, "ionization parameter {log_u_eff:.2}");
        }
        CloudySedKind::Hm12 => {
            if let Some(u) = req.log_u {
                let baseline_u = uvb_log10_n_gamma(z, CloudySedKind::Hm12) - log_nh;
                let log_u_clamped = finite_clamp(u, -6.0, 2.0, log_u_eff);
                let scale = 10_f64.powf(log_u_clamped - baseline_u);
                let _ = writeln!(out, "table HM12 redshift {z:.3} factor={scale:.4e}");
            } else {
                let _ = writeln!(out, "table HM12 redshift {z:.3}");
            }
        }
        CloudySedKind::Fg20 => {
            write_fg20_interpolate_cards(&mut out, z);
            let _ = writeln!(out, "ionization parameter {log_u_eff:.2}");
        }
        CloudySedKind::AgnPowerLaw => {
            let _ = writeln!(
                out,
                "AGN T = 1.5e5 k, a(ox) = {alpha_ox:.2}, a(uv) = -0.5, a(x) = -1.0"
            );
            let _ = writeln!(out, "ionization parameter {log_u_eff:.2}");
        }
        CloudySedKind::Blackbody => {
            let _ = writeln!(out, "blackbody {bb_t:.0} K");
            let _ = writeln!(out, "ionization parameter {log_u_eff:.2}");
        }
        CloudySedKind::Cie => {
            let cie_t = finite_clamp(
                req.constant_temperature_log.unwrap_or(req.log_t_eval),
                T_MIN,
                T_MAX,
                5.5,
            );
            let _ = writeln!(out, "coronal {cie_t:.3} log");
        }
    }

    if req.include_cmb && req.sed != CloudySedKind::Cie {
        let _ = writeln!(out, "CMB redshift {z:.3}");
    }

    out.push('\n');
    // Gas physical parameters
    let _ = writeln!(out, "hden {log_nh:.3}");
    let _ = writeln!(out, "metals {log_z:.3} log");

    if req.cosmic_rays {
        out.push_str("cosmic rays background\n");
    }
    if req.grains {
        out.push_str("grains ISM\n");
    }
    if req.sed != CloudySedKind::Cie {
        if let Some(const_log_t) = req.constant_temperature_log {
            let clamped_t = finite_clamp(const_log_t, T_MIN, T_MAX, 4.3);
            let _ = writeln!(out, "constant temperature {clamped_t:.3} log");
        }
    }

    out.push('\n');
    // Stopping criteria & convergence
    let _ = writeln!(out, "stop column density {stop_nh:.2}");
    let _ = writeln!(out, "stop temperature {stop_t:.1} K linear");
    out.push_str("iterate to convergence\n\n");

    // Standard output files
    out.push_str("save overview \"halosight_cloudy.ovr\" last\n");
    out.push_str("save cooling \"halosight_cloudy.cool\" last\n");
    out.push_str("save heating \"halosight_cloudy.heat\" last\n");
    out.push_str("save ionization means \"halosight_cloudy.ion\" last\n");

    out
}

/// Generate the companion POSIX launcher script `run_cloudy.sh`.
pub fn generate_run_cloudy_sh() -> String {
    r#"#!/usr/bin/env bash
set -euo pipefail

# HaloSight CLOUDY c23.01 runner script
# Usage: bash run_cloudy.sh [path/to/cloudy.exe]

CLOUDY_BIN="${1:-${CLOUDY_EXE:-cloudy}}"
DECK="halosight_cloudy"

if ! command -v "${CLOUDY_BIN}" >/dev/null 2>&1; then
  echo "Error: CLOUDY executable '${CLOUDY_BIN}' not found in PATH." >&2
  echo "Install CLOUDY c23.01 (https://gitlab.nublado.org/cloudy/cloudy) or pass its path as \$1." >&2
  exit 1
fi

if [[ ! -f "${DECK}.in" ]]; then
  echo "Error: ${DECK}.in not found in $(pwd)." >&2
  exit 1
fi

echo "Running ${CLOUDY_BIN} -r ${DECK} ..."
"${CLOUDY_BIN}" -r "${DECK}"
echo "Done. Outputs: ${DECK}.out, ${DECK}.ovr, ${DECK}.cool, ${DECK}.heat, ${DECK}.ion"
"#
    .to_string()
}

/// Precomputed temperature-independent parameters hoisted across the temperature grid.
struct CloudyEvalContext {
    sed: CloudySedKind,
    model: IonizationModel,
    z_cloudy: f64,
    z_zsun: f64,
    n_h: f64,
    stop_nh: f64,
    cosmic_rays: bool,
    include_cmb: bool,
    log_nh_eff: f64,
    nh_cie: f64,
    nh_base: f64,
    agn_hi_coeff: f64,
    agn_mid_coeff: f64,
    bb_hi_coeff: f64,
    bb_civ_coeff: f64,
    shield_nh_factor: f64,
    pie_u_coeff: f64,
    t_cmb: f64,
    compton_prefactor: f64,
    gamma_pi_prefactor: f64,
    gamma_cr: f64,
    gamma_grain_prefactor: f64,
    grain_cool_prefactor: f64,
}

impl CloudyEvalContext {
    fn new(req: &CloudyToolkitRequest, log_u_eff: f64) -> Self {
        let z = finite_clamp(req.redshift, 0.0, 6.0, 0.2);
        let log_nh = finite_clamp(req.log_nh, NH_MIN, NH_MAX, -3.0);
        let log_z = finite_clamp(req.log_z_sun, Z_MIN, Z_MAX, -0.5);
        let stop_nh = finite_clamp(req.stop_column_density, 14.0, 24.0, 19.0);
        let bb_t = finite_clamp(req.blackbody_temp_k, 5_000.0, 500_000.0, 45_000.0);
        let alpha_ox = finite_clamp(req.agn_alpha_ox, -2.2, -0.8, -1.4);
        let log_u_c = finite_clamp(log_u_eff, -6.0, 2.0, -2.0);

        let n_h = 10.0_f64.powf(log_nh);
        let z_zsun = 10.0_f64.powf(log_z);
        let u_lin = 10.0_f64.powf(log_u_c);

        let model = match req.sed {
            CloudySedKind::Fg20 => IonizationModel::Cloudy23Fg20,
            _ => IonizationModel::Cloudy17Fg11,
        };

        let log_n_gamma_uvb = uvb_log10_n_gamma(z, req.sed);
        let log_nh_eff = finite_clamp(log_n_gamma_uvb - log_u_eff, NH_MIN, NH_MAX, -3.0);
        let nh_cie = 10.0_f64.powf(NH_MAX);
        let nh_base = 10.0_f64.powf(log_nh_eff.clamp(NH_MIN, NH_MAX));

        let hardness = (alpha_ox + 1.4).clamp(-0.6, 0.6);
        let agn_hi_coeff = -(0.35 + 0.35 * hardness);
        let agn_mid_coeff = -(0.15 + 0.15 * hardness);

        let bb_factor = (45_000.0 / bb_t).log10().clamp(-0.6, 0.9);
        let bb_hi_coeff = 1.2 + 0.6 * bb_factor;
        let bb_civ_coeff = 0.45 + 0.4 * bb_factor;

        let shield_nh_factor = if req.sed != CloudySedKind::Cie && stop_nh > 19.5 {
            ((stop_nh - 19.5) * 0.5).clamp(0.0, 1.0)
        } else {
            0.0
        };

        let u_over_1e2 = u_lin * 100.0;
        let pie_u_coeff = 3.5 * u_over_1e2.powf(0.45);
        let t_cmb = 2.7255 * (1.0 + z);
        let compton_prefactor = if req.include_cmb && req.sed != CloudySedKind::Cie {
            let zp1 = 1.0 + z;
            let zp1_2 = zp1 * zp1;
            5.65e-36 * (zp1_2 * zp1_2) / n_h.max(1.0e-7)
        } else {
            0.0
        };

        let sed_e_factor = match req.sed {
            CloudySedKind::AgnPowerLaw => 1.85,
            CloudySedKind::Fg20 => 1.05,
            CloudySedKind::Fg11 | CloudySedKind::Hm12 => 1.00,
            CloudySedKind::Blackbody => (bb_t / 40_000.0).powf(0.45).clamp(0.4, 2.2),
            CloudySedKind::Cie => 0.0,
        };
        let u_heat_boost = (1.0 + 0.35 * (log_u_c + 3.0).clamp(-2.0, 4.0)).max(0.15);
        let gamma_pi_prefactor = if req.sed == CloudySedKind::Cie {
            0.0
        } else {
            1.6e-24 * sed_e_factor * u_heat_boost
        };
        let gamma_cr = if req.cosmic_rays {
            (3.0e-27 / n_h.max(1.0e-5)).min(5.0e-22)
        } else {
            0.0
        };
        let gamma_grain_prefactor = if req.grains && req.sed != CloudySedKind::Cie {
            z_zsun * 8.0e-25 * u_over_1e2.powf(0.3).clamp(0.1, 10.0)
        } else {
            0.0
        };
        let grain_cool_prefactor = if req.grains { z_zsun * 4.0e-23 } else { 0.0 };

        Self {
            sed: req.sed,
            model,
            z_cloudy: z.min(3.0),
            z_zsun,
            n_h,
            stop_nh,
            cosmic_rays: req.cosmic_rays,
            include_cmb: req.include_cmb,
            log_nh_eff,
            nh_cie,
            nh_base,
            agn_hi_coeff,
            agn_mid_coeff,
            bb_hi_coeff,
            bb_civ_coeff,
            shield_nh_factor,
            pie_u_coeff,
            t_cmb,
            compton_prefactor,
            gamma_pi_prefactor,
            gamma_cr,
            gamma_grain_prefactor,
            grain_cool_prefactor,
        }
    }
}

/// Evaluate the 10 studio ion fractions at `(log_t_clamped, t_k)` using a hoisted [`CloudyEvalContext`],
/// enforcing strict physical bounds (`0 <= f_i <= 1` and per-element sum `<= 1`).
fn evaluate_studio_ions_ctx(
    ctx: &CloudyEvalContext,
    log_t_clamped: f64,
    t_k: f64,
) -> [f64; 10] {
    let mut fracs = [0.0_f64; 10];
    let is_cie = ctx.sed == CloudySedKind::Cie;
    let needs_cr_hi = ctx.cosmic_rays && !is_cie && log_t_clamped < 4.3;
    let needs_pie =
        matches!(ctx.sed, CloudySedKind::AgnPowerLaw | CloudySedKind::Blackbody) || needs_cr_hi;
    // SED hardness adjustment in the photoionized regime (fades smoothly to 0 in CIE at T > 10^5.3 K).
    let pie_weight = if needs_pie {
        1.0 / (1.0 + ((log_t_clamped - 5.25) * 4.0).exp())
    } else {
        0.0
    };

    // Hoist shifted n_H queries once per temperature point instead of repeating exp() per ion.
    let (nh_hi_ion, nh_mid_ion) = match ctx.sed {
        CloudySedKind::AgnPowerLaw => (
            (LN_10 * (ctx.log_nh_eff + ctx.agn_hi_coeff * pie_weight).clamp(NH_MIN, NH_MAX)).exp(),
            (LN_10 * (ctx.log_nh_eff + ctx.agn_mid_coeff * pie_weight).clamp(NH_MIN, NH_MAX)).exp(),
        ),
        CloudySedKind::Blackbody => (
            (LN_10 * (ctx.log_nh_eff + ctx.bb_hi_coeff * pie_weight).clamp(NH_MIN, NH_MAX)).exp(),
            (LN_10 * (ctx.log_nh_eff + ctx.bb_civ_coeff * pie_weight).clamp(NH_MIN, NH_MAX)).exp(),
        ),
        CloudySedKind::Fg11 | CloudySedKind::Hm12 | CloudySedKind::Fg20 | CloudySedKind::Cie => {
            (ctx.nh_base, ctx.nh_base)
        }
    };
    let nh_cr_hi = if needs_cr_hi {
        (LN_10 * (ctx.log_nh_eff - 0.08 * pie_weight).clamp(NH_MIN, NH_MAX)).exp()
    } else {
        ctx.nh_base
    };

    for (idx, &ion) in STUDIO_IONS.iter().enumerate() {
        // In pure CIE, evaluate in the high-density collisional limit (U -> 0) so UVB photoionization vanishes.
        let nh_query = if is_cie {
            ctx.nh_cie
        } else {
            match ctx.sed {
                CloudySedKind::AgnPowerLaw => match ion {
                    IonId::OVI | IonId::OVII | IonId::OVIII | IonId::NV => nh_hi_ion,
                    IonId::CIV | IonId::SiIV => nh_mid_ion,
                    IonId::HI if needs_cr_hi => nh_cr_hi,
                    _ => ctx.nh_base,
                },
                CloudySedKind::Blackbody => match ion {
                    IonId::OVI | IonId::OVII | IonId::OVIII | IonId::NV => nh_hi_ion,
                    IonId::CIV => nh_mid_ion,
                    IonId::HI if needs_cr_hi => nh_cr_hi,
                    _ => ctx.nh_base,
                },
                CloudySedKind::Fg11 | CloudySedKind::Hm12 | CloudySedKind::Fg20 => {
                    if needs_cr_hi && matches!(ion, IonId::HI) {
                        nh_cr_hi
                    } else {
                        ctx.nh_base
                    }
                }
                CloudySedKind::Cie => ctx.nh_cie,
            }
        };
        let mut f = ion_fraction_cloudy_with_model(
            ion,
            nh_query,
            t_k,
            ctx.z_zsun,
            ctx.z_cloudy,
            ctx.model,
        );

        // Self-shielding boost for H I at high stopping column density (log N_H > 19.5) and cool T.
        if ctx.shield_nh_factor > 0.0 && matches!(ion, IonId::HI) && log_t_clamped < 4.2 {
            let shield = ctx.shield_nh_factor * ((4.2 - log_t_clamped) * INV_0P7).clamp(0.0, 1.0);
            f = (f + shield * (1.0 - f) * 0.65).clamp(0.0, 1.0);
        }

        fracs[idx] = finite_clamp(f, 0.0, 1.0, 0.0);
    }

    // Enforce strict per-element ion-fraction sum bounds <= 1.0:
    // Carbon: C II (1) + C IV (2) <= 1.0
    let c_sum = fracs[1] + fracs[2];
    if c_sum > 1.0 {
        let inv = 1.0 / c_sum;
        fracs[1] *= inv;
        fracs[2] *= inv;
    }
    // Silicon: Si II (3) + Si IV (4) <= 1.0
    let si_sum = fracs[3] + fracs[4];
    if si_sum > 1.0 {
        let inv = 1.0 / si_sum;
        fracs[3] *= inv;
        fracs[4] *= inv;
    }
    // Oxygen: O VI (7) + O VII (8) + O VIII (9) <= 1.0
    let o_sum = fracs[7] + fracs[8] + fracs[9];
    if o_sum > 1.0 {
        let inv = 1.0 / o_sum;
        fracs[7] *= inv;
        fracs[8] *= inv;
        fracs[9] *= inv;
    }

    fracs
}

/// Evaluate radiative cooling $\Lambda_{\mathrm{cool}}$, heating $\Gamma / n_{\mathrm{H}}^2$,
/// net cooling $\Lambda_{\mathrm{net}}$, and electron fraction $x_e$ at `(log_t_c, t_k)`.
fn evaluate_cooling_point_ctx(
    ctx: &CloudyEvalContext,
    log_t_c: f64,
    t_k: f64,
    f_hi: f64,
) -> CloudyCoolingPoint {
    let f_hi_c = finite_clamp(f_hi, 0.0, 1.0, 0.0);

    // 1. CIE baseline cooling [erg cm^3 s^-1] from HaloSight's Wiersma+09 / SD93 curve
    let lambda_cie = cooling_lambda_cgs(t_k, ctx.z_zsun);

    // 2. Photoionization suppression of the 10^4.2 K H I and 10^5.0 K metal cooling peaks
    //    (Wiersma et al. 2009 Fig. 2): higher U strips bound electrons, lowering line cooling.
    let pie_suppression = if ctx.sed == CloudySedKind::Cie || log_t_c >= 5.8 {
        1.0
    } else {
        let dt = log_t_c - 4.45;
        let t_window = (-dt * dt * INV_0P55).exp();
        1.0 / (1.0 + ctx.pie_u_coeff * t_window)
    };

    // Dust-grain collisional cooling at high T > 10^5.5 K when grains are enabled
    let lambda_grain_cool = if ctx.grain_cool_prefactor > 0.0 && log_t_c > 5.2 {
        ctx.grain_cool_prefactor * ((t_k * 1.0e-6).powf(1.2)).min(2.5)
    } else {
        0.0
    };

    // CMB inverse-Compton cooling (or heating if T < T_CMB)
    let x_e = ((1.0 - f_hi_c).clamp(1.0e-4, 1.0)
        + 0.16 / (1.0 + (-(log_t_c - 4.6) * 4.0).exp()))
    .clamp(1.0e-4, 1.18);
    let compton_rate = if ctx.include_cmb && ctx.sed != CloudySedKind::Cie {
        // Lambda_C / n_H^2 = 5.65e-36 * (1+z)^4 * x_e * (T - T_CMB) / n_H
        ctx.compton_prefactor * x_e * (t_k - ctx.t_cmb)
    } else {
        0.0
    };

    let lambda_cool = (lambda_cie * pie_suppression
        + lambda_grain_cool
        + compton_rate.max(0.0))
    .max(1.0e-29);

    // 3. Photoionization heating Gamma_PI / n_H^2 [erg cm^3 s^-1]:
    //    (t_k / 1e4)^(-0.75) == 1 / (sqrt(t_4) * sqrt(sqrt(t_4)))
    let gamma_pi = if ctx.gamma_pi_prefactor == 0.0 {
        0.0
    } else {
        let t4_sqrt = (t_k * 1.0e-4).sqrt();
        let alpha_b_scale = 1.0 / (t4_sqrt * t4_sqrt.sqrt());
        let hi_ceiling =
            (0.05 + 0.95 / (1.0 + ((log_t_c - 5.0) * INV_0P45).exp())).clamp(0.02, 1.0);
        ctx.gamma_pi_prefactor * alpha_b_scale * hi_ceiling * x_e
    };

    // Optional grain photoelectric heating (Bakes & Tielens 1994)
    let gamma_grain = if ctx.gamma_grain_prefactor > 0.0 {
        let t_ratio = t_k * 2.0e-5; // t_k / 5.0e4
        ctx.gamma_grain_prefactor / (1.0 + t_ratio * t_ratio)
    } else {
        0.0
    };

    let gamma_heat =
        (gamma_pi + ctx.gamma_cr + gamma_grain + (-compton_rate).max(0.0)).max(1.0e-31);
    let lambda_net = lambda_cool - gamma_heat;

    CloudyCoolingPoint {
        log_t: log_t_c,
        lambda_cool,
        gamma_heat,
        lambda_net,
        electron_fraction: x_e,
    }
}

/// Run the full CLOUDY Photoionization & Cooling Studio evaluation.
pub fn run_cloudy_toolkit(req: &CloudyToolkitRequest) -> CloudyToolkitResponse {
    let t0 = Instant::now();

    let z = finite_clamp(req.redshift, 0.0, 6.0, 0.2);
    let log_nh = finite_clamp(req.log_nh, NH_MIN, NH_MAX, -3.0);
    let log_z = finite_clamp(req.log_z_sun, Z_MIN, Z_MAX, -0.5);
    let log_t_eval = finite_clamp(req.log_t_eval, T_MIN, T_MAX, 4.3);
    let stop_nh = finite_clamp(req.stop_column_density, 14.0, 24.0, 19.0);
    let n_pts = req.t_grid_points.clamp(25, 121);

    // Derive effective ionization parameter log10(U)
    let derived_u = finite_clamp(uvb_log10_n_gamma(z, req.sed) - log_nh, -6.0, 2.0, -2.0);
    let log_u_effective = req
        .log_u
        .map(|u| finite_clamp(u, -6.0, 2.0, derived_u))
        .unwrap_or(derived_u);

    let ctx = CloudyEvalContext::new(req, log_u_effective);

    // Temperature grid log10(T / K) in [3.5, 8.5]
    let t_min_grid = 3.5_f64;
    let t_max_grid = 8.5_f64;
    let dt_grid = (t_max_grid - t_min_grid) / ((n_pts - 1) as f64);
    let mut log_t_grid: Vec<f64> = Vec::with_capacity(n_pts);

    let mut ion_matrix: [Vec<f64>; 10] = std::array::from_fn(|_| Vec::with_capacity(n_pts));
    let mut cooling_curve: Vec<CloudyCoolingPoint> = Vec::with_capacity(n_pts);

    for idx in 0..n_pts {
        let lt = t_min_grid + dt_grid * (idx as f64);
        log_t_grid.push(lt);
        let lt_c = finite_clamp(lt, T_MIN, T_MAX, 4.3);
        let t_k = (LN_10 * lt_c).exp();
        let fracs = evaluate_studio_ions_ctx(&ctx, lt_c, t_k);
        for (i, &f) in fracs.iter().enumerate() {
            ion_matrix[i].push(f);
        }
        cooling_curve.push(evaluate_cooling_point_ctx(&ctx, lt_c, t_k, fracs[0]));
    }

    // Locate thermal equilibrium temperature T_eq where Lambda_net crosses from <= 0 (heating) to > 0 (cooling).
    // Returns None when no crossing exists on the sampled temperature grid.
    let mut log_t_eq: Option<f64> = None;
    for pair in cooling_curve.windows(2) {
        if pair[0].lambda_net <= 0.0 && pair[1].lambda_net > 0.0 {
            let denom = (pair[1].lambda_net - pair[0].lambda_net).max(1.0e-35);
            let frac = (-pair[0].lambda_net / denom).clamp(0.0, 1.0);
            log_t_eq = Some(pair[0].log_t + frac * (pair[1].log_t - pair[0].log_t));
            break;
        }
    }

    // Point evaluation at `log_t_eval`
    let t_eval_k = (LN_10 * log_t_eval).exp();
    let fracs_eval = evaluate_studio_ions_ctx(&ctx, log_t_eval, t_eval_k);
    let cool_eval = evaluate_cooling_point_ctx(&ctx, log_t_eval, t_eval_k, fracs_eval[0]);

    let z_zsun = ctx.z_zsun;
    let n_h_col = (LN_10 * ctx.stop_nh).exp();
    let ions_at_eval: Vec<CloudyIonPoint> = STUDIO_IONS
        .iter()
        .enumerate()
        .map(|(i, &ion)| {
            let f = fracs_eval[i];
            let spec = ion.spec();
            let abund = if spec.scales_with_z {
                spec.solar_abundance * z_zsun
            } else {
                spec.solar_abundance
            };
            let n_col = (n_h_col * abund * f).max(1.0e-30);
            CloudyIonPoint {
                id: spec.name.to_string(),
                label: STUDIO_ION_LABELS[i].to_string(),
                fraction: f,
                log10_fraction: if f > 1.0e-12 { f.log10() } else { -12.0 },
                log10_column_density: n_col.log10(),
            }
        })
        .collect();

    let ion_curves: Vec<CloudyIonCurve> = STUDIO_IONS
        .iter()
        .enumerate()
        .map(|(i, &ion)| CloudyIonCurve {
            id: ion.spec().name.to_string(),
            label: STUDIO_ION_LABELS[i].to_string(),
            fractions: std::mem::take(&mut ion_matrix[i]),
        })
        .collect();

    // Cooling time t_cool = (3/2) * n_tot * k_B * T / (n_H^2 * |Lambda_net|) [Myr]
    let n_h = ctx.n_h;
    let n_tot = n_h * (1.08 + cool_eval.electron_fraction);
    let t_cool_sec =
        1.5 * n_tot * K_B_CGS * t_eval_k / (n_h * n_h * cool_eval.lambda_net.abs().max(1.0e-30));
    let t_cool_myr = (t_cool_sec / SEC_PER_MYR).clamp(1.0e-6, 1.0e9);

    let ionization_model = match req.sed {
        CloudySedKind::Fg11 => IonizationModel::Cloudy17Fg11.label().to_string(),
        CloudySedKind::Fg20 => IonizationModel::Cloudy23Fg20.label().to_string(),
        CloudySedKind::Hm12 => "CLOUDY c17.03 / FG11 (native preview; deck uses HM12)".to_string(),
        CloudySedKind::Cie => "CIE (Collisional Ionization Equilibrium)".to_string(),
        _ => IonizationModel::Cloudy17Fg11.label().to_string(),
    };

    let cloudy_in_deck = generate_cloudy_in_deck(req, log_u_effective);
    let run_cloudy_sh = generate_run_cloudy_sh();

    CloudyToolkitResponse {
        sed_label: req.sed.label().to_string(),
        ionization_model,
        redshift: z,
        log_nh,
        log_z_sun: log_z,
        log_t_eval,
        log_u_effective,
        stop_column_density: stop_nh,
        log_t_eq,
        t_cool_myr,
        lambda_net_eval: cool_eval.lambda_net,
        electron_fraction_eval: cool_eval.electron_fraction,
        ions_at_eval,
        log_t_grid,
        ion_curves,
        cooling_curve,
        cloudy_in_deck,
        run_cloudy_sh,
        bibtex: CLOUDY_BIBTEX.to_string(),
        presets: cloudy_presets(),
        external_bridge: detect_local_cloudy_bridge(),
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

/// Parse CLOUDY `.ovr` (overview) text into `(mean_te_k, mean_electron_fraction)` if at least
/// one valid finite row is present. Accepts both tab-delimited and whitespace-delimited columns.
fn parse_cloudy_ovr(ovr_text: &str) -> Option<(f64, Option<f64>)> {
    let mut te_sum = 0.0_f64;
    let mut ne_sum = 0.0_f64;
    let mut nh_sum = 0.0_f64;
    let mut n_rows = 0_usize;
    for line in ovr_text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let cols: Vec<&str> = trimmed.split_whitespace().collect();
        if cols.len() >= 5 {
            if let (Ok(te), Ok(nh), Ok(ne)) = (
                cols[1].parse::<f64>(),
                cols[3].parse::<f64>(),
                cols[4].parse::<f64>(),
            ) {
                if te.is_finite() && te > 0.0 && ne.is_finite() && ne >= 0.0 {
                    te_sum += te;
                    ne_sum += ne;
                    if nh.is_finite() && nh > 0.0 {
                        nh_sum += nh;
                    }
                    n_rows += 1;
                }
            }
        }
    }
    if n_rows == 0 {
        return None;
    }
    let te_mean = te_sum / (n_rows as f64);
    let xe = if nh_sum > 0.0 {
        Some((ne_sum / nh_sum).clamp(1.0e-4, 1.5))
    } else {
        None
    };
    Some((te_mean, xe))
}

/// Parse CLOUDY `.cool` (cooling) text into mean net cooling rate `Lambda_net [erg cm^3 s^-1]`.
fn parse_cloudy_cool(cool_text: &str, log_nh: f64) -> Option<f64> {
    let mut net_sum = 0.0_f64;
    let mut n_rows = 0_usize;
    let n_h_sq = 10_f64.powf(2.0 * log_nh).max(1.0e-30);
    for line in cool_text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let cols: Vec<&str> = trimmed.split_whitespace().collect();
        if cols.len() >= 4 {
            if let (Ok(htot), Ok(ctot)) = (cols[2].parse::<f64>(), cols[3].parse::<f64>()) {
                if htot.is_finite() && ctot.is_finite() {
                    net_sum += (ctot - htot) / n_h_sq;
                    n_rows += 1;
                }
            }
        }
    }
    if n_rows > 0 {
        Some(net_sum / (n_rows as f64))
    } else {
        None
    }
}

/// Run the CLOUDY toolkit, optionally executing a local `cloudy` binary in an isolated temporary
/// directory with bounded wall-clock timeout and memory-capped stdout/stderr capture.
///
/// Falls back cleanly to `"Analytical Preview"` whenever no local binary is installed or
/// execution fails, times out, or produces no parseable `.ovr`/`.cool` outputs.
pub fn run_cloudy_toolkit_with_mode(
    req: &CloudyToolkitRequest,
    allow_upstream: bool,
) -> CloudyToolkitResponse {
    run_cloudy_toolkit_with_timeout(req, allow_upstream, CLOUDY_UPSTREAM_TIMEOUT)
}

/// Timeout-parameterized variant of [`run_cloudy_toolkit_with_mode`] for deterministic testing.
pub fn run_cloudy_toolkit_with_timeout(
    req: &CloudyToolkitRequest,
    allow_upstream: bool,
    timeout: Duration,
) -> CloudyToolkitResponse {
    let mut resp = run_cloudy_toolkit(req);
    if !allow_upstream && !req.prefer_upstream {
        return resp;
    }

    let Some(bin_path) = probe_external_binary(Some("CLOUDY_EXE"), &["cloudy", "cloudy.exe"])
    else {
        resp.external_bridge.available = false;
        resp.external_bridge.binary_path = None;
        resp.external_bridge.engine_mode = "Analytical Preview".to_string();
        resp.external_bridge.upstream_executed = false;
        resp.external_bridge.upstream_note = Some(
            "No local CLOUDY binary detected on CLOUDY_EXE or PATH; showing Analytical Preview."
                .to_string(),
        );
        return resp;
    };

    let bin_label = path_free_binary_label(&bin_path, "cloudy");
    resp.external_bridge.available = true;
    resp.external_bridge.binary_path = Some(bin_path.to_string_lossy().into_owned());

    let tmp_dir = match IsolatedTempDir::new("cloudy-upstream") {
        Ok(dir) => dir,
        Err(e) => {
            resp.external_bridge.upstream_note = Some(format!(
                "Could not create temp workspace for local {bin_label} ({e}); showing Analytical Preview."
            ));
            return resp;
        }
    };

    let deck_path = tmp_dir.path().join("halosight_cloudy.in");
    if let Err(e) = std::fs::write(&deck_path, &resp.cloudy_in_deck) {
        resp.external_bridge.upstream_note = Some(format!(
            "Could not write halosight_cloudy.in ({e}); showing Analytical Preview."
        ));
        return resp;
    }

    let mut cmd = Command::new(&bin_path);
    cmd.args(["-r", "halosight_cloudy"])
        .current_dir(tmp_dir.path());

    let output = match run_bounded_command_timeout(
        &mut cmd,
        timeout,
        DEFAULT_PROBE_MAX_STDOUT_BYTES,
        DEFAULT_PROBE_MAX_STDERR_BYTES,
    ) {
        Ok(out) => out,
        Err(BoundedProbeError::Timeout) => {
            resp.external_bridge.upstream_note = Some(format!(
                "Local {bin_label} run timed out after {} s; showing Analytical Preview.",
                timeout.as_secs().max(1)
            ));
            return resp;
        }
        Err(BoundedProbeError::Spawn(e)) | Err(BoundedProbeError::Io(e)) => {
            resp.external_bridge.upstream_note = Some(format!(
                "Failed to execute local {bin_label} binary ({e}); showing Analytical Preview."
            ));
            return resp;
        }
    };

    if !output.status.success() {
        let code = output
            .status
            .code()
            .map(|c| c.to_string())
            .unwrap_or_else(|| "signal".to_string());
        let detail = sanitized_stderr_snippet(&output.stderr, 160)
            .map(|s| format!(" ({s})"))
            .unwrap_or_default();
        resp.external_bridge.upstream_note = Some(format!(
            "Local {bin_label} exited with status {code}{detail}; showing Analytical Preview."
        ));
        return resp;
    }

    let mut parsed_any = false;
    if let Some(ovr_text) = read_confined_text_file(
        tmp_dir.path(),
        "halosight_cloudy.ovr",
        DEFAULT_CONFINED_OUTPUT_MAX_BYTES,
    ) {
        if let Some((te_mean, xe_opt)) = parse_cloudy_ovr(&ovr_text) {
            resp.log_t_eq = Some(te_mean.log10());
            if let Some(xe) = xe_opt {
                resp.electron_fraction_eval = xe;
            }
            parsed_any = true;
        }
    }

    if let Some(cool_text) = read_confined_text_file(
        tmp_dir.path(),
        "halosight_cloudy.cool",
        DEFAULT_CONFINED_OUTPUT_MAX_BYTES,
    ) {
        if let Some(lambda_net) = parse_cloudy_cool(&cool_text, resp.log_nh) {
            resp.lambda_net_eval = lambda_net;
            parsed_any = true;
        }
    }

    if parsed_any {
        resp.external_bridge.upstream_executed = true;
        resp.external_bridge.engine_mode = format!("Real Upstream ({bin_label})");
        resp.external_bridge.upstream_version = Some("local".to_string());
        resp.external_bridge.upstream_note = Some(format!(
            "Executed local {bin_label} binary on halosight_cloudy.in and parsed equilibrium outputs."
        ));
    } else {
        resp.external_bridge.upstream_note = Some(format!(
            "Local {bin_label} exited 0 without parseable confined .ovr/.cool outputs; showing Analytical Preview."
        ));
    }

    resp
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_cloudy_in_deck_syntax_and_stopping_criteria() {
        let req = CloudyToolkitRequest {
            title: "CGM Test Slab".to_string(),
            sed: CloudySedKind::Hm12,
            redshift: 0.25,
            log_nh: -3.2,
            log_z_sun: -0.5,
            stop_column_density: 19.2,
            stop_temperature_k: 100.0,
            include_cmb: true,
            cosmic_rays: true,
            grains: true,
            ..Default::default()
        };
        let resp = run_cloudy_toolkit(&req);
        let deck = &resp.cloudy_in_deck;

        assert!(deck.starts_with("title \"CGM Test Slab\"\n"));
        assert!(deck.contains("table HM12 redshift 0.250"));
        assert!(deck.contains("CMB redshift 0.250"));
        assert!(deck.contains("hden -3.200"));
        assert!(deck.contains("metals -0.500 log"));
        assert!(deck.contains("cosmic rays background"));
        assert!(deck.contains("grains ISM"));
        assert!(deck.contains("stop column density 19.20"));
        assert!(deck.contains("stop temperature 100.0 K linear"));
        assert!(deck.contains("iterate to convergence"));
        assert!(deck.contains("save cooling \"halosight_cloudy.cool\" last"));
        assert!(resp.run_cloudy_sh.contains("halosight_cloudy"));
        assert!(resp.bibtex.contains("Chatzikos2023RMxAA..59..327C"));
    }

    #[test]
    fn test_all_four_seds_emit_valid_cloudy_cards() {
        for (sed, expected_card) in [
            (CloudySedKind::Fg11, "fg_uvb_dec11_z_"),
            (CloudySedKind::Hm12, "table HM12 redshift"),
            (CloudySedKind::Fg20, "interpolate (0.0001 -5.00)"),
            (CloudySedKind::AgnPowerLaw, "AGN T = 1.5e5 k"),
            (CloudySedKind::Blackbody, "blackbody 45000 K"),
        ] {
            let req = CloudyToolkitRequest {
                sed,
                ..Default::default()
            };
            let resp = run_cloudy_toolkit(&req);
            assert!(
                resp.cloudy_in_deck.contains(expected_card),
                "SED {:?} missing expected card '{}'",
                sed,
                expected_card
            );
            if matches!(sed, CloudySedKind::Fg11 | CloudySedKind::Fg20) {
                assert!(
                    !resp.cloudy_in_deck.contains("table HM12"),
                    "{sed:?} deck must not emit table HM12:\n{}",
                    resp.cloudy_in_deck
                );
                assert!(resp.cloudy_in_deck.contains("continue (1.01"));
                assert!(resp.cloudy_in_deck.contains("ionization parameter"));
            }
        }

        // Verify FG20 spectral shape evolves with redshift (deeper He II 4 Ryd break at z=3 vs z=0)
        let fg20_z0 = run_cloudy_toolkit(&CloudyToolkitRequest {
            sed: CloudySedKind::Fg20,
            redshift: 0.0,
            ..Default::default()
        });
        let fg20_z3 = run_cloudy_toolkit(&CloudyToolkitRequest {
            sed: CloudySedKind::Fg20,
            redshift: 3.0,
            ..Default::default()
        });
        assert_ne!(fg20_z0.cloudy_in_deck, fg20_z3.cloudy_in_deck);
    }

    #[test]
    fn test_ion_fraction_bounds_and_element_sums() {
        for preset in cloudy_presets() {
            let resp = run_cloudy_toolkit(&preset.params);
            assert_eq!(resp.ions_at_eval.len(), 10);
            assert_eq!(resp.ion_curves.len(), 10);
            let n_t = resp.log_t_grid.len();
            assert!(n_t >= 25);

            for t_idx in 0..n_t {
                for curve in &resp.ion_curves {
                    let f = curve.fractions[t_idx];
                    assert!(
                        f.is_finite() && (0.0..=1.0).contains(&f),
                        "ion {} out of [0,1] at t_idx={}: {}",
                        curve.label,
                        t_idx,
                        f
                    );
                }
                // Carbon: C II (1) + C IV (2) <= 1.0
                let c_sum = resp.ion_curves[1].fractions[t_idx] + resp.ion_curves[2].fractions[t_idx];
                assert!(c_sum <= 1.0 + 1e-12, "C II + C IV = {} > 1.0", c_sum);

                // Silicon: Si II (3) + Si IV (4) <= 1.0
                let si_sum = resp.ion_curves[3].fractions[t_idx] + resp.ion_curves[4].fractions[t_idx];
                assert!(si_sum <= 1.0 + 1e-12, "Si II + Si IV = {} > 1.0", si_sum);

                // Oxygen: O VI (7) + O VII (8) + O VIII (9) <= 1.0
                let o_sum = resp.ion_curves[7].fractions[t_idx]
                    + resp.ion_curves[8].fractions[t_idx]
                    + resp.ion_curves[9].fractions[t_idx];
                assert!(o_sum <= 1.0 + 1e-12, "O VI + O VII + O VIII = {} > 1.0", o_sum);
            }
        }
    }

    #[test]
    fn test_cooling_curve_equilibrium_and_metallicity_scaling() {
        let low_z = run_cloudy_toolkit(&CloudyToolkitRequest {
            log_z_sun: -2.0,
            ..Default::default()
        });
        let high_z = run_cloudy_toolkit(&CloudyToolkitRequest {
            log_z_sun: 0.0,
            ..Default::default()
        });

        // Thermal equilibrium should lie in the warm photoionized regime ~10^3.8 - 10^5.0 K
        let eq = high_z
            .log_t_eq
            .expect("Expected a thermal equilibrium crossing for default CGM parameters");
        assert!(
            (3.5..=5.2).contains(&eq),
            "Unexpected log_t_eq = {}",
            eq
        );
        assert!(high_z.t_cool_myr > 0.0 && high_z.t_cool_myr.is_finite());

        // When heating never exceeds cooling on the grid (e.g. dense, metal-rich, very low U, soft BB),
        // log_t_eq must be None rather than fabricating 4.0.
        let no_eq = run_cloudy_toolkit(&CloudyToolkitRequest {
            sed: CloudySedKind::Blackbody,
            blackbody_temp_k: 5_000.0,
            log_nh: 4.0,
            log_z_sun: 1.0,
            log_u: Some(-6.0),
            include_cmb: false,
            cosmic_rays: false,
            grains: false,
            ..Default::default()
        });
        assert!(
            no_eq.cooling_curve.iter().all(|pt| pt.lambda_net > 0.0),
            "Expected net cooling across the entire grid for weak-heating test case"
        );
        assert_eq!(
            no_eq.log_t_eq, None,
            "Expected log_t_eq == None when no heating-to-cooling crossing exists"
        );

        // At log T ~ 5.3 (metal-line peak), solar metallicity must cool faster than 0.01 Z_sun
        let peak_idx = high_z
            .log_t_grid
            .iter()
            .enumerate()
            .min_by(|a, b| (a.1 - 5.3).abs().partial_cmp(&(b.1 - 5.3).abs()).unwrap())
            .unwrap()
            .0;
        assert!(
            high_z.cooling_curve[peak_idx].lambda_cool > low_z.cooling_curve[peak_idx].lambda_cool,
            "Expected higher cooling at solar Z vs 0.01 Z_sun at log T = 5.3"
        );
    }

    #[test]
    fn test_non_finite_inputs_produce_finite_bounded_output() {
        let req = CloudyToolkitRequest {
            title: "Injected\"\nstop zone 1\r\t\\evil".to_string(),
            sed: CloudySedKind::AgnPowerLaw,
            redshift: f64::NAN,
            log_nh: f64::INFINITY,
            log_z_sun: f64::NEG_INFINITY,
            log_t_eval: f64::NAN,
            log_u: Some(f64::NAN),
            stop_column_density: f64::INFINITY,
            stop_temperature_k: f64::NAN,
            blackbody_temp_k: f64::NAN,
            agn_alpha_ox: f64::NEG_INFINITY,
            constant_temperature_log: Some(f64::NAN),
            t_grid_points: 5, // below clamp floor 25
            ..Default::default()
        };
        let resp = run_cloudy_toolkit(&req);
        assert!(resp.redshift.is_finite());
        assert!(resp.log_nh.is_finite());
        assert!(resp.log_z_sun.is_finite());
        assert!(resp.log_t_eval.is_finite());
        assert!(resp.log_u_effective.is_finite());
        assert!(resp.log_t_eq.is_none_or(|v| v.is_finite()));
        assert!(resp.t_cool_myr.is_finite() && resp.t_cool_myr > 0.0);
        assert!(resp.lambda_net_eval.is_finite());
        assert!(resp.electron_fraction_eval.is_finite());
        assert_eq!(resp.log_t_grid.len(), 25);
        for pt in &resp.cooling_curve {
            assert!(pt.log_t.is_finite());
            assert!(pt.lambda_cool.is_finite() && pt.lambda_cool > 0.0);
            assert!(pt.gamma_heat.is_finite() && pt.gamma_heat > 0.0);
            assert!(pt.lambda_net.is_finite());
            assert!(pt.electron_fraction.is_finite());
        }
        // Title sanitization must strip quotes, newlines, control chars, and backslashes
        let first_line = resp.cloudy_in_deck.lines().next().unwrap_or("");
        assert!(first_line.starts_with("title \""));
        assert!(!first_line.contains("\\evil"));
        assert!(!resp.cloudy_in_deck.contains("\nstop zone 1\n"));
    }

    #[test]
    fn test_local_cloudy_bridge_detection_is_structured() {
        let bridge = detect_local_cloudy_bridge();
        assert!(!bridge.engine_mode.is_empty());
        assert!(!bridge.install_hint.is_empty());
        if bridge.available {
            assert!(bridge.binary_path.is_some());
        } else {
            assert!(bridge.binary_path.is_none());
        }
    }

    #[test]
    fn test_hm12_with_explicit_log_u_emits_factor_not_ionization_parameter() {
        let req_override = CloudyToolkitRequest {
            sed: CloudySedKind::Hm12,
            redshift: 0.25,
            log_nh: -3.0,
            log_u: Some(-1.5),
            ..Default::default()
        };
        let resp = run_cloudy_toolkit(&req_override);
        let deck = &resp.cloudy_in_deck;
        let baseline_u = uvb_log10_n_gamma(0.25, CloudySedKind::Hm12) - (-3.0);
        let expected_scale = 10_f64.powf(-1.5 - baseline_u);
        let expected_card = format!("table HM12 redshift 0.250 factor={expected_scale:.4e}");
        assert!(
            deck.contains(&expected_card),
            "expected '{expected_card}' in deck:\n{deck}"
        );
        assert!(
            !deck.contains("ionization parameter"),
            "HM12 deck must not emit conflicting 'ionization parameter' card:\n{deck}"
        );

        // High density where unclamped baseline_u < -6.0: factor must scale from unclamped baseline
        let req_high_nh = CloudyToolkitRequest {
            sed: CloudySedKind::Hm12,
            redshift: 0.25,
            log_nh: 4.0,
            log_u: Some(-6.0),
            ..Default::default()
        };
        let resp_high_nh = run_cloudy_toolkit(&req_high_nh);
        let high_nh_baseline_u = uvb_log10_n_gamma(0.25, CloudySedKind::Hm12) - 4.0;
        assert!(high_nh_baseline_u < -6.0);
        let high_nh_scale = 10_f64.powf(-6.0 - high_nh_baseline_u);
        assert!(high_nh_scale > 100.0);
        let high_nh_card = format!("table HM12 redshift 0.250 factor={high_nh_scale:.4e}");
        assert!(
            resp_high_nh.cloudy_in_deck.contains(&high_nh_card),
            "expected '{high_nh_card}' in high-nH deck:\n{}",
            resp_high_nh.cloudy_in_deck
        );

        // Without explicit log_u override, emit plain `table HM12 redshift ...` without factor=
        let req_default = CloudyToolkitRequest {
            sed: CloudySedKind::Hm12,
            redshift: 0.25,
            log_nh: -3.0,
            log_u: None,
            ..Default::default()
        };
        let resp_default = run_cloudy_toolkit(&req_default);
        assert!(resp_default
            .cloudy_in_deck
            .contains("table HM12 redshift 0.250\n"));
        assert!(!resp_default.cloudy_in_deck.contains("factor="));
        assert!(!resp_default.cloudy_in_deck.contains("ionization parameter"));
    }

    #[test]
    fn test_cie_sed_emits_coronal_deck_and_zero_photoheating() {
        let req = CloudyToolkitRequest {
            sed: CloudySedKind::Cie,
            log_nh: -4.0,
            log_t_eval: 5.5,
            include_cmb: false,
            cosmic_rays: false,
            grains: false,
            ..Default::default()
        };
        let resp = run_cloudy_toolkit(&req);
        assert!(
            resp.cloudy_in_deck.contains("coronal 5.500 log"),
            "CIE deck must use CLOUDY coronal equilibrium command:\n{}",
            resp.cloudy_in_deck
        );
        assert!(
            !resp.cloudy_in_deck.contains("HM12"),
            "CIE deck must not inject HM12 photoionization:\n{}",
            resp.cloudy_in_deck
        );
        assert!(
            resp.cooling_curve.iter().all(|pt| pt.gamma_heat <= 1.0e-30),
            "CIE without CR/CMB must have zero photoheating across the grid"
        );
    }

    #[test]
    fn test_harder_agn_alpha_ox_boosts_high_ions_in_photoionized_regime() {
        // Convention: alpha_ox = 0.3838 * log10[f_nu(2 keV)/f_nu(2500 A)] is negative;
        // a harder (more X-ray-luminous) AGN has a LESS negative alpha_ox (e.g. -1.0 vs -1.9)
        // and must boost high-IP photoionized ions (O VI, C IV).
        let base = CloudyToolkitRequest {
            sed: CloudySedKind::AgnPowerLaw,
            redshift: 0.2,
            log_nh: -3.5,
            log_t_eval: 4.3,
            log_u: Some(-1.5),
            ..Default::default()
        };
        let hard_req = CloudyToolkitRequest {
            agn_alpha_ox: -0.9,
            ..base.clone()
        };
        let soft_req = CloudyToolkitRequest {
            agn_alpha_ox: -2.0,
            ..base
        };
        let hard = run_cloudy_toolkit(&hard_req);
        let soft = run_cloudy_toolkit(&soft_req);
        let find_frac = |resp: &CloudyToolkitResponse, name: &str| -> f64 {
            resp.ions_at_eval
                .iter()
                .find(|i| i.label == name)
                .map(|i| i.fraction)
                .unwrap_or(0.0)
        };
        let ovi_hard = find_frac(&hard, "O VI");
        let ovi_soft = find_frac(&soft, "O VI");
        assert!(
            ovi_hard > ovi_soft,
            "Harder AGN (alpha_ox=-0.9) must yield higher O VI fraction than softer AGN (alpha_ox=-2.0): {ovi_hard:.4e} vs {ovi_soft:.4e}"
        );
    }

    #[test]
    fn wave96c_batch34_cloudy_golden_parity() {
        // Verify hoisted CloudyEvalContext matches direct textbook cooling/heating formulas within <= 1e-12
        for preset in cloudy_presets() {
            let req = &preset.params;
            let resp = run_cloudy_toolkit(req);
            let t_k = 10.0_f64.powf(resp.log_t_eval);
            let n_h = 10.0_f64.powf(resp.log_nh);
            let z_zsun = 10.0_f64.powf(resp.log_z_sun);
            let u_lin = 10.0_f64.powf(resp.log_u_effective);
            let f_hi = resp.ions_at_eval[0].fraction;

            let lambda_cie = cooling_lambda_cgs(t_k, z_zsun);
            let pie_supp = if req.sed == CloudySedKind::Cie || resp.log_t_eval >= 5.8 {
                1.0
            } else {
                let tw = (-(resp.log_t_eval - 4.45).powi(2) / 0.55).exp();
                1.0 / (1.0 + 3.5 * (u_lin / 1e-2).powf(0.45) * tw)
            };
            let lambda_grain = if req.grains && resp.log_t_eval > 5.2 {
                z_zsun * 4.0e-23 * ((t_k / 1.0e6).powf(1.2)).min(2.5)
            } else {
                0.0
            };
            let t_cmb = 2.7255 * (1.0 + resp.redshift);
            let x_e = ((1.0 - f_hi).clamp(1.0e-4, 1.0)
                + 0.16 / (1.0 + (-(resp.log_t_eval - 4.6) / 0.25).exp()))
            .clamp(1.0e-4, 1.18);
            let compton = if req.include_cmb && req.sed != CloudySedKind::Cie {
                5.65e-36 * (1.0 + resp.redshift).powi(4) * x_e * (t_k - t_cmb) / n_h.max(1.0e-7)
            } else {
                0.0
            };
            let lambda_cool = (lambda_cie * pie_supp + lambda_grain + compton.max(0.0)).max(1.0e-29);
            let sed_e = match req.sed {
                CloudySedKind::AgnPowerLaw => 1.85,
                CloudySedKind::Fg20 => 1.05,
                CloudySedKind::Fg11 | CloudySedKind::Hm12 => 1.00,
                CloudySedKind::Blackbody => (req.blackbody_temp_k / 40_000.0).powf(0.45).clamp(0.4, 2.2),
                CloudySedKind::Cie => 0.0,
            };
            let alpha_b = (t_k / 1.0e4).powf(-0.75);
            let u_boost = (1.0 + 0.35 * (resp.log_u_effective + 3.0).clamp(-2.0, 4.0)).max(0.15);
            let hi_ceil = (0.05 + 0.95 / (1.0 + ((resp.log_t_eval - 5.0) / 0.45).exp())).clamp(0.02, 1.0);
            let gamma_pi = if req.sed == CloudySedKind::Cie {
                0.0
            } else {
                1.6e-24 * sed_e * u_boost * alpha_b * hi_ceil * x_e
            };
            let gamma_cr = if req.cosmic_rays {
                (3.0e-27 / n_h.max(1.0e-5)).min(5.0e-22)
            } else {
                0.0
            };
            let gamma_grain = if req.grains && req.sed != CloudySedKind::Cie {
                z_zsun * 8.0e-25 * (u_lin / 1e-2).powf(0.3).clamp(0.1, 10.0)
                    / (1.0 + (t_k / 5.0e4).powi(2))
            } else {
                0.0
            };
            let gamma_heat = (gamma_pi + gamma_cr + gamma_grain + (-compton).max(0.0)).max(1.0e-31);
            let exp_net = lambda_cool - gamma_heat;

            let rel_err = (resp.lambda_net_eval - exp_net).abs() / exp_net.abs().max(1.0e-30);
            assert!(
                rel_err <= 1.0e-12,
                "CLOUDY preset {} lambda_net parity mismatch: got={:.15e}, exp={:.15e}, rel={:.3e}",
                preset.id,
                resp.lambda_net_eval,
                exp_net,
                rel_err
            );
            assert!(resp.cloudy_in_deck.ends_with('\n'));
            assert!(resp.cloudy_in_deck.contains("iterate to convergence\n"));
        }
    }

    #[test]
    fn wave109e_batch68_cloudy_golden_parity() {
        // Verify hoisted per-temperature shifted n_H queries & reciprocal constants match
        // direct unhoisted ion-by-ion evaluation across AGN, Blackbody, HM12, FG20, and CIE.
        for preset in cloudy_presets() {
            let req = &preset.params;
            let resp = run_cloudy_toolkit(req);
            let ctx = CloudyEvalContext::new(req, resp.log_u_effective);
            for &t_idx in &[0usize, resp.log_t_grid.len() / 3, resp.log_t_grid.len() - 1] {
                let lt = finite_clamp(resp.log_t_grid[t_idx], T_MIN, T_MAX, 4.3);
                let t_k = 10.0_f64.powf(lt);
                let pie_w = 1.0 / (1.0 + ((lt - 5.25) * 4.0).exp());
                let is_cie = req.sed == CloudySedKind::Cie;

                let mut ref_fracs = [0.0_f64; 10];
                for (i, &ion) in STUDIO_IONS.iter().enumerate() {
                    let ion_shift = match req.sed {
                        CloudySedKind::AgnPowerLaw => match ion {
                            IonId::OVI | IonId::OVII | IonId::OVIII | IonId::NV => {
                                ctx.agn_hi_coeff * pie_w
                            }
                            IonId::CIV | IonId::SiIV => ctx.agn_mid_coeff * pie_w,
                            _ => 0.0,
                        },
                        CloudySedKind::Blackbody => match ion {
                            IonId::OVI | IonId::OVII | IonId::OVIII | IonId::NV => {
                                ctx.bb_hi_coeff * pie_w
                            }
                            IonId::CIV => ctx.bb_civ_coeff * pie_w,
                            _ => 0.0,
                        },
                        _ => 0.0,
                    };
                    let cr_shift = if req.cosmic_rays && !is_cie && matches!(ion, IonId::HI) && lt < 4.3 {
                        -0.08 * pie_w
                    } else {
                        0.0
                    };
                    let nh_q = if is_cie {
                        10.0_f64.powf(NH_MAX)
                    } else {
                        10.0_f64.powf((ctx.log_nh_eff + ion_shift + cr_shift).clamp(NH_MIN, NH_MAX))
                    };
                    let mut f = ion_fraction_cloudy_with_model(
                        ion,
                        nh_q,
                        t_k,
                        ctx.z_zsun,
                        ctx.z_cloudy,
                        ctx.model,
                    );
                    if ctx.shield_nh_factor > 0.0 && matches!(ion, IonId::HI) && lt < 4.2 {
                        let shield = ctx.shield_nh_factor * ((4.2 - lt) / 0.7).clamp(0.0, 1.0);
                        f = (f + shield * (1.0 - f) * 0.65).clamp(0.0, 1.0);
                    }
                    ref_fracs[i] = finite_clamp(f, 0.0, 1.0, 0.0);
                }
                for group in [&[1usize, 2][..], &[3, 4][..], &[7, 8, 9][..]] {
                    let s: f64 = group.iter().map(|&idx| ref_fracs[idx]).sum();
                    if s > 1.0 {
                        for &idx in group {
                            ref_fracs[idx] /= s;
                        }
                    }
                }
                for (i, &exp_f) in ref_fracs.iter().enumerate() {
                    let got_f = resp.ion_curves[i].fractions[t_idx];
                    let rel = (got_f - exp_f).abs() / exp_f.abs().max(1.0e-30);
                    assert!(
                        rel <= 1.0e-12,
                        "CLOUDY preset {} ion {} at t_idx={} parity mismatch: got={:.15e} exp={:.15e} rel={:.3e}",
                        preset.id,
                        STUDIO_ION_LABELS[i],
                        t_idx,
                        got_f,
                        exp_f,
                        rel
                    );
                }
            }
        }
    }

    #[test]
    fn test_uvb_log_u_matches_bayesian_absorber_fg11_and_fg20() {
        let log_nh = -3.0;
        for z in [0.0, 0.5, 1.0, 2.0, 3.0] {
            let fg11 = run_cloudy_toolkit(&CloudyToolkitRequest {
                sed: CloudySedKind::Fg11,
                redshift: z,
                log_nh,
                log_u: None,
                ..Default::default()
            });
            let fg20 = run_cloudy_toolkit(&CloudyToolkitRequest {
                sed: CloudySedKind::Fg20,
                redshift: z,
                log_nh,
                log_u: None,
                ..Default::default()
            });
            let exp_fg11 = crate::bayesian_absorber::log10_ionization_param(
                log_nh,
                z,
                IonizationModel::Cloudy17Fg11,
            );
            let exp_fg20 = crate::bayesian_absorber::log10_ionization_param(
                log_nh,
                z,
                IonizationModel::Cloudy23Fg20,
            );
            assert!(
                (fg11.log_u_effective - exp_fg11).abs() < 1e-12,
                "z={z} FG11 log_u_effective={} vs bayesian_absorber={}",
                fg11.log_u_effective,
                exp_fg11
            );
            assert!(
                (fg20.log_u_effective - exp_fg20).abs() < 1e-12,
                "z={z} FG20 log_u_effective={} vs bayesian_absorber={}",
                fg20.log_u_effective,
                exp_fg20
            );
            if z >= 0.5 {
                assert!(
                    fg20.log_u_effective > fg11.log_u_effective,
                    "At z={z}, FG20 ionizing flux must exceed FG11: {} vs {}",
                    fg20.log_u_effective,
                    fg11.log_u_effective
                );
            }
            assert!(fg11.sed_label.contains("FG11"));
            assert!(!fg11.sed_label.contains("HM12"));
            assert_eq!(fg11.ionization_model, IonizationModel::Cloudy17Fg11.label());
            assert_eq!(fg20.ionization_model, IonizationModel::Cloudy23Fg20.label());
        }
    }

    #[test]
    fn test_constant_temperature_log_deck_emission() {
        let req_photo = CloudyToolkitRequest {
            sed: CloudySedKind::Fg11,
            constant_temperature_log: Some(4.65),
            ..Default::default()
        };
        let deck_photo = generate_cloudy_in_deck(&req_photo, -2.0);
        assert!(
            deck_photo.contains("constant temperature 4.650 log"),
            "non-CIE isothermal request must emit constant temperature card:\n{deck_photo}"
        );

        let req_cie = CloudyToolkitRequest {
            sed: CloudySedKind::Cie,
            log_t_eval: 5.4,
            constant_temperature_log: Some(5.8),
            ..Default::default()
        };
        let deck_cie = generate_cloudy_in_deck(&req_cie, -2.0);
        assert!(deck_cie.contains("coronal 5.800 log"));
        assert!(!deck_cie.contains("constant temperature"));
    }

    #[test]
    fn test_blackbody_temp_grains_and_hi_self_shielding_physics() {
        // 1. Hotter Blackbody increases photoheating and high-ion fraction
        let bb_cool = run_cloudy_toolkit(&CloudyToolkitRequest {
            sed: CloudySedKind::Blackbody,
            blackbody_temp_k: 20_000.0,
            log_nh: -2.0,
            log_t_eval: 4.1,
            log_u: Some(-2.0),
            ..Default::default()
        });
        let bb_hot = run_cloudy_toolkit(&CloudyToolkitRequest {
            sed: CloudySedKind::Blackbody,
            blackbody_temp_k: 120_000.0,
            log_nh: -2.0,
            log_t_eval: 4.1,
            log_u: Some(-2.0),
            ..Default::default()
        });
        assert!(bb_hot.cloudy_in_deck.contains("blackbody 120000 K"));
        assert!(
            bb_hot.lambda_net_eval < bb_cool.lambda_net_eval,
            "Hotter blackbody must deliver stronger photoheating (lower lambda_net): {} vs {}",
            bb_hot.lambda_net_eval,
            bb_cool.lambda_net_eval
        );

        // 2. ISM grains boost dust collisional cooling at high T (>10^5.2 K) and photoelectric heating at low T
        let no_grains = run_cloudy_toolkit(&CloudyToolkitRequest {
            sed: CloudySedKind::Fg11,
            log_nh: -2.0,
            log_z_sun: 0.0,
            log_t_eval: 4.0,
            grains: false,
            ..Default::default()
        });
        let with_grains = run_cloudy_toolkit(&CloudyToolkitRequest {
            sed: CloudySedKind::Fg11,
            log_nh: -2.0,
            log_z_sun: 0.0,
            log_t_eval: 4.0,
            grains: true,
            ..Default::default()
        });
        let low_t_no = no_grains.cooling_curve.iter().find(|p| p.log_t >= 3.95).unwrap();
        let low_t_gr = with_grains.cooling_curve.iter().find(|p| p.log_t >= 3.95).unwrap();
        assert!(
            low_t_gr.gamma_heat > low_t_no.gamma_heat,
            "Grains must add photoelectric heating at low T: {} vs {}",
            low_t_gr.gamma_heat,
            low_t_no.gamma_heat
        );
        let hi_t_no = no_grains.cooling_curve.iter().find(|p| p.log_t >= 6.0).unwrap();
        let hi_t_gr = with_grains.cooling_curve.iter().find(|p| p.log_t >= 6.0).unwrap();
        assert!(
            hi_t_gr.lambda_cool > hi_t_no.lambda_cool,
            "Grains must add dust collisional cooling at high T: {} vs {}",
            hi_t_gr.lambda_cool,
            hi_t_no.lambda_cool
        );

        // 3. High stopping column density (> 19.5) activates H I self-shielding at cool T
        let optically_thin = run_cloudy_toolkit(&CloudyToolkitRequest {
            sed: CloudySedKind::Fg11,
            log_nh: -2.5,
            log_t_eval: 3.8,
            stop_column_density: 18.0,
            ..Default::default()
        });
        let self_shielded = run_cloudy_toolkit(&CloudyToolkitRequest {
            sed: CloudySedKind::Fg11,
            log_nh: -2.5,
            log_t_eval: 3.8,
            stop_column_density: 21.5,
            ..Default::default()
        });
        let hi_thin = optically_thin.ions_at_eval[0].fraction;
        let hi_shield = self_shielded.ions_at_eval[0].fraction;
        assert!(
            hi_shield > hi_thin,
            "stop_column_density=21.5 must boost cool H I fraction via self-shielding: {hi_shield:.4e} vs {hi_thin:.4e}"
        );
    }
}
