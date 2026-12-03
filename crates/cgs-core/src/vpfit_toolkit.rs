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
use crate::voigt::{faddeeva_voigt_h, SQRT_PI_E2_OVER_MEC};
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
pub const MAX_VPFIT_IONS: usize = 16;
pub const MAX_VPFIT_OBSERVED_PIXELS: usize = 4096;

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
    #[serde(default = "default_z_sys")]
    pub z_sys: f64,
    #[serde(default = "default_resolving_power")]
    pub resolving_power: f64,
    #[serde(default = "default_snr")]
    pub snr: f64,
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
}

fn default_preset() -> String {
    "cos_halos_cgm".to_string()
}
fn default_z_sys() -> f64 {
    0.225
}
fn default_resolving_power() -> f64 {
    20_000.0
}
fn default_snr() -> f64 {
    30.0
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
            z_sys: default_z_sys(),
            resolving_power: default_resolving_power(),
            snr: default_snr(),
            vel_min_kms: default_vel_min(),
            vel_max_kms: default_vel_max(),
            dv_kms: default_dv_kms(),
            seed: default_seed(),
            ions: Vec::new(),
            tie_groups: Vec::new(),
            components: Vec::new(),
            allow_empty_components: false,
            observed_spectra: None,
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
    let half = ((4.0 * sigma_pix).ceil() as usize).clamp(1, 64);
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
        prepared.push((comp.v_kms, inv_b_kms, a, tau_0));
    }

    let mut raw = Vec::with_capacity(vel_kms.len());
    for &v in vel_kms {
        let mut tau = 0.0_f64;
        for &(v_c, inv_b_kms, a, tau_0) in &prepared {
            let u = (v - v_c) * inv_b_kms;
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
    Ok(resolved)
}

fn count_free_parameters(resolved: &[VpfitResolvedComponent]) -> usize {
    let mut active_z_groups: BTreeSet<&str> = BTreeSet::new();
    let mut b_group_counts: BTreeMap<&str, usize> = BTreeMap::new();
    let mut n_free = 0usize;

    for c in resolved {
        if !c.fixed_n {
            n_free += 1;
        }
        if !c.fixed_z {
            if let Some(ref g) = c.tie_z_group {
                active_z_groups.insert(g.as_str());
            } else {
                n_free += 1;
            }
        }
        if !c.fixed_b {
            if let Some(ref g) = c.tie_b_group {
                *b_group_counts.entry(g.as_str()).or_insert(0) += 1;
            } else {
                n_free += 1;
            }
        }
    }

    n_free += active_z_groups.len();
    for &count in b_group_counts.values() {
        // A thermal+turbulent tie group has 2 free parameters (T, b_turb) when tying >= 2 components,
        // or 1 effective free width parameter if only 1 component references it.
        n_free += if count >= 2 { 2 } else { 1 };
    }
    n_free
}

/// Format an exact Carswell & Webb (2014) `vpfit.f26` parameter deck.
pub fn format_vpfit_f26(
    z_sys: f64,
    resolving_power: f64,
    tie_groups: &[VpfitTieGroup],
    resolved: &[VpfitResolvedComponent],
    chi2_red: f64,
) -> String {
    let mut out = String::with_capacity(256 + tie_groups.len() * 80 + resolved.len() * 128);
    out.push_str("! VPFIT v12.4 fort.26 parameter deck generated by HaloSight\n");
    let _ = writeln!(
        out,
        "! z_sys = {:.6}   R = {:.0}   chi2_nu = {:.3}",
        z_sys, resolving_power, chi2_red
    );
    for g in tie_groups {
        let _ = writeln!(
            out,
            "! Tie group '{}' : v = {:+.2} km/s, T = {:.2e} K, b_turb = {:.2} km/s",
            g.group_id, g.v_kms, g.temp_k, g.b_turb_kms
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
            if let Some(ch) = g.chars().next() {
                z_field.push(ch.to_ascii_lowercase());
            }
        }

        b_field.clear();
        let _ = write!(b_field, "{:.3}", c.b_total_kms);
        if c.fixed_b {
            b_field.push('%');
        } else if let Some(ref g) = c.tie_b_group {
            if let Some(ch) = g.chars().next() {
                b_field.push(ch.to_ascii_uppercase());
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

    // Emit thermal/turbulent tie blocks for VPFIT v12 T/b_turb tying
    let mut emitted_t: BTreeSet<&str> = BTreeSet::new();
    for c in resolved {
        if let (Some(ref g), Some(t)) = (&c.tie_b_group, c.temp_k) {
            if emitted_t.insert(g.as_str()) {
                let code = g
                    .chars()
                    .next()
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
    out
}

/// Format an exact Krogager (2018) `run_voigtfit.py` Python fitting script.
pub fn format_voigtfit_py(
    z_sys: f64,
    resolving_power: f64,
    ions: &[VpfitIonSpec],
    resolved: &[VpfitResolvedComponent],
) -> String {
    let mut out = String::with_capacity(768 + ions.len() * 32 + resolved.len() * 140);
    out.push_str("#!/usr/bin/env python3\n");
    out.push_str("\"\"\"VoigtFit (Krogager 2018) multi-component absorber script generated by HaloSight.\"\"\"\n\n");
    out.push_str("import numpy as np\n");
    out.push_str("import VoigtFit\n\n");
    let _ = writeln!(out, "z_sys = {:.6}", z_sys);
    let _ = writeln!(out, "resolving_power = {:.1}", resolving_power);
    out.push_str("dataset = VoigtFit.DataSet(z_sys)\n");
    out.push_str("dataset.set_name('HaloSight_Absorber')\n\n");
    out.push_str("# Load observed 1D spectrum (wavelength [Angstrom], normalized flux, 1-sigma error)\n");
    out.push_str("# wl, flux, err = np.loadtxt('spectrum.dat', unpack=True)\n");
    out.push_str("# dataset.add_data(wl, flux, C_KMS / resolving_power, err=err, normalized=True)\n\n");

    out.push_str("# Register absorption transitions\n");
    for spec in ions {
        let _ = writeln!(out, "dataset.add_line('{}')", spec.primary_transition.line_id);
    }
    out.push_str("\n# Multi-component Voigt model (with redshift & thermal/turbulent b ties)\n");

    // Track first component per tie group to emit VoigtFit tie_z / tie_b syntax.
    // Note: VoigtFit's `tie_b='b0_ION'` forces identical Doppler b (pure turbulent tying, T = 0).
    // When T > 0, b_ion^2 = 2 k_B T / m_ion + b_turb^2 depends on atomic mass, so we only emit
    // direct `tie_b` across equal-mass components (or when T == 0) and annotate thermal ties.
    let mut first_z_ref: BTreeMap<&str, String> = BTreeMap::new();
    let mut first_b_ref: BTreeMap<(&str, u64), String> = BTreeMap::new();
    let mut ion_comp_idx: BTreeMap<&str, usize> = BTreeMap::new();

    for c in resolved {
        let entry = ion_comp_idx.entry(c.ion.as_str()).or_insert(0);
        let idx = *entry;
        *entry += 1;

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

        if let Some(ref g) = c.tie_z_group {
            if let Some(target) = first_z_ref.get(g.as_str()) {
                let _ = write!(out, ", tie_z='{}'", target);
            } else {
                first_z_ref.insert(g.as_str(), format!("z{}_{}", idx, c.ion));
            }
        }

        let thermal_temp = c.temp_k.unwrap_or(0.0);
        if let Some(ref g) = c.tie_b_group {
            let mass_key = if thermal_temp > 0.0 {
                (c.atomic_mass_amu * 100.0).round() as u64
            } else {
                0
            };
            let key = (g.as_str(), mass_key);
            if let Some(target) = first_b_ref.get(&key) {
                let _ = write!(out, ", tie_b='{}'", target);
            } else {
                first_b_ref.insert(key, format!("b{}_{}", idx, c.ion));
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

    if !req.z_sys.is_finite()
        || !req.resolving_power.is_finite()
        || !req.snr.is_finite()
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

    let z_sys = if req.z_sys >= 0.0 {
        req.z_sys.min(20.0)
    } else {
        return Err("z_sys must be non-negative".to_string());
    };
    let resolving_power = req.resolving_power.clamp(1_000.0, 250_000.0);
    let snr = req.snr.clamp(3.0, 500.0);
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

    let obs_map: BTreeMap<String, &VpfitObservedIon> = req
        .observed_spectra
        .as_ref()
        .map(|list| {
            list.iter()
                .filter_map(|o| lookup_vpfit_ion(&o.ion).map(|s| (s.ion_id, o)))
                .collect()
        })
        .unwrap_or_default();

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
    );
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
    })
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
            resolving_power: f64::NAN,
            ..Default::default()
        };
        assert!(evaluate_vpfit_studio(&nan_req).is_err());

        let inf_req = VpfitRequest {
            z_sys: f64::INFINITY,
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
                let u = (v - c.v_kms) / b_kms;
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
                    let u = (v - comp.v_kms) / b_kms;
                    let tau_0 = SQRT_PI_E2_OVER_MEC * (n_col * f_osc * lambda_cm) / b_cms;
                    tau += tau_0 * faddeeva_voigt_h(a, u);
                }
                (-tau).exp()
            })
            .collect();
        let sigma_pix = ((C_KMS / r_pow) / FWHM_TO_SIGMA) / 2.0;
        let half = ((4.0 * sigma_pix).ceil() as usize).clamp(1, 64);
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
}
