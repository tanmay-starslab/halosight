//! pPXF Full-Spectrum Stellar Kinematics & Gas Fitting Studio (Cappellari 2017, 2023).
//!
//! Pure-Rust implementation of Penalized Pixel-Fitting (pPXF) full-spectrum modeling:
//! - Log-rebinned rest-frame optical wavelength grid ($\Delta v = c\,\Delta\ln\lambda$)
//! - Gauss-Hermite LOSVD kernel $\mathcal{L}(v; V, \sigma, h_3, h_4)$ (van der Marel & Franx 1993;
//!   Cappellari 2017, 2023)
//! - Synthetic stellar population continuum templates featuring Ca II H&K, G-band, H$\beta$,
//!   Mg $b$, Fe5270, Fe5335, and Na D absorption features
//! - Simultaneous nebular emission-line templates (`[O II]`, `Hβ`, `[O III]`, `Hα`, `[N II]`,
//!   `[S II]`) with decoupled or tied gas kinematics $(V_{\mathrm{gas}}, \sigma_{\mathrm{gas}})$
//! - Legendre additive (`degree`) and multiplicative (`mdegree`) continuum polynomials
//! - Variable-Projection (VarPro) damped Levenberg-Marquardt nonlinear solver with bounded
//!   non-negative template weights, formal $1\sigma$ covariance uncertainties, and reduced $\chi^2$
//! - Canonical `run_ppxf.py` script generator and ADS BibTeX (`Cappellari2023MNRAS.526.3273C`).

use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::time::Instant;

/// Speed of light in km/s.
pub const C_KMS: f64 = 299_792.458;

/// Default rest-frame wavelength range (Å) covering [O II] 3727 through [S II] 6731.
pub const DEFAULT_LAMBDA_MIN_A: f64 = 3680.0;
pub const DEFAULT_LAMBDA_MAX_A: f64 = 6820.0;
/// Default velocity pixel scale (km/s) on the log-rebinned grid.
pub const DEFAULT_VELSCALE_KMS: f64 = 65.0;
/// Maximum allowed custom spectrum length to bound memory and runtime.
pub const MAX_SPECTRUM_PIXELS: usize = 8192;

/// Honest label for the built-in Rust fallback kernel.
pub const PPXF_ANALYTICAL_PREVIEW_LABEL: &str = "Analytical Preview (HaloSight Rust VarPro-LM)";

/// Dual-Engine bridge status for the pPXF Stellar Kinematics Toolkit.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PpxfBridgeStatus {
    pub native_engine: String,
    pub external_code: String,
    pub external_available: bool,
    pub external_version: Option<String>,
    pub python_bin: Option<String>,
    #[serde(default)]
    pub env_group: Option<String>,
    pub install_cmd: String,
    pub citation: String,
}

/// Probe `ppxf` in `CGS_PYTHON`, then optional `preferred_python` (e.g. HaloSight's managed
/// `ppxf` environment), then `python3` / `python` on `PATH` (uncached).
fn probe_external_ppxf_uncached(
    preferred_python: Option<&str>,
    isolate_managed: bool,
) -> PpxfBridgeStatus {
    const PROBE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(3);
    const PROBE_SCRIPT: &str = concat!(
        "import sys\n",
        "_out = sys.stdout\n",
        "sys.stdout = sys.stderr\n",
        "import ppxf\n",
        "_out.write(str(getattr(ppxf, '__version__', 'installed')) + '\\n')\n",
        "_out.flush()\n"
    );

    let mut candidates: Vec<(String, bool, Option<&'static str>)> = Vec::new();
    if let Ok(cgs_py) = std::env::var("CGS_PYTHON") {
        let trimmed = cgs_py.trim();
        if !trimmed.is_empty() {
            candidates.push((trimmed.to_string(), false, None));
        }
    }
    if let Some(pref) = preferred_python.map(str::trim).filter(|s| !s.is_empty()) {
        if !candidates.iter().any(|(b, _, _)| b == pref) {
            candidates.push((
                pref.to_string(),
                isolate_managed,
                if isolate_managed { Some("ppxf") } else { None },
            ));
        }
    }
    for bin in ["python3", "python"] {
        if !candidates.iter().any(|(b, _, _)| b == bin) {
            candidates.push((bin.to_string(), false, None));
        }
    }

    let mut external_available = false;
    let mut external_version = None;
    let mut python_bin = None;
    let mut env_group = None;

    for (bin, isolate, group) in candidates {
        let mut cmd = std::process::Command::new(&bin);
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
        cmd.args(["-c", PROBE_SCRIPT]);
        if let Ok(out) = crate::subprocess_probe::run_bounded_command_timeout(
            &mut cmd,
            PROBE_TIMEOUT,
            crate::subprocess_probe::DEFAULT_PROBE_MAX_STDOUT_BYTES,
            0,
        ) {
            if out.status.success() {
                let ver = String::from_utf8_lossy(&out.stdout).trim().to_string();
                let ver_clean = ver.chars().take(64).collect::<String>();
                external_available = true;
                external_version = Some(if ver_clean.is_empty() {
                    "installed".to_string()
                } else {
                    ver_clean
                });
                python_bin = Some(
                    std::path::Path::new(&bin)
                        .file_name()
                        .and_then(|s| s.to_str())
                        .unwrap_or(&bin)
                        .to_string(),
                );
                env_group = group.map(str::to_string);
                break;
            }
        }
    }

    PpxfBridgeStatus {
        native_engine: PPXF_ANALYTICAL_PREVIEW_LABEL.to_string(),
        external_code: "ppxf".to_string(),
        external_available,
        external_version,
        python_bin,
        env_group,
        install_cmd: "pip install ppxf".to_string(),
        citation: "Cappellari (2017, MNRAS, 466, 798; 2023, MNRAS, 526, 3273)".to_string(),
    }
}

/// Detect whether the optional local Python `ppxf` package is installed, honoring `CGS_PYTHON`
/// and an optional preferred/managed interpreter before `PATH`.
///
/// Uses fixed, non-interpolated arguments with no shell invocation (bounded timeout and stdout cap,
/// and 60 s TTL cache keyed by `(CGS_PYTHON, preferred_python)`).
pub fn detect_external_ppxf_with_python(
    preferred_python: Option<&str>,
    isolate_managed: bool,
) -> PpxfBridgeStatus {
    const PROBE_CACHE_TTL: std::time::Duration = std::time::Duration::from_secs(60);
    type CacheEntry = (
        std::time::Instant,
        Option<String>,
        Option<String>,
        bool,
        PpxfBridgeStatus,
    );
    static CACHE: std::sync::OnceLock<std::sync::Mutex<Option<CacheEntry>>> =
        std::sync::OnceLock::new();

    let cgs_py = std::env::var("CGS_PYTHON")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let pref_owned = preferred_python
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let lock = CACHE.get_or_init(|| std::sync::Mutex::new(None));
    if let Ok(guard) = lock.lock() {
        if let Some((ts, ref cached_cgs, ref cached_pref, cached_iso, ref cached)) = *guard {
            if ts.elapsed() < PROBE_CACHE_TTL
                && *cached_cgs == cgs_py
                && *cached_pref == pref_owned
                && cached_iso == isolate_managed
            {
                return cached.clone();
            }
        }
    }

    let status = probe_external_ppxf_uncached(pref_owned.as_deref(), isolate_managed);
    if let Ok(mut guard) = lock.lock() {
        *guard = Some((
            std::time::Instant::now(),
            cgs_py,
            pref_owned,
            isolate_managed,
            status.clone(),
        ));
    }
    status
}

/// Detect whether the optional local Python `ppxf` package is installed (honoring `CGS_PYTHON`).
pub fn detect_external_ppxf() -> PpxfBridgeStatus {
    detect_external_ppxf_with_python(None, false)
}

/// Rest-frame stellar absorption features included in the synthetic SSP templates.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AbsorptionFeatureSpec {
    pub id: String,
    pub label: String,
    pub wavelength_a: f64,
}

pub fn stellar_features() -> Vec<AbsorptionFeatureSpec> {
    vec![
        AbsorptionFeatureSpec {
            id: "ca_k".to_string(),
            label: "Ca II K".to_string(),
            wavelength_a: 3933.66,
        },
        AbsorptionFeatureSpec {
            id: "ca_h".to_string(),
            label: "Ca II H".to_string(),
            wavelength_a: 3968.47,
        },
        AbsorptionFeatureSpec {
            id: "g_band".to_string(),
            label: "G-band".to_string(),
            wavelength_a: 4304.40,
        },
        AbsorptionFeatureSpec {
            id: "hbeta".to_string(),
            label: "Hβ".to_string(),
            wavelength_a: 4861.33,
        },
        AbsorptionFeatureSpec {
            id: "mg_b".to_string(),
            label: "Mg b".to_string(),
            wavelength_a: 5175.40,
        },
        AbsorptionFeatureSpec {
            id: "fe5270".to_string(),
            label: "Fe5270".to_string(),
            wavelength_a: 5270.00,
        },
        AbsorptionFeatureSpec {
            id: "na_d".to_string(),
            label: "Na D".to_string(),
            wavelength_a: 5892.50,
        },
    ]
}

/// Nebular emission line group specification.
#[derive(Debug, Clone, Copy)]
struct EmissionGroupSpec {
    id: &'static str,
    label: &'static str,
    /// Components as (rest wavelength Å, relative amplitude ratio).
    components: &'static [(f64, f64)],
}

const EMISSION_GROUPS: &[EmissionGroupSpec] = &[
    EmissionGroupSpec {
        id: "oii_3727",
        label: "[O II] 3726,3729",
        components: &[(3726.03, 0.45), (3728.82, 0.55)],
    },
    EmissionGroupSpec {
        id: "hbeta_4861",
        label: "Hβ 4861",
        components: &[(4861.33, 1.0)],
    },
    EmissionGroupSpec {
        id: "oiii_5007",
        label: "[O III] 4959,5007",
        components: &[(4958.91, 1.0 / 2.98), (5006.84, 1.0)],
    },
    EmissionGroupSpec {
        id: "halpha_6563",
        label: "Hα 6563",
        components: &[(6562.80, 1.0)],
    },
    EmissionGroupSpec {
        id: "nii_6583",
        label: "[N II] 6548,6583",
        components: &[(6548.05, 1.0 / 2.96), (6583.45, 1.0)],
    },
    EmissionGroupSpec {
        id: "sii_6724",
        label: "[S II] 6716,6731",
        components: &[(6716.44, 0.55), (6730.82, 0.45)],
    },
];

/// Built-in galaxy presets for the pPXF Studio.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PpxfPreset {
    EarlyTypeElliptical,
    StarFormingSpiral,
    SeyfertAgn,
    PostStarburstEa,
}

impl PpxfPreset {
    pub fn from_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "early_type_elliptical" | "elliptical" | "etg" => Some(Self::EarlyTypeElliptical),
            "star_forming_spiral" | "spiral" | "sfg" => Some(Self::StarFormingSpiral),
            "seyfert_agn" | "seyfert" | "agn" => Some(Self::SeyfertAgn),
            "post_starburst_ea" | "post_starburst" | "ea" | "k+a" => Some(Self::PostStarburstEa),
            _ => None,
        }
    }

    pub fn id(self) -> &'static str {
        match self {
            Self::EarlyTypeElliptical => "early_type_elliptical",
            Self::StarFormingSpiral => "star_forming_spiral",
            Self::SeyfertAgn => "seyfert_agn",
            Self::PostStarburstEa => "post_starburst_ea",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::EarlyTypeElliptical => "Early-Type Elliptical (ETG)",
            Self::StarFormingSpiral => "Star-Forming Spiral",
            Self::SeyfertAgn => "Seyfert 2 AGN Host",
            Self::PostStarburstEa => "Post-Starburst (E+A)",
        }
    }

    pub fn defaults(self) -> PpxfSyntheticTruth {
        match self {
            Self::EarlyTypeElliptical => PpxfSyntheticTruth {
                v_kms: 120.0,
                sigma_kms: 245.0,
                h3: -0.04,
                h4: 0.05,
                gas_v_kms: 120.0,
                gas_sigma_kms: 140.0,
                template_weights: [0.05, 0.25, 0.70],
                gas_amplitudes: [0.06, 0.02, 0.04, 0.05, 0.08, 0.04],
                mult_poly: vec![0.04, -0.02],
                add_poly: vec![0.02, -0.01],
            },
            Self::StarFormingSpiral => PpxfSyntheticTruth {
                v_kms: -85.0,
                sigma_kms: 115.0,
                h3: 0.05,
                h4: -0.02,
                gas_v_kms: -85.0,
                gas_sigma_kms: 75.0,
                template_weights: [0.45, 0.35, 0.20],
                gas_amplitudes: [0.55, 0.42, 0.38, 1.35, 0.45, 0.32],
                mult_poly: vec![-0.05, 0.02],
                add_poly: vec![0.01, 0.01],
            },
            Self::SeyfertAgn => PpxfSyntheticTruth {
                v_kms: 45.0,
                sigma_kms: 185.0,
                h3: -0.02,
                h4: 0.03,
                gas_v_kms: -65.0,
                gas_sigma_kms: 195.0,
                template_weights: [0.15, 0.35, 0.50],
                gas_amplitudes: [0.48, 0.28, 1.65, 0.92, 1.10, 0.42],
                mult_poly: vec![0.03, -0.03],
                add_poly: vec![0.03, -0.01],
            },
            Self::PostStarburstEa => PpxfSyntheticTruth {
                v_kms: 190.0,
                sigma_kms: 155.0,
                h3: 0.01,
                h4: 0.02,
                gas_v_kms: 190.0,
                gas_sigma_kms: 90.0,
                template_weights: [0.55, 0.30, 0.15],
                gas_amplitudes: [0.05, 0.0, 0.02, 0.03, 0.03, 0.0],
                mult_poly: vec![-0.02, 0.01],
                add_poly: vec![0.0, 0.0],
            },
        }
    }
}

/// Ground-truth parameters used when generating a synthetic galaxy spectrum.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PpxfSyntheticTruth {
    pub v_kms: f64,
    pub sigma_kms: f64,
    pub h3: f64,
    pub h4: f64,
    pub gas_v_kms: f64,
    pub gas_sigma_kms: f64,
    /// Relative weights for [Young, Intermediate, Old] SSP templates.
    pub template_weights: [f64; 3],
    /// Peak amplitudes for `[O II]`, `Hβ`, `[O III]`, `Hα`, `[N II]`, `[S II]`.
    pub gas_amplitudes: [f64; 6],
    /// Multiplicative Legendre polynomial coefficients (l = 1..=mdegree).
    pub mult_poly: Vec<f64>,
    /// Additive Legendre polynomial coefficients (j = 0..=degree).
    pub add_poly: Vec<f64>,
}

/// Request payload for `run_ppxf_fit` and `POST /api/toolkits/ppxf/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PpxfFitRequest {
    /// Preset galaxy name (`early_type_elliptical`, `star_forming_spiral`, `seyfert_agn`,
    /// `post_starburst_ea`). Defaults to `star_forming_spiral`.
    #[serde(default)]
    pub preset: Option<String>,
    /// Optional synthetic true stellar velocity $V$ (km/s).
    #[serde(default)]
    pub true_v_kms: Option<f64>,
    /// Optional synthetic true stellar velocity dispersion $\sigma$ (km/s).
    #[serde(default)]
    pub true_sigma_kms: Option<f64>,
    /// Optional synthetic true Gauss-Hermite $h_3$.
    #[serde(default)]
    pub true_h3: Option<f64>,
    /// Optional synthetic true Gauss-Hermite $h_4$.
    #[serde(default)]
    pub true_h4: Option<f64>,
    /// Optional synthetic gas velocity $V_{\mathrm{gas}}$ (km/s).
    #[serde(default)]
    pub true_gas_v_kms: Option<f64>,
    /// Optional synthetic gas dispersion $\sigma_{\mathrm{gas}}$ (km/s).
    #[serde(default)]
    pub true_gas_sigma_kms: Option<f64>,
    /// Optional scale multiplier for synthetic gas emission lines (default 1.0).
    #[serde(default)]
    pub gas_scale: Option<f64>,
    /// Continuum signal-to-noise ratio per velocity pixel. Set to `0.0` or `>= 1e6` for noiseless.
    #[serde(default)]
    pub snr: Option<f64>,
    /// Deterministic PRNG seed for synthetic photon noise.
    #[serde(default)]
    pub seed: Option<u64>,
    /// Additive Legendre polynomial degree (`-1` disables additive polynomial; `0..=6`).
    #[serde(default)]
    pub degree: Option<i32>,
    /// Multiplicative Legendre polynomial degree (`0` disables multiplicative polynomial; `0..=6`).
    #[serde(default)]
    pub mdegree: Option<usize>,
    /// Whether to include simultaneous nebular emission-line templates in the fit (default `true`).
    #[serde(default)]
    pub fit_gas: Option<bool>,
    /// Whether to tie gas $(V_{\mathrm{gas}}, \sigma_{\mathrm{gas}})$ to stellar $(V, \sigma)$
    /// (default `false` — fit independent gas kinematics).
    #[serde(default)]
    pub tie_gas_kinematics: Option<bool>,
    /// Whether to fit $h_3$ and $h_4$ (4 moments) vs Gaussian-only $(V, \sigma)$ (2 moments).
    /// Defaults to `true` (4 moments).
    #[serde(default)]
    pub fit_moments_4: Option<bool>,
    /// Velocity scale $\Delta v$ (km/s) on the log-rebinned grid. Defaults to `65.0`.
    #[serde(default)]
    pub velscale_kms: Option<f64>,
    /// Optional user-provided spectrum: rest-frame wavelengths (Å), must be strictly ascending.
    #[serde(default)]
    pub wavelength_a: Option<Vec<f64>>,
    /// Optional user-provided flux array matching `wavelength_a`.
    #[serde(default)]
    pub flux: Option<Vec<f64>>,
    /// Optional user-provided 1-sigma flux uncertainties matching `wavelength_a`.
    #[serde(default)]
    pub flux_err: Option<Vec<f64>>,
    /// Execution engine selection: `"auto"` (use upstream Python `ppxf` if installed, else
    /// Analytical Preview), `"upstream"` (require upstream Python `ppxf`), or `"preview"`
    /// (force built-in Rust Analytical Preview).
    #[serde(default)]
    pub engine_mode: Option<String>,
}

impl Default for PpxfFitRequest {
    fn default() -> Self {
        Self {
            preset: Some("star_forming_spiral".to_string()),
            true_v_kms: None,
            true_sigma_kms: None,
            true_h3: None,
            true_h4: None,
            true_gas_v_kms: None,
            true_gas_sigma_kms: None,
            gas_scale: None,
            snr: Some(45.0),
            seed: Some(42),
            degree: Some(2),
            mdegree: Some(2),
            fit_gas: Some(true),
            tie_gas_kinematics: Some(false),
            fit_moments_4: Some(true),
            velscale_kms: Some(DEFAULT_VELSCALE_KMS),
            wavelength_a: None,
            flux: None,
            flux_err: None,
            engine_mode: None,
        }
    }
}

/// Fitted stellar LOSVD kinematics with formal $1\sigma$ uncertainties.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PpxfStellarKinematics {
    pub v_kms: f64,
    pub v_err_kms: f64,
    pub sigma_kms: f64,
    pub sigma_err_kms: f64,
    pub h3: f64,
    pub h3_err: f64,
    pub h4: f64,
    pub h4_err: f64,
}

/// Fitted gas kinematics.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PpxfGasKinematics {
    pub v_kms: f64,
    pub v_err_kms: f64,
    pub sigma_kms: f64,
    pub sigma_err_kms: f64,
    pub tied_to_stars: bool,
}

/// Recovered emission-line flux entry.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PpxfEmissionLineResult {
    pub id: String,
    pub label: String,
    pub rest_wavelength_a: f64,
    pub amplitude: f64,
    pub integrated_flux: f64,
    pub flux_err: f64,
    pub snr: f64,
    pub equivalent_width_a: f64,
}

/// Stellar population template weight entry.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PpxfTemplateWeight {
    pub id: String,
    pub label: String,
    pub age_gyr: f64,
    pub metallicity_mh: f64,
    pub weight: f64,
    pub light_fraction: f64,
}

/// LOSVD profile sample for plotting $\mathcal{L}(v)$.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LosvdSample {
    pub v_kms: f64,
    pub losvd: f64,
    pub gaussian_ref: f64,
}

/// Full result returned by `run_ppxf_fit` and `POST /api/toolkits/ppxf/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PpxfFitResult {
    pub engine_mode: String,
    pub engine_label: String,
    #[serde(default)]
    pub upstream_version: Option<String>,
    #[serde(default)]
    pub env_group: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fallback_reason: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
    pub preset_id: String,
    pub preset_label: String,
    pub velscale_kms: f64,
    pub n_pixels: usize,
    pub degree: i32,
    pub mdegree: usize,
    pub fit_gas: bool,
    pub stellar: PpxfStellarKinematics,
    pub gas: PpxfGasKinematics,
    pub chi2: f64,
    pub dof: usize,
    pub reduced_chi2: f64,
    pub rms_residual: f64,
    pub iterations: usize,
    pub converged: bool,
    pub wavelength_a: Vec<f64>,
    pub data_flux: Vec<f64>,
    pub flux_err: Vec<f64>,
    pub best_fit: Vec<f64>,
    pub stellar_component: Vec<f64>,
    pub gas_component: Vec<f64>,
    pub residual: Vec<f64>,
    pub emission_lines: Vec<PpxfEmissionLineResult>,
    pub template_weights: Vec<PpxfTemplateWeight>,
    pub losvd_profile: Vec<LosvdSample>,
    pub features: Vec<AbsorptionFeatureSpec>,
    pub truth: Option<PpxfSyntheticTruth>,
    pub run_ppxf_py: String,
    pub bibtex: String,
    pub elapsed_ms: f64,
}

/// Evaluate Legendre polynomial $P_n(x)$ for $x \in [-1, 1]$ via Bonnet's three-term recurrence.
#[inline]
pub fn legendre_p(n: usize, x: f64) -> f64 {
    match n {
        0 => 1.0,
        1 => x,
        _ => {
            let mut p_prev = 1.0;
            let mut p_curr = x;
            for k in 2..=n {
                let kf = k as f64;
                let p_next = ((2.0 * kf - 1.0) * x * p_curr - (kf - 1.0) * p_prev) / kf;
                p_prev = p_curr;
                p_curr = p_next;
            }
            p_curr
        }
    }
}

/// Evaluate the Gauss-Hermite LOSVD $\mathcal{L}(v; V, \sigma, h_3, h_4)$
const INV_SQRT_2PI: f64 = 0.398_942_280_401_432_7; // 1 / sqrt(2 * pi)
const INV_SQRT_3: f64 = 0.577_350_269_189_625_7; // 1 / sqrt(3)
const INV_SQRT_24: f64 = 0.204_124_145_231_931_5; // 1 / sqrt(24)

/// (van der Marel & Franx 1993, eq. 5-6; Cappellari 2017, eq. 2).
#[inline]
pub fn gauss_hermite_losvd(v: f64, vel: f64, sigma: f64, h3: f64, h4: f64) -> f64 {
    let s = sigma.max(1.0);
    let inv_s = 1.0 / s;
    let y = (v - vel) * inv_s;
    let y2 = y * y;
    let gauss = (-0.5 * y2).exp() * (INV_SQRT_2PI * inv_s);
    // Orthonormalized Hermite polynomials H3 and H4 (van der Marel & Franx 1993)
    let h3_poly = y * (2.0 * y2 - 3.0) * INV_SQRT_3;
    let h4_poly = (4.0 * y2 * y2 - 12.0 * y2 + 3.0) * INV_SQRT_24;
    gauss * (1.0 + h3 * h3_poly + h4 * h4_poly)
}

/// Build a discrete, flux-conserving Gauss-Hermite convolution kernel on a velocity grid
/// with pixel spacing `velscale_kms`, using 5-point sub-pixel midpoint quadrature per pixel
/// so narrow dispersions remain smooth and accurate.
pub fn build_losvd_kernel(
    velscale_kms: f64,
    vel: f64,
    sigma: f64,
    h3: f64,
    h4: f64,
) -> (Vec<f64>, isize) {
    let s = sigma.max(5.0);
    let inv_s = 1.0 / s;
    let half_v = vel.abs() + 5.0 * s + 2.0 * velscale_kms;
    let half_px = ((half_v / velscale_kms).ceil() as isize).clamp(8, 180);
    let len = (2 * half_px + 1) as usize;
    let mut kernel = vec![0.0_f64; len];
    const SUB: usize = 5;
    const SUB_FRACS: [f64; SUB] = [-0.4, -0.2, 0.0, 0.2, 0.4];
    let dv_sub = velscale_kms * (1.0 / SUB as f64);
    let norm_pref = INV_SQRT_2PI * inv_s * dv_sub;
    let h3_c = h3 * INV_SQRT_3;
    let h4_c = h4 * INV_SQRT_24;
    let sub_dy: [f64; SUB] = [
        SUB_FRACS[0] * velscale_kms * inv_s,
        SUB_FRACS[1] * velscale_kms * inv_s,
        SUB_FRACS[2] * velscale_kms * inv_s,
        SUB_FRACS[3] * velscale_kms * inv_s,
        SUB_FRACS[4] * velscale_kms * inv_s,
    ];
    let step_y = velscale_kms * inv_s;

    let mut sum = 0.0;
    for (idx, slot) in kernel.iter_mut().enumerate() {
        let offset = idx as isize - half_px;
        let y_center = (offset as f64) * step_y - vel * inv_s;
        let mut acc = 0.0;
        for &dy in &sub_dy {
            let y = y_center + dy;
            let y2 = y * y;
            let h3_term = h3_c * (y * (2.0 * y2 - 3.0));
            let h4_term = h4_c * (4.0 * y2 * y2 - 12.0 * y2 + 3.0);
            acc += (-0.5 * y2).exp() * (1.0 + h3_term + h4_term);
        }
        let val = acc * norm_pref;
        *slot = val;
        sum += val;
    }

    if sum.abs() > 1e-12 {
        let inv_sum = 1.0 / sum;
        for val in &mut kernel {
            *val *= inv_sum;
        }
    }
    (kernel, half_px)
}

/// Convolve a log-rebinned 1D spectrum with a centered discrete LOSVD kernel.
/// Edge pixels are clamped to boundary values to prevent zero-padding edge drops.
pub fn convolve_losvd(spectrum: &[f64], kernel: &[f64], half_px: isize) -> Vec<f64> {
    let n = spectrum.len();
    let mut out = vec![0.0_f64; n];
    if n == 0 || kernel.is_empty() {
        return out;
    }
    let n_isize = n as isize;
    let k_len = kernel.len();
    let k_rev: Vec<f64> = kernel.iter().copied().rev().collect();

    // Interior range where every tap src = i + half_px - k_idx lies in [0, n - 1]
    let min_i = ((k_len as isize - 1 - half_px).max(0) as usize).min(n);
    let max_i = ((n_isize - half_px).max(0) as usize).min(n);
    let interior_end = max_i.max(min_i);

    for (i, dst) in out[..min_i].iter_mut().enumerate() {
        let i_isize = i as isize;
        let mut acc = 0.0;
        for (k_idx, &w) in kernel.iter().enumerate() {
            let lag = k_idx as isize - half_px;
            let src = (i_isize - lag).clamp(0, n_isize - 1) as usize;
            acc += spectrum[src] * w;
        }
        *dst = acc;
    }

    if min_i < interior_end {
        let shift = (k_len as isize - 1) - half_px;
        for (idx, dst) in out[min_i..interior_end].iter_mut().enumerate() {
            let i = min_i + idx;
            let start = (i as isize - shift) as usize;
            let src_slice = &spectrum[start..start + k_len];
            let mut acc = 0.0;
            for (&s, &w) in src_slice.iter().zip(k_rev.iter()) {
                acc += s * w;
            }
            *dst = acc;
        }
    }

    for (idx, dst) in out[interior_end..n].iter_mut().enumerate() {
        let i_isize = (interior_end + idx) as isize;
        let mut acc = 0.0;
        for (k_idx, &w) in kernel.iter().enumerate() {
            let lag = k_idx as isize - half_px;
            let src = (i_isize - lag).clamp(0, n_isize - 1) as usize;
            acc += spectrum[src] * w;
        }
        *dst = acc;
    }
    out
}

/// Build a log-rebinned wavelength grid with constant velocity spacing `velscale_kms`.
pub fn build_log_wavelength_grid(
    lambda_min_a: f64,
    lambda_max_a: f64,
    velscale_kms: f64,
) -> Vec<f64> {
    let dln = velscale_kms / C_KMS;
    let ln_min = lambda_min_a.ln();
    let ln_max = lambda_max_a.ln();
    let n = (((ln_max - ln_min) / dln).floor() as usize).max(16) + 1;
    let step = dln.exp();
    let mut grid = Vec::with_capacity(n);
    let mut cur = lambda_min_a;
    for _ in 0..n {
        grid.push(cur);
        cur *= step;
    }
    grid
}

/// Metadata for the 3 built-in synthetic SSP templates.
struct SspTemplateMeta {
    id: &'static str,
    label: &'static str,
    age_gyr: f64,
    metallicity_mh: f64,
    slope: f64,
    d4000_drop: f64,
    /// Absorption depths for:
    /// `[CaK, CaH, Hdelta, Gband, Hgamma, Hbeta, MgB1, MgB2, MgB3, Fe5270, Fe5335, NaD1, NaD2, Halpha]`
    depths: [f64; 14],
}

const SSP_TEMPLATES: [SspTemplateMeta; 3] = [
    SspTemplateMeta {
        id: "ssp_young_0p5gyr",
        label: "Young SSP (0.5 Gyr, [M/H] = 0.0)",
        age_gyr: 0.5,
        metallicity_mh: 0.0,
        slope: -0.95,
        d4000_drop: 0.14,
        depths: [
            0.18, 0.30, 0.34, 0.06, 0.32, 0.36, 0.06, 0.08, 0.06, 0.05, 0.04, 0.06, 0.05, 0.28,
        ],
    },
    SspTemplateMeta {
        id: "ssp_interm_3gyr",
        label: "Intermediate SSP (3.0 Gyr, [M/H] = 0.0)",
        age_gyr: 3.0,
        metallicity_mh: 0.0,
        slope: -0.15,
        d4000_drop: 0.30,
        depths: [
            0.40, 0.38, 0.18, 0.22, 0.16, 0.18, 0.16, 0.19, 0.15, 0.14, 0.11, 0.16, 0.13, 0.14,
        ],
    },
    SspTemplateMeta {
        id: "ssp_old_11gyr",
        label: "Old Metal-Rich SSP (11.0 Gyr, [M/H] = +0.2)",
        age_gyr: 11.0,
        metallicity_mh: 0.2,
        slope: 0.55,
        d4000_drop: 0.46,
        depths: [
            0.58, 0.50, 0.08, 0.36, 0.08, 0.10, 0.28, 0.33, 0.26, 0.24, 0.19, 0.30, 0.24, 0.08,
        ],
    },
];

/// Rest wavelengths (Å) and intrinsic velocity widths (km/s) of the 14 stellar absorption lines.
const ABSORPTION_LINES: [(f64, f64); 14] = [
    (3933.66, 95.0),  // Ca II K
    (3968.47, 95.0),  // Ca II H + H-epsilon
    (4101.74, 110.0), // H-delta
    (4304.40, 125.0), // G-band (CH)
    (4340.47, 105.0), // H-gamma
    (4861.33, 100.0), // H-beta
    (5167.32, 65.0),  // Mg b 1
    (5172.68, 65.0),  // Mg b 2
    (5183.60, 65.0),  // Mg b 3
    (5270.00, 75.0),  // Fe5270
    (5335.00, 75.0),  // Fe5335
    (5889.95, 65.0),  // Na D1
    (5895.92, 65.0),  // Na D2
    (6562.80, 95.0),  // H-alpha
];

/// Build the 3 synthetic stellar continuum templates on the given wavelength grid (Å).
/// Each template is normalized to mean flux 1.0 over the grid.
pub fn build_stellar_templates(wavelength_a: &[f64]) -> Vec<Vec<f64>> {
    let n = wavelength_a.len();
    let n_t = SSP_TEMPLATES.len();
    let mut templates: Vec<Vec<f64>> = (0..n_t).map(|_| Vec::with_capacity(n)).collect();
    let mut mean_accs = [0.0_f64; 3];

    let ln_5000 = 5000.0_f64.ln();
    let inv_45 = 1.0 / 45.0;
    let line_precomp: [(f64, f64, f64); 14] = std::array::from_fn(|j| {
        let (lam0, sig_int) = ABSORPTION_LINES[j];
        (lam0.ln(), 1.0 / sig_int, 6.0 * sig_int)
    });

    for &lam in wavelength_a {
        let ln_lam = lam.ln();
        let ln_ratio = ln_lam - ln_5000;
        let one_minus_break = 1.0 - 1.0 / (1.0 + (-(lam - 4000.0) * inv_45).exp());

        // Evaluate the 14 line Gaussians once per pixel and reuse across all 3 SSP templates
        let mut active_lines = [(0usize, 0.0_f64); 14];
        let mut n_active = 0usize;
        for (j, &(ln_lam0, inv_sig, cut)) in line_precomp.iter().enumerate() {
            let dv = C_KMS * (ln_lam - ln_lam0);
            if dv.abs() < cut {
                let arg = dv * inv_sig;
                active_lines[n_active] = (j, (-0.5 * arg * arg).exp());
                n_active += 1;
            }
        }

        for (t_idx, meta) in SSP_TEMPLATES.iter().enumerate() {
            let cont = (ln_ratio * meta.slope).exp() * (1.0 - meta.d4000_drop * one_minus_break);
            let mut trans = 1.0;
            for &(j, gauss) in &active_lines[..n_active] {
                trans *= 1.0 - meta.depths[j] * gauss;
            }
            let val = (cont * trans).max(0.02);
            templates[t_idx].push(val);
            mean_accs[t_idx] += val;
        }
    }

    let inv_n = 1.0 / (n.max(1) as f64);
    for (t_idx, spec) in templates.iter_mut().enumerate() {
        let inv_mean = 1.0 / (mean_accs[t_idx] * inv_n).max(1e-9);
        for v in spec.iter_mut() {
            *v *= inv_mean;
        }
    }
    templates
}

/// `(wavelengths, templates)` reaching 8% past both ends of the spectrum, for pPXF to shift and broaden: the mock
/// spectrum was made with these, and a fit with other templates turns their mismatch into velocity dispersion.
pub fn stellar_templates_for_upstream(prepared: &PreparedPpxfInput) -> (Vec<f64>, Vec<Vec<f64>>) {
    let (first, last) = (prepared.wavelength_a[0], prepared.wavelength_a[prepared.wavelength_a.len() - 1]);
    let step = prepared.velscale_kms / C_KMS;
    let n = (((last / first).ln() + 0.16) / step).ceil() as usize;
    let wave: Vec<f64> = (0..=n).map(|i| first * (-0.08 + i as f64 * step).exp()).collect();
    let templates = build_stellar_templates(&wave);
    (wave, templates)
}

/// Build the 6 nebular emission-line basis vectors on `wavelength_a` for gas kinematics
/// `(gas_v_kms, gas_sigma_kms)`. Each group is scaled so unit weight corresponds to peak
/// amplitude 1.0 on its primary line.
pub fn build_gas_templates(
    wavelength_a: &[f64],
    gas_v_kms: f64,
    gas_sigma_kms: f64,
    velscale_kms: f64,
) -> Vec<Vec<f64>> {
    let s = gas_sigma_kms.max(10.0);
    let inv_s = 1.0 / s;
    let mut templates = Vec::with_capacity(EMISSION_GROUPS.len());
    const SUB: usize = 5;
    const INV_SUB: f64 = 1.0 / SUB as f64;
    const SUB_FRACS: [f64; SUB] = [-0.4, -0.2, 0.0, 0.2, 0.4];
    let sub_dv: [f64; SUB] = [
        SUB_FRACS[0] * velscale_kms,
        SUB_FRACS[1] * velscale_kms,
        SUB_FRACS[2] * velscale_kms,
        SUB_FRACS[3] * velscale_kms,
        SUB_FRACS[4] * velscale_kms,
    ];
    let dv_cut = 6.0 * s + 2.0 * velscale_kms;
    let is_sorted = wavelength_a.windows(2).all(|w| w[0] <= w[1]);
    let inv_c = 1.0 / C_KMS;

    for group in EMISSION_GROUPS {
        let mut col = vec![0.0_f64; wavelength_a.len()];
        for &(lam0, rel_amp) in group.components {
            let ln_lam0 = lam0.ln();
            let scale = rel_amp * INV_SUB;
            if is_sorted {
                let lam_lo = (ln_lam0 + (gas_v_kms - dv_cut) * inv_c).exp();
                let lam_hi = (ln_lam0 + (gas_v_kms + dv_cut) * inv_c).exp();
                let i_lo = wavelength_a.partition_point(|&lam| lam < lam_lo);
                let i_hi = wavelength_a.partition_point(|&lam| lam <= lam_hi);
                for i in i_lo..i_hi {
                    let dv_center = C_KMS * (wavelength_a[i].ln() - ln_lam0) - gas_v_kms;
                    if dv_center.abs() < dv_cut {
                        let mut acc = 0.0;
                        for &sdv in &sub_dv {
                            let y = (dv_center + sdv) * inv_s;
                            acc += (-0.5 * y * y).exp();
                        }
                        col[i] += scale * acc;
                    }
                }
            } else {
                for (i, &lam) in wavelength_a.iter().enumerate() {
                    let dv_center = C_KMS * (lam.ln() - ln_lam0) - gas_v_kms;
                    if dv_center.abs() < dv_cut {
                        let mut acc = 0.0;
                        for &sdv in &sub_dv {
                            let y = (dv_center + sdv) * inv_s;
                            acc += (-0.5 * y * y).exp();
                        }
                        col[i] += scale * acc;
                    }
                }
            }
        }
        templates.push(col);
    }
    templates
}

/// Deterministic xorshift64* + Box-Muller Gaussian PRNG for reproducible mock spectra.
struct DeterministicRng {
    state: u64,
}

impl DeterministicRng {
    fn new(seed: u64) -> Self {
        Self {
            state: seed.wrapping_add(0x9E37_79B9_7F4A_7C15).max(1),
        }
    }

    fn next_u64(&mut self) -> u64 {
        let mut x = self.state;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.state = x;
        x.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }

    fn next_f64(&mut self) -> f64 {
        let u = (self.next_u64() >> 11) as f64 / ((1u64 << 53) as f64);
        u.clamp(1e-12, 1.0 - 1e-12)
    }

    fn next_gaussian(&mut self) -> f64 {
        let u1 = self.next_f64();
        let u2 = self.next_f64();
        (-2.0 * u1.ln()).sqrt() * (2.0 * std::f64::consts::PI * u2).cos()
    }
}

/// Generate a synthetic galaxy spectrum with known stellar LOSVD, gas emission, and polynomials.
pub fn synthesize_ppxf_spectrum(
    wavelength_a: &[f64],
    velscale_kms: f64,
    truth: &PpxfSyntheticTruth,
    snr: f64,
    seed: u64,
) -> (Vec<f64>, Vec<f64>) {
    let n = wavelength_a.len();
    let templates = build_stellar_templates(wavelength_a);
    let (kernel, half_px) = build_losvd_kernel(
        velscale_kms,
        truth.v_kms,
        truth.sigma_kms,
        truth.h3,
        truth.h4,
    );

    let mut stellar = vec![0.0_f64; n];
    for (t_idx, tmpl) in templates.iter().enumerate() {
        let w = truth.template_weights.get(t_idx).copied().unwrap_or(0.0);
        if w.abs() > 1e-12 {
            let conv = convolve_losvd(tmpl, &kernel, half_px);
            for i in 0..n {
                stellar[i] += w * conv[i];
            }
        }
    }

    let lam_min = wavelength_a.first().copied().unwrap_or(DEFAULT_LAMBDA_MIN_A);
    let lam_max = wavelength_a.last().copied().unwrap_or(DEFAULT_LAMBDA_MAX_A);
    let span = (lam_max - lam_min).max(1.0);

    // Apply multiplicative and additive Legendre polynomials
    let mut flux = vec![0.0_f64; n];
    for i in 0..n {
        let x = 2.0 * (wavelength_a[i] - lam_min) / span - 1.0;
        let mut mult = 1.0;
        for (idx, &b) in truth.mult_poly.iter().enumerate() {
            mult += b * legendre_p(idx + 1, x);
        }
        let mut add = 0.0;
        for (j, &a) in truth.add_poly.iter().enumerate() {
            add += a * legendre_p(j, x);
        }
        flux[i] = stellar[i] * mult.max(0.2) + add;
    }

    // Add nebular emission lines
    let gas_templates = build_gas_templates(
        wavelength_a,
        truth.gas_v_kms,
        truth.gas_sigma_kms,
        velscale_kms,
    );
    for (g_idx, g_col) in gas_templates.iter().enumerate() {
        let amp = truth.gas_amplitudes.get(g_idx).copied().unwrap_or(0.0);
        if amp > 0.0 {
            for i in 0..n {
                flux[i] += amp * g_col[i];
            }
        }
    }

    let mean_flux = (flux.iter().sum::<f64>() / n.max(1) as f64).abs().max(0.1);
    let noiseless = snr <= 0.0 || snr >= 1e6;
    let sigma_noise = if noiseless {
        mean_flux * 1e-4
    } else {
        mean_flux / snr.max(1.0)
    };
    let flux_err = vec![sigma_noise; n];

    if !noiseless {
        let mut rng = DeterministicRng::new(seed);
        for f in &mut flux {
            *f += sigma_noise * rng.next_gaussian();
        }
    }

    (flux, flux_err)
}

/// Solve a small dense linear system $A x = b$ via Gaussian elimination with partial pivoting.
fn solve_linear_system(a: Vec<Vec<f64>>, b: Vec<f64>) -> Option<Vec<f64>> {
    crate::math_util::solve_linear_system_with_tol(a, b, 1.0e-14, true)
}

/// Invert a small symmetric positive-definite matrix using Gaussian elimination with pivoting.
fn invert_matrix(mat: &[Vec<f64>]) -> Option<Vec<Vec<f64>>> {
    let n = mat.len();
    let mut inv = vec![vec![0.0_f64; n]; n];
    for col in 0..n {
        let mut rhs = vec![0.0_f64; n];
        rhs[col] = 1.0;
        let sol = solve_linear_system(mat.to_vec(), rhs)?;
        for r in 0..n {
            inv[r][col] = sol[r];
        }
    }
    Some(inv)
}

/// Solve a small dense linear system $A x = b$ in-place on flat row-major storage `a` (`n x n`)
/// and `b` (`n`), writing the solution into `x` (`n`). Zero heap allocations.
fn solve_linear_flat(a: &mut [f64], b: &mut [f64], n: usize, x: &mut [f64]) -> bool {
    if n == 0 {
        return true;
    }
    for col in 0..n {
        let mut pivot_row = col;
        let mut max_val = a[col * n + col].abs();
        if !max_val.is_finite() {
            return false;
        }
        for r in (col + 1)..n {
            let v = a[r * n + col].abs();
            if !v.is_finite() {
                return false;
            }
            if v > max_val {
                max_val = v;
                pivot_row = r;
            }
        }
        if max_val < 1e-14 || !max_val.is_finite() {
            return false;
        }
        if pivot_row != col {
            for c in col..n {
                a.swap(col * n + c, pivot_row * n + c);
            }
            b.swap(col, pivot_row);
        }
        let pivot = a[col * n + col];
        for r in (col + 1)..n {
            let factor = a[r * n + col] / pivot;
            if !factor.is_finite() {
                return false;
            }
            if factor.abs() > 0.0 {
                let r_off = r * n;
                let c_off = col * n;
                for c in col..n {
                    a[r_off + c] -= factor * a[c_off + c];
                }
                b[r] -= factor * b[col];
            }
        }
    }
    for r in (0..n).rev() {
        let mut sum = b[r];
        let r_off = r * n;
        for c in (r + 1)..n {
            sum -= a[r_off + c] * x[c];
        }
        let val = sum / a[r_off + r];
        if !val.is_finite() {
            return false;
        }
        x[r] = val;
    }
    true
}

/// Reusable scratch buffers for `solve_bounded_wls_slices` to eliminate per-call allocations.
#[derive(Default)]
struct WlsScratch {
    h: Vec<f64>,
    g: Vec<f64>,
    sub_h: Vec<f64>,
    sub_g: Vec<f64>,
    sol: Vec<f64>,
    active: Vec<bool>,
    free_idx: Vec<usize>,
}

/// Solve weighted linear least squares $\min_w \|W^{1/2}(A w - y)\|_2^2$ subject to
/// $w_j \ge 0$ for columns where `non_neg[j] == true` using borrowed column slices `&[&[f64]]`,
/// precomputed `inv_var` (`inv_err[i]^2`), and reusable flat scratch storage.
fn solve_bounded_wls_slices(
    cols: &[&[f64]],
    y: &[f64],
    inv_var: &[f64],
    non_neg: &[bool],
    scratch: &mut WlsScratch,
    weights: &mut Vec<f64>,
) {
    let m = cols.len();
    weights.clear();
    weights.resize(m, 0.0);
    if m == 0 {
        return;
    }
    let n = y.len();

    scratch.h.clear();
    scratch.h.resize(m * m, 0.0);
    scratch.g.clear();
    scratch.g.resize(m, 0.0);

    // Precompute normal matrix H = A^T W A and RHS g = A^T W y using precomputed inv_var
    for j in 0..m {
        let cj = cols[j];
        let mut gj = 0.0;
        for i in 0..n {
            gj += cj[i] * y[i] * inv_var[i];
        }
        scratch.g[j] = gj;
        for k in j..m {
            let ck = cols[k];
            let mut hjk = 0.0;
            for i in 0..n {
                hjk += cj[i] * ck[i] * inv_var[i];
            }
            scratch.h[j * m + k] = hjk;
            scratch.h[k * m + j] = hjk;
        }
        // Tiny Tikhonov floor for numerical stability
        scratch.h[j * m + j] += 1e-12;
    }

    scratch.active.clear();
    scratch.active.resize(m, true);

    for _iter in 0..(2 * m + 4) {
        scratch.free_idx.clear();
        for j in 0..m {
            if scratch.active[j] {
                scratch.free_idx.push(j);
            }
        }
        if scratch.free_idx.is_empty() {
            weights.fill(0.0);
            break;
        }
        let nf = scratch.free_idx.len();
        scratch.sub_h.clear();
        scratch.sub_h.resize(nf * nf, 0.0);
        scratch.sub_g.clear();
        scratch.sub_g.resize(nf, 0.0);
        scratch.sol.clear();
        scratch.sol.resize(nf, 0.0);

        for (ri, &r) in scratch.free_idx.iter().enumerate() {
            scratch.sub_g[ri] = scratch.g[r];
            let r_off = ri * nf;
            let hr_off = r * m;
            for (ci, &c) in scratch.free_idx.iter().enumerate() {
                scratch.sub_h[r_off + ci] = scratch.h[hr_off + c];
            }
        }

        let solved = solve_linear_flat(
            &mut scratch.sub_h,
            &mut scratch.sub_g,
            nf,
            &mut scratch.sol,
        );
        if !solved {
            // Retry with stronger ridge regularization
            for (ri, &r) in scratch.free_idx.iter().enumerate() {
                scratch.sub_g[ri] = scratch.g[r];
                let r_off = ri * nf;
                let hr_off = r * m;
                for (ci, &c) in scratch.free_idx.iter().enumerate() {
                    scratch.sub_h[r_off + ci] =
                        scratch.h[hr_off + c] + if ri == ci { 1e-6 } else { 0.0 };
                }
            }
            if !solve_linear_flat(
                &mut scratch.sub_h,
                &mut scratch.sub_g,
                nf,
                &mut scratch.sol,
            ) {
                scratch.sol.fill(0.0);
            }
        }

        weights.fill(0.0);
        for (&idx, &val) in scratch.free_idx.iter().zip(scratch.sol.iter()) {
            weights[idx] = val;
        }

        // Check for violated non-negativity constraints; clamp the most negative variable
        let mut worst_idx = None;
        let mut worst_val = -1e-12;
        for &idx in &scratch.free_idx {
            if non_neg[idx] && weights[idx] < worst_val {
                worst_val = weights[idx];
                worst_idx = Some(idx);
            }
        }
        if let Some(bad) = worst_idx {
            scratch.active[bad] = false;
            weights[bad] = 0.0;
        } else {
            break;
        }
    }

    for j in 0..m {
        if non_neg[j] && weights[j] < 0.0 {
            weights[j] = 0.0;
        }
    }
}

/// Output of evaluating the Variable-Projection linear subproblem at given nonlinear parameters.
struct VarProEval {
    best_fit: Vec<f64>,
    stellar_component: Vec<f64>,
    gas_component: Vec<f64>,
    weighted_residuals: Vec<f64>,
    chi2: f64,
    stellar_weights: Vec<f64>,
    gas_weights: Vec<f64>,
    gas_weight_errs: Vec<f64>,
}

struct LinearEvalContext<'a> {
    wavelength_a: &'a [f64],
    data_flux: &'a [f64],
    inv_err: &'a [f64],
    inv_var: &'a [f64],
    stellar_templates: &'a [Vec<f64>],
    add_basis: &'a [Vec<f64>],
    mult_basis: &'a [Vec<f64>],
    velscale_kms: f64,
    fit_gas: bool,
}

/// Reusable per-thread scratch storage for lightweight VarPro evaluations.
#[derive(Default)]
struct VarProScratch {
    mult_poly: Vec<f64>,
    scaled_stars: Vec<f64>,
    non_neg: Vec<bool>,
    weights: Vec<f64>,
    wls: WlsScratch,
}

/// Build convolved stellar templates for given LOSVD kinematics.
fn build_conv_stars(
    ctx: &LinearEvalContext<'_>,
    vel: f64,
    sigma: f64,
    h3: f64,
    h4: f64,
) -> Vec<Vec<f64>> {
    let (kernel, half_px) = build_losvd_kernel(ctx.velscale_kms, vel, sigma, h3, h4);
    ctx.stellar_templates
        .iter()
        .map(|t| convolve_losvd(t, &kernel, half_px))
        .collect()
}

/// Lightweight VarPro evaluation returning only `chi2` (and optionally writing `weighted_residuals`
/// into `out_residuals`). Reuses `cached_conv_stars` and `cached_gas_templates` when provided and
/// avoids cloning templates or allocating output component vectors.
#[allow(clippy::too_many_arguments)]
fn evaluate_varpro_light(
    ctx: &LinearEvalContext<'_>,
    vel: f64,
    sigma: f64,
    h3: f64,
    h4: f64,
    gas_v: f64,
    gas_sigma: f64,
    mult_coeffs: &[f64],
    cached_conv_stars: Option<&[Vec<f64>]>,
    cached_gas_templates: Option<&[Vec<f64>]>,
    scratch: &mut VarProScratch,
    out_residuals: Option<&mut [f64]>,
) -> f64 {
    let n = ctx.wavelength_a.len();
    let n_star = ctx.stellar_templates.len();
    let n_add = ctx.add_basis.len();

    let owned_stars: Vec<Vec<f64>>;
    let conv_stars: &[Vec<f64>] = match cached_conv_stars {
        Some(cs) => cs,
        None => {
            owned_stars = build_conv_stars(ctx, vel, sigma, h3, h4);
            &owned_stars
        }
    };

    let owned_gas: Vec<Vec<f64>>;
    let gas_templates: &[Vec<f64>] = if ctx.fit_gas {
        match cached_gas_templates {
            Some(gt) => gt,
            None => {
                owned_gas = build_gas_templates(ctx.wavelength_a, gas_v, gas_sigma, ctx.velscale_kms);
                &owned_gas
            }
        }
    } else {
        &[]
    };
    let n_gas = gas_templates.len();

    scratch.mult_poly.clear();
    scratch.mult_poly.resize(n, 1.0);
    let mut has_mult = false;
    for (l, &b) in mult_coeffs.iter().enumerate() {
        if b.abs() > 0.0 {
            if let Some(mb) = ctx.mult_basis.get(l) {
                has_mult = true;
                for i in 0..n {
                    scratch.mult_poly[i] += b * mb[i];
                }
            }
        }
    }
    if has_mult {
        for m in &mut scratch.mult_poly {
            *m = m.clamp(0.2, 3.0);
        }
    }

    let total_cols = n_star + n_gas + n_add;
    scratch.non_neg.clear();
    scratch.non_neg.reserve(total_cols);
    let mut cols: Vec<&[f64]> = Vec::with_capacity(total_cols);

    if has_mult {
        scratch.scaled_stars.clear();
        scratch.scaled_stars.resize(n_star * n, 0.0);
        for (k, s_col) in conv_stars.iter().enumerate() {
            let dst = &mut scratch.scaled_stars[k * n..(k + 1) * n];
            for i in 0..n {
                dst[i] = s_col[i] * scratch.mult_poly[i];
            }
            scratch.non_neg.push(true);
        }
        for k in 0..n_star {
            cols.push(&scratch.scaled_stars[k * n..(k + 1) * n]);
        }
    } else {
        for s_col in conv_stars {
            cols.push(s_col.as_slice());
            scratch.non_neg.push(true);
        }
    }
    for g_col in gas_templates {
        cols.push(g_col.as_slice());
        scratch.non_neg.push(true);
    }
    for a_col in ctx.add_basis {
        cols.push(a_col.as_slice());
        scratch.non_neg.push(false);
    }

    solve_bounded_wls_slices(
        &cols,
        ctx.data_flux,
        ctx.inv_var,
        &scratch.non_neg,
        &mut scratch.wls,
        &mut scratch.weights,
    );

    // Reuse mult_poly as model accumulator (no longer needed after scaled_stars is built)
    scratch.mult_poly.fill(0.0);
    for (c_idx, col) in cols.iter().enumerate() {
        let w = scratch.weights[c_idx];
        if w != 0.0 {
            for (dst, &c_val) in scratch.mult_poly.iter_mut().zip(col.iter()) {
                *dst += w * c_val;
            }
        }
    }

    let mut chi2 = 0.0;
    if let Some(res_out) = out_residuals {
        for i in 0..n {
            let r = (ctx.data_flux[i] - scratch.mult_poly[i]) * ctx.inv_err[i];
            res_out[i] = r;
            chi2 += r * r;
        }
    } else {
        for i in 0..n {
            let r = (ctx.data_flux[i] - scratch.mult_poly[i]) * ctx.inv_err[i];
            chi2 += r * r;
        }
    }
    chi2
}

/// Evaluate the linear VarPro subproblem (stellar template weights, gas line amplitudes,
/// additive Legendre polynomial) at fixed nonlinear kinematics and multiplicative Legendre
/// coefficients (Cappellari 2017, eq. 11).
#[allow(clippy::too_many_arguments)]
fn evaluate_varpro(
    ctx: &LinearEvalContext<'_>,
    vel: f64,
    sigma: f64,
    h3: f64,
    h4: f64,
    gas_v: f64,
    gas_sigma: f64,
    mult_coeffs: &[f64],
) -> VarProEval {
    let n = ctx.wavelength_a.len();
    let n_star = ctx.stellar_templates.len();
    let n_add = ctx.add_basis.len();

    let conv_stars = build_conv_stars(ctx, vel, sigma, h3, h4);
    let gas_templates = if ctx.fit_gas {
        build_gas_templates(ctx.wavelength_a, gas_v, gas_sigma, ctx.velscale_kms)
    } else {
        Vec::new()
    };
    let n_gas = gas_templates.len();

    let mut mult_poly = vec![1.0_f64; n];
    for (l, &b) in mult_coeffs.iter().enumerate() {
        if b.abs() > 0.0 {
            if let Some(mb) = ctx.mult_basis.get(l) {
                for i in 0..n {
                    mult_poly[i] += b * mb[i];
                }
            }
        }
    }
    for m in &mut mult_poly {
        *m = m.clamp(0.2, 3.0);
    }

    // Single exact bounded WLS solve for [stellar_weights (>=0), gas_weights (>=0), add_weights (free)]
    let mut scaled_stars = vec![0.0_f64; n_star * n];
    for (k, s_col) in conv_stars.iter().enumerate() {
        let dst = &mut scaled_stars[k * n..(k + 1) * n];
        for i in 0..n {
            dst[i] = s_col[i] * mult_poly[i];
        }
    }

    let mut cols: Vec<&[f64]> = Vec::with_capacity(n_star + n_gas + n_add);
    let mut non_neg: Vec<bool> = Vec::with_capacity(n_star + n_gas + n_add);
    for k in 0..n_star {
        cols.push(&scaled_stars[k * n..(k + 1) * n]);
        non_neg.push(true);
    }
    for g_col in &gas_templates {
        cols.push(g_col.as_slice());
        non_neg.push(true);
    }
    for a_col in ctx.add_basis {
        cols.push(a_col.as_slice());
        non_neg.push(false);
    }

    let mut wls_scratch = WlsScratch::default();
    let mut w = Vec::new();
    solve_bounded_wls_slices(
        &cols,
        ctx.data_flux,
        ctx.inv_var,
        &non_neg,
        &mut wls_scratch,
        &mut w,
    );
    let stellar_weights = w[0..n_star].to_vec();
    let gas_weights = w[n_star..(n_star + n_gas)].to_vec();
    let add_weights = &w[(n_star + n_gas)..];

    // Reconstruct components and weighted residuals
    let mut stellar_component = vec![0.0_f64; n];
    for (k, s_col) in conv_stars.iter().enumerate() {
        let wk = stellar_weights[k];
        if wk > 0.0 {
            for i in 0..n {
                stellar_component[i] += wk * s_col[i] * mult_poly[i];
            }
        }
    }
    for (j, a_col) in ctx.add_basis.iter().enumerate() {
        let aj = add_weights[j];
        if aj.abs() > 0.0 {
            for i in 0..n {
                stellar_component[i] += aj * a_col[i];
            }
        }
    }

    let mut gas_component = vec![0.0_f64; n];
    let mut gas_weight_errs = vec![0.0_f64; n_gas];
    for (g, g_col) in gas_templates.iter().enumerate() {
        let wg = gas_weights[g];
        let mut fisher_diag = 0.0;
        for i in 0..n {
            gas_component[i] += wg * g_col[i];
            fisher_diag += g_col[i] * g_col[i] * ctx.inv_var[i];
        }
        gas_weight_errs[g] = if fisher_diag > 1e-12 {
            1.0 / fisher_diag.sqrt()
        } else {
            0.0
        };
    }

    let mut best_fit = vec![0.0_f64; n];
    let mut weighted_residuals = vec![0.0_f64; n];
    let mut chi2 = 0.0;
    for i in 0..n {
        let m = stellar_component[i] + gas_component[i];
        best_fit[i] = m;
        let r = (ctx.data_flux[i] - m) * ctx.inv_err[i];
        weighted_residuals[i] = r;
        chi2 += r * r;
    }

    VarProEval {
        best_fit,
        stellar_component,
        gas_component,
        weighted_residuals,
        chi2,
        stellar_weights,
        gas_weights,
        gas_weight_errs,
    }
}

/// Generate a canonical, runnable `run_ppxf.py` script following Cappellari (2017, 2023).
pub fn generate_run_ppxf_script(
    preset_label: &str,
    velscale_kms: f64,
    degree: i32,
    mdegree: usize,
    fit_gas: bool,
    stellar: &PpxfStellarKinematics,
    gas: &PpxfGasKinematics,
) -> String {
    let gas_block = if fit_gas {
        format!(
            "    # Simultaneous nebular emission-line templates ([O II], H-beta, [O III], H-alpha, [N II], [S II])\n\
             \x20   gas_templates, gas_names, line_wave = util.emission_lines(\n\
             \x20       ln_lam_temp, [lam_gal[0], lam_gal[-1]], fwhm_gal\n\
             \x20   )\n\
             \x20   templates = np.column_stack([stars_templates, gas_templates])\n\
             \x20   n_stars = stars_templates.shape[1]\n\
             \x20   n_gas = gas_templates.shape[1]\n\
             \x20   component = [0] * n_stars + [1] * n_gas\n\
             \x20   gas_component = np.array(component) > 0\n\
             \x20   start = [\n\
             \x20       [{:.2}, {:.2}, {:.4}, {:.4}],   # Stellar [V, sigma, h3, h4]\n\
             \x20       [{:.2}, {:.2}],                 # Gas [V_gas, sigma_gas]\n\
             \x20   ]\n\
             \x20   moments = [4, 2]\n",
            stellar.v_kms,
            stellar.sigma_kms,
            stellar.h3,
            stellar.h4,
            gas.v_kms,
            gas.sigma_kms,
        )
    } else {
        format!(
            "    templates = stars_templates\n\
             \x20   component = [0] * stars_templates.shape[1]\n\
             \x20   gas_component = None\n\
             \x20   start = [{:.2}, {:.2}, {:.4}, {:.4}]  # Stellar [V, sigma, h3, h4]\n\
             \x20   moments = 4\n",
            stellar.v_kms, stellar.sigma_kms, stellar.h3, stellar.h4,
        )
    };

    format!(
        r#"#!/usr/bin/env python3
"""Canonical pPXF Full-Spectrum Stellar Kinematics & Gas Fitting Script.

Generated by HaloSight pPXF Studio ({preset_label}).
Reference: Cappellari (2017, MNRAS, 466, 798; 2023, MNRAS, 526, 3273).
"""

import numpy as np
from ppxf.ppxf import ppxf
import ppxf.ppxf_util as util


def run_ppxf_fit(lam_gal, galaxy, noise, stars_templates, ln_lam_temp, fwhm_gal):
    """Run penalized pixel-fitting (pPXF) on a log-rebinned galaxy spectrum."""
    velscale = {velscale_kms:.2}  # km/s per velocity pixel
{gas_block}
    pp = ppxf(
        templates,
        galaxy,
        noise,
        velscale,
        start,
        moments=moments,
        degree={degree},
        mdegree={mdegree},
        component=component,
        gas_component=gas_component,
        lam=lam_gal,
        plot=False,
    )

    print(f"Reduced chi2 = {{pp.chi2:.3f}}")
    if isinstance(pp.sol[0], (list, np.ndarray)):
        v, sig, h3, h4 = pp.sol[0]
        vg, sigg = pp.sol[1]
        print(f"Stars: V = {{v:.2f}} km/s, sigma = {{sig:.2f}} km/s, h3 = {{h3:+.4f}}, h4 = {{h4:+.4f}}")
        print(f"Gas:   V = {{vg:.2f}} km/s, sigma = {{sigg:.2f}} km/s")
    else:
        v, sig, h3, h4 = pp.sol
        print(f"Stars: V = {{v:.2f}} km/s, sigma = {{sig:.2f}} km/s, h3 = {{h3:+.4f}}, h4 = {{h4:+.4f}}")
    return pp


if __name__ == "__main__":
    print("Load your FITS spectrum and MILES/EMILES templates, then call run_ppxf_fit(...).")
"#,
        preset_label = preset_label,
        velscale_kms = velscale_kms,
        gas_block = gas_block,
        degree = degree,
        mdegree = mdegree,
    )
}

/// Canonical ADS BibTeX entries for pPXF (Cappellari 2023, 2017).
pub fn format_ppxf_bibtex() -> String {
    r#"@ARTICLE{Cappellari2023MNRAS.526.3273C,
       author = {{Cappellari}, Michele},
        title = "{Full spectrum fitting with photometry in PPXF: stellar population versus dynamical masses, non-parametric star formation history and metallicity for 3200 LEGA-C galaxies at redshift z = 0.8}",
      journal = {\mnras},
         year = 2023,
        month = dec,
       volume = {526},
       number = {3},
        pages = {3273-3300},
          doi = {10.1093/mnras/stad2597},
       adsurl = {https://ui.adsabs.harvard.edu/abs/2023MNRAS.526.3273C}
}

@ARTICLE{Cappellari2017MNRAS.466..798C,
       author = {{Cappellari}, Michele},
        title = "{Improving the full spectrum fitting method: accurate convolution with Gauss-Hermite functions}",
      journal = {\mnras},
         year = 2017,
        month = apr,
       volume = {466},
       number = {1},
        pages = {798-811},
          doi = {10.1093/mnras/stw3020},
       adsurl = {https://ui.adsabs.harvard.edu/abs/2017MNRAS.466..798C}
}"#
    .to_string()
}

type RebinnedSpectrum = (Vec<f64>, Vec<f64>, Vec<f64>);

/// Compute pixel edges `[e_0, e_1, ..., e_m]` for a strictly ascending wavelength array.
fn compute_pixel_edges(wave: &[f64]) -> Vec<f64> {
    let m = wave.len();
    let mut edges = Vec::with_capacity(m + 1);
    let left_half = 0.5 * (wave[1] - wave[0]);
    edges.push((wave[0] - left_half).max(wave[0] * 0.5));
    for i in 0..(m - 1) {
        edges.push(0.5 * (wave[i] + wave[i + 1]));
    }
    let right_half = 0.5 * (wave[m - 1] - wave[m - 2]);
    edges.push(wave[m - 1] + right_half);
    edges
}

/// Flux-conserving log-wavelength rebinning onto a uniform log-wavelength grid with constant
/// velocity pixel spacing `velscale_kms` (preserving spectra already on that grid).
///
/// Integrates exact pixel-edge overlaps between the input bins and the output log-spaced bins
/// (equivalent to `ppxf_util.log_rebin` / `spectres`) with conservative variance propagation
/// and no hardcoded physical-flux floors.
pub fn rebin_custom_spectrum_to_log_grid(
    wave: &[f64],
    flux: &[f64],
    err: &[f64],
    velscale_kms: f64,
) -> Result<RebinnedSpectrum, String> {
    let expected_dln = velscale_kms / C_KMS;
    let is_uniform_log = wave.windows(2).all(|w| {
        let dln = (w[1] / w[0]).ln();
        ((dln - expected_dln) / expected_dln).abs() <= 1e-4
    });
    if is_uniform_log {
        return Ok((wave.to_vec(), flux.to_vec(), err.to_vec()));
    }

    let lam_min = wave[0];
    let lam_max = wave[wave.len() - 1];
    let ln_span = (lam_max / lam_min).ln();
    if !ln_span.is_finite() || ln_span <= 0.0 {
        return Err("Custom spectrum wavelength span must be positive".to_string());
    }
    let n_steps_f = (ln_span / expected_dln).floor();
    if !n_steps_f.is_finite() || n_steps_f < 31.0 {
        return Err(format!(
            "Custom spectrum wavelength span is too narrow for velscale_kms={velscale_kms:.1} (requires at least 32 log-rebinned pixels)"
        ));
    }
    let n_out = (n_steps_f as usize) + 1;
    if n_out > MAX_SPECTRUM_PIXELS {
        return Err(format!(
            "Log-rebinned custom spectrum length ({n_out}) exceeds maximum allowed length of {MAX_SPECTRUM_PIXELS} pixels"
        ));
    }

    let in_edges = compute_pixel_edges(wave);
    let m = wave.len();
    let in_lo = in_edges[0];
    let in_hi = in_edges[m];

    let ln_min = lam_min.ln();
    let mut out_wave = Vec::with_capacity(n_out);
    let mut out_flux = Vec::with_capacity(n_out);
    let mut out_err = Vec::with_capacity(n_out);

    let mut k_start = 0usize;
    for i in 0..n_out {
        let center_ln = ln_min + i as f64 * expected_dln;
        let center_lam = center_ln.exp().min(lam_max);
        let lo = (center_ln - 0.5 * expected_dln).exp().max(in_lo);
        let hi = (center_ln + 0.5 * expected_dln).exp().min(in_hi);

        while k_start + 1 < m && in_edges[k_start + 1] <= lo {
            k_start += 1;
        }

        let mut f_num = 0.0;
        let mut var_num = 0.0;
        let mut w_sum = 0.0;
        let mut k = k_start;
        while k < m && in_edges[k] < hi {
            let ov_lo = lo.max(in_edges[k]);
            let ov_hi = hi.min(in_edges[k + 1]);
            if ov_hi > ov_lo {
                let w = ov_hi - ov_lo;
                f_num += w * flux[k];
                var_num += (w * err[k]).powi(2);
                w_sum += w;
            }
            k += 1;
        }

        let (f_val, e_val) = if w_sum > 0.0 {
            (f_num / w_sum, (var_num / (w_sum * w_sum)).sqrt())
        } else {
            let idx = k_start.min(m - 1);
            (flux[idx], err[idx])
        };

        out_wave.push(center_lam);
        out_flux.push(f_val);
        out_err.push(e_val.max(f64::MIN_POSITIVE));
    }

    Ok((out_wave, out_flux, out_err))
}

/// Compute a strictly positive median flux scale for scale-invariant fitting.
fn compute_flux_scale(flux: &[f64]) -> Result<f64, String> {
    let mut pos: Vec<f64> = flux
        .iter()
        .copied()
        .filter(|&v| v.is_finite() && v > 0.0)
        .collect();
    if pos.is_empty() {
        pos = flux
            .iter()
            .copied()
            .map(f64::abs)
            .filter(|&v| v.is_finite() && v > 0.0)
            .collect();
    }
    if pos.is_empty() {
        return Err("Spectrum flux must contain at least one non-zero finite value".to_string());
    }
    pos.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let mid = pos.len() / 2;
    let scale = if pos.len() % 2 == 1 {
        pos[mid]
    } else {
        0.5 * (pos[mid - 1] + pos[mid])
    };
    if !scale.is_finite() || scale <= 0.0 {
        return Err("Spectrum flux scale must be finite and strictly positive".to_string());
    }
    Ok(scale)
}

fn validate_finite_range(name: &str, val: f64, lo: f64, hi: f64) -> Result<f64, String> {
    if !val.is_finite() || val < lo || val > hi {
        return Err(format!("{name} must be finite and within [{lo}, {hi}]"));
    }
    Ok(val)
}

/// Validated, prepared pPXF fit input shared between upstream Python execution and the built-in
/// Rust analytical preview solver.
#[derive(Debug, Clone)]
pub struct PreparedPpxfInput {
    pub preset: PpxfPreset,
    pub engine_mode: String,
    pub velscale_kms: f64,
    pub degree: i32,
    pub mdegree: usize,
    pub fit_gas: bool,
    pub tie_gas: bool,
    pub fit_moments_4: bool,
    pub wavelength_a: Vec<f64>,
    pub data_flux: Vec<f64>,
    pub flux_err: Vec<f64>,
    pub truth_opt: Option<PpxfSyntheticTruth>,
}

/// Strictly validate a `PpxfFitRequest` (returning `Err` -> HTTP 400 on any NaN or out-of-range
/// parameter) and prepare the log-rebinned spectrum.
pub fn prepare_ppxf_input(req: &PpxfFitRequest) -> Result<PreparedPpxfInput, String> {
    let preset = match req.preset.as_deref() {
        Some(raw) if !raw.trim().is_empty() => PpxfPreset::from_name(raw)
            .ok_or_else(|| format!("Unsupported pPXF preset '{raw}'"))?,
        _ => PpxfPreset::StarFormingSpiral,
    };

    let engine_mode = match req.engine_mode.as_deref().map(str::trim) {
        None | Some("") | Some("auto") => "auto".to_string(),
        Some("upstream") => "upstream".to_string(),
        Some("preview") | Some("analytical_preview") => "preview".to_string(),
        Some(other) => {
            return Err(format!(
                "Unsupported engine_mode '{other}' (expected 'auto', 'upstream', or 'preview')"
            ));
        }
    };

    let velscale_kms = match req.velscale_kms {
        Some(v) => validate_finite_range("velscale_kms", v, 25.0, 150.0)?,
        None => DEFAULT_VELSCALE_KMS,
    };
    let degree = match req.degree {
        Some(d) if (-1..=6).contains(&d) => d,
        Some(d) => return Err(format!("degree must be within [-1, 6] (got {d})")),
        None => 2,
    };
    let mdegree = match req.mdegree {
        Some(m) if m <= 6 => m,
        Some(m) => return Err(format!("mdegree must be within [0, 6] (got {m})")),
        None => 2,
    };
    let fit_gas = req.fit_gas.unwrap_or(true);
    let tie_gas = req.tie_gas_kinematics.unwrap_or(false);
    let fit_moments_4 = req.fit_moments_4.unwrap_or(true);

    // Prepare spectrum (user-supplied or synthetic from preset + overrides)
    let (wavelength_a, data_flux, flux_err, truth_opt) = match (&req.wavelength_a, &req.flux) {
        (Some(_), None) | (None, Some(_)) => {
            return Err(
                "Custom spectrum requires both wavelength_a and flux arrays".to_string(),
            );
        }
        (Some(wave), Some(flux)) => {
            if wave.len() < 32 || wave.len() != flux.len() {
                return Err(
                    "Custom spectrum requires wavelength_a and flux of equal length >= 32"
                        .to_string(),
                );
            }
            if wave.len() > MAX_SPECTRUM_PIXELS {
                return Err(format!(
                    "Custom spectrum exceeds maximum allowed length of {MAX_SPECTRUM_PIXELS} pixels"
                ));
            }
            if !flux.iter().all(|f| f.is_finite()) {
                return Err("flux must contain only finite values".to_string());
            }
            if !(wave[0].is_finite() && wave[0] > 0.0) {
                return Err(
                    "wavelength_a must be finite, strictly positive, and strictly ascending"
                        .to_string(),
                );
            }
            for w in wave.windows(2) {
                if !(w[0].is_finite() && w[1].is_finite() && w[1] > w[0]) {
                    return Err(
                        "wavelength_a must be finite, strictly positive, and strictly ascending"
                            .to_string(),
                    );
                }
            }
            let err: Vec<f64> = if let Some(fe) = &req.flux_err {
                if fe.len() != wave.len() {
                    return Err("flux_err length must match wavelength_a".to_string());
                }
                if fe.iter().any(|&e| !e.is_finite() || e <= 0.0) {
                    return Err(
                        "flux_err must contain only finite, strictly positive values".to_string(),
                    );
                }
                fe.clone()
            } else {
                let scale = compute_flux_scale(flux)?;
                vec![scale / 40.0; wave.len()]
            };
            let (rebinned_wave, rebinned_flux, rebinned_err) =
                rebin_custom_spectrum_to_log_grid(wave, flux, &err, velscale_kms)?;
            (rebinned_wave, rebinned_flux, rebinned_err, None)
        }
        (None, None) => {
            let mut truth = preset.defaults();
            if let Some(v) = req.true_v_kms {
                truth.v_kms = validate_finite_range("true_v_kms", v, -600.0, 600.0)?;
            }
            if let Some(s) = req.true_sigma_kms {
                truth.sigma_kms = validate_finite_range("true_sigma_kms", s, 30.0, 450.0)?;
            }
            if let Some(h3) = req.true_h3 {
                truth.h3 = validate_finite_range("true_h3", h3, -0.25, 0.25)?;
            }
            if let Some(h4) = req.true_h4 {
                truth.h4 = validate_finite_range("true_h4", h4, -0.25, 0.25)?;
            }
            if let Some(gv) = req.true_gas_v_kms {
                truth.gas_v_kms = validate_finite_range("true_gas_v_kms", gv, -600.0, 600.0)?;
            } else if req.true_v_kms.is_some() && preset != PpxfPreset::SeyfertAgn {
                truth.gas_v_kms = truth.v_kms;
            }
            if let Some(gs) = req.true_gas_sigma_kms {
                truth.gas_sigma_kms =
                    validate_finite_range("true_gas_sigma_kms", gs, 25.0, 400.0)?;
            }
            if let Some(gscale) = req.gas_scale {
                let gs_val = validate_finite_range("gas_scale", gscale, 0.0, 10.0)?;
                for amp in &mut truth.gas_amplitudes {
                    *amp *= gs_val;
                }
            }

            let snr = match req.snr {
                Some(s) => validate_finite_range("snr", s, 0.0, 1e9)?,
                None => 45.0,
            };
            let wave =
                build_log_wavelength_grid(DEFAULT_LAMBDA_MIN_A, DEFAULT_LAMBDA_MAX_A, velscale_kms);
            let seed = req.seed.unwrap_or(42);
            let (flux, err) = synthesize_ppxf_spectrum(&wave, velscale_kms, &truth, snr, seed);
            (wave, flux, err, Some(truth))
        }
    };

    Ok(PreparedPpxfInput {
        preset,
        engine_mode,
        velscale_kms,
        degree,
        mdegree,
        fit_gas,
        tie_gas,
        fit_moments_4,
        wavelength_a,
        data_flux,
        flux_err,
        truth_opt,
    })
}

/// Run the built-in Rust Analytical Preview (VarPro-LM) stellar kinematics and simultaneous gas
/// emission-line fit.
pub fn run_ppxf_fit(req: &PpxfFitRequest) -> Result<PpxfFitResult, String> {
    let t0 = Instant::now();
    let prepared = prepare_ppxf_input(req)?;
    let preset = prepared.preset;
    let velscale_kms = prepared.velscale_kms;
    let degree = prepared.degree;
    let mdegree = prepared.mdegree;
    let fit_gas = prepared.fit_gas;
    let tie_gas = prepared.tie_gas;
    let fit_moments_4 = prepared.fit_moments_4;
    let wavelength_a = prepared.wavelength_a;
    let data_flux_phys = prepared.data_flux;
    let flux_err_phys = prepared.flux_err;
    let truth_opt = prepared.truth_opt;

    // Normalize spectrum by its median positive flux so fitting is invariant to physical units
    // (e.g. cgs ~1e-17 erg s^-1 cm^-2 A^-1 vs normalized O(1) spectra).
    let flux_scale = compute_flux_scale(&data_flux_phys)?;
    let data_flux: Vec<f64> = data_flux_phys.iter().map(|&f| f / flux_scale).collect();
    let flux_err: Vec<f64> = flux_err_phys
        .iter()
        .map(|&e| (e / flux_scale).max(f64::MIN_POSITIVE))
        .collect();

    let n = wavelength_a.len();
    let lam_min = wavelength_a[0];
    let lam_max = wavelength_a[n - 1];
    let span = (lam_max - lam_min).max(1.0);
    let x_norm: Vec<f64> = wavelength_a
        .iter()
        .map(|&l| 2.0 * (l - lam_min) / span - 1.0)
        .collect();
    let inv_err: Vec<f64> = flux_err
        .iter()
        .map(|&e| 1.0 / e.max(f64::MIN_POSITIVE))
        .collect();
    let stellar_templates = build_stellar_templates(&wavelength_a);
    let n_add = if degree >= 0 {
        (degree + 1) as usize
    } else {
        0
    };
    let add_basis: Vec<Vec<f64>> = (0..n_add)
        .map(|deg| x_norm.iter().map(|&x| legendre_p(deg, x)).collect())
        .collect();
    let mult_basis: Vec<Vec<f64>> = (1..=mdegree)
        .map(|deg| x_norm.iter().map(|&x| legendre_p(deg, x)).collect())
        .collect();

    let inv_var: Vec<f64> = inv_err.iter().map(|&e| e * e).collect();

    let ctx = LinearEvalContext {
        wavelength_a: &wavelength_a,
        data_flux: &data_flux,
        inv_err: &inv_err,
        inv_var: &inv_var,
        stellar_templates: &stellar_templates,
        add_basis: &add_basis,
        mult_basis: &mult_basis,
        velscale_kms,
        fit_gas,
    };

    // Stage 1: Parallel coarse global search over (V, sigma) to land inside the global basin
    let zero_mult = vec![0.0_f64; mdegree];
    let v_grid = [-360.0, -240.0, -120.0, 0.0, 120.0, 240.0, 360.0];
    let sig_grid = [90.0, 180.0, 280.0];
    let mut vs_points: Vec<(f64, f64)> = Vec::with_capacity(v_grid.len() * sig_grid.len());
    for &vg in &v_grid {
        for &sg in &sig_grid {
            vs_points.push((vg, sg));
        }
    }
    let vs_chi2s: Vec<f64> = vs_points
        .par_iter()
        .map_init(VarProScratch::default, |scratch, &(vg, sg)| {
            evaluate_varpro_light(
                &ctx,
                vg,
                sg,
                0.0,
                0.0,
                vg,
                sg.min(140.0),
                &zero_mult,
                None,
                None,
                scratch,
                None,
            )
        })
        .collect();

    let mut best_v = 0.0;
    let mut best_sig = 150.0;
    let mut best_chi2 = f64::INFINITY;
    for (&(vg, sg), &c2) in vs_points.iter().zip(vs_chi2s.iter()) {
        if c2 < best_chi2 {
            best_chi2 = c2;
            best_v = vg;
            best_sig = sg;
        }
    }

    // Also parallel coarse-search gas velocity if gas is enabled and untied,
    // reusing the convolved stellar templates at (best_v, best_sig) across all 14 points.
    let mut best_gv = best_v;
    let mut best_gsig = 100.0;
    if fit_gas && !tie_gas {
        let best_conv_stars = build_conv_stars(&ctx, best_v, best_sig, 0.0, 0.0);
        let gv_grid = [-250.0, -120.0, -40.0, 0.0, 60.0, 140.0, 250.0];
        let gs_grid = [70.0, 160.0];
        let mut gas_points: Vec<(f64, f64)> = Vec::with_capacity(gv_grid.len() * gs_grid.len());
        for &gv in &gv_grid {
            for &gs in &gs_grid {
                gas_points.push((gv, gs));
            }
        }
        let gas_chi2s: Vec<f64> = gas_points
            .par_iter()
            .map_init(VarProScratch::default, |scratch, &(gv, gs)| {
                evaluate_varpro_light(
                    &ctx,
                    best_v,
                    best_sig,
                    0.0,
                    0.0,
                    gv,
                    gs,
                    &zero_mult,
                    Some(&best_conv_stars),
                    None,
                    scratch,
                    None,
                )
            })
            .collect();
        let mut g_best_chi2 = best_chi2;
        for (&(gv, gs), &c2) in gas_points.iter().zip(gas_chi2s.iter()) {
            if c2 < g_best_chi2 {
                g_best_chi2 = c2;
                best_gv = gv;
                best_gsig = gs;
            }
        }
    }

    // Stage 2: Damped Levenberg-Marquardt over nonlinear vector `theta`
    // Layout:
    //   [V, sigma] (+ [h3, h4] if fit_moments_4)
    //   (+ [gas_v, gas_sigma] if fit_gas && !tie_gas)
    //   (+ [b_1 .. b_m] if mdegree > 0)
    let mut theta = vec![best_v, best_sig];
    if fit_moments_4 {
        theta.push(0.0);
        theta.push(0.0);
    }
    let has_free_gas = fit_gas && !tie_gas;
    let gas_offset = theta.len();
    if has_free_gas {
        theta.push(best_gv);
        theta.push(best_gsig);
    }
    let mult_offset = theta.len();
    theta.extend(std::iter::repeat_n(0.0, mdegree));

    let unpack = |th: &[f64]| -> (f64, f64, f64, f64, f64, f64) {
        let v = th[0];
        let s = th[1];
        let (h3, h4) = if fit_moments_4 {
            (th[2], th[3])
        } else {
            (0.0, 0.0)
        };
        let (gv, gs) = if has_free_gas {
            (th[gas_offset], th[gas_offset + 1])
        } else {
            (v, s)
        };
        (v, s, h3, h4, gv, gs)
    };

    let clamp_theta = |th: &mut [f64]| {
        th[0] = th[0].clamp(-800.0, 800.0);
        th[1] = th[1].clamp(20.0, 500.0);
        if fit_moments_4 {
            th[2] = th[2].clamp(-0.30, 0.30);
            th[3] = th[3].clamp(-0.30, 0.30);
        }
        if has_free_gas {
            th[gas_offset] = th[gas_offset].clamp(-800.0, 800.0);
            th[gas_offset + 1] = th[gas_offset + 1].clamp(20.0, 450.0);
        }
        for slot in th.iter_mut().skip(mult_offset) {
            *slot = slot.clamp(-0.8, 0.8);
        }
    };

    let p = theta.len();
    let mut fd_steps = vec![0.1, 0.1];
    if fit_moments_4 {
        fd_steps.push(2e-4);
        fd_steps.push(2e-4);
    }
    if has_free_gas {
        fd_steps.push(0.1);
        fd_steps.push(0.1);
    }
    fd_steps.extend(std::iter::repeat_n(1e-3, mdegree));

    let (v0, s0, h30, h40, gv0, gs0) = unpack(&theta);
    let mut current = evaluate_varpro(&ctx, v0, s0, h30, h40, gv0, gs0, &theta[mult_offset..]);
    let mut cur_conv_stars = build_conv_stars(&ctx, v0, s0, h30, h40);
    let mut cur_gas_templates = if fit_gas {
        build_gas_templates(ctx.wavelength_a, gv0, gs0, ctx.velscale_kms)
    } else {
        Vec::new()
    };
    let mut jac = vec![0.0_f64; p * n];
    let mut lambda_lm = 1e-3_f64;
    let mut converged = false;
    let mut iterations = 0usize;
    let mut last_jtj = vec![vec![0.0_f64; p]; p];

    for iter in 0..35 {
        iterations = iter + 1;

        // Central finite-difference Jacobian J (p x n, flat) evaluated in parallel with Rayon,
        // reusing unchanged convolved stellar / gas templates across perturbations.
        let theta_ref = &theta;
        let fd_steps_ref = &fd_steps;
        let cur_stars_ref = &cur_conv_stars;
        let cur_gas_ref = &cur_gas_templates;

        jac.par_chunks_mut(n)
            .enumerate()
            .for_each_init(
                || (VarProScratch::default(), vec![0.0_f64; n], vec![0.0_f64; n]),
                |(scratch, res_p, res_m), (j, col)| {
                    let step = fd_steps_ref[j];
                    let mut th_plus = theta_ref.to_vec();
                    let mut th_minus = theta_ref.to_vec();
                    th_plus[j] += step;
                    th_minus[j] -= step;
                    clamp_theta(&mut th_plus);
                    clamp_theta(&mut th_minus);
                    let actual_step = (th_plus[j] - th_minus[j]).max(1e-9);
                    let (vp, sp, h3p, h4p, gvp, gsp) = unpack(&th_plus);
                    let (vm, sm, h3m, h4m, gvm, gsm) = unpack(&th_minus);

                    let reuse_stars = if j >= gas_offset {
                        Some(cur_stars_ref.as_slice())
                    } else {
                        None
                    };
                    let reuse_gas =
                        if !fit_gas || j >= mult_offset || (has_free_gas && j < gas_offset) {
                            Some(cur_gas_ref.as_slice())
                        } else {
                            None
                        };

                    evaluate_varpro_light(
                        &ctx,
                        vp,
                        sp,
                        h3p,
                        h4p,
                        gvp,
                        gsp,
                        &th_plus[mult_offset..],
                        reuse_stars,
                        reuse_gas,
                        scratch,
                        Some(res_p.as_mut_slice()),
                    );
                    evaluate_varpro_light(
                        &ctx,
                        vm,
                        sm,
                        h3m,
                        h4m,
                        gvm,
                        gsm,
                        &th_minus[mult_offset..],
                        reuse_stars,
                        reuse_gas,
                        scratch,
                        Some(res_m.as_mut_slice()),
                    );
                    let inv_step = 1.0 / actual_step;
                    for i in 0..n {
                        col[i] = (res_p[i] - res_m[i]) * inv_step;
                    }
                },
            );

        // Form J^T J and -J^T r via contiguous slice dot products
        let mut jtj = vec![vec![0.0_f64; p]; p];
        let mut jtr = vec![0.0_f64; p];
        for j in 0..p {
            let col_j = &jac[j * n..(j + 1) * n];
            let mut g = 0.0;
            for i in 0..n {
                g += col_j[i] * current.weighted_residuals[i];
            }
            jtr[j] = -g;
            for k in j..p {
                let col_k = &jac[k * n..(k + 1) * n];
                let mut h = 0.0;
                for i in 0..n {
                    h += col_j[i] * col_k[i];
                }
                jtj[j][k] = h;
                jtj[k][j] = h;
            }
        }
        last_jtj = jtj.clone();

        if !current.chi2.is_finite() {
            break;
        }

        // Try damped LM step
        let mut accepted = false;
        let mut step_scratch = VarProScratch::default();
        for _retry in 0..8 {
            let mut a = jtj.clone();
            for (j, row) in a.iter_mut().enumerate() {
                let diag = row[j].max(1e-6);
                row[j] += lambda_lm * diag;
            }
            let delta = match solve_linear_system(a, jtr.clone()) {
                Some(d) => d,
                None => {
                    lambda_lm *= 10.0;
                    continue;
                }
            };

            let step_norm = delta
                .iter()
                .enumerate()
                .map(|(j, &d)| (d / fd_steps[j].max(1e-3)).abs())
                .fold(0.0_f64, f64::max);

            let mut candidate = theta.clone();
            for j in 0..p {
                candidate[j] += delta[j];
            }
            clamp_theta(&mut candidate);

            let (vc, sc, h3c, h4c, gvc, gsc) = unpack(&candidate);
            let cand_chi2 = evaluate_varpro_light(
                &ctx,
                vc,
                sc,
                h3c,
                h4c,
                gvc,
                gsc,
                &candidate[mult_offset..],
                None,
                None,
                &mut step_scratch,
                None,
            );

            if cand_chi2 < current.chi2 {
                let ev_c = evaluate_varpro(
                    &ctx,
                    vc,
                    sc,
                    h3c,
                    h4c,
                    gvc,
                    gsc,
                    &candidate[mult_offset..],
                );
                let rel_improv = (current.chi2 - ev_c.chi2) / current.chi2.max(1e-12);
                theta = candidate;
                current = ev_c;
                cur_conv_stars = build_conv_stars(&ctx, vc, sc, h3c, h4c);
                if fit_gas {
                    cur_gas_templates =
                        build_gas_templates(ctx.wavelength_a, gvc, gsc, ctx.velscale_kms);
                }
                lambda_lm = (lambda_lm * 0.3).max(1e-7);
                accepted = true;
                if (rel_improv < 1e-7 && step_norm < 0.05) || step_norm < 1e-3 {
                    converged = true;
                }
                break;
            } else {
                lambda_lm = (lambda_lm * 5.0).min(1e6);
            }
        }

        if converged || !accepted {
            break;
        }
    }

    let (v_fit, sig_fit, h3_fit, h4_fit, gv_fit, gs_fit) = unpack(&theta);

    // Degrees of freedom and reduced chi^2 (p already includes mdegree multiplicative terms)
    let n_lin = stellar_templates.len()
        + if fit_gas { EMISSION_GROUPS.len() } else { 0 }
        + if degree >= 0 { (degree + 1) as usize } else { 0 };
    let dof = n.saturating_sub(p + n_lin).max(1);
    let reduced_chi2 = current.chi2 / dof as f64;

    // Formal 1-sigma uncertainties from (J^T J)^-1 scaled by sqrt(max(1, reduced_chi2))
    let cov_scale = if reduced_chi2.is_finite() {
        reduced_chi2.max(1.0)
    } else {
        1.0
    };
    let mut reg_jtj = last_jtj;
    for (j, row) in reg_jtj.iter_mut().enumerate() {
        row[j] += 1e-9;
    }
    let errs: Vec<f64> = match invert_matrix(&reg_jtj) {
        Some(inv) => (0..p)
            .map(|j| (inv[j][j].max(0.0) * cov_scale).sqrt())
            .collect(),
        None => vec![0.0; p],
    };

    let stellar_kin = PpxfStellarKinematics {
        v_kms: v_fit,
        v_err_kms: errs[0],
        sigma_kms: sig_fit,
        sigma_err_kms: errs[1],
        h3: h3_fit,
        h3_err: if fit_moments_4 { errs[2] } else { 0.0 },
        h4: h4_fit,
        h4_err: if fit_moments_4 { errs[3] } else { 0.0 },
    };

    let gas_kin = PpxfGasKinematics {
        v_kms: gv_fit,
        v_err_kms: if has_free_gas {
            errs[gas_offset]
        } else {
            errs[0]
        },
        sigma_kms: gs_fit,
        sigma_err_kms: if has_free_gas {
            errs[gas_offset + 1]
        } else {
            errs[1]
        },
        tied_to_stars: !has_free_gas,
    };

    // Residuals & RMS (scaled back to original physical input flux units)
    let best_fit_phys: Vec<f64> = current.best_fit.iter().map(|&v| v * flux_scale).collect();
    let stellar_component_phys: Vec<f64> = current
        .stellar_component
        .iter()
        .map(|&v| v * flux_scale)
        .collect();
    let gas_component_phys: Vec<f64> = current
        .gas_component
        .iter()
        .map(|&v| v * flux_scale)
        .collect();
    let mut residual = Vec::with_capacity(n);
    let mut sq_sum = 0.0;
    for i in 0..n {
        let r = data_flux_phys[i] - best_fit_phys[i];
        residual.push(r);
        sq_sum += r * r;
    }
    let rms_residual = (sq_sum / n.max(1) as f64).sqrt();

    // Emission-line flux table (EW computed in scale-invariant normalized units; fluxes scaled back)
    let mut emission_lines = Vec::with_capacity(EMISSION_GROUPS.len());
    for (g_idx, group) in EMISSION_GROUPS.iter().enumerate() {
        let amp_norm = current.gas_weights.get(g_idx).copied().unwrap_or(0.0);
        let amp_err_norm =
            current.gas_weight_errs.get(g_idx).copied().unwrap_or(0.0) * cov_scale.sqrt();
        // Integrated flux = sum_comp rel_amp * amp * sqrt(2*pi) * sigma_lambda
        let primary_lam = group.components.last().map(|c| c.0).unwrap_or(5000.0);
        let mut integ_per_unit = 0.0;
        for &(lam0, rel_amp) in group.components {
            let sig_a = lam0 * (gs_fit / C_KMS);
            integ_per_unit += rel_amp * (2.0 * std::f64::consts::PI).sqrt() * sig_a;
        }
        let integrated_flux_norm = amp_norm * integ_per_unit;
        let flux_err_norm = amp_err_norm * integ_per_unit;
        let line_snr = if flux_err_norm > 1e-12 {
            integrated_flux_norm / flux_err_norm
        } else if integrated_flux_norm > 0.0 {
            999.0
        } else {
            0.0
        };
        // Local stellar continuum near primary_lam in normalized O(1) units for scale-invariant EW
        let nearest_idx = wavelength_a
            .iter()
            .enumerate()
            .min_by(|(_, a), (_, b)| {
                ((*a) - primary_lam)
                    .abs()
                    .partial_cmp(&((*b) - primary_lam).abs())
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
            .map(|(i, _)| i)
            .unwrap_or(0);
        let local_cont_norm = current.stellar_component[nearest_idx].abs().max(1e-6);
        let ew_a = integrated_flux_norm / local_cont_norm;

        emission_lines.push(PpxfEmissionLineResult {
            id: group.id.to_string(),
            label: group.label.to_string(),
            rest_wavelength_a: primary_lam,
            amplitude: amp_norm * flux_scale,
            integrated_flux: integrated_flux_norm * flux_scale,
            flux_err: flux_err_norm * flux_scale,
            snr: line_snr,
            equivalent_width_a: ew_a,
        });
    }

    // Template weights
    let w_sum: f64 = current.stellar_weights.iter().sum::<f64>().max(1e-12);
    let template_weights: Vec<PpxfTemplateWeight> = SSP_TEMPLATES
        .iter()
        .enumerate()
        .map(|(idx, meta)| {
            let w = current.stellar_weights.get(idx).copied().unwrap_or(0.0);
            PpxfTemplateWeight {
                id: meta.id.to_string(),
                label: meta.label.to_string(),
                age_gyr: meta.age_gyr,
                metallicity_mh: meta.metallicity_mh,
                weight: w * flux_scale,
                light_fraction: w / w_sum,
            }
        })
        .collect();

    // Sample LOSVD profile L(v) around V +/- 4*sigma
    let v_span = (4.0 * sig_fit).max(300.0);
    let n_losvd = 121;
    let losvd_profile: Vec<LosvdSample> = (0..n_losvd)
        .map(|i| {
            let frac = i as f64 / (n_losvd - 1) as f64;
            let v = (v_fit - v_span) + frac * (2.0 * v_span);
            LosvdSample {
                v_kms: v,
                losvd: gauss_hermite_losvd(v, v_fit, sig_fit, h3_fit, h4_fit),
                gaussian_ref: gauss_hermite_losvd(v, v_fit, sig_fit, 0.0, 0.0),
            }
        })
        .collect();

    let run_ppxf_py = generate_run_ppxf_script(
        preset.label(),
        velscale_kms,
        degree,
        mdegree,
        fit_gas,
        &stellar_kin,
        &gas_kin,
    );
    let bibtex = format_ppxf_bibtex();

    Ok(PpxfFitResult {
        engine_mode: "analytical_preview".to_string(),
        engine_label: PPXF_ANALYTICAL_PREVIEW_LABEL.to_string(),
        upstream_version: None,
        env_group: None,
        fallback_reason: None,
        warnings: Vec::new(),
        preset_id: preset.id().to_string(),
        preset_label: preset.label().to_string(),
        velscale_kms,
        n_pixels: n,
        degree,
        mdegree,
        fit_gas,
        stellar: stellar_kin,
        gas: gas_kin,
        chi2: current.chi2,
        dof,
        reduced_chi2,
        rms_residual,
        iterations,
        converged,
        wavelength_a,
        data_flux: data_flux_phys,
        flux_err: flux_err_phys,
        best_fit: best_fit_phys,
        stellar_component: stellar_component_phys,
        gas_component: gas_component_phys,
        residual,
        emission_lines,
        template_weights,
        losvd_profile,
        features: stellar_features(),
        truth: truth_opt,
        run_ppxf_py,
        bibtex,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_gauss_hermite_losvd_normalization_and_moments() {
        let (kernel, half_px) = build_losvd_kernel(40.0, 110.0, 180.0, 0.06, -0.03);
        let sum: f64 = kernel.iter().sum();
        assert!((sum - 1.0).abs() < 1e-12, "kernel sum = {sum}");

        // Pure Gaussian (h3 = h4 = 0) should recover exact mean V and std sigma
        let (g_kern, g_half) = build_losvd_kernel(25.0, 125.0, 160.0, 0.0, 0.0);
        let mut mean = 0.0;
        for (i, &w) in g_kern.iter().enumerate() {
            let v = (i as isize - g_half) as f64 * 25.0;
            mean += v * w;
        }
        assert!(
            (mean - 125.0).abs() < 0.25,
            "expected mean ~125.0, got {mean}"
        );
        let mut var = 0.0;
        for (i, &w) in g_kern.iter().enumerate() {
            let v = (i as isize - g_half) as f64 * 25.0;
            var += (v - mean).powi(2) * w;
        }
        let std = var.sqrt();
        assert!(
            (std - 160.0).abs() < 1.5,
            "expected std ~160.0, got {std}"
        );
        assert!(half_px > 10);
    }

    #[test]
    fn test_noiseless_stellar_kinematics_exact_recovery() {
        let req = PpxfFitRequest {
            preset: Some("early_type_elliptical".to_string()),
            true_v_kms: Some(135.0),
            true_sigma_kms: Some(215.0),
            true_h3: Some(0.05),
            true_h4: Some(-0.04),
            gas_scale: Some(0.0),
            snr: Some(0.0), // noiseless
            degree: Some(2),
            mdegree: Some(2),
            fit_gas: Some(false),
            fit_moments_4: Some(true),
            velscale_kms: Some(60.0),
            ..Default::default()
        };

        let res = run_ppxf_fit(&req).expect("noiseless pPXF fit must succeed");
        assert!(res.converged);
        assert!(
            (res.stellar.v_kms - 135.0).abs() < 0.5,
            "V recovery error: got {}, expected 135.0",
            res.stellar.v_kms
        );
        assert!(
            (res.stellar.sigma_kms - 215.0).abs() < 0.5,
            "sigma recovery error: got {}, expected 215.0",
            res.stellar.sigma_kms
        );
        assert!(
            (res.stellar.h3 - 0.05).abs() < 0.01,
            "h3 recovery error: got {}, expected 0.05",
            res.stellar.h3
        );
        assert!(
            (res.stellar.h4 - (-0.04)).abs() < 0.01,
            "h4 recovery error: got {}, expected -0.04",
            res.stellar.h4
        );
        assert!(
            res.rms_residual < 1e-3,
            "noiseless RMS residual too high: {}",
            res.rms_residual
        );
    }

    #[test]
    fn test_zero_emission_line_contamination_of_stellar_kinematics() {
        // Fit 1: pure stellar spectrum (no emission lines)
        let req_pure = PpxfFitRequest {
            preset: Some("star_forming_spiral".to_string()),
            true_v_kms: Some(-75.0),
            true_sigma_kms: Some(140.0),
            true_h3: Some(-0.03),
            true_h4: Some(0.04),
            gas_scale: Some(0.0),
            snr: Some(0.0),
            degree: Some(2),
            mdegree: Some(2),
            fit_gas: Some(true),
            tie_gas_kinematics: Some(false),
            fit_moments_4: Some(true),
            velscale_kms: Some(60.0),
            ..Default::default()
        };
        let res_pure = run_ppxf_fit(&req_pure).expect("pure stellar fit");

        // Fit 2: identical stellar population + very strong velocity-shifted nebular emission lines
        let req_gas = PpxfFitRequest {
            preset: Some("star_forming_spiral".to_string()),
            true_v_kms: Some(-75.0),
            true_sigma_kms: Some(140.0),
            true_h3: Some(-0.03),
            true_h4: Some(0.04),
            true_gas_v_kms: Some(40.0),
            true_gas_sigma_kms: Some(95.0),
            gas_scale: Some(3.0),
            snr: Some(0.0),
            degree: Some(2),
            mdegree: Some(2),
            fit_gas: Some(true),
            tie_gas_kinematics: Some(false),
            fit_moments_4: Some(true),
            velscale_kms: Some(60.0),
            ..Default::default()
        };
        let res_gas = run_ppxf_fit(&req_gas).expect("stellar + strong gas fit");

        // Stellar kinematics must remain uncontaminated by the strong emission lines
        assert!(
            (res_gas.stellar.v_kms - res_pure.stellar.v_kms).abs() < 0.5,
            "V contaminated: pure={}, with_gas={}",
            res_pure.stellar.v_kms,
            res_gas.stellar.v_kms
        );
        assert!(
            (res_gas.stellar.sigma_kms - res_pure.stellar.sigma_kms).abs() < 0.5,
            "sigma contaminated: pure={}, with_gas={}",
            res_pure.stellar.sigma_kms,
            res_gas.stellar.sigma_kms
        );
        assert!(
            (res_gas.stellar.h3 - res_pure.stellar.h3).abs() < 0.01,
            "h3 contaminated: pure={}, with_gas={}",
            res_pure.stellar.h3,
            res_gas.stellar.h3
        );
        assert!(
            (res_gas.stellar.h4 - res_pure.stellar.h4).abs() < 0.01,
            "h4 contaminated: pure={}, with_gas={}",
            res_pure.stellar.h4,
            res_gas.stellar.h4
        );

        // Gas kinematics and strong H-alpha flux must also be recovered accurately
        assert!(
            (res_gas.gas.v_kms - 40.0).abs() < 0.5,
            "gas V recovery error: {}",
            res_gas.gas.v_kms
        );
        assert!(
            (res_gas.gas.sigma_kms - 95.0).abs() < 0.5,
            "gas sigma recovery error: {}",
            res_gas.gas.sigma_kms
        );
        let ha = res_gas
            .emission_lines
            .iter()
            .find(|l| l.id == "halpha_6563")
            .expect("H-alpha line entry");
        assert!(
            ha.integrated_flux > 10.0,
            "expected strong recovered H-alpha flux, got {}",
            ha.integrated_flux
        );
    }

    #[test]
    fn test_run_ppxf_script_and_bibtex_generation() {
        let req = PpxfFitRequest::default();
        let res = run_ppxf_fit(&req).expect("default pPXF fit");
        assert!(res.run_ppxf_py.contains("from ppxf.ppxf import ppxf"));
        assert!(res.run_ppxf_py.contains("util.emission_lines"));
        assert!(res.bibtex.contains("Cappellari2023MNRAS.526.3273C"));
        assert!(res.bibtex.contains("Cappellari2017MNRAS.466..798C"));
        assert_eq!(res.emission_lines.len(), 6);
        assert_eq!(res.template_weights.len(), 3);
    }

    #[test]
    fn test_input_bounds_and_nan_safety() {
        // Non-finite flux must be rejected
        let wave: Vec<f64> = (0..64).map(|i| 4000.0 + i as f64 * 10.0).collect();
        let mut bad_flux = vec![1.0; 64];
        bad_flux[10] = f64::NAN;
        let err = run_ppxf_fit(&PpxfFitRequest {
            wavelength_a: Some(wave.clone()),
            flux: Some(bad_flux),
            ..Default::default()
        })
        .unwrap_err();
        assert!(err.contains("finite"), "unexpected err: {err}");

        // Oversized custom spectrum must be rejected
        let huge_wave: Vec<f64> = (0..(MAX_SPECTRUM_PIXELS + 1))
            .map(|i| 3800.0 + i as f64 * 0.2)
            .collect();
        let huge_flux = vec![1.0; huge_wave.len()];
        let err_big = run_ppxf_fit(&PpxfFitRequest {
            wavelength_a: Some(huge_wave),
            flux: Some(huge_flux),
            ..Default::default()
        })
        .unwrap_err();
        assert!(err_big.contains("maximum"), "unexpected err: {err_big}");

        // NaN velscale_kms and snr must be rejected (HTTP 400) rather than silently clamped
        assert!(
            run_ppxf_fit(&PpxfFitRequest {
                velscale_kms: Some(f64::NAN),
                ..Default::default()
            })
            .is_err(),
            "NaN velscale_kms must be rejected"
        );
        assert!(
            run_ppxf_fit(&PpxfFitRequest {
                snr: Some(f64::NAN),
                ..Default::default()
            })
            .is_err(),
            "NaN snr must be rejected"
        );
    }

    #[test]
    fn test_dual_engine_bridge_detection_returns_metadata() {
        let status = detect_external_ppxf();
        assert!(!status.native_engine.is_empty());
        assert_eq!(status.external_code, "ppxf");
        assert_eq!(status.install_cmd, "pip install ppxf");
        assert!(status.citation.contains("Cappellari"));
    }

    #[test]
    fn test_incomplete_custom_spectrum_and_nonpositive_wavelength_rejected() {
        let wave: Vec<f64> = (0..64).map(|i| 4000.0 + i as f64 * 10.0).collect();
        let flux = vec![1.0; 64];

        // Only wavelength_a provided -> must fail instead of falling back to preset
        let err_wave_only = run_ppxf_fit(&PpxfFitRequest {
            wavelength_a: Some(wave.clone()),
            flux: None,
            ..Default::default()
        })
        .unwrap_err();
        assert!(
            err_wave_only.contains("both wavelength_a and flux"),
            "unexpected err: {err_wave_only}"
        );

        // Only flux provided -> must fail instead of falling back to preset
        let err_flux_only = run_ppxf_fit(&PpxfFitRequest {
            wavelength_a: None,
            flux: Some(flux.clone()),
            ..Default::default()
        })
        .unwrap_err();
        assert!(
            err_flux_only.contains("both wavelength_a and flux"),
            "unexpected err: {err_flux_only}"
        );

        // Non-positive starting wavelength -> must fail before ln()
        let zero_wave: Vec<f64> = (0..64).map(|i| i as f64 * 10.0).collect();
        let err_zero = run_ppxf_fit(&PpxfFitRequest {
            wavelength_a: Some(zero_wave),
            flux: Some(flux.clone()),
            ..Default::default()
        })
        .unwrap_err();
        assert!(
            err_zero.contains("positive"),
            "unexpected err for zero wavelength: {err_zero}"
        );

        let neg_wave: Vec<f64> = (0..64).map(|i| -50.0 + i as f64 * 10.0).collect();
        let err_neg = run_ppxf_fit(&PpxfFitRequest {
            wavelength_a: Some(neg_wave),
            flux: Some(flux),
            ..Default::default()
        })
        .unwrap_err();
        assert!(
            err_neg.contains("positive"),
            "unexpected err for negative wavelength: {err_neg}"
        );
    }

    #[test]
    fn test_custom_linear_spectrum_log_rebinning_recovers_kinematics() {
        let velscale = 65.0;
        let log_wave = build_log_wavelength_grid(DEFAULT_LAMBDA_MIN_A, DEFAULT_LAMBDA_MAX_A, velscale);
        let mut truth = PpxfPreset::EarlyTypeElliptical.defaults();
        truth.v_kms = 110.0;
        truth.sigma_kms = 195.0;
        truth.h3 = 0.02;
        truth.h4 = -0.01;
        let (log_flux, _) = synthesize_ppxf_spectrum(&log_wave, velscale, &truth, 0.0, 42);

        // Resample onto a uniform LINEAR wavelength grid (~0.5 A/px, non-uniform in ln(lambda))
        let n_lin = 6000usize;
        let lam0 = log_wave[0];
        let lam1 = log_wave[log_wave.len() - 1];
        let lin_wave: Vec<f64> = (0..n_lin)
            .map(|i| lam0 + (lam1 - lam0) * (i as f64) / ((n_lin - 1) as f64))
            .collect();
        let mut lin_flux = Vec::with_capacity(n_lin);
        let mut j = 0usize;
        for &lw in &lin_wave {
            while j + 1 < log_wave.len() - 1 && log_wave[j + 1] < lw {
                j += 1;
            }
            let t = ((lw - log_wave[j]) / (log_wave[j + 1] - log_wave[j])).clamp(0.0, 1.0);
            lin_flux.push(log_flux[j] * (1.0 - t) + log_flux[j + 1] * t);
        }

        let res = run_ppxf_fit(&PpxfFitRequest {
            wavelength_a: Some(lin_wave),
            flux: Some(lin_flux),
            velscale_kms: Some(velscale),
            degree: Some(2),
            mdegree: Some(2),
            fit_gas: Some(false),
            fit_moments_4: Some(true),
            ..Default::default()
        })
        .expect("linearly sampled custom spectrum should log-rebin and fit");

        // Output grid must be uniformly log-spaced at velscale
        let expected_dln = velscale / C_KMS;
        for w in res.wavelength_a.windows(2) {
            let dln = (w[1] / w[0]).ln();
            assert!(
                ((dln - expected_dln) / expected_dln).abs() < 1e-3,
                "rebinned grid not uniform in ln(lambda): dln={dln}, expected={expected_dln}"
            );
        }
        assert!(
            (res.stellar.v_kms - 110.0).abs() < 3.0,
            "expected V ~ 110 km/s after log-rebinning, got {}",
            res.stellar.v_kms
        );
        assert!(
            (res.stellar.sigma_kms - 195.0).abs() < 8.0,
            "expected sigma ~ 195 km/s (within boxcar rebin quadrature) after log-rebinning, got {}",
            res.stellar.sigma_kms
        );
    }

    #[test]
    fn test_run_ppxf_script_indentation_valid_for_gas_and_stellar_only() {
        for fit_gas in [true, false] {
            let res = run_ppxf_fit(&PpxfFitRequest {
                fit_gas: Some(fit_gas),
                snr: Some(0.0),
                ..Default::default()
            })
            .expect("fit succeeds");

            let mut in_func = false;
            let mut saw_return = false;
            for line in res.run_ppxf_py.lines() {
                if line.starts_with("def run_ppxf_fit(") {
                    in_func = true;
                    continue;
                }
                if in_func {
                    if !line.trim().is_empty() {
                        assert!(
                            line.starts_with("    "),
                            "Python IndentationError in run_ppxf_fit (fit_gas={fit_gas}): unindented line: {line:?}"
                        );
                    }
                    if line.trim() == "return pp" {
                        saw_return = true;
                        break;
                    }
                }
            }
            assert!(
                saw_return,
                "expected to find 'return pp' inside run_ppxf_fit (fit_gas={fit_gas})"
            );
        }
    }

    #[test]
    fn test_dof_does_not_double_count_mdegree() {
        let res_m0 = run_ppxf_fit(&PpxfFitRequest {
            degree: Some(2),
            mdegree: Some(0),
            fit_gas: Some(true),
            tie_gas_kinematics: Some(false),
            fit_moments_4: Some(true),
            snr: Some(0.0),
            ..Default::default()
        })
        .expect("mdegree=0 fit");

        let res_m3 = run_ppxf_fit(&PpxfFitRequest {
            degree: Some(2),
            mdegree: Some(3),
            fit_gas: Some(true),
            tie_gas_kinematics: Some(false),
            fit_moments_4: Some(true),
            snr: Some(0.0),
            ..Default::default()
        })
        .expect("mdegree=3 fit");

        assert_eq!(res_m0.n_pixels, res_m3.n_pixels);
        // p_kin = 4 (stars) + 2 (gas) = 6; n_lin = 3 (SSP) + 6 (gas) + 3 (degree=2) = 12
        assert_eq!(res_m0.dof, res_m0.n_pixels - (6 + 12));
        assert_eq!(res_m3.dof, res_m3.n_pixels - (6 + 3 + 12));
        assert_eq!(
            res_m0.dof - res_m3.dof,
            3,
            "mdegree=3 should reduce dof by 3, not 6"
        );
    }

    #[test]
    fn test_solve_linear_system_rejects_nonfinite_and_overflow_flux_reports_unconverged_finite_errs() {
        let inf_mat = vec![vec![f64::INFINITY, 1.0], vec![1.0, 2.0]];
        assert!(solve_linear_system(inf_mat, vec![1.0, 1.0]).is_none());

        let nan_mat = vec![vec![1.0, f64::NAN], vec![0.0, 1.0]];
        assert!(solve_linear_system(nan_mat, vec![1.0, 1.0]).is_none());

        // Valid finite custom spectrum whose flux^2 overflows f64::INFINITY in chi2 / J^T J
        let n = 64usize;
        let lam_min = 4800.0_f64;
        let lam_max = 5400.0_f64;
        let wave: Vec<f64> = (0..n)
            .map(|i| lam_min * (lam_max / lam_min).powf(i as f64 / (n - 1) as f64))
            .collect();
        let res = run_ppxf_fit(&PpxfFitRequest {
            wavelength_a: Some(wave),
            flux: Some(vec![1.0e160; n]),
            flux_err: Some(vec![1.0; n]),
            fit_gas: Some(true),
            tie_gas_kinematics: Some(false),
            fit_moments_4: Some(true),
            ..Default::default()
        })
        .expect("extreme finite flux should return gracefully without NaN uncertainties");

        assert!(
            !res.converged,
            "Overflowed/stalled LM fit must report converged = false"
        );
        assert!(res.stellar.v_err_kms.is_finite());
        assert!(res.stellar.sigma_err_kms.is_finite());
        assert!(res.stellar.h3_err.is_finite());
        assert!(res.stellar.h4_err.is_finite());
        assert!(res.gas.v_err_kms.is_finite());
        assert!(res.gas.sigma_err_kms.is_finite());
    }

    #[test]
    fn test_evaluate_varpro_light_and_flat_wls_exact_parity() {
        let wave = build_log_wavelength_grid(4200.0, 6200.0, DEFAULT_VELSCALE_KMS);
        let n = wave.len();
        let stellar_templates = build_stellar_templates(&wave);
        let x_norm: Vec<f64> = (0..n)
            .map(|i| -1.0 + 2.0 * (i as f64) / ((n - 1).max(1) as f64))
            .collect();
        let add_basis: Vec<Vec<f64>> = (0..3)
            .map(|deg| x_norm.iter().map(|&x| legendre_p(deg, x)).collect())
            .collect();
        let mult_basis: Vec<Vec<f64>> = (1..=3)
            .map(|deg| x_norm.iter().map(|&x| legendre_p(deg, x)).collect())
            .collect();

        // Synthesize a clean test spectrum with non-zero kinematics + gas + multiplicative poly
        let (k, hp) = build_losvd_kernel(DEFAULT_VELSCALE_KMS, 85.0, 165.0, 0.04, -0.02);
        let conv = convolve_losvd(&stellar_templates[0], &k, hp);
        let gas = build_gas_templates(&wave, -45.0, 110.0, DEFAULT_VELSCALE_KMS);
        let data_flux: Vec<f64> = (0..n)
            .map(|i| 1.2 * conv[i] + 0.35 * gas[0][i] + 0.05 * x_norm[i])
            .collect();
        let inv_err: Vec<f64> = (0..n).map(|i| 20.0 + (i % 5) as f64).collect();
        let inv_var: Vec<f64> = inv_err.iter().map(|&e| e * e).collect();

        let ctx = LinearEvalContext {
            wavelength_a: &wave,
            data_flux: &data_flux,
            inv_err: &inv_err,
            inv_var: &inv_var,
            stellar_templates: &stellar_templates,
            add_basis: &add_basis,
            mult_basis: &mult_basis,
            velscale_kms: DEFAULT_VELSCALE_KMS,
            fit_gas: true,
        };

        let mult = [0.06, -0.03, 0.02];
        let full = evaluate_varpro(&ctx, 70.0, 150.0, 0.03, -0.01, -40.0, 105.0, &mult);
        let cached_stars = build_conv_stars(&ctx, 70.0, 150.0, 0.03, -0.01);
        let cached_gas = build_gas_templates(&wave, -40.0, 105.0, DEFAULT_VELSCALE_KMS);

        let mut scratch = VarProScratch::default();
        let mut res_buf = vec![0.0_f64; n];
        let chi2_light = evaluate_varpro_light(
            &ctx,
            70.0,
            150.0,
            0.03,
            -0.01,
            -40.0,
            105.0,
            &mult,
            Some(&cached_stars),
            Some(&cached_gas),
            &mut scratch,
            Some(&mut res_buf),
        );

        assert!(
            (chi2_light - full.chi2).abs() <= 1e-12 * full.chi2.abs().max(1.0),
            "chi2 mismatch: light={chi2_light}, full={}",
            full.chi2
        );
        for i in 0..n {
            assert!(
                (res_buf[i] - full.weighted_residuals[i]).abs()
                    <= 1e-12 * full.weighted_residuals[i].abs().max(1.0),
                "residual mismatch at {i}: light={}, full={}",
                res_buf[i],
                full.weighted_residuals[i]
            );
        }
    }

    #[test]
    fn test_wave99d_ppxf_toolkit_golden_parity() {
        // 1. Log wavelength grid geometric stepping parity <= 1e-12
        let wave = build_log_wavelength_grid(3600.0, 6800.0, DEFAULT_VELSCALE_KMS);
        let dln = DEFAULT_VELSCALE_KMS / C_KMS;
        let ln_min = 3600.0_f64.ln();
        for (i, &w) in wave.iter().enumerate() {
            let w_ref = (ln_min + i as f64 * dln).exp();
            assert!(
                (w - w_ref).abs() <= 1e-12 * w_ref,
                "log wave mismatch at {i}: {w} vs {w_ref}"
            );
        }

        // 2. LOSVD kernel & interior/boundary convolution parity <= 1e-12
        let (kern, half_px) = build_losvd_kernel(DEFAULT_VELSCALE_KMS, 45.0, 140.0, 0.04, -0.02);
        let sub_f = 5.0_f64;
        let dv_sub = DEFAULT_VELSCALE_KMS / sub_f;
        let mut ref_k = vec![0.0_f64; kern.len()];
        let mut ref_sum = 0.0;
        for (idx, slot) in ref_k.iter_mut().enumerate() {
            let v_c = (idx as isize - half_px) as f64 * DEFAULT_VELSCALE_KMS;
            let mut acc = 0.0;
            for j in 0..5 {
                let frac = (j as f64 + 0.5) / sub_f - 0.5;
                acc += gauss_hermite_losvd(v_c + frac * DEFAULT_VELSCALE_KMS, 45.0, 140.0, 0.04, -0.02) * dv_sub;
            }
            *slot = acc;
            ref_sum += acc;
        }
        for (idx, (&k, &kr)) in kern.iter().zip(ref_k.iter()).enumerate() {
            let kr_norm = kr / ref_sum;
            assert!((k - kr_norm).abs() <= 1e-12 * kr_norm.abs().max(1.0), "kernel mismatch at {idx}");
        }

        let stars = build_stellar_templates(&wave);
        let conv = convolve_losvd(&stars[0], &kern, half_px);
        let n_i = stars[0].len() as isize;
        for (i, &c) in conv.iter().enumerate() {
            let mut ref_c = 0.0;
            for (k_idx, &w) in kern.iter().enumerate() {
                let src = (i as isize - (k_idx as isize - half_px)).clamp(0, n_i - 1) as usize;
                ref_c += stars[0][src] * w;
            }
            assert!((c - ref_c).abs() <= 1e-12 * ref_c.abs().max(1.0), "conv mismatch at {i}");
        }

        // 3. Gas template partition_point window matches direct scan <= 1e-12
        let gas = build_gas_templates(&wave, -35.0, 95.0, DEFAULT_VELSCALE_KMS);
        let dln_gas = DEFAULT_VELSCALE_KMS / C_KMS;
        for (g_idx, group) in EMISSION_GROUPS.iter().enumerate() {
            for (i, &lam) in wave.iter().enumerate() {
                let ln_lam = lam.ln();
                let mut ref_val = 0.0;
                for &(lam0, rel_amp) in group.components {
                    let dv_c = C_KMS * (ln_lam - lam0.ln()) - (-35.0);
                    if dv_c.abs() < 6.0 * 95.0 + 2.0 * DEFAULT_VELSCALE_KMS {
                        let mut acc = 0.0;
                        for j in 0..5 {
                            let frac = (j as f64 + 0.5) / 5.0 - 0.5;
                            let dv = C_KMS * ((ln_lam + frac * dln_gas) - lam0.ln()) - (-35.0);
                            let y = dv / 95.0;
                            acc += (-0.5 * y * y).exp();
                        }
                        ref_val += rel_amp * (acc / 5.0);
                    }
                }
                assert!(
                    (gas[g_idx][i] - ref_val).abs() <= 1e-12 * ref_val.abs().max(1.0),
                    "gas mismatch group {g_idx} px {i}: {} vs {ref_val}",
                    gas[g_idx][i]
                );
            }
        }
    }

    #[test]
    fn scale_invariance_cgs_1e17_spectrum() {
        let truth = PpxfPreset::StarFormingSpiral.defaults();
        let wave = build_log_wavelength_grid(
            DEFAULT_LAMBDA_MIN_A,
            DEFAULT_LAMBDA_MAX_A,
            DEFAULT_VELSCALE_KMS,
        );
        let (flux_o1, err_o1) =
            synthesize_ppxf_spectrum(&wave, DEFAULT_VELSCALE_KMS, &truth, 60.0, 123);

        let scale = 1e-17_f64;
        let flux_cgs: Vec<f64> = flux_o1.iter().map(|&f| f * scale).collect();
        let err_cgs: Vec<f64> = err_o1.iter().map(|&e| e * scale).collect();

        let req_o1 = PpxfFitRequest {
            wavelength_a: Some(wave.clone()),
            flux: Some(flux_o1),
            flux_err: Some(err_o1),
            velscale_kms: Some(DEFAULT_VELSCALE_KMS),
            degree: Some(2),
            mdegree: Some(2),
            fit_gas: Some(true),
            tie_gas_kinematics: Some(false),
            fit_moments_4: Some(true),
            ..Default::default()
        };
        let req_cgs = PpxfFitRequest {
            wavelength_a: Some(wave),
            flux: Some(flux_cgs),
            flux_err: Some(err_cgs),
            ..req_o1.clone()
        };

        let r1 = run_ppxf_fit(&req_o1).expect("O(1) fit should succeed");
        let r2 = run_ppxf_fit(&req_cgs).expect("1e-17 cgs fit should succeed");

        assert_eq!(r1.engine_mode, "analytical_preview");
        assert!(r1.engine_label.contains("Analytical Preview"));
        assert!(
            (r1.stellar.v_kms - r2.stellar.v_kms).abs() < 1e-6,
            "v_kms mismatch: {} vs {}",
            r1.stellar.v_kms,
            r2.stellar.v_kms
        );
        assert!(
            (r1.chi2 - r2.chi2).abs() <= 1e-6 * r1.chi2.abs().max(1.0),
            "chi2 mismatch: {} vs {}",
            r1.chi2,
            r2.chi2
        );
        for (l1, l2) in r1.emission_lines.iter().zip(r2.emission_lines.iter()) {
            assert!(
                (l1.equivalent_width_a - l2.equivalent_width_a).abs()
                    <= 1e-6 * l1.equivalent_width_a.abs().max(1.0),
                "EW mismatch for {}: {} vs {}",
                l1.id,
                l1.equivalent_width_a,
                l2.equivalent_width_a
            );
            assert!(
                (l2.integrated_flux - l1.integrated_flux * scale).abs()
                    <= 1e-6 * (l1.integrated_flux * scale).abs().max(1e-24),
                "integrated_flux scaling mismatch for {}",
                l1.id
            );
        }
    }

    #[test]
    fn flux_conserving_log_rebin_preserves_narrow_spike_flux() {
        // High-resolution linear grid (0.25 A spacing) downsampled to velscale=100 km/s (~1.7 A at 5000 A)
        let n_in = 4000usize;
        let lam0 = 4500.0;
        let dlam = 0.25;
        let wave: Vec<f64> = (0..n_in).map(|i| lam0 + i as f64 * dlam).collect();
        let mut flux = vec![1e-17_f64; n_in];
        // Unresolved 1-pixel emission spike at 5000.0 A (index 2000)
        flux[2000] += 50.0e-17;
        let err = vec![1e-19_f64; n_in];

        let in_edges = compute_pixel_edges(&wave);
        let total_in: f64 = (0..n_in)
            .map(|k| flux[k] * (in_edges[k + 1] - in_edges[k]))
            .sum();

        let (out_wave, out_flux, out_err) =
            rebin_custom_spectrum_to_log_grid(&wave, &flux, &err, 100.0)
                .expect("flux-conserving log rebin should succeed");

        let dln = 100.0 / C_KMS;
        let ln_min = wave[0].ln();
        let in_lo = in_edges[0];
        let in_hi = in_edges[n_in];
        let mut total_out = 0.0;
        for (i, &f) in out_flux.iter().enumerate() {
            let c_ln = ln_min + i as f64 * dln;
            let lo = (c_ln - 0.5 * dln).exp().max(in_lo);
            let hi = (c_ln + 0.5 * dln).exp().min(in_hi);
            total_out += f * (hi - lo);
        }

        // Total integrated flux (including the narrow unresolved spike) must be conserved
        // (up to the small rightmost tail beyond the last floor(ln_span/dln) bin).
        let last_hi = (ln_min + (out_wave.len() as f64 - 0.5) * dln).exp().min(in_hi);
        let tail_in: f64 = (0..n_in)
            .map(|k| {
                let ov = (in_edges[k + 1] - in_edges[k].max(last_hi)).max(0.0);
                flux[k] * ov
            })
            .sum();
        let covered_in = total_in - tail_in;
        assert!(
            ((total_out - covered_in) / covered_in).abs() < 1e-6,
            "flux not conserved: out={total_out:.12e} vs in={covered_in:.12e}"
        );
        // Verify no hardcoded 1e-9 error floor corrupted 1e-19 cgs errors
        assert!(
            out_err.iter().all(|&e| e > 0.0 && e < 1e-17),
            "rebinned cgs errors were corrupted by a hardcoded floor: min={:?}, max={:?}",
            out_err.iter().copied().reduce(f64::min),
            out_err.iter().copied().reduce(f64::max)
        );
    }

    #[test]
    fn rejects_invalid_parameters_and_nonpositive_flux_err() {
        let base = PpxfFitRequest::default();

        for (label, mut bad) in [
            ("negative snr", PpxfFitRequest { snr: Some(-5.0), ..base.clone() }),
            ("nan snr", PpxfFitRequest { snr: Some(f64::NAN), ..base.clone() }),
            ("low velscale", PpxfFitRequest { velscale_kms: Some(5.0), ..base.clone() }),
            ("high velscale", PpxfFitRequest { velscale_kms: Some(500.0), ..base.clone() }),
            ("bad degree", PpxfFitRequest { degree: Some(12), ..base.clone() }),
            ("bad mdegree", PpxfFitRequest { mdegree: Some(12), ..base.clone() }),
            ("bad gas_scale", PpxfFitRequest { gas_scale: Some(-1.0), ..base.clone() }),
            ("bad true_v", PpxfFitRequest { true_v_kms: Some(1500.0), ..base.clone() }),
            ("bad true_sigma", PpxfFitRequest { true_sigma_kms: Some(5.0), ..base.clone() }),
            ("bad engine_mode", PpxfFitRequest { engine_mode: Some("bogus".into()), ..base.clone() }),
        ] {
            assert!(
                run_ppxf_fit(&bad).is_err(),
                "expected Err for {label}"
            );
            bad.wavelength_a = None;
        }

        // Non-positive flux_err must be rejected rather than silently substituted with 0.02
        let wave: Vec<f64> = (0..64).map(|i| 4000.0 + i as f64 * 10.0).collect();
        let flux = vec![1.0; 64];
        let mut bad_err = vec![0.02; 64];
        bad_err[10] = 0.0;
        let req_bad_err = PpxfFitRequest {
            wavelength_a: Some(wave),
            flux: Some(flux),
            flux_err: Some(bad_err),
            ..base
        };
        let err_msg = run_ppxf_fit(&req_bad_err).unwrap_err();
        assert!(err_msg.contains("flux_err"), "unexpected error: {err_msg}");
    }

    #[cfg(unix)]
    #[test]
    fn detect_external_ppxf_honors_cgs_python() {
        use std::os::unix::fs::PermissionsExt;

        let tmp = std::env::temp_dir().join(format!(
            "cgs-ppxf-probe-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp).unwrap();
        let fake_py = tmp.join("fake_ppxf_python.sh");
        std::fs::write(&fake_py, "#!/bin/sh\necho 9.9.9-test\n").unwrap();
        std::fs::set_permissions(&fake_py, std::fs::Permissions::from_mode(0o755)).unwrap();

        let status = detect_external_ppxf_with_python(Some(fake_py.to_str().unwrap()), false);
        let _ = std::fs::remove_dir_all(&tmp);

        assert!(status.external_available);
        assert_eq!(status.external_version.as_deref(), Some("9.9.9-test"));
        assert_eq!(status.python_bin.as_deref(), Some("fake_ppxf_python.sh"));
        assert!(status.native_engine.contains("Analytical Preview"));
    }
}
