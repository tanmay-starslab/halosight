//! VPFIT / VoigtFit Multi-Component Absorber Studio (Carswell & Webb 2014; Krogager 2018).
//!
//! Provides:
//! - Multi-ion atomic transition registry (`H I`, `C IV`, `Si IV`, `Mg II`, `O VI`)
//! - Exact thermal + turbulent Doppler parameter tying:
//!   $$b_{\mathrm{ion}}^2 = \frac{2 k_B T}{m_{\mathrm{ion}}} + b_{\mathrm{turb}}^2$$
//! - Redshift / velocity tying across ions and components
//! - Exact FP64 Faddeeva/Voigt profile synthesis with Gaussian LSF convolution
//! - Live $\chi^2_\nu$, AIC/BIC, and normalized residual evaluation
//! - Exact `vpfit.f26` (Carswell & Webb 2014) and `run_voigtfit.py` (Krogager 2018) exporters
//! - Ready-to-cite BibTeX entries (`Carswell2014`, `Krogager2018`)

use crate::snapshot::SplitMix64;
use crate::voigt::{faddeeva_voigt_h, frequency_offset, line_in_frequency, SQRT_PI_E2_OVER_MEC};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::f64::consts::PI;
use std::fmt::Write as _;

const C_KMS: f64 = 299_792.458;
const K_B_ERG_K: f64 = 1.380_649e-16;
const AMU_G: f64 = 1.660_539_066_60e-24;
const CM_PER_KM: f64 = 1.0e5;
const ANGSTROM_TO_CM: f64 = 1.0e-8;
const FWHM_TO_SIGMA: f64 = 2.354_820_045_030_949_3;

pub const MAX_VPFIT_COMPONENTS: usize = 64;
pub const MAX_VPFIT_TIE_GROUPS: usize = 32;
pub const MAX_VPFIT_F26_TIE_GROUPS: usize = 26;
pub const MAX_VPFIT_IONS: usize = 16;
pub const MAX_VPFIT_OBSERVED_PIXELS: usize = 4096;
pub const MAX_VPFIT_LSF_RADIUS_PIX: usize = 4096;

/// Detection status for an optional local external astronomy code.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VpfitExternalToolStatus {
    pub name: String,
    pub available: bool,
    pub executable_path: Option<String>,
    pub install_hint: String,
    pub invocation_example: String,
}

/// Dual-Engine bridge status combining the built-in Rust Faddeeva/Voigt engine
/// with optional local VPFIT / VoigtFit installations.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VpfitBridgeStatus {
    pub native_engine: String,
    pub native_available: bool,
    pub vpfit: VpfitExternalToolStatus,
    pub voigtfit: VpfitExternalToolStatus,
    pub recommended_mode: String,
    pub workflow_note: String,
}

/// Atomic specification for a single resonance transition.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VpfitTransitionSpec {
    pub line_id: String,
    pub label: String,
    pub lambda_rest_a: f64,
    pub f_osc: f64,
    pub gamma_s: f64,
}

/// Atomic specification for a supported ion species.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VpfitIonSpec {
    pub ion_id: String,
    pub display_name: String,
    pub vpfit_code: String,
    pub atomic_mass_amu: f64,
    pub primary_transition: VpfitTransitionSpec,
}

/// Canonical list of supported ions in the VPFIT / VoigtFit studio.
pub fn supported_vpfit_ions() -> Vec<VpfitIonSpec> {
    vec![
        VpfitIonSpec {
            ion_id: "HI".to_string(),
            display_name: "H I".to_string(),
            vpfit_code: "HI".to_string(),
            atomic_mass_amu: 1.00794,
            primary_transition: VpfitTransitionSpec {
                line_id: "HI_1215".to_string(),
                label: "H I 1215.67".to_string(),
                lambda_rest_a: 1215.6701,
                f_osc: 0.4164,
                gamma_s: 6.265e8,
            },
        },
        VpfitIonSpec {
            ion_id: "CIV".to_string(),
            display_name: "C IV".to_string(),
            vpfit_code: "CIV".to_string(),
            atomic_mass_amu: 12.0107,
            primary_transition: VpfitTransitionSpec {
                line_id: "CIV_1548".to_string(),
                label: "C IV 1548.20".to_string(),
                lambda_rest_a: 1548.2049,
                f_osc: 0.1899,
                gamma_s: 2.643e8,
            },
        },
        VpfitIonSpec {
            ion_id: "SiIV".to_string(),
            display_name: "Si IV".to_string(),
            vpfit_code: "SiIV".to_string(),
            atomic_mass_amu: 28.0855,
            primary_transition: VpfitTransitionSpec {
                line_id: "SiIV_1393".to_string(),
                label: "Si IV 1393.76".to_string(),
                lambda_rest_a: 1393.7602,
                f_osc: 0.513,
                gamma_s: 8.80e8,
            },
        },
        VpfitIonSpec {
            ion_id: "MgII".to_string(),
            display_name: "Mg II".to_string(),
            vpfit_code: "MgII".to_string(),
            atomic_mass_amu: 24.3050,
            primary_transition: VpfitTransitionSpec {
                line_id: "MgII_2796".to_string(),
                label: "Mg II 2796.35".to_string(),
                lambda_rest_a: 2796.3543,
                f_osc: 0.6155,
                gamma_s: 2.625e8,
            },
        },
        VpfitIonSpec {
            ion_id: "OVI".to_string(),
            display_name: "O VI".to_string(),
            vpfit_code: "OVI".to_string(),
            atomic_mass_amu: 15.9994,
            primary_transition: VpfitTransitionSpec {
                line_id: "OVI_1031".to_string(),
                label: "O VI 1031.93".to_string(),
                lambda_rest_a: 1031.9261,
                f_osc: 0.1325,
                gamma_s: 4.149e8,
            },
        },
    ]
}

/// Normalize user ion identifiers such as `"H I"`, `"hi"`, `"C IV"`, `"SiIV"`, etc.
pub fn lookup_vpfit_ion(raw: &str) -> Option<VpfitIonSpec> {
    let key = raw
        .trim()
        .to_ascii_lowercase()
        .replace([' ', '_', '-'], "");
    supported_vpfit_ions()
        .into_iter()
        .find(|spec| spec.ion_id.to_ascii_lowercase() == key)
}

/// Compute exact Doppler $b$-parameter [km/s] from kinetic temperature $T$ [K],
/// turbulent broadening $b_{\mathrm{turb}}$ [km/s], and ion atomic mass $m_{\mathrm{ion}}$ [amu]:
/// $$b = \sqrt{\frac{2 k_B T}{m_{\mathrm{ion}}} + b_{\mathrm{turb}}^2}$$
#[inline]
pub fn thermal_turbulent_b_kms(temp_k: f64, b_turb_kms: f64, atomic_mass_amu: f64) -> f64 {
    if !temp_k.is_finite() || !b_turb_kms.is_finite() || !atomic_mass_amu.is_finite() {
        return 0.0;
    }
    let t = temp_k.max(0.0);
    let bt = b_turb_kms.max(0.0);
    let mass_g = atomic_mass_amu.max(1.0e-3) * AMU_G;
    let b_th2_cm2_s2 = 2.0 * K_B_ERG_K * t / mass_g;
    let b_th2_kms2 = b_th2_cm2_s2 / (CM_PER_KM * CM_PER_KM);
    (b_th2_kms2 + bt * bt).sqrt()
}

/// Exact inverse recovery of `(temp_k, b_turb_kms)` from two ions sharing the same
/// thermal + turbulent gas phase. Returns `None` if masses are equal or the implied
/// temperature or turbulent variance is negative.
pub fn recover_thermal_turbulent(
    b1_kms: f64,
    mass1_amu: f64,
    b2_kms: f64,
    mass2_amu: f64,
) -> Option<(f64, f64)> {
    if !b1_kms.is_finite()
        || !mass1_amu.is_finite()
        || !b2_kms.is_finite()
        || !mass2_amu.is_finite()
        || mass1_amu <= 0.0
        || mass2_amu <= 0.0
        || b1_kms < 0.0
        || b2_kms < 0.0
    {
        return None;
    }
    let inv_m1 = 1.0 / (mass1_amu * AMU_G);
    let inv_m2 = 1.0 / (mass2_amu * AMU_G);
    let denom = inv_m1 - inv_m2;
    if denom.abs() < 1e-30 {
        return None;
    }
    let db2_cm2_s2 = (b1_kms * b1_kms - b2_kms * b2_kms) * (CM_PER_KM * CM_PER_KM);
    let two_kb_t = db2_cm2_s2 / denom;
    let temp_k = two_kb_t / (2.0 * K_B_ERG_K);
    if temp_k < -1e-6 {
        return None;
    }
    let temp_k = temp_k.max(0.0);
    let b_th1_kms2 = (2.0 * K_B_ERG_K * temp_k * inv_m1) / (CM_PER_KM * CM_PER_KM);
    let b_turb2_kms2 = b1_kms * b1_kms - b_th1_kms2;
    if b_turb2_kms2 < -1e-6 {
        return None;
    }
    Some((temp_k, b_turb2_kms2.max(0.0).sqrt()))
}

/// Shared kinematic / thermal tie group (e.g., tie code `"a"`, `"b"`, `"c"`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VpfitTieGroup {
    pub group_id: String,
    pub v_kms: f64,
    pub temp_k: f64,
    pub b_turb_kms: f64,
}

/// User-supplied Voigt component row in the multi-component absorber table.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VpfitComponentInput {
    pub id: String,
    pub ion: String,
    pub log10_n_cm2: f64,
    pub v_kms: f64,
    pub b_kms: f64,
    #[serde(default)]
    pub tie_z_group: Option<String>,
    #[serde(default)]
    pub tie_b_group: Option<String>,
    #[serde(default)]
    pub fixed_z: bool,
    #[serde(default)]
    pub fixed_b: bool,
    #[serde(default)]
    pub fixed_n: bool,
}

/// Optional observed spectrum for a single ion species.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VpfitObservedIon {
    pub ion: String,
    pub vel_kms: Vec<f64>,
    pub flux_obs: Vec<f64>,
    pub flux_err: Vec<f64>,
}

/// Request payload for `POST /api/toolkits/vpfit/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VpfitRequest {
    #[serde(default = "default_preset")]
    pub preset: String,
    #[serde(default)]
    pub z_sys: Option<f64>,
    #[serde(default)]
    pub resolving_power: Option<f64>,
    #[serde(default)]
    pub snr: Option<f64>,
    #[serde(default = "default_vel_min")]
    pub vel_min_kms: f64,
    #[serde(default = "default_vel_max")]
    pub vel_max_kms: f64,
    #[serde(default = "default_dv_kms")]
    pub dv_kms: f64,
    #[serde(default = "default_seed")]
    pub seed: u64,
    #[serde(default)]
    pub ions: Vec<String>,
    #[serde(default)]
    pub tie_groups: Vec<VpfitTieGroup>,
    #[serde(default)]
    pub components: Vec<VpfitComponentInput>,
    #[serde(default)]
    pub allow_empty_components: bool,
    #[serde(default)]
    pub observed_spectra: Option<Vec<VpfitObservedIon>>,
    /// When `true`, attempt to execute a locally installed compiled `vpfit` binary (`VPFIT_EXE` or `PATH`)
    /// in an isolated temp directory on the generated `vpfit.f26` deck.
    #[serde(default)]
    pub prefer_upstream: bool,
}

fn default_preset() -> String {
    "cos_halos_cgm".to_string()
}
fn default_vel_min() -> f64 {
    -240.0
}
fn default_vel_max() -> f64 {
    240.0
}
fn default_dv_kms() -> f64 {
    2.5
}
fn default_seed() -> u64 {
    20_140_815
}

impl Default for VpfitRequest {
    fn default() -> Self {
        Self {
            preset: default_preset(),
            z_sys: None,
            resolving_power: None,
            snr: None,
            vel_min_kms: default_vel_min(),
            vel_max_kms: default_vel_max(),
            dv_kms: default_dv_kms(),
            seed: default_seed(),
            ions: Vec::new(),
            tie_groups: Vec::new(),
            components: Vec::new(),
            allow_empty_components: false,
            observed_spectra: None,
            prefer_upstream: false,
        }
    }
}

/// Resolved component after applying redshift and thermal+turbulent $b$-parameter ties.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VpfitResolvedComponent {
    pub id: String,
    pub ion: String,
    pub display_name: String,
    pub atomic_mass_amu: f64,
    pub log10_n_cm2: f64,
    pub v_kms: f64,
    pub z_abs: f64,
    pub b_total_kms: f64,
    pub b_thermal_kms: f64,
    pub b_turb_kms: f64,
    pub temp_k: Option<f64>,
    pub tie_z_group: Option<String>,
    pub tie_b_group: Option<String>,
    pub fixed_z: bool,
    pub fixed_b: bool,
    pub fixed_n: bool,
}

/// Per-ion synthesized model, observed benchmark flux, and normalized residuals.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VpfitIonSpectrumResult {
    pub ion: String,
    pub display_name: String,
    pub line_id: String,
    pub label: String,
    pub lambda_rest_a: f64,
    pub atomic_mass_amu: f64,
    pub vel_kms: Vec<f64>,
    pub flux_obs: Vec<f64>,
    pub flux_err: Vec<f64>,
    pub flux_model: Vec<f64>,
    pub residuals_sigma: Vec<f64>,
    pub chi2: f64,
    pub chi2_red: f64,
    pub rms_sigma: f64,
    pub n_pixels: usize,
    pub ew_rest_ma: f64,
}

/// Preset metadata exposed to the UI.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VpfitPresetSpec {
    pub id: String,
    pub label: String,
    pub z_sys: f64,
    pub resolving_power: f64,
    pub snr: f64,
    pub ions: Vec<String>,
    pub tie_groups: Vec<VpfitTieGroup>,
    pub components: Vec<VpfitComponentInput>,
}

/// Complete output from the VPFIT / VoigtFit studio evaluation.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VpfitResult {
    pub preset: String,
    pub z_sys: f64,
    pub resolving_power: f64,
    pub lsf_fwhm_kms: f64,
    pub snr: f64,
    pub n_data: usize,
    pub n_free_params: usize,
    pub dof: usize,
    pub chi2: f64,
    pub chi2_red: f64,
    pub rms_sigma: f64,
    pub aic: f64,
    pub bic: f64,
    pub tie_groups: Vec<VpfitTieGroup>,
    pub resolved_components: Vec<VpfitResolvedComponent>,
    pub ion_spectra: Vec<VpfitIonSpectrumResult>,
    pub vpfit_f26: String,
    pub voigtfit_py: String,
    pub bibtex: String,
    pub presets: Vec<VpfitPresetSpec>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
    /// Execution provenance mode (`"analytical_preview"` or `"upstream"`).
    #[serde(default = "default_vpfit_engine_mode")]
    pub engine_mode: String,
    /// Path-free human-readable engine label.
    #[serde(default = "default_vpfit_engine_used")]
    pub engine_used: String,
    /// `true` iff a real local compiled VPFIT binary executed and produced parseable outputs.
    #[serde(default)]
    pub upstream_executed: bool,
    /// Optional provenance / fallback explanation (never contains raw host paths).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub upstream_note: Option<String>,
}

fn default_vpfit_engine_mode() -> String {
    "analytical_preview".to_string()
}

fn default_vpfit_engine_used() -> String {
    "Analytical Preview (cgs-core::vpfit_toolkit)".to_string()
}

/// Built-in scientifically realistic multi-ion absorber presets.
pub fn builtin_vpfit_presets() -> Vec<VpfitPresetSpec> {
    vec![
        VpfitPresetSpec {
            id: "cos_halos_cgm".to_string(),
            label: "COS-Halos Multiphase CGM (z = 0.225)".to_string(),
            z_sys: 0.225,
            resolving_power: 20_000.0,
            snr: 32.0,
            ions: vec![
                "HI".into(),
                "CIV".into(),
                "SiIV".into(),
                "MgII".into(),
                "OVI".into(),
            ],
            tie_groups: vec![
                VpfitTieGroup {
                    group_id: "a".to_string(),
                    v_kms: -28.0,
                    temp_k: 1.8e4,
                    b_turb_kms: 8.5,
                },
                VpfitTieGroup {
                    group_id: "b".to_string(),
                    v_kms: 34.0,
                    temp_k: 2.2e5,
                    b_turb_kms: 16.0,
                },
            ],
            components: vec![
                VpfitComponentInput {
                    id: "c1".into(),
                    ion: "HI".into(),
                    log10_n_cm2: 14.35,
                    v_kms: -28.0,
                    b_kms: 19.2,
                    tie_z_group: Some("a".into()),
                    tie_b_group: Some("a".into()),
                    fixed_z: false,
                    fixed_b: false,
                    fixed_n: false,
                },
                VpfitComponentInput {
                    id: "c2".into(),
                    ion: "CIV".into(),
                    log10_n_cm2: 13.85,
                    v_kms: -28.0,
                    b_kms: 9.8,
                    tie_z_group: Some("a".into()),
                    tie_b_group: Some("a".into()),
                    fixed_z: false,
                    fixed_b: false,
                    fixed_n: false,
                },
                VpfitComponentInput {
                    id: "c3".into(),
                    ion: "SiIV".into(),
                    log10_n_cm2: 13.35,
                    v_kms: -28.0,
                    b_kms: 9.1,
                    tie_z_group: Some("a".into()),
                    tie_b_group: Some("a".into()),
                    fixed_z: false,
                    fixed_b: false,
                    fixed_n: false,
                },
                VpfitComponentInput {
                    id: "c4".into(),
                    ion: "MgII".into(),
                    log10_n_cm2: 12.95,
                    v_kms: -28.0,
                    b_kms: 9.2,
                    tie_z_group: Some("a".into()),
                    tie_b_group: Some("a".into()),
                    fixed_z: false,
                    fixed_b: false,
                    fixed_n: false,
                },
                VpfitComponentInput {
                    id: "c5".into(),
                    ion: "HI".into(),
                    log10_n_cm2: 13.65,
                    v_kms: 34.0,
                    b_kms: 62.0,
                    tie_z_group: Some("b".into()),
                    tie_b_group: Some("b".into()),
                    fixed_z: false,
                    fixed_b: false,
                    fixed_n: false,
                },
                VpfitComponentInput {
                    id: "c6".into(),
                    ion: "OVI".into(),
                    log10_n_cm2: 14.30,
                    v_kms: 34.0,
                    b_kms: 22.0,
                    tie_z_group: Some("b".into()),
                    tie_b_group: Some("b".into()),
                    fixed_z: false,
                    fixed_b: false,
                    fixed_n: false,
                },
                VpfitComponentInput {
                    id: "c7".into(),
                    ion: "CIV".into(),
                    log10_n_cm2: 13.50,
                    v_kms: 34.0,
                    b_kms: 23.5,
                    tie_z_group: Some("b".into()),
                    tie_b_group: Some("b".into()),
                    fixed_z: false,
                    fixed_b: false,
                    fixed_n: false,
                },
            ],
        },
        VpfitPresetSpec {
            id: "hires_metal_cloud".to_string(),
            label: "HIRES High-z Cool Cloud (z = 2.15)".to_string(),
            z_sys: 2.150,
            resolving_power: 45_000.0,
            snr: 45.0,
            ions: vec!["HI".into(), "CIV".into(), "SiIV".into(), "MgII".into()],
            tie_groups: vec![
                VpfitTieGroup {
                    group_id: "a".to_string(),
                    v_kms: -12.0,
                    temp_k: 1.1e4,
                    b_turb_kms: 4.2,
                },
                VpfitTieGroup {
                    group_id: "b".to_string(),
                    v_kms: 19.0,
                    temp_k: 2.6e4,
                    b_turb_kms: 6.5,
                },
            ],
            components: vec![
                VpfitComponentInput {
                    id: "c1".into(),
                    ion: "HI".into(),
                    log10_n_cm2: 14.60,
                    v_kms: -12.0,
                    b_kms: 14.1,
                    tie_z_group: Some("a".into()),
                    tie_b_group: Some("a".into()),
                    fixed_z: false,
                    fixed_b: false,
                    fixed_n: false,
                },
                VpfitComponentInput {
                    id: "c2".into(),
                    ion: "CIV".into(),
                    log10_n_cm2: 13.70,
                    v_kms: -12.0,
                    b_kms: 5.7,
                    tie_z_group: Some("a".into()),
                    tie_b_group: Some("a".into()),
                    fixed_z: false,
                    fixed_b: false,
                    fixed_n: false,
                },
                VpfitComponentInput {
                    id: "c3".into(),
                    ion: "SiIV".into(),
                    log10_n_cm2: 13.25,
                    v_kms: -12.0,
                    b_kms: 4.9,
                    tie_z_group: Some("a".into()),
                    tie_b_group: Some("a".into()),
                    fixed_z: false,
                    fixed_b: false,
                    fixed_n: false,
                },
                VpfitComponentInput {
                    id: "c4".into(),
                    ion: "MgII".into(),
                    log10_n_cm2: 12.80,
                    v_kms: -12.0,
                    b_kms: 5.0,
                    tie_z_group: Some("a".into()),
                    tie_b_group: Some("a".into()),
                    fixed_z: false,
                    fixed_b: false,
                    fixed_n: false,
                },
                VpfitComponentInput {
                    id: "c5".into(),
                    ion: "CIV".into(),
                    log10_n_cm2: 13.45,
                    v_kms: 19.0,
                    b_kms: 8.8,
                    tie_z_group: Some("b".into()),
                    tie_b_group: Some("b".into()),
                    fixed_z: false,
                    fixed_b: false,
                    fixed_n: false,
                },
                VpfitComponentInput {
                    id: "c6".into(),
                    ion: "SiIV".into(),
                    log10_n_cm2: 12.90,
                    v_kms: 19.0,
                    b_kms: 7.6,
                    tie_z_group: Some("b".into()),
                    tie_b_group: Some("b".into()),
                    fixed_z: false,
                    fixed_b: false,
                    fixed_n: false,
                },
            ],
        },
    ]
}

fn convolve_gaussian_lsf(flux: &[f64], dv_kms: f64, resolving_power: f64) -> Vec<f64> {
    if flux.len() < 3 || resolving_power <= 0.0 || dv_kms <= 0.0 {
        return flux.to_vec();
    }
    let fwhm_kms = C_KMS / resolving_power;
    let sigma_pix = (fwhm_kms / FWHM_TO_SIGMA) / dv_kms;
    if sigma_pix < 0.15 {
        return flux.to_vec();
    }
    let half = ((4.0 * sigma_pix).ceil() as usize).clamp(1, MAX_VPFIT_LSF_RADIUS_PIX);
    let klen = 2 * half + 1;
    let mut kernel = vec![0.0_f64; klen];
    let inv_sigma_pix = 1.0 / sigma_pix;
    let neg_half_inv_s2 = -0.5 * inv_sigma_pix * inv_sigma_pix;
    kernel[half] = 1.0;
    let mut ksum = 1.0;
    for k in 1..=half {
        let kf = k as f64;
        let w = (neg_half_inv_s2 * kf * kf).exp();
        kernel[half - k] = w;
        kernel[half + k] = w;
        ksum += 2.0 * w;
    }
    let inv_ksum = 1.0 / ksum;
    for w in &mut kernel {
        *w *= inv_ksum;
    }
    let n = flux.len();
    let mut out = vec![1.0_f64; n];
    if n > 2 * half {
        let last_idx = (n - 1) as isize;
        // Left edge
        for (i, slot) in out.iter_mut().enumerate().take(half) {
            let mut acc = 0.0;
            for (k_idx, &w) in kernel.iter().enumerate() {
                let j = (i as isize + k_idx as isize - half as isize).clamp(0, last_idx) as usize;
                acc += flux[j] * w;
            }
            *slot = acc;
        }
        // Branchless interior
        for i in half..(n - half) {
            let window = &flux[(i - half)..(i - half + klen)];
            let mut acc = 0.0;
            for (&f, &w) in window.iter().zip(kernel.iter()) {
                acc += f * w;
            }
            out[i] = acc;
        }
        // Right edge
        for (offset_i, slot) in out[(n - half)..].iter_mut().enumerate() {
            let i = n - half + offset_i;
            let mut acc = 0.0;
            for (k_idx, &w) in kernel.iter().enumerate() {
                let j = (i as isize + k_idx as isize - half as isize).clamp(0, last_idx) as usize;
                acc += flux[j] * w;
            }
            *slot = acc;
        }
    } else {
        let last_idx = (n - 1) as isize;
        for (i, slot) in out.iter_mut().enumerate() {
            let mut acc = 0.0;
            for (k_idx, &w) in kernel.iter().enumerate() {
                let j = (i as isize + k_idx as isize - half as isize).clamp(0, last_idx) as usize;
                acc += flux[j] * w;
            }
            *slot = acc;
        }
    }
    out
}

/// Synthesize continuum-normalized Voigt transmission for a single ion transition.
pub fn synthesize_ion_flux(
    vel_kms: &[f64],
    spec: &VpfitIonSpec,
    components: &[&VpfitResolvedComponent],
    resolving_power: f64,
) -> Vec<f64> {
    if vel_kms.is_empty() || components.is_empty() {
        return vec![1.0_f64; vel_kms.len()];
    }
    let lambda_cm = spec.primary_transition.lambda_rest_a * ANGSTROM_TO_CM;
    let f_osc = spec.primary_transition.f_osc;
    let gamma = spec.primary_transition.gamma_s;
    let gamma_lam_over_4pi = (gamma * lambda_cm) / (4.0 * PI);
    let tau_prefactor = SQRT_PI_E2_OVER_MEC * f_osc * lambda_cm;

    // Hoist per-component invariants (powf, a_damp, tau_0, 1/b) out of the velocity pixel loop
    let mut prepared: Vec<(f64, f64, f64, f64)> = Vec::with_capacity(components.len());
    for comp in components {
        let b_kms = comp.b_total_kms.max(0.5);
        let inv_b_kms = 1.0 / b_kms;
        let inv_b_cms = inv_b_kms * (1.0 / CM_PER_KM);
        let n_col = 10.0_f64.powf(comp.log10_n_cm2.clamp(8.0, 22.5));
        let a = gamma_lam_over_4pi * inv_b_cms;
        let tau_0 = tau_prefactor * n_col * inv_b_cms;
        let (x0, inv_b) = line_in_frequency(comp.v_kms, b_kms);
        prepared.push((x0, inv_b, a, tau_0));
    }

    let mut raw = Vec::with_capacity(vel_kms.len());
    for &v in vel_kms {
        let x = frequency_offset(v);
        let mut tau = 0.0_f64;
        for &(x0, inv_b, a, tau_0) in &prepared {
            let u = (x - x0) * inv_b;
            tau += tau_0 * faddeeva_voigt_h(a, u);
        }
        raw.push((-tau).exp());
    }

    let dv = if vel_kms.len() >= 2 {
        (vel_kms[1] - vel_kms[0]).abs()
    } else {
        2.5
    };
    convolve_gaussian_lsf(&raw, dv, resolving_power)
}

fn resolve_components(
    z_sys: f64,
    tie_groups: &[VpfitTieGroup],
    inputs: &[VpfitComponentInput],
) -> Result<Vec<VpfitResolvedComponent>, String> {
    if tie_groups.len() > MAX_VPFIT_TIE_GROUPS {
        return Err(format!(
            "Too many tie groups ({}); maximum is {}",
            tie_groups.len(),
            MAX_VPFIT_TIE_GROUPS
        ));
    }
    if inputs.len() > MAX_VPFIT_COMPONENTS {
        return Err(format!(
            "Too many Voigt components ({}); maximum is {}",
            inputs.len(),
            MAX_VPFIT_COMPONENTS
        ));
    }
    for g in tie_groups {
        if !g.v_kms.is_finite() || !g.temp_k.is_finite() || !g.b_turb_kms.is_finite() {
            return Err(format!(
                "Non-finite parameter in tie group '{}'",
                g.group_id
            ));
        }
        if g.temp_k < 0.0 || g.b_turb_kms < 0.0 {
            return Err(format!(
                "Temperature and turbulent b must be non-negative in tie group '{}'",
                g.group_id
            ));
        }
    }

    let group_map: BTreeMap<String, &VpfitTieGroup> = tie_groups
        .iter()
        .map(|g| (g.group_id.trim().to_ascii_lowercase(), g))
        .collect();

    let mut resolved = Vec::with_capacity(inputs.len());
    for (idx, comp) in inputs.iter().enumerate() {
        if !comp.log10_n_cm2.is_finite() || !comp.v_kms.is_finite() || !comp.b_kms.is_finite() {
            return Err(format!(
                "Non-finite parameter in component '{}'",
                comp.id
            ));
        }
        let Some(spec) = lookup_vpfit_ion(&comp.ion) else {
            return Err(format!(
                "Unsupported ion '{}' in component '{}'; supported: HI, CIV, SiIV, MgII, OVI",
                comp.ion, comp.id
            ));
        };

        let tie_z_norm = comp
            .tie_z_group
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_ascii_lowercase);
        let tie_b_norm = comp
            .tie_b_group
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_ascii_lowercase);

        let v_kms = if let Some(ref gid) = tie_z_norm {
            let Some(g) = group_map.get(gid) else {
                return Err(format!(
                    "Component '{}' references unknown redshift tie group '{}'",
                    comp.id, gid
                ));
            };
            g.v_kms
        } else {
            comp.v_kms
        };

        let (b_total_kms, b_thermal_kms, b_turb_kms, temp_k) = if let Some(ref gid) = tie_b_norm {
            let Some(g) = group_map.get(gid) else {
                return Err(format!(
                    "Component '{}' references unknown Doppler b tie group '{}'",
                    comp.id, gid
                ));
            };
            let bt = g.b_turb_kms.max(0.0);
            let t = g.temp_k.max(0.0);
            let b_th = thermal_turbulent_b_kms(t, 0.0, spec.atomic_mass_amu);
            let b_tot = thermal_turbulent_b_kms(t, bt, spec.atomic_mass_amu).max(0.5);
            (b_tot, b_th, bt, Some(t))
        } else {
            let b = comp.b_kms.max(0.5);
            (b, 0.0, b, None)
        };

        let z_abs = z_sys + (1.0 + z_sys) * (v_kms / C_KMS);
        let id = if comp.id.trim().is_empty() {
            format!("c{}", idx + 1)
        } else {
            comp.id.trim().to_string()
        };

        resolved.push(VpfitResolvedComponent {
            id,
            ion: spec.ion_id,
            display_name: spec.display_name,
            atomic_mass_amu: spec.atomic_mass_amu,
            log10_n_cm2: comp.log10_n_cm2.clamp(8.0, 22.5),
            v_kms,
            z_abs,
            b_total_kms,
            b_thermal_kms,
            b_turb_kms,
            temp_k,
            tie_z_group: tie_z_norm,
            tie_b_group: tie_b_norm,
            fixed_z: comp.fixed_z,
            fixed_b: comp.fixed_b,
            fixed_n: comp.fixed_n,
        });
    }

    // Propagate fixed_z / fixed_b consistently across tied groups: fixing one member of a
    // shared tie group fixes the shared group parameter for all members.
    let fixed_z_groups: BTreeSet<String> = resolved
        .iter()
        .filter(|c| c.fixed_z)
        .filter_map(|c| c.tie_z_group.clone())
        .collect();
    let fixed_b_groups: BTreeSet<String> = resolved
        .iter()
        .filter(|c| c.fixed_b)
        .filter_map(|c| c.tie_b_group.clone())
        .collect();
    for c in &mut resolved {
        if let Some(ref g) = c.tie_z_group {
            if fixed_z_groups.contains(g) {
                c.fixed_z = true;
            }
        }
        if let Some(ref g) = c.tie_b_group {
            if fixed_b_groups.contains(g) {
                c.fixed_b = true;
            }
        }
    }

    Ok(resolved)
}

fn count_free_parameters(resolved: &[VpfitResolvedComponent]) -> usize {
    let mut fixed_z_groups: BTreeSet<&str> = BTreeSet::new();
    let mut fixed_b_groups: BTreeSet<&str> = BTreeSet::new();
    for c in resolved {
        if c.fixed_z {
            if let Some(ref g) = c.tie_z_group {
                fixed_z_groups.insert(g.as_str());
            }
        }
        if c.fixed_b {
            if let Some(ref g) = c.tie_b_group {
                fixed_b_groups.insert(g.as_str());
            }
        }
    }

    let mut active_z_groups: BTreeSet<&str> = BTreeSet::new();
    // group_id -> (distinct atomic masses * 100, has_positive_temp)
    let mut b_group_info: BTreeMap<&str, (BTreeSet<u64>, bool)> = BTreeMap::new();
    let mut n_free = 0usize;

    for c in resolved {
        if !c.fixed_n {
            n_free += 1;
        }
        if !c.fixed_z {
            if let Some(ref g) = c.tie_z_group {
                if !fixed_z_groups.contains(g.as_str()) {
                    active_z_groups.insert(g.as_str());
                }
            } else {
                n_free += 1;
            }
        }
        if !c.fixed_b {
            if let Some(ref g) = c.tie_b_group {
                if !fixed_b_groups.contains(g.as_str()) {
                    let entry = b_group_info
                        .entry(g.as_str())
                        .or_insert_with(|| (BTreeSet::new(), false));
                    let mass_key = (c.atomic_mass_amu * 100.0).round() as u64;
                    entry.0.insert(mass_key);
                    if c.temp_k.unwrap_or(0.0) > 0.0 {
                        entry.1 = true;
                    }
                }
            } else {
                n_free += 1;
            }
        }
    }

    n_free += active_z_groups.len();
    for (masses, has_positive_temp) in b_group_info.values() {
        // A thermal+turbulent tie group has 2 identifiable width parameters (T, b_turb)
        // only when T > 0 and >= 2 distinct atomic masses share the group; same-mass or
        // pure-turbulent (T == 0) groups have 1 identifiable width parameter.
        n_free += if *has_positive_temp && masses.len() >= 2 {
            2
        } else {
            1
        };
    }
    n_free
}

/// Build a deterministic bijective mapping from normalized tie-group IDs to single ASCII
/// letters `'a'..='z'` for VPFIT `fort.26` export (rejecting > 26 distinct tie groups).
fn build_f26_tie_code_map(
    tie_groups: &[VpfitTieGroup],
    resolved: &[VpfitResolvedComponent],
) -> Result<BTreeMap<String, char>, String> {
    let mut ordered_ids: Vec<String> = Vec::new();
    let mut seen: BTreeSet<String> = BTreeSet::new();
    for g in tie_groups {
        let norm = g.group_id.trim().to_ascii_lowercase();
        if !norm.is_empty() && seen.insert(norm.clone()) {
            ordered_ids.push(norm);
        }
    }
    for c in resolved {
        if let Some(ref g) = c.tie_z_group {
            let norm = g.trim().to_ascii_lowercase();
            if !norm.is_empty() && seen.insert(norm.clone()) {
                ordered_ids.push(norm);
            }
        }
        if let Some(ref g) = c.tie_b_group {
            let norm = g.trim().to_ascii_lowercase();
            if !norm.is_empty() && seen.insert(norm.clone()) {
                ordered_ids.push(norm);
            }
        }
    }
    if ordered_ids.len() > MAX_VPFIT_F26_TIE_GROUPS {
        return Err(format!(
            "VPFIT fort.26 export supports at most {} distinct tie groups ('a'..'z'); got {}",
            MAX_VPFIT_F26_TIE_GROUPS,
            ordered_ids.len()
        ));
    }

    let mut code_map: BTreeMap<String, char> = BTreeMap::new();
    let mut used_chars: BTreeSet<char> = BTreeSet::new();

    // First pass: preserve single-letter alphabetic tie IDs directly
    for id in &ordered_ids {
        let mut chars = id.chars();
        if let (Some(ch), None) = (chars.next(), chars.next()) {
            if ch.is_ascii_alphabetic() {
                let lc = ch.to_ascii_lowercase();
                if used_chars.insert(lc) {
                    code_map.insert(id.clone(), lc);
                }
            }
        }
    }

    // Second pass: assign remaining multi-char or non-alphabetic IDs to unused 'a'..='z'
    for id in &ordered_ids {
        if code_map.contains_key(id) {
            continue;
        }
        let next_ch = ('a'..='z')
            .find(|ch| !used_chars.contains(ch))
            .ok_or_else(|| {
                format!(
                    "VPFIT fort.26 export ran out of tie-group codes ('a'..'z') for '{}'",
                    id
                )
            })?;
        used_chars.insert(next_ch);
        code_map.insert(id.clone(), next_ch);
    }

    Ok(code_map)
}

/// Format an exact Carswell & Webb (2014) `vpfit.f26` parameter deck.
pub fn format_vpfit_f26(
    z_sys: f64,
    resolving_power: f64,
    tie_groups: &[VpfitTieGroup],
    resolved: &[VpfitResolvedComponent],
    chi2_red: f64,
) -> Result<String, String> {
    let code_map = build_f26_tie_code_map(tie_groups, resolved)?;

    // Determine which tie_b groups warrant a VPFIT thermal `T` card:
    // T > 0 and at least 2 free (!fixed_b) components share the group.
    let mut free_b_members: BTreeMap<&str, (usize, f64)> = BTreeMap::new();
    for c in resolved {
        if !c.fixed_b {
            if let (Some(ref g), Some(t)) = (&c.tie_b_group, c.temp_k) {
                let entry = free_b_members.entry(g.as_str()).or_insert((0, t));
                entry.0 += 1;
            }
        }
    }
    let thermal_t_groups: BTreeSet<&str> = free_b_members
        .iter()
        .filter(|(_, (count, t))| *count >= 2 && *t > 0.0)
        .map(|(&g, _)| g)
        .collect();

    let mut out = String::with_capacity(384 + tie_groups.len() * 88 + resolved.len() * 128);
    out.push_str("! VPFIT v12.4 fort.26 parameter deck generated by HaloSight\n");
    let _ = writeln!(
        out,
        "! z_sys = {:.6}   R = {:.0}   chi2_nu = {:.3}",
        z_sys, resolving_power, chi2_red
    );
    out.push_str(
        "! Note: sig_z, sig_b, sig_N below are initial-guess placeholder steps (not fitted uncertainties).\n",
    );
    for g in tie_groups {
        let norm = g.group_id.trim().to_ascii_lowercase();
        let code_note = code_map
            .get(&norm)
            .map(|ch| format!(" [code {}/{}]", ch, ch.to_ascii_uppercase()))
            .unwrap_or_default();
        let _ = writeln!(
            out,
            "! Tie group '{}'{} : v = {:+.2} km/s, T = {:.2e} K, b_turb = {:.2} km/s",
            g.group_id, code_note, g.v_kms, g.temp_k, g.b_turb_kms
        );
    }
    out.push_str("%%\n");
    out.push_str("! Ion     z_abs         sig_z      b_kms      sig_b     logN      sig_N\n");

    let mut z_field = String::with_capacity(20);
    let mut b_field = String::with_capacity(16);
    let mut n_field = String::with_capacity(16);

    for c in resolved {
        z_field.clear();
        let _ = write!(z_field, "{:.7}", c.z_abs);
        if c.fixed_z {
            z_field.push('%');
        } else if let Some(ref g) = c.tie_z_group {
            let norm = g.trim().to_ascii_lowercase();
            if let Some(&ch) = code_map.get(&norm) {
                z_field.push(ch);
            }
        }

        b_field.clear();
        let _ = write!(b_field, "{:.3}", c.b_total_kms);
        if c.fixed_b {
            b_field.push('%');
        } else if let Some(ref g) = c.tie_b_group {
            let norm = g.trim().to_ascii_lowercase();
            if let Some(&ch) = code_map.get(&norm) {
                if thermal_t_groups.contains(g.as_str()) {
                    b_field.push(ch.to_ascii_uppercase());
                } else {
                    b_field.push(ch);
                }
            }
        }

        n_field.clear();
        let _ = write!(n_field, "{:.4}", c.log10_n_cm2);
        if c.fixed_n {
            n_field.push('%');
        }

        let _ = write!(
            out,
            "{:<6} {:<13} {:<9} {:<10} {:<8} {:<10} {:<8}",
            c.ion, z_field, "0.000010", b_field, "0.500", n_field, "0.0500"
        );
        match c.temp_k {
            Some(t) => {
                let _ = writeln!(
                    out,
                    " ! id={} T={:.2e}K b_th={:.2} b_turb={:.2}",
                    c.id, t, c.b_thermal_kms, c.b_turb_kms
                );
            }
            None => {
                let _ = writeln!(out, " ! id={} untied", c.id);
            }
        }
    }

    // Emit thermal/turbulent tie blocks for VPFIT v12 T/b_turb tying (only for T > 0 with >= 2 free members)
    let mut emitted_t: BTreeSet<&str> = BTreeSet::new();
    for c in resolved {
        if c.fixed_b {
            continue;
        }
        if let (Some(ref g), Some(t)) = (&c.tie_b_group, c.temp_k) {
            if thermal_t_groups.contains(g.as_str()) && emitted_t.insert(g.as_str()) {
                let norm = g.trim().to_ascii_lowercase();
                let code = code_map
                    .get(&norm)
                    .map(|ch| ch.to_ascii_uppercase())
                    .unwrap_or('A');
                let _ = writeln!(
                    out,
                    "T      {:.4e}{}  0.100e4   ! Thermal temperature for tie group '{}'",
                    t, code, g
                );
            }
        }
    }
    out.push_str("%%\n");
    Ok(out)
}

/// Format an exact Krogager (2018) `run_voigtfit.py` Python fitting script.
pub fn format_voigtfit_py(
    z_sys: f64,
    resolving_power: f64,
    ions: &[VpfitIonSpec],
    resolved: &[VpfitResolvedComponent],
) -> String {
    let mut out = String::with_capacity(1024 + ions.len() * 96 + resolved.len() * 160);
    crate::voigtfit_toolkit::write_voigtfit_script_header(
        &mut out,
        "VoigtFit (Krogager 2018) multi-component absorber script generated by HaloSight.",
        z_sys,
        resolving_power,
        "HaloSight_Absorber",
    );
    out.push_str("# Load observed 1D spectrum (wavelength [Angstrom], normalized flux, 1-sigma error)\n");
    out.push_str("# wl, flux, err = np.loadtxt('spectrum.dat', unpack=True)\n");
    out.push_str("# dataset.add_data(wl, flux, res_kms, err=err, normalized=True)\n\n");

    out.push_str("# Register absorption transitions with Morton (2003) atomic data overrides\n");
    for spec in ions {
        let tr = &spec.primary_transition;
        let _ = writeln!(out, "dataset.add_line('{}')", tr.line_id);
        let _ = writeln!(out, "_line = dataset.lines['{}']", tr.line_id);
        let _ = writeln!(
            out,
            "_line.l0, _line.f, _line.gam = {}, {:e}, {:e}",
            tr.lambda_rest_a, tr.f_osc, tr.gamma_s
        );
    }

    // Pre-compute per-ion component indices (VoigtFit names components z{idx}_{ion}, b{idx}_{ion})
    let mut ion_comp_counts: BTreeMap<&str, usize> = BTreeMap::new();
    let mut comp_ion_indices: Vec<usize> = Vec::with_capacity(resolved.len());
    for c in resolved {
        let entry = ion_comp_counts.entry(c.ion.as_str()).or_insert(0);
        comp_ion_indices.push(*entry);
        *entry += 1;
    }

    // Choose a non-fixed anchor component for each tie_z_group and pure-turbulent tie_b_group
    let mut z_anchor: BTreeMap<&str, (usize, String)> = BTreeMap::new();
    let mut turb_b_anchor: BTreeMap<&str, (usize, String)> = BTreeMap::new();
    // Thermal (T > 0) tie_b_groups -> (static_var_idx, temp_k, b_turb_kms, distinct_free_masses)
    let mut thermal_group_idx: BTreeMap<&str, usize> = BTreeMap::new();
    let mut thermal_group_specs: Vec<(&str, f64, f64, BTreeSet<u64>)> = Vec::new();

    for (pos, c) in resolved.iter().enumerate() {
        let ion_idx = comp_ion_indices[pos];
        if !c.fixed_z {
            if let Some(ref g) = c.tie_z_group {
                z_anchor
                    .entry(g.as_str())
                    .or_insert_with(|| (pos, format!("z{}_{}", ion_idx, c.ion)));
            }
        }
        if !c.fixed_b {
            if let Some(ref g) = c.tie_b_group {
                let thermal_temp = c.temp_k.unwrap_or(0.0);
                if thermal_temp > 0.0 {
                    let mass_key = (c.atomic_mass_amu * 100.0).round() as u64;
                    if let Some(&g_idx) = thermal_group_idx.get(g.as_str()) {
                        thermal_group_specs[g_idx].3.insert(mass_key);
                    } else {
                        let g_idx = thermal_group_specs.len();
                        thermal_group_idx.insert(g.as_str(), g_idx);
                        let mut masses = BTreeSet::new();
                        masses.insert(mass_key);
                        thermal_group_specs.push((g.as_str(), thermal_temp, c.b_turb_kms, masses));
                    }
                } else {
                    turb_b_anchor
                        .entry(g.as_str())
                        .or_insert_with(|| (pos, format!("b{}_{}", ion_idx, c.ion)));
                }
            }
        }
    }

    if !thermal_group_specs.is_empty() {
        out.push_str("\n# Shared thermal + turbulent static variables (b^2 = b_turb^2 + 2 k_B T / m_ion)\n");
        for (g_idx, (gid, temp_k, b_turb, masses)) in thermal_group_specs.iter().enumerate() {
            let log_t = temp_k.max(100.0).log10().clamp(2.0, 7.0);
            let vary_t = if masses.len() >= 2 { "True" } else { "False" };
            let _ = writeln!(
                out,
                "dataset.static_variables.add('b_turb_{g_idx}', value={:.4}, min=0.5, max=150.0, vary=True)  # group '{gid}'",
                b_turb.clamp(0.5, 150.0)
            );
            let _ = writeln!(
                out,
                "dataset.static_variables.add('logT_{g_idx}', value={log_t:.4}, min=2.0, max=7.0, vary={vary_t})  # group '{gid}'"
            );
        }
    }

    out.push_str("\n# Multi-component Voigt model (with redshift & thermal/turbulent b ties)\n");

    for (pos, c) in resolved.iter().enumerate() {
        let _ = write!(
            out,
            "dataset.add_component_velocity('{}', {:.2}, {:.3}, {:.4}, var_z={}, var_b={}, var_N={}",
            c.ion,
            c.v_kms,
            c.b_total_kms,
            c.log10_n_cm2,
            if c.fixed_z { "False" } else { "True" },
            if c.fixed_b { "False" } else { "True" },
            if c.fixed_n { "False" } else { "True" },
        );

        if !c.fixed_z {
            if let Some(ref g) = c.tie_z_group {
                if let Some((anchor_pos, target)) = z_anchor.get(g.as_str()) {
                    if *anchor_pos != pos {
                        let _ = write!(out, ", tie_z='{}'", target);
                    }
                }
            }
        }

        let thermal_temp = c.temp_k.unwrap_or(0.0);
        if let Some(ref g) = c.tie_b_group {
            if !c.fixed_b {
                if thermal_temp > 0.0 {
                    if let Some(&g_idx) = thermal_group_idx.get(g.as_str()) {
                        let expr = crate::voigtfit_toolkit::voigtfit_thermal_b_expr(
                            g_idx,
                            c.atomic_mass_amu,
                        );
                        let _ = write!(out, ", tie_b='{expr}'");
                    }
                } else if let Some((anchor_pos, target)) = turb_b_anchor.get(g.as_str()) {
                    if *anchor_pos != pos {
                        let _ = write!(out, ", tie_b='{}'", target);
                    }
                }
            }
            if thermal_temp > 0.0 {
                let _ = writeln!(
                    out,
                    ")  # thermal+turbulent group '{}': T={:.2e} K, b_turb={:.2} km/s (b^2 = 2 k_B T / m + b_turb^2)",
                    g, thermal_temp, c.b_turb_kms
                );
            } else {
                out.push_str(")\n");
            }
        } else {
            out.push_str(")\n");
        }
    }

    out.push_str("\n# Run chi-squared minimization and inspect residuals\n");
    out.push_str("dataset.prepare_dataset(norm=False, mask=False)\n");
    out.push_str("popt, chi2 = dataset.fit(verbose=True)\n");
    out.push_str("dataset.print_total()\n");
    out.push_str("dataset.plot_fit(filename='voigtfit_residuals.pdf')\n");
    out
}

/// Canonical BibTeX entries for VPFIT (Carswell & Webb 2014) and VoigtFit (Krogager 2018).
pub fn vpfit_bibtex() -> String {
    r#"@MISC{Carswell2014,
  author = {{Carswell}, R. F. and {Webb}, J. K.},
  title = "{VPFIT: Voigt profile fitting program}",
  howpublished = {Astrophysics Source Code Library, record ascl:1408.015},
  year = 2014,
  month = aug,
  eid = {ascl:1408.015},
  archivePrefix = {ascl},
  eprint = {1408.015}
}

@ARTICLE{Krogager2018,
  author = {{Krogager}, Jens-Kristian},
  title = "{VoigtFit: A Python package for Voigt profile fitting}",
  journal = {arXiv e-prints},
  year = 2018,
  month = mar,
  eid = {arXiv:1803.01187},
  archivePrefix = {arXiv},
  eprint = {1803.01187},
  primaryClass = {astro-ph.IM}
}"#
    .to_string()
}

/// Evaluate a multi-component tied/untied Voigt model, compute live $\chi^2_\nu$ and
/// normalized residuals across all requested ions, and export `vpfit.f26` + `run_voigtfit.py`.
pub fn evaluate_vpfit_studio(req: &VpfitRequest) -> Result<VpfitResult, String> {
    let presets = builtin_vpfit_presets();
    let chosen_preset = presets
        .iter()
        .find(|p| p.id == req.preset)
        .unwrap_or(&presets[0]);

    let req_z_sys = req.z_sys.unwrap_or(chosen_preset.z_sys);
    let req_resolving_power = req
        .resolving_power
        .unwrap_or(chosen_preset.resolving_power);
    let req_snr = req.snr.unwrap_or(chosen_preset.snr);

    if !req_z_sys.is_finite()
        || !req_resolving_power.is_finite()
        || !req_snr.is_finite()
        || !req.vel_min_kms.is_finite()
        || !req.vel_max_kms.is_finite()
        || !req.dv_kms.is_finite()
    {
        return Err("Request numeric parameters must be finite".to_string());
    }
    if req.ions.len() > MAX_VPFIT_IONS {
        return Err(format!(
            "Too many requested ions ({}); maximum is {}",
            req.ions.len(),
            MAX_VPFIT_IONS
        ));
    }

    let z_sys = if req_z_sys >= 0.0 {
        req_z_sys.min(20.0)
    } else {
        return Err("z_sys must be non-negative".to_string());
    };
    let resolving_power = req_resolving_power.clamp(1_000.0, 250_000.0);
    let snr = req_snr.clamp(3.0, 500.0);
    let vel_min = req.vel_min_kms.clamp(-2000.0, -20.0);
    let vel_max = req.vel_max_kms.clamp(20.0, 2000.0);
    if vel_max <= vel_min {
        return Err("vel_max_kms must be greater than vel_min_kms".to_string());
    }
    let dv = req.dv_kms.clamp(0.5, 25.0);

    let tie_groups = if !req.allow_empty_components
        && req.tie_groups.is_empty()
        && req.components.is_empty()
    {
        chosen_preset.tie_groups.clone()
    } else {
        req.tie_groups.clone()
    };

    let components_in = if !req.allow_empty_components && req.components.is_empty() {
        chosen_preset.components.clone()
    } else {
        req.components.clone()
    };

    let all_resolved_components = resolve_components(z_sys, &tie_groups, &components_in)?;

    // Determine ordered list of ions to evaluate
    let mut ion_specs: Vec<VpfitIonSpec> = Vec::new();
    let mut seen_ions: BTreeSet<String> = BTreeSet::new();
    let requested_ion_names: Vec<String> = if !req.ions.is_empty() {
        req.ions.clone()
    } else {
        let mut names = chosen_preset.ions.clone();
        for c in &all_resolved_components {
            names.push(c.ion.clone());
        }
        names
    };

    for raw in &requested_ion_names {
        if let Some(spec) = lookup_vpfit_ion(raw) {
            if seen_ions.insert(spec.ion_id.clone()) {
                ion_specs.push(spec);
            }
        }
    }
    if ion_specs.is_empty() {
        return Err("No valid ions specified for VPFIT evaluation".to_string());
    }

    // Restrict resolved components to the evaluated ion set so parameter counts,
    // dof/chi2_red/AIC/BIC, and exported decks stay strictly consistent with the data.
    let resolved_components: Vec<VpfitResolvedComponent> = all_resolved_components
        .into_iter()
        .filter(|c| seen_ions.contains(&c.ion))
        .collect();

    // Build baseline velocity grid spanning [vel_min, vel_max] even when n_grid is clamped
    let n_grid = (((vel_max - vel_min) / dv).round() as usize + 1).clamp(21, 1201);
    let dv_eff = (vel_max - vel_min) / ((n_grid - 1) as f64);
    let vel_grid: Vec<f64> = (0..n_grid)
        .map(|i| vel_min + (i as f64) * dv_eff)
        .collect();

    let mut obs_map: BTreeMap<String, &VpfitObservedIon> = BTreeMap::new();
    if let Some(ref list) = req.observed_spectra {
        for o in list {
            let Some(spec) = lookup_vpfit_ion(&o.ion) else {
                return Err(format!(
                    "Unsupported ion '{}' in observed_spectra; supported: HI, CIV, SiIV, MgII, OVI",
                    o.ion
                ));
            };
            if obs_map.insert(spec.ion_id.clone(), o).is_some() {
                return Err(format!(
                    "Duplicate ion '{}' in observed_spectra",
                    spec.ion_id
                ));
            }
        }
    }

    // Only resolve preset ground-truth components if at least one ion needs synthetic benchmark data
    let needs_truth = ion_specs.iter().any(|s| !obs_map.contains_key(&s.ion_id));
    let truth_resolved = if needs_truth {
        resolve_components(
            z_sys,
            &chosen_preset.tie_groups,
            &chosen_preset.components,
        )?
    } else {
        Vec::new()
    };

    let mut ion_spectra = Vec::with_capacity(ion_specs.len());
    let mut total_chi2 = 0.0_f64;
    let mut total_pixels = 0usize;
    let mut rng = SplitMix64::new(req.seed);

    for spec in &ion_specs {
        let ion_comps: Vec<&VpfitResolvedComponent> = resolved_components
            .iter()
            .filter(|c| c.ion == spec.ion_id)
            .collect();

        let (vel_kms, flux_obs, flux_err) = if let Some(obs) = obs_map.get(&spec.ion_id) {
            if obs.vel_kms.is_empty() {
                return Err(format!(
                    "Observed spectrum for ion '{}' must not be empty",
                    spec.ion_id
                ));
            }
            if obs.vel_kms.len() > MAX_VPFIT_OBSERVED_PIXELS {
                return Err(format!(
                    "Observed spectrum for ion '{}' exceeds maximum {} pixels",
                    spec.ion_id, MAX_VPFIT_OBSERVED_PIXELS
                ));
            }
            if obs.vel_kms.len() != obs.flux_obs.len() || obs.vel_kms.len() != obs.flux_err.len() {
                return Err(format!(
                    "Observed spectrum array length mismatch for ion '{}'",
                    spec.ion_id
                ));
            }
            if !obs.vel_kms.iter().all(|v| v.is_finite())
                || !obs.flux_obs.iter().all(|f| f.is_finite())
                || !obs.flux_err.iter().all(|e| e.is_finite() && *e > 0.0)
            {
                return Err(format!(
                    "Observed spectrum for ion '{}' contains non-finite values or non-positive errors",
                    spec.ion_id
                ));
            }
            if obs.vel_kms.len() >= 2 {
                let dv0 = obs.vel_kms[1] - obs.vel_kms[0];
                if dv0 <= 0.0 {
                    return Err(format!(
                        "Observed spectrum velocity grid for ion '{}' must be strictly increasing",
                        spec.ion_id
                    ));
                }
                let tol = 0.01 * dv0;
                for w in obs.vel_kms.windows(2) {
                    let step = w[1] - w[0];
                    if step <= 0.0 {
                        return Err(format!(
                            "Observed spectrum velocity grid for ion '{}' must be strictly increasing",
                            spec.ion_id
                        ));
                    }
                    if (step - dv0).abs() > tol {
                        return Err(format!(
                            "Observed spectrum velocity grid for ion '{}' must have uniform velocity spacing for LSF convolution",
                            spec.ion_id
                        ));
                    }
                }
            }
            (
                obs.vel_kms.clone(),
                obs.flux_obs.clone(),
                obs.flux_err.clone(),
            )
        } else {
            // Synthesize deterministic benchmark observation from the preset's true parameters
            let truth_comps: Vec<&VpfitResolvedComponent> = truth_resolved
                .iter()
                .filter(|c| c.ion == spec.ion_id)
                .collect();
            let clean = synthesize_ion_flux(&vel_grid, spec, &truth_comps, resolving_power);
            let sigma = 1.0 / snr;
            let mut noisy = Vec::with_capacity(clean.len());
            let mut errs = Vec::with_capacity(clean.len());
            for &f in &clean {
                // Box-Muller deterministic Gaussian noise
                let u1 = rng.next_f64().clamp(1e-12, 1.0 - 1e-12);
                let u2 = rng.next_f64();
                let z0 = (-2.0 * u1.ln()).sqrt() * (2.0 * PI * u2).cos();
                let err_i = (sigma * (0.35 + 0.65 * f.max(0.05)).sqrt()).max(1e-4);
                noisy.push((f + z0 * err_i).clamp(-0.2, 1.5));
                errs.push(err_i);
            }
            (vel_grid.clone(), noisy, errs)
        };

        if vel_kms.len() >= 2 {
            let dv_check = (vel_kms[1] - vel_kms[0]).abs();
            if dv_check > 0.0 {
                let sigma_pix = ((C_KMS / resolving_power) / FWHM_TO_SIGMA) / dv_check;
                let half_needed = (4.0 * sigma_pix).ceil();
                if half_needed > MAX_VPFIT_LSF_RADIUS_PIX as f64 {
                    return Err(format!(
                        "LSF kernel half-width ({half_needed:.0} pixels at R = {resolving_power:.0}, dv = {dv_check:.4} km/s) exceeds maximum {MAX_VPFIT_LSF_RADIUS_PIX} pixels"
                    ));
                }
            }
        }

        let flux_model = synthesize_ion_flux(&vel_kms, spec, &ion_comps, resolving_power);

        let mut residuals_sigma = Vec::with_capacity(vel_kms.len());
        let mut ion_chi2 = 0.0_f64;
        for ((&fo, &fm), &fe) in flux_obs
            .iter()
            .zip(flux_model.iter())
            .zip(flux_err.iter())
        {
            let sig = fe.max(1e-5);
            let r = (fo - fm) / sig;
            residuals_sigma.push(r);
            ion_chi2 += r * r;
        }

        let n_pix = vel_kms.len();
        let ion_rms = if n_pix > 0 {
            (ion_chi2 / (n_pix as f64)).sqrt()
        } else {
            0.0
        };

        // Rest-frame equivalent width in mA: W_r = (lambda_0 / c) * integral (1 - F_model) dv * 1000
        let mut ew_kms = 0.0_f64;
        for i in 1..vel_kms.len() {
            let step = (vel_kms[i] - vel_kms[i - 1]).abs();
            let d0 = (1.0 - flux_model[i - 1]).max(0.0);
            let d1 = (1.0 - flux_model[i]).max(0.0);
            ew_kms += 0.5 * (d0 + d1) * step;
        }
        let ew_rest_ma = (spec.primary_transition.lambda_rest_a / C_KMS) * ew_kms * 1000.0;

        total_chi2 += ion_chi2;
        total_pixels += n_pix;

        ion_spectra.push(VpfitIonSpectrumResult {
            ion: spec.ion_id.clone(),
            display_name: spec.display_name.clone(),
            line_id: spec.primary_transition.line_id.clone(),
            label: spec.primary_transition.label.clone(),
            lambda_rest_a: spec.primary_transition.lambda_rest_a,
            atomic_mass_amu: spec.atomic_mass_amu,
            vel_kms,
            flux_obs,
            flux_err,
            flux_model,
            residuals_sigma,
            chi2: ion_chi2,
            chi2_red: if n_pix > 0 {
                ion_chi2 / (n_pix as f64)
            } else {
                0.0
            },
            rms_sigma: ion_rms,
            n_pixels: n_pix,
            ew_rest_ma,
        });
    }

    let n_free_params = count_free_parameters(&resolved_components);
    let mut warnings: Vec<String> = Vec::new();
    if total_pixels <= n_free_params {
        warnings.push(format!(
            "Model is underdetermined (n_data = {total_pixels} <= n_free_params = {n_free_params}); dof clamped to 1."
        ));
    }
    let dof = total_pixels.saturating_sub(n_free_params).max(1);
    let chi2_red = total_chi2 / (dof as f64);
    let rms_sigma = if total_pixels > 0 {
        (total_chi2 / (total_pixels as f64)).sqrt()
    } else {
        0.0
    };
    let aic = total_chi2 + 2.0 * (n_free_params as f64);
    let bic = total_chi2 + (n_free_params as f64) * (total_pixels.max(1) as f64).ln();

    let vpfit_f26 = format_vpfit_f26(
        z_sys,
        resolving_power,
        &tie_groups,
        &resolved_components,
        chi2_red,
    )?;
    let voigtfit_py = format_voigtfit_py(z_sys, resolving_power, &ion_specs, &resolved_components);
    let bibtex = vpfit_bibtex();

    Ok(VpfitResult {
        preset: chosen_preset.id.clone(),
        z_sys,
        resolving_power,
        lsf_fwhm_kms: C_KMS / resolving_power,
        snr,
        n_data: total_pixels,
        n_free_params,
        dof,
        chi2: total_chi2,
        chi2_red,
        rms_sigma,
        aic,
        bic,
        tie_groups,
        resolved_components,
        ion_spectra,
        vpfit_f26,
        voigtfit_py,
        bibtex,
        presets,
        warnings,
        engine_mode: default_vpfit_engine_mode(),
        engine_used: default_vpfit_engine_used(),
        upstream_executed: false,
        upstream_note: None,
    })
}

/// Default bounded wall-clock timeout for local compiled VPFIT execution.
pub const LOCAL_VPFIT_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);
const LOCAL_VPFIT_MAX_STDOUT_BYTES: usize = 512 * 1024;
const LOCAL_VPFIT_MAX_STDERR_BYTES: usize = 64 * 1024;

/// Resolve a locally installed compiled VPFIT binary via `VPFIT_EXE` or `PATH`
/// (rejecting directories and non-executable files).
pub fn resolve_vpfit_binary() -> Option<std::path::PathBuf> {
    crate::subprocess_probe::probe_external_binary(Some("VPFIT_EXE"), &["vpfit", "vpfit12"])
}

fn parse_vpfit_numeric_token(tok: &str) -> Option<f64> {
    let trimmed = tok
        .trim()
        .trim_end_matches(|c: char| c.is_ascii_alphabetic() || c == '%');
    if trimmed.is_empty() {
        return None;
    }
    let val = trimmed.parse::<f64>().ok()?;
    val.is_finite().then_some(val)
}

#[derive(Debug, Clone)]
struct ParsedVpfitRow {
    ion: String,
    z_abs: f64,
    b_kms: f64,
    log10_n_cm2: f64,
}

#[derive(Debug, Default)]
struct ParsedVpfitOutput {
    components: Vec<ParsedVpfitRow>,
    chi2: Option<f64>,
    chi2_red: Option<f64>,
}

fn extract_labeled_f64(line: &str, labels: &[&str]) -> Option<f64> {
    let lower = line.to_ascii_lowercase();
    for label in labels {
        if let Some(idx) = lower.find(label) {
            let rest = &line[idx + label.len()..];
            let cleaned = rest.trim_start_matches(|c: char| {
                c.is_ascii_whitespace() || c == '=' || c == ':'
            });
            if let Some(tok) = cleaned.split_whitespace().next() {
                let tok = tok.trim_end_matches([',', ';', ')']);
                if let Ok(v) = tok.parse::<f64>() {
                    if v.is_finite() && v >= 0.0 {
                        return Some(v);
                    }
                }
            }
        }
    }
    None
}

fn parse_vpfit_text_output(text: &str) -> ParsedVpfitOutput {
    let mut parsed = ParsedVpfitOutput::default();
    for raw_line in text.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() || trimmed == "%%" {
            continue;
        }
        if let Some(v) = extract_labeled_f64(
            trimmed,
            &["chi2_nu", "reduced chisq", "reduced chi2", "chi^2/dof"],
        ) {
            parsed.chi2_red = Some(v);
        }
        if let Some(v) = extract_labeled_f64(trimmed, &["chisq", "chi^2", "chi2"]) {
            if parsed.chi2.is_none() {
                parsed.chi2 = Some(v);
            }
        }
        // Strip inline `!` comment before checking for fort.26 component rows
        let code_part = trimmed.split('!').next().unwrap_or("").trim();
        if code_part.is_empty() {
            continue;
        }
        let cols: Vec<&str> = code_part.split_whitespace().collect();
        if cols.len() >= 6 {
            let ion_tok = cols[0];
            if ion_tok.eq_ignore_ascii_case("T") || ion_tok.starts_with('*') {
                continue;
            }
            if let Some(ion_spec) = lookup_vpfit_ion(ion_tok) {
                if let (Some(z_abs), Some(b_kms), Some(log10_n)) = (
                    parse_vpfit_numeric_token(cols[1]),
                    parse_vpfit_numeric_token(cols[3]),
                    parse_vpfit_numeric_token(cols[5]),
                ) {
                    if z_abs >= 0.0
                        && b_kms > 0.0
                        && b_kms <= 500.0
                        && (5.0..=25.0).contains(&log10_n)
                    {
                        parsed.components.push(ParsedVpfitRow {
                            ion: ion_spec.ion_id,
                            z_abs,
                            b_kms,
                            log10_n_cm2: log10_n,
                        });
                    }
                }
            }
        }
    }
    parsed
}

/// Execute a locally installed compiled VPFIT binary in an isolated temp directory on
/// `res.vpfit_f26` with a bounded wall-clock timeout and parse `fort.26` / stdout outputs.
///
/// Updates `res` in place on success and returns `Ok(())`; on failure leaves analytical preview
/// physics intact, records an honest path-free `upstream_note`, and returns `Err(reason)`.
pub fn execute_local_vpfit_binary(
    bin_path: &std::path::Path,
    res: &mut VpfitResult,
    timeout: std::time::Duration,
) -> Result<(), String> {
    let bin_label = crate::subprocess_probe::path_free_binary_label(bin_path, "vpfit");
    let tmp_dir = crate::subprocess_probe::IsolatedTempDir::create("halosight_vpfit_run")
        .map_err(|e| format!("Could not create isolated temp workspace for local VPFIT ({e})"))?;

    // Write sanitized fort.26 deck (ensure no NUL bytes)
    let safe_deck = res.vpfit_f26.replace('\0', "");
    let deck_path = tmp_dir.path().join("vpfit.f26");
    std::fs::write(&deck_path, &safe_deck)
        .map_err(|e| format!("Could not write vpfit.f26 in temp workspace ({e})"))?;

    // Write per-ion ASCII spectra (<ion>_spec.dat: wavelength_A flux_obs flux_err)
    for sp in &res.ion_spectra {
        let safe_ion: String = sp
            .ion
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .collect();
        if safe_ion.is_empty() {
            continue;
        }
        let mut buf = String::with_capacity(sp.vel_kms.len() * 32);
        for ((&v, &f), &e) in sp
            .vel_kms
            .iter()
            .zip(sp.flux_obs.iter())
            .zip(sp.flux_err.iter())
        {
            let lam_obs = sp.lambda_rest_a * (1.0 + res.z_sys) * (1.0 + v / C_KMS);
            let _ = writeln!(buf, "{lam_obs:.6} {f:.6} {e:.6}");
        }
        let _ = std::fs::write(tmp_dir.path().join(format!("{safe_ion}_spec.dat")), buf);
    }

    let mut cmd = std::process::Command::new(bin_path);
    cmd.current_dir(tmp_dir.path());
    let deadline = std::time::Instant::now() + timeout;
    let output = crate::subprocess_probe::run_bounded_command_until_with_stdin(
        &mut cmd,
        Some(safe_deck.into_bytes()),
        deadline,
        LOCAL_VPFIT_MAX_STDOUT_BYTES,
        LOCAL_VPFIT_MAX_STDERR_BYTES,
    )
    .map_err(|err| match err {
        crate::subprocess_probe::BoundedProbeError::Timeout => {
            let msg = format!(
                "Local VPFIT binary ('{bin_label}') timed out after {} s; showing Analytical Preview.",
                timeout.as_secs()
            );
            res.upstream_note = Some(msg.clone());
            msg
        }
        crate::subprocess_probe::BoundedProbeError::Spawn(e) => {
            let msg = format!(
                "Failed to spawn local VPFIT binary ('{bin_label}'): {e}; showing Analytical Preview."
            );
            res.upstream_note = Some(msg.clone());
            msg
        }
        crate::subprocess_probe::BoundedProbeError::Io(e) => {
            let msg = format!(
                "I/O error while reading local VPFIT binary ('{bin_label}') output: {e}; showing Analytical Preview."
            );
            res.upstream_note = Some(msg.clone());
            msg
        }
    })?;

    if !output.status.success() {
        let code = output
            .status
            .code()
            .map(|c| c.to_string())
            .unwrap_or_else(|| "signal".to_string());
        let msg = format!(
            "Local VPFIT binary ('{bin_label}') exited with status {code}; showing Analytical Preview."
        );
        res.upstream_note = Some(msg.clone());
        return Err(msg);
    }

    // Prefer fort.26 written by VPFIT in the working directory; also inspect vpfit.f26.out and stdout.
    let mut combined_text = String::new();
    for fname in ["fort.26", "vpfit.f26.out"] {
        if let Ok(content) = std::fs::read_to_string(tmp_dir.path().join(fname)) {
            combined_text.push_str(&content);
            combined_text.push('\n');
        }
    }
    let stdout_str = String::from_utf8_lossy(&output.stdout);
    combined_text.push_str(&stdout_str);

    let parsed = parse_vpfit_text_output(&combined_text);
    let mut updated_components = false;

    if !parsed.components.is_empty() {
        let mut ion_cursors: BTreeMap<String, usize> = BTreeMap::new();
        for row in &parsed.components {
            let cursor = ion_cursors.entry(row.ion.clone()).or_insert(0);
            if let Some((idx, comp)) = res
                .resolved_components
                .iter_mut()
                .enumerate()
                .skip(*cursor)
                .find(|(_, c)| c.ion == row.ion)
            {
                comp.z_abs = row.z_abs;
                comp.v_kms = C_KMS * (row.z_abs - res.z_sys) / (1.0 + res.z_sys);
                comp.b_total_kms = row.b_kms;
                comp.log10_n_cm2 = row.log10_n_cm2;
                *cursor = idx + 1;
                updated_components = true;
            }
        }
    }

    let mut applied_any = updated_components;

    // Re-evaluate per-ion spectral models, residuals, and equivalent widths from the fitted components
    if updated_components {
        let mut recomputed_chi2 = 0.0_f64;
        for sp in &mut res.ion_spectra {
            if let Some(ion_spec) = lookup_vpfit_ion(&sp.ion) {
                let comps: Vec<&VpfitResolvedComponent> = res
                    .resolved_components
                    .iter()
                    .filter(|c| c.ion == ion_spec.ion_id)
                    .collect();
                let flux_model =
                    synthesize_ion_flux(&sp.vel_kms, &ion_spec, &comps, res.resolving_power);
                let mut ion_chi2 = 0.0_f64;
                let mut residuals_sigma = Vec::with_capacity(flux_model.len());
                for ((&fo, &fe), &fm) in sp
                    .flux_obs
                    .iter()
                    .zip(sp.flux_err.iter())
                    .zip(flux_model.iter())
                {
                    let r = if fe > 0.0 { (fo - fm) / fe } else { 0.0 };
                    ion_chi2 += r * r;
                    residuals_sigma.push(r);
                }
                let n_pix = sp.vel_kms.len();
                let mut ew_kms = 0.0_f64;
                for i in 1..n_pix {
                    let dv = (sp.vel_kms[i] - sp.vel_kms[i - 1]).abs();
                    let a0 = (1.0 - flux_model[i - 1]).clamp(-0.5, 1.5);
                    let a1 = (1.0 - flux_model[i]).clamp(-0.5, 1.5);
                    ew_kms += 0.5 * (a0 + a1) * dv;
                }
                sp.flux_model = flux_model;
                sp.residuals_sigma = residuals_sigma;
                sp.chi2 = ion_chi2;
                sp.chi2_red = if n_pix > 0 {
                    ion_chi2 / (n_pix as f64)
                } else {
                    0.0
                };
                sp.rms_sigma = if n_pix > 0 {
                    (ion_chi2 / (n_pix as f64)).sqrt()
                } else {
                    0.0
                };
                sp.ew_rest_ma = (sp.lambda_rest_a / C_KMS) * ew_kms * 1000.0;
                recomputed_chi2 += ion_chi2;
            }
        }
        res.chi2 = recomputed_chi2;
        res.chi2_red = recomputed_chi2 / (res.dof.max(1) as f64);
    }

    if let Some(chi2) = parsed.chi2 {
        res.chi2 = chi2;
        res.chi2_red = chi2 / (res.dof.max(1) as f64);
        applied_any = true;
    }
    if let Some(chi2_red) = parsed.chi2_red {
        res.chi2_red = chi2_red;
        applied_any = true;
    }

    if !applied_any {
        let msg = format!(
            "Local VPFIT binary ('{bin_label}') exited 0 without parseable fort.26 or chi^2 outputs; showing Analytical Preview."
        );
        res.upstream_note = Some(msg.clone());
        return Err(msg);
    }

    res.rms_sigma = if res.n_data > 0 {
        (res.chi2 / (res.n_data as f64)).sqrt()
    } else {
        0.0
    };
    res.aic = res.chi2 + 2.0 * (res.n_free_params as f64);
    res.bic = res.chi2 + (res.n_free_params as f64) * (res.n_data.max(1) as f64).ln();

    if let Ok(updated_f26) = format_vpfit_f26(
        res.z_sys,
        res.resolving_power,
        &res.tie_groups,
        &res.resolved_components,
        res.chi2_red,
    ) {
        res.vpfit_f26 = updated_f26;
    }
    res.engine_mode = "upstream".to_string();
    res.engine_used = format!("upstream_vpfit ({bin_label})");
    res.upstream_executed = true;
    res.upstream_note = Some(format!(
        "Executed real local compiled VPFIT binary ('{bin_label}') on vpfit.f26 in an isolated temp workspace and parsed fitted outputs."
    ));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn thermal_turbulent_tying_recovers_exact_t_and_bturb() {
        let hi = lookup_vpfit_ion("H I").expect("HI ion spec");
        let civ = lookup_vpfit_ion("C IV").expect("CIV ion spec");
        let siiv = lookup_vpfit_ion("Si IV").expect("SiIV ion spec");

        let temp_k = 2.5e4;
        let b_turb = 7.5;

        let b_hi = thermal_turbulent_b_kms(temp_k, b_turb, hi.atomic_mass_amu);
        let b_civ = thermal_turbulent_b_kms(temp_k, b_turb, civ.atomic_mass_amu);
        let b_siiv = thermal_turbulent_b_kms(temp_k, b_turb, siiv.atomic_mass_amu);

        // Lighter ion must be strictly broader when T > 0
        assert!(
            b_hi > b_civ && b_civ > b_siiv && b_siiv > b_turb,
            "Expected b_HI ({b_hi}) > b_CIV ({b_civ}) > b_SiIV ({b_siiv}) > b_turb ({b_turb})"
        );

        // Exact analytic inversion from (b_HI, b_CIV)
        let (rec_t, rec_bt) =
            recover_thermal_turbulent(b_hi, hi.atomic_mass_amu, b_civ, civ.atomic_mass_amu)
                .expect("exact recovery");
        assert!(
            (rec_t - temp_k).abs() < 1e-6,
            "Recovered T={rec_t} vs true {temp_k}"
        );
        assert!(
            (rec_bt - b_turb).abs() < 1e-9,
            "Recovered b_turb={rec_bt} vs true {b_turb}"
        );
    }

    #[test]
    fn studio_evaluation_produces_valid_f26_voigtfit_and_chi2() {
        let req = VpfitRequest::default();
        let res = evaluate_vpfit_studio(&req).expect("default preset should evaluate");

        assert_eq!(res.ion_spectra.len(), 5);
        assert!(res.n_data > 500);
        assert!(res.chi2_red > 0.5 && res.chi2_red < 1.8, "chi2_red={}", res.chi2_red);

        // Verify H I > C IV for tied group "a" (T = 1.8e4 K)
        let hi_a = res
            .resolved_components
            .iter()
            .find(|c| c.ion == "HI" && c.tie_b_group.as_deref() == Some("a"))
            .expect("HI component in group a");
        let civ_a = res
            .resolved_components
            .iter()
            .find(|c| c.ion == "CIV" && c.tie_b_group.as_deref() == Some("a"))
            .expect("CIV component in group a");
        assert!(hi_a.b_total_kms > civ_a.b_total_kms);
        assert!((hi_a.z_abs - civ_a.z_abs).abs() < 1e-12);

        // Verify valid vpfit.f26 structure and tie markers
        assert!(res.vpfit_f26.contains("%%"));
        assert!(res.vpfit_f26.contains("HI"));
        assert!(res.vpfit_f26.contains("CIV"));
        assert!(res.vpfit_f26.contains("T      1.8000e4A"));

        // Verify valid run_voigtfit.py and BibTeX (T > 0 cross-mass components must NOT emit false equal-b tie_b)
        assert!(res.voigtfit_py.contains("import VoigtFit"));
        assert!(res.voigtfit_py.contains("dataset.add_component_velocity("));
        assert!(res.voigtfit_py.contains("tie_z="));
        assert!(
            !res.voigtfit_py.contains("tie_b='b0_HI'"),
            "Cross-mass T > 0 tie group must not emit equal-b tie_b='b0_HI':\n{}",
            res.voigtfit_py
        );
        assert!(res.voigtfit_py.contains("thermal+turbulent group 'a'"));
        assert!(res.bibtex.contains("@MISC{Carswell2014"));
        assert!(res.bibtex.contains("@ARTICLE{Krogager2018"));
    }

    #[test]
    fn tying_reduces_free_parameter_count() {
        let tied_req = VpfitRequest::default();
        let tied_res = evaluate_vpfit_studio(&tied_req).unwrap();

        let untied_req = VpfitRequest {
            tie_groups: tied_res.tie_groups.clone(),
            components: builtin_vpfit_presets()[0]
                .components
                .iter()
                .cloned()
                .map(|mut c| {
                    c.tie_z_group = None;
                    c.tie_b_group = None;
                    c
                })
                .collect(),
            ..Default::default()
        };
        let untied_res = evaluate_vpfit_studio(&untied_req).unwrap();

        assert!(
            tied_res.n_free_params < untied_res.n_free_params,
            "Tied free params ({}) should be strictly fewer than untied ({})",
            tied_res.n_free_params,
            untied_res.n_free_params
        );
    }

    #[test]
    fn rejects_non_finite_and_excessive_inputs() {
        let nan_req = VpfitRequest {
            resolving_power: Some(f64::NAN),
            ..Default::default()
        };
        assert!(evaluate_vpfit_studio(&nan_req).is_err());

        let inf_req = VpfitRequest {
            z_sys: Some(f64::INFINITY),
            ..Default::default()
        };
        assert!(evaluate_vpfit_studio(&inf_req).is_err());

        let too_many_comps = VpfitRequest {
            components: (0..=MAX_VPFIT_COMPONENTS)
                .map(|i| VpfitComponentInput {
                    id: format!("c{i}"),
                    ion: "CIV".into(),
                    log10_n_cm2: 13.5,
                    v_kms: 0.0,
                    b_kms: 10.0,
                    tie_z_group: None,
                    tie_b_group: None,
                    fixed_z: false,
                    fixed_b: false,
                    fixed_n: false,
                })
                .collect(),
            ..Default::default()
        };
        assert!(evaluate_vpfit_studio(&too_many_comps).is_err());

        let bad_obs_req = VpfitRequest {
            ions: vec!["CIV".into()],
            observed_spectra: Some(vec![VpfitObservedIon {
                ion: "CIV".into(),
                vel_kms: vec![-10.0, 0.0, 10.0],
                flux_obs: vec![1.0, f64::NAN, 1.0],
                flux_err: vec![0.05, 0.05, 0.05],
            }]),
            ..Default::default()
        };
        assert!(evaluate_vpfit_studio(&bad_obs_req).is_err());
    }

    #[test]
    fn filters_components_params_and_exports_to_requested_ions() {
        let req = VpfitRequest {
            ions: vec!["HI".into()],
            ..Default::default()
        };
        let res = evaluate_vpfit_studio(&req).expect("HI-only evaluation should succeed");

        assert_eq!(res.ion_spectra.len(), 1);
        assert_eq!(res.ion_spectra[0].ion, "HI");
        assert!(!res.resolved_components.is_empty());
        assert!(
            res.resolved_components.iter().all(|c| c.ion == "HI"),
            "Only HI components should be retained when ions=['HI']"
        );
        // 2 HI components in cos_halos_cgm (groups 'a' and 'b', each single-ion -> 3 free params each = 6)
        assert_eq!(res.n_free_params, 6);
        assert!(!res.vpfit_f26.contains("\nCIV "));
        assert!(!res.voigtfit_py.contains("add_component_velocity('CIV'"));
    }

    #[test]
    fn rejects_nonuniform_descending_or_duplicated_observed_velocity_grids() {
        for bad_vel in [
            vec![10.0, 0.0, -10.0],
            vec![-10.0, 0.0, 0.0, 10.0],
            vec![-10.0, -5.0, 15.0],
        ] {
            let n = bad_vel.len();
            let req = VpfitRequest {
                ions: vec!["CIV".into()],
                observed_spectra: Some(vec![VpfitObservedIon {
                    ion: "CIV".into(),
                    vel_kms: bad_vel,
                    flux_obs: vec![1.0; n],
                    flux_err: vec![0.05; n],
                }]),
                ..Default::default()
            };
            assert!(evaluate_vpfit_studio(&req).is_err());
        }

        // Uniform strictly increasing grid succeeds
        let ok_req = VpfitRequest {
            ions: vec!["CIV".into()],
            observed_spectra: Some(vec![VpfitObservedIon {
                ion: "CIV".into(),
                vel_kms: vec![-20.0, -10.0, 0.0, 10.0, 20.0],
                flux_obs: vec![1.0, 0.9, 0.6, 0.9, 1.0],
                flux_err: vec![0.05; 5],
            }]),
            ..Default::default()
        };
        assert!(evaluate_vpfit_studio(&ok_req).is_ok());
    }

    #[test]
    fn rejects_unknown_tie_group_references() {
        let bad_z = VpfitRequest {
            tie_groups: vec![VpfitTieGroup {
                group_id: "a".into(),
                v_kms: 0.0,
                temp_k: 1.0e4,
                b_turb_kms: 5.0,
            }],
            components: vec![VpfitComponentInput {
                id: "c1".into(),
                ion: "HI".into(),
                log10_n_cm2: 14.0,
                v_kms: 0.0,
                b_kms: 15.0,
                tie_z_group: Some("missing_z".into()),
                tie_b_group: None,
                fixed_z: false,
                fixed_b: false,
                fixed_n: false,
            }],
            ..Default::default()
        };
        assert!(evaluate_vpfit_studio(&bad_z).is_err());

        let bad_b = VpfitRequest {
            tie_groups: vec![VpfitTieGroup {
                group_id: "a".into(),
                v_kms: 0.0,
                temp_k: 1.0e4,
                b_turb_kms: 5.0,
            }],
            components: vec![VpfitComponentInput {
                id: "c1".into(),
                ion: "HI".into(),
                log10_n_cm2: 14.0,
                v_kms: 0.0,
                b_kms: 15.0,
                tie_z_group: None,
                tie_b_group: Some("missing_b".into()),
                fixed_z: false,
                fixed_b: false,
                fixed_n: false,
            }],
            ..Default::default()
        };
        assert!(evaluate_vpfit_studio(&bad_b).is_err());
    }

    #[test]
    fn voigtfit_export_ties_b_directly_only_for_pure_turbulent_or_equal_mass() {
        let turb_req = VpfitRequest {
            ions: vec!["HI".into(), "CIV".into()],
            tie_groups: vec![VpfitTieGroup {
                group_id: "a".into(),
                v_kms: 0.0,
                temp_k: 0.0,
                b_turb_kms: 12.0,
            }],
            components: vec![
                VpfitComponentInput {
                    id: "c1".into(),
                    ion: "HI".into(),
                    log10_n_cm2: 14.0,
                    v_kms: 0.0,
                    b_kms: 12.0,
                    tie_z_group: Some("a".into()),
                    tie_b_group: Some("a".into()),
                    fixed_z: false,
                    fixed_b: false,
                    fixed_n: false,
                },
                VpfitComponentInput {
                    id: "c2".into(),
                    ion: "CIV".into(),
                    log10_n_cm2: 13.5,
                    v_kms: 0.0,
                    b_kms: 12.0,
                    tie_z_group: Some("a".into()),
                    tie_b_group: Some("a".into()),
                    fixed_z: false,
                    fixed_b: false,
                    fixed_n: false,
                },
            ],
            ..Default::default()
        };
        let turb_res = evaluate_vpfit_studio(&turb_req).expect("pure turbulent run");
        assert!(
            turb_res.voigtfit_py.contains("tie_b='b0_HI'"),
            "Pure turbulent (T=0) tie group should emit direct tie_b='b0_HI':\n{}",
            turb_res.voigtfit_py
        );
    }

    #[test]
    fn allow_empty_components_preserves_zero_component_continuum_model() {
        let req = VpfitRequest {
            allow_empty_components: true,
            components: Vec::new(),
            tie_groups: Vec::new(),
            ..Default::default()
        };
        let res = evaluate_vpfit_studio(&req).expect("empty component model should evaluate");
        assert!(res.resolved_components.is_empty());
        assert_eq!(res.n_free_params, 0);
        assert!(res
            .ion_spectra
            .iter()
            .all(|s| s.flux_model.iter().all(|&f| (f - 1.0).abs() < 1e-12)));
    }

    #[test]
    fn clamped_n_grid_recomputes_dv_eff_to_span_vel_min_to_vel_max() {
        // Case 1: wide range + fine dv clamps n_grid down to 1201; grid must still span [-2000, +2000]
        let wide_req = VpfitRequest {
            vel_min_kms: -2000.0,
            vel_max_kms: 2000.0,
            dv_kms: 0.5,
            ..Default::default()
        };
        let wide_res = evaluate_vpfit_studio(&wide_req).expect("wide clamped grid should succeed");
        let wide_spec = &wide_res.ion_spectra[0];
        assert_eq!(wide_spec.vel_kms.len(), 1201);
        assert!((wide_spec.vel_kms[0] - (-2000.0)).abs() < 1e-9);
        assert!((*wide_spec.vel_kms.last().unwrap() - 2000.0).abs() < 1e-9);
        assert!(
            wide_spec.ew_rest_ma > 0.0,
            "Absorber near v=0 must be captured when n_grid is clamped to 1201"
        );

        // Case 2: narrow range + coarse dv clamps n_grid up to 21; grid must not overrun +20 km/s
        let narrow_req = VpfitRequest {
            vel_min_kms: -20.0,
            vel_max_kms: 20.0,
            dv_kms: 25.0,
            ..Default::default()
        };
        let narrow_res =
            evaluate_vpfit_studio(&narrow_req).expect("narrow clamped grid should succeed");
        let narrow_spec = &narrow_res.ion_spectra[0];
        assert_eq!(narrow_spec.vel_kms.len(), 21);
        assert!((narrow_spec.vel_kms[0] - (-20.0)).abs() < 1e-9);
        assert!((*narrow_spec.vel_kms.last().unwrap() - 20.0).abs() < 1e-9);
    }

    #[test]
    fn wave97c_golden_parity_vpfit_synthesis_and_exporters() {
        let req = VpfitRequest::default();
        let res = evaluate_vpfit_studio(&req).expect("default vpfit studio evaluation must succeed");
        let spec = lookup_vpfit_ion(&res.ion_spectra[0].ion).expect("known ion");
        let comps: Vec<&VpfitResolvedComponent> = res
            .resolved_components
            .iter()
            .filter(|c| c.ion == spec.ion_id)
            .collect();
        let vel = &res.ion_spectra[0].vel_kms;

        // Reference unhoisted synthesis
        let lambda_cm = spec.primary_transition.lambda_rest_a * ANGSTROM_TO_CM;
        let mut raw_ref = Vec::with_capacity(vel.len());
        for &v in vel {
            let mut tau = 0.0_f64;
            for c in &comps {
                let b_kms = c.b_total_kms.max(0.5);
                let b_cms = b_kms * CM_PER_KM;
                let n_col = 10.0_f64.powf(c.log10_n_cm2.clamp(8.0, 22.5));
                let a = (spec.primary_transition.gamma_s * lambda_cm) / (4.0 * PI * b_cms);
                let u = (v - c.v_kms) / (b_kms * (1.0 + v / 299_792.458));
                let tau_0 = SQRT_PI_E2_OVER_MEC * (n_col * spec.primary_transition.f_osc * lambda_cm) / b_cms;
                tau += tau_0 * faddeeva_voigt_h(a, u);
            }
            raw_ref.push((-tau).exp());
        }
        let dv = (vel[1] - vel[0]).abs();
        let flux_ref = convolve_gaussian_lsf(&raw_ref, dv, res.resolving_power);
        for (&opt_f, &ref_f) in res.ion_spectra[0].flux_model.iter().zip(flux_ref.iter()) {
            let rel = (opt_f - ref_f).abs() / ref_f.abs().max(1e-12);
            assert!(rel <= 1e-12, "vpfit synthesis parity drift: {rel}");
        }

        // Verify exporter structure
        assert!(res.vpfit_f26.contains("! VPFIT v12.4 fort.26 parameter deck"));
        assert!(res.vpfit_f26.contains("%%\n"));
        assert!(res.voigtfit_py.contains("dataset.add_component_velocity("));
    }

    #[test]
    fn golden_parity_synthesize_ion_flux_and_convolve_lsf() {
        let spec = lookup_vpfit_ion("CIV").expect("CIV spec");
        let presets = builtin_vpfit_presets();
        let resolved = resolve_components(
            presets[0].z_sys,
            &presets[0].tie_groups,
            &presets[0].components,
        )
        .expect("preset components should resolve");
        let comps: Vec<&VpfitResolvedComponent> =
            resolved.iter().filter(|c| c.ion == "CIV").collect();
        let vel: Vec<f64> = (-120..=120).map(|i| i as f64 * 2.0).collect();
        let r_pow = 45_000.0;

        let got = synthesize_ion_flux(&vel, &spec, &comps, r_pow);

        // Naive unhoisted reference computation
        let lambda_cm = spec.primary_transition.lambda_rest_a * ANGSTROM_TO_CM;
        let f_osc = spec.primary_transition.f_osc;
        let gamma = spec.primary_transition.gamma_s;
        let raw_ref: Vec<f64> = vel
            .iter()
            .map(|&v| {
                let mut tau = 0.0;
                for comp in &comps {
                    let b_kms = comp.b_total_kms.max(0.5);
                    let b_cms = b_kms * CM_PER_KM;
                    let n_col = 10.0_f64.powf(comp.log10_n_cm2.clamp(8.0, 22.5));
                    let a = (gamma * lambda_cm) / (4.0 * PI * b_cms);
                    let u = (v - comp.v_kms) / (b_kms * (1.0 + v / 299_792.458));
                    let tau_0 = SQRT_PI_E2_OVER_MEC * (n_col * f_osc * lambda_cm) / b_cms;
                    tau += tau_0 * faddeeva_voigt_h(a, u);
                }
                (-tau).exp()
            })
            .collect();
        let sigma_pix = ((C_KMS / r_pow) / FWHM_TO_SIGMA) / 2.0;
        let half = ((4.0 * sigma_pix).ceil() as usize).clamp(1, MAX_VPFIT_LSF_RADIUS_PIX);
        let mut kern: Vec<f64> = (-(half as isize)..=(half as isize))
            .map(|i| {
                let x = (i as f64) / sigma_pix;
                (-0.5 * x * x).exp()
            })
            .collect();
        let ksum: f64 = kern.iter().sum();
        for w in &mut kern {
            *w /= ksum;
        }
        let n = raw_ref.len();
        let expected: Vec<f64> = (0..n)
            .map(|i| {
                kern.iter()
                    .enumerate()
                    .map(|(k, &w)| {
                        let j = (i as isize + k as isize - half as isize).clamp(0, (n - 1) as isize)
                            as usize;
                        raw_ref[j] * w
                    })
                    .sum()
            })
            .collect();

        assert_eq!(got.len(), expected.len());
        for (idx, (&g, &e)) in got.iter().zip(expected.iter()).enumerate() {
            let rel = (g - e).abs() / e.abs().max(1e-12);
            assert!(
                rel <= 1e-12,
                "vpfit flux parity mismatch at idx {idx}: got={g}, expected={e}, rel={rel}"
            );
        }
    }

    #[test]
    fn omitted_preset_parameters_inherit_chosen_preset_defaults() {
        // Default request inherits cos_halos_cgm snr = 32.0 (not stale 30.0)
        let def_res = evaluate_vpfit_studio(&VpfitRequest::default()).expect("default preset");
        assert_eq!(def_res.preset, "cos_halos_cgm");
        assert!((def_res.z_sys - 0.225).abs() < 1e-12);
        assert!((def_res.resolving_power - 20_000.0).abs() < 1e-12);
        assert!((def_res.snr - 32.0).abs() < 1e-12);

        // Selecting hires_metal_cloud without explicit z_sys/R/snr inherits 2.15 / 45000 / 45
        let hires_req: VpfitRequest =
            serde_json::from_str(r#"{"preset": "hires_metal_cloud"}"#).expect("deserialize");
        let hires_res = evaluate_vpfit_studio(&hires_req).expect("hires preset");
        assert_eq!(hires_res.preset, "hires_metal_cloud");
        assert!((hires_res.z_sys - 2.150).abs() < 1e-12);
        assert!((hires_res.resolving_power - 45_000.0).abs() < 1e-12);
        assert!((hires_res.snr - 45.0).abs() < 1e-12);
    }

    #[test]
    fn convolve_gaussian_lsf_matches_analytical_gaussian_for_wide_kernels() {
        // Test R = 1000, dv = 2.5 (sigma_pix = 50.92, half = 204 > old 64 cap)
        // and R = 20000, dv = 0.25 (sigma_pix = 25.46, half = 102 > old 64 cap)
        for (r_pow, dv) in [(1_000.0, 2.5), (20_000.0, 0.25)] {
            let sigma_lsf_kms = (C_KMS / r_pow) / FWHM_TO_SIGMA;
            let sigma_line_kms = 0.8 * sigma_lsf_kms;
            let sigma_tot_kms = (sigma_lsf_kms.powi(2) + sigma_line_kms.powi(2)).sqrt();

            let n_half: isize = 500;
            let vel: Vec<f64> = (-n_half..=n_half).map(|i| i as f64 * dv).collect();
            let raw: Vec<f64> = vel
                .iter()
                .map(|&v| 1.0 - 0.5 * (-0.5 * (v / sigma_line_kms).powi(2)).exp())
                .collect();
            let conv = convolve_gaussian_lsf(&raw, dv, r_pow);

            // Analytical convolution of 1 - A * exp(-v^2 / (2 s_l^2)) with Gaussian of width s_lsf:
            // 1 - A * (s_l / s_tot) * exp(-v^2 / (2 s_tot^2))
            let center = n_half as usize;
            let expected_center = 1.0 - 0.5 * (sigma_line_kms / sigma_tot_kms);
            let err_center = (conv[center] - expected_center).abs();
            assert!(
                err_center < 2e-3,
                "Wide-kernel LSF mismatch at R={r_pow}, dv={dv}: got={}, expected={expected_center}, err={err_center}",
                conv[center]
            );
        }

        // Ultra-fine grid exceeding MAX_VPFIT_LSF_RADIUS_PIX returns explicit validation error
        let huge_sigma_req = VpfitRequest {
            ions: vec!["CIV".into()],
            resolving_power: Some(1_000.0),
            observed_spectra: Some(vec![VpfitObservedIon {
                ion: "CIV".into(),
                vel_kms: (0..20).map(|i| i as f64 * 0.01).collect(),
                flux_obs: vec![1.0; 20],
                flux_err: vec![0.05; 20],
            }]),
            ..Default::default()
        };
        assert!(
            evaluate_vpfit_studio(&huge_sigma_req).is_err(),
            "Expected validation error when LSF kernel exceeds MAX_VPFIT_LSF_RADIUS_PIX"
        );
    }

    #[test]
    fn format_vpfit_f26_maps_multichar_tie_ids_bijectively_and_suppresses_spurious_t_cards() {
        let groups = vec![
            VpfitTieGroup {
                group_id: "cool".into(),
                v_kms: -20.0,
                temp_k: 1.5e4,
                b_turb_kms: 6.0,
            },
            VpfitTieGroup {
                group_id: "cold".into(),
                v_kms: 0.0,
                temp_k: 0.0, // Pure turbulent -> must NOT emit T card
                b_turb_kms: 8.0,
            },
            VpfitTieGroup {
                group_id: "g27".into(),
                v_kms: 20.0,
                temp_k: 2.0e4,
                b_turb_kms: 9.0,
            },
            VpfitTieGroup {
                group_id: "g28".into(),
                v_kms: 40.0,
                temp_k: 3.0e4,
                b_turb_kms: 10.0,
            },
        ];
        let comps = vec![
            VpfitComponentInput {
                id: "c1".into(),
                ion: "HI".into(),
                log10_n_cm2: 14.0,
                v_kms: -20.0,
                b_kms: 15.0,
                tie_z_group: Some("cool".into()),
                tie_b_group: Some("cool".into()),
                fixed_z: false,
                fixed_b: false,
                fixed_n: false,
            },
            VpfitComponentInput {
                id: "c2".into(),
                ion: "CIV".into(),
                log10_n_cm2: 13.5,
                v_kms: -20.0,
                b_kms: 8.0,
                tie_z_group: Some("cool".into()),
                tie_b_group: Some("cool".into()),
                fixed_z: false,
                fixed_b: false,
                fixed_n: false,
            },
            VpfitComponentInput {
                id: "c3".into(),
                ion: "HI".into(),
                log10_n_cm2: 13.8,
                v_kms: 0.0,
                b_kms: 8.0,
                tie_z_group: Some("cold".into()),
                tie_b_group: Some("cold".into()),
                fixed_z: false,
                fixed_b: false,
                fixed_n: false,
            },
            VpfitComponentInput {
                id: "c4".into(),
                ion: "CIV".into(),
                log10_n_cm2: 13.2,
                v_kms: 0.0,
                b_kms: 8.0,
                tie_z_group: Some("cold".into()),
                tie_b_group: Some("cold".into()),
                fixed_z: false,
                fixed_b: false,
                fixed_n: false,
            },
            VpfitComponentInput {
                id: "c5".into(),
                ion: "HI".into(),
                log10_n_cm2: 13.9,
                v_kms: 20.0,
                b_kms: 18.0,
                tie_z_group: Some("g27".into()),
                tie_b_group: Some("g27".into()),
                fixed_z: false,
                fixed_b: false,
                fixed_n: false,
            },
            VpfitComponentInput {
                id: "c6".into(),
                ion: "CIV".into(),
                log10_n_cm2: 13.3,
                v_kms: 20.0,
                b_kms: 10.0,
                tie_z_group: Some("g27".into()),
                tie_b_group: Some("g27".into()),
                fixed_z: false,
                fixed_b: false,
                fixed_n: false,
            },
            // g28 is all fixed_b -> must NOT emit T card
            VpfitComponentInput {
                id: "c7".into(),
                ion: "HI".into(),
                log10_n_cm2: 13.7,
                v_kms: 40.0,
                b_kms: 22.0,
                tie_z_group: Some("g28".into()),
                tie_b_group: Some("g28".into()),
                fixed_z: false,
                fixed_b: true,
                fixed_n: false,
            },
            VpfitComponentInput {
                id: "c8".into(),
                ion: "CIV".into(),
                log10_n_cm2: 13.1,
                v_kms: 40.0,
                b_kms: 11.0,
                tie_z_group: Some("g28".into()),
                tie_b_group: Some("g28".into()),
                fixed_z: false,
                fixed_b: true,
                fixed_n: false,
            },
        ];
        let resolved = resolve_components(0.225, &groups, &comps).expect("resolve");
        let f26 = format_vpfit_f26(0.225, 20_000.0, &groups, &resolved, 1.0).expect("f26");

        // All 4 groups must receive distinct single-letter codes
        assert!(f26.contains("[code a/A]"));
        assert!(f26.contains("[code b/B]"));
        assert!(f26.contains("[code c/C]"));
        assert!(f26.contains("[code d/D]"));
        // Placeholder uncertainty note present
        assert!(f26.contains("initial-guess placeholder"));
        // T cards emitted for 'cool' (A) and 'g27' (C), NOT for 'cold' (T=0) or 'g28' (fixed_b)
        assert!(f26.contains("T      1.5000e4A"));
        assert!(f26.contains("T      2.0000e4C"));
        assert!(!f26.contains("0.0000e0"));
        assert!(!f26.contains("3.0000e4"));

        // > 26 distinct tie groups must be rejected on .f26 export
        let too_many_groups: Vec<VpfitTieGroup> = (0..27)
            .map(|i| VpfitTieGroup {
                group_id: format!("grp{i}"),
                v_kms: 0.0,
                temp_k: 1.0e4,
                b_turb_kms: 5.0,
            })
            .collect();
        assert!(format_vpfit_f26(0.225, 20_000.0, &too_many_groups, &[], 1.0).is_err());
    }

    #[test]
    fn format_voigtfit_py_fixes_res_kms_morton_thermal_ties_and_free_anchors() {
        let res = evaluate_vpfit_studio(&VpfitRequest::default()).expect("default");
        let py = &res.voigtfit_py;
        assert!(!py.contains("C_KMS / resolving_power"));
        assert!(py.contains("dataset.add_data(wl, flux, res_kms, err=err, normalized=True)"));
        assert!(py.contains("_line.l0, _line.f, _line.gam ="));
        assert!(py.contains("dataset.static_variables.add('b_turb_0'"));
        assert!(py.contains("dataset.static_variables.add('logT_0'"));
        assert!(py.contains("tie_b='sqrt(b_turb_0**2 +"));

        // Verify fixed-first-component anchor selection directly on format_voigtfit_py
        let ions = vec![
            lookup_vpfit_ion("HI").unwrap(),
            lookup_vpfit_ion("CIV").unwrap(),
        ];
        let comps = vec![
            VpfitResolvedComponent {
                id: "c1".into(),
                ion: "HI".into(),
                display_name: "H I".into(),
                atomic_mass_amu: 1.00794,
                log10_n_cm2: 14.0,
                v_kms: 0.0,
                z_abs: 0.225,
                b_total_kms: 12.0,
                b_thermal_kms: 0.0,
                b_turb_kms: 12.0,
                temp_k: Some(0.0),
                tie_z_group: Some("a".into()),
                tie_b_group: Some("a".into()),
                fixed_z: true,
                fixed_b: true,
                fixed_n: false,
            },
            VpfitResolvedComponent {
                id: "c2".into(),
                ion: "CIV".into(),
                display_name: "C IV".into(),
                atomic_mass_amu: 12.0107,
                log10_n_cm2: 13.5,
                v_kms: 0.0,
                z_abs: 0.225,
                b_total_kms: 12.0,
                b_thermal_kms: 0.0,
                b_turb_kms: 12.0,
                temp_k: Some(0.0),
                tie_z_group: Some("a".into()),
                tie_b_group: Some("a".into()),
                fixed_z: false,
                fixed_b: false,
                fixed_n: false,
            },
            VpfitResolvedComponent {
                id: "c3".into(),
                ion: "CIV".into(),
                display_name: "C IV".into(),
                atomic_mass_amu: 12.0107,
                log10_n_cm2: 13.1,
                v_kms: 0.0,
                z_abs: 0.225,
                b_total_kms: 12.0,
                b_thermal_kms: 0.0,
                b_turb_kms: 12.0,
                temp_k: Some(0.0),
                tie_z_group: Some("a".into()),
                tie_b_group: Some("a".into()),
                fixed_z: false,
                fixed_b: false,
                fixed_n: false,
            },
        ];
        let py_anchor = format_voigtfit_py(0.225, 20_000.0, &ions, &comps);
        // Must pick free c2 (z0_CIV, b0_CIV) as anchor, NOT fixed c1 (z0_HI, b0_HI)
        assert!(!py_anchor.contains("tie_z='z0_HI'"));
        assert!(!py_anchor.contains("tie_b='b0_HI'"));
        assert!(py_anchor.contains("tie_z='z0_CIV'"));
        assert!(py_anchor.contains("tie_b='b0_CIV'"));

        // Verify generated Python compiles cleanly with python3 -m py_compile when available
        if let Ok(py_bin) = std::env::var("CGS_PYTHON").or_else(|_| Ok::<_, ()>("python3".into())) {
            let tmp_path = std::env::temp_dir().join("test_vpfit_generated_voigtfit.py");
            if std::fs::write(&tmp_path, py).is_ok() {
                if let Ok(status) = std::process::Command::new(&py_bin)
                    .args(["-m", "py_compile", tmp_path.to_str().unwrap()])
                    .status()
                {
                    let _ = std::fs::remove_file(&tmp_path);
                    assert!(
                        status.success(),
                        "Generated run_voigtfit.py failed py_compile"
                    );
                }
            }
        }
    }

    #[test]
    fn count_free_parameters_handles_same_mass_and_mixed_fixed_tie_groups() {
        let group = vec![VpfitTieGroup {
            group_id: "a".into(),
            v_kms: 0.0,
            temp_k: 2.0e4,
            b_turb_kms: 8.0,
        }];
        // Two same-ion (HI) components sharing tie_b_group -> only 1 width parameter identifiable
        // Total free params: 2 logN + 1 z + 1 b = 4 (NOT 5)
        let same_ion = resolve_components(
            0.225,
            &group,
            &[
                VpfitComponentInput {
                    id: "c1".into(),
                    ion: "HI".into(),
                    log10_n_cm2: 14.0,
                    v_kms: 0.0,
                    b_kms: 15.0,
                    tie_z_group: Some("a".into()),
                    tie_b_group: Some("a".into()),
                    fixed_z: false,
                    fixed_b: false,
                    fixed_n: false,
                },
                VpfitComponentInput {
                    id: "c2".into(),
                    ion: "HI".into(),
                    log10_n_cm2: 13.5,
                    v_kms: 0.0,
                    b_kms: 15.0,
                    tie_z_group: Some("a".into()),
                    tie_b_group: Some("a".into()),
                    fixed_z: false,
                    fixed_b: false,
                    fixed_n: false,
                },
            ],
        )
        .expect("resolve same-ion");
        assert_eq!(count_free_parameters(&same_ion), 4);

        // Mixed fixed_z / fixed_b in one tie group propagates fixed state across group:
        // 2 logN + 0 z + 0 b = 2
        let mixed_fixed = resolve_components(
            0.225,
            &group,
            &[
                VpfitComponentInput {
                    id: "c1".into(),
                    ion: "HI".into(),
                    log10_n_cm2: 14.0,
                    v_kms: 0.0,
                    b_kms: 15.0,
                    tie_z_group: Some("a".into()),
                    tie_b_group: Some("a".into()),
                    fixed_z: true,
                    fixed_b: false,
                    fixed_n: false,
                },
                VpfitComponentInput {
                    id: "c2".into(),
                    ion: "CIV".into(),
                    log10_n_cm2: 13.5,
                    v_kms: 0.0,
                    b_kms: 9.0,
                    tie_z_group: Some("a".into()),
                    tie_b_group: Some("a".into()),
                    fixed_z: false,
                    fixed_b: true,
                    fixed_n: false,
                },
            ],
        )
        .expect("resolve mixed-fixed");
        assert!(mixed_fixed.iter().all(|c| c.fixed_z && c.fixed_b));
        assert_eq!(count_free_parameters(&mixed_fixed), 2);
    }

    #[test]
    fn rejects_duplicate_and_unknown_observed_spectra_ions_and_warns_on_underdetermined_dof() {
        let dup_req = VpfitRequest {
            ions: vec!["CIV".into()],
            observed_spectra: Some(vec![
                VpfitObservedIon {
                    ion: "CIV".into(),
                    vel_kms: vec![-10.0, 0.0, 10.0],
                    flux_obs: vec![1.0, 0.8, 1.0],
                    flux_err: vec![0.05; 3],
                },
                VpfitObservedIon {
                    ion: "C IV".into(),
                    vel_kms: vec![-10.0, 0.0, 10.0],
                    flux_obs: vec![1.0, 0.7, 1.0],
                    flux_err: vec![0.05; 3],
                },
            ]),
            ..Default::default()
        };
        assert!(evaluate_vpfit_studio(&dup_req).is_err());

        let unknown_req = VpfitRequest {
            observed_spectra: Some(vec![VpfitObservedIon {
                ion: "UnobtainiumIX".into(),
                vel_kms: vec![-10.0, 0.0, 10.0],
                flux_obs: vec![1.0, 0.8, 1.0],
                flux_err: vec![0.05; 3],
            }]),
            ..Default::default()
        };
        assert!(evaluate_vpfit_studio(&unknown_req).is_err());

        // Underdetermined grid (3 pixels, >= 6 free params) warns when dof is clamped to 1
        let underdet_req = VpfitRequest {
            ions: vec!["CIV".into()],
            observed_spectra: Some(vec![VpfitObservedIon {
                ion: "CIV".into(),
                vel_kms: vec![-10.0, 0.0, 10.0],
                flux_obs: vec![1.0, 0.8, 1.0],
                flux_err: vec![0.05; 3],
            }]),
            ..Default::default()
        };
        let underdet_res = evaluate_vpfit_studio(&underdet_req).expect("underdetermined succeeds");
        assert_eq!(underdet_res.dof, 1);
        assert!(
            underdet_res
                .warnings
                .iter()
                .any(|w| w.contains("underdetermined")),
            "Expected underdetermined dof warning, got: {:?}",
            underdet_res.warnings
        );
    }

    #[cfg(unix)]
    #[test]
    fn execute_local_vpfit_binary_parses_fort26_and_enforces_timeout() {
        use std::os::unix::fs::PermissionsExt;

        let mock_dir =
            crate::subprocess_probe::IsolatedTempDir::create("cgs_vpfit_mock_bin").unwrap();
        let ok_bin = mock_dir.path().join("vpfit12");
        std::fs::write(
            &ok_bin,
            r#"#!/bin/sh
set -e
# Verify isolated temp workspace has vpfit.f26 and HI_spec.dat
test -f vpfit.f26
test -f HI_spec.dat
# Drain stdin (vpfit.f26)
cat >/dev/null
cat > fort.26 <<'EOF'
! VPFIT 12.4 fitted output
! chi2_nu = 1.042
%%
HI     0.2249100a 0.000005 18.250A 0.200 15.1250 0.0150
CIV    0.2249100a 0.000005 11.420A 0.180 14.0850 0.0120
%%
EOF
echo "Chisq = 124.50  dof = 120  reduced chisq = 1.042"
"#,
        )
        .unwrap();
        std::fs::set_permissions(&ok_bin, std::fs::Permissions::from_mode(0o755)).unwrap();

        let mut res = evaluate_vpfit_studio(&VpfitRequest::default()).unwrap();
        assert_eq!(res.engine_mode, "analytical_preview");
        assert!(!res.upstream_executed);

        execute_local_vpfit_binary(&ok_bin, &mut res, std::time::Duration::from_secs(5))
            .expect("mock vpfit should succeed");
        assert_eq!(res.engine_mode, "upstream");
        assert_eq!(res.engine_used, "upstream_vpfit (vpfit12)");
        assert!(res.upstream_executed);
        assert!((res.chi2 - 124.50).abs() < 1e-6);
        assert!((res.chi2_red - 1.042).abs() < 1e-6);
        let hi_comp = res
            .resolved_components
            .iter()
            .find(|c| c.ion == "HI")
            .unwrap();
        assert!((hi_comp.z_abs - 0.2249100).abs() < 1e-7);
        assert!((hi_comp.b_total_kms - 18.250).abs() < 1e-3);
        assert!((hi_comp.log10_n_cm2 - 15.1250).abs() < 1e-4);
        assert!(
            !res.upstream_note
                .as_deref()
                .unwrap_or("")
                .contains(mock_dir.path().to_str().unwrap()),
            "upstream_note must never leak raw host paths"
        );

        // Verify timeout enforcement kills hung binary and leaves analytical preview intact
        let hang_bin = mock_dir.path().join("vpfit_hang");
        std::fs::write(&hang_bin, "#!/bin/sh\nsleep 10\n").unwrap();
        std::fs::set_permissions(&hang_bin, std::fs::Permissions::from_mode(0o755)).unwrap();
        let mut res_hang = evaluate_vpfit_studio(&VpfitRequest::default()).unwrap();
        let err = execute_local_vpfit_binary(
            &hang_bin,
            &mut res_hang,
            std::time::Duration::from_millis(200),
        )
        .expect_err("hung vpfit binary must time out");
        assert!(err.contains("timed out"));
        assert!(!res_hang.upstream_executed);
        assert_eq!(res_hang.engine_mode, "analytical_preview");
    }
}
