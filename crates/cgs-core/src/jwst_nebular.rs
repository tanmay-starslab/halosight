//! JWST NIRSpec / MIRI Emission-Line Diagnostics Lab.
//!
//! Implements publication-grade nebular emission-line diagnostics for local and high-redshift
//! (`z > 4`) JWST NIRSpec/MIRI spectra:
//! - Classic BPT (`[N II] λ6584 / Hα` vs `[O III] λ5007 / Hβ`) with exact Kewley et al. (2001)
//!   extreme starburst and Kauffmann et al. (2003) pure-SF demarcation curves plus high-z
//!   (`z > 4`) JWST ionization/metallicity shift.
//! - VO87 `[S II] λλ6716,6731 / Hα` and `[O I] λ6300 / Hα` diagrams with Kewley et al. (2001,
//!   2006) starburst and Seyfert/LINER demarcations.
//! - WHAN diagram (`EW(Hα)` vs `[N II] λ6584 / Hα`, Cid Fernandes et al. 2011).
//! - Balmer-decrement (`Hα / Hβ = 2.86`) dust extinction `E(B-V)` and line dereddening using
//!   Cardelli, Clayton & Mathis (1989) or Calzetti et al. (2000) attenuation curves.
//! - Direct electron-temperature `T_e([O III])` and `12 + log(O/H)` from auroral
//!   `[O III] λ4363 / λ5007` (Izotov et al. 2006; Pérez-Montero 2017).
//! - Electron density `n_e` from `[S II] λ6716 / λ6731` and `[O II] λ3729 / λ3726` doublets
//!   (Sanders et al. 2016).
//! - Strong-line metallicity calibrations: `R23`, `O3N2` (PP04 & Marino+13), and `N2` (PP04).
//! - Curated JWST CEERS / JADES / GLASS high-z benchmark presets plus CSV and ApJ LaTeX export.

use serde::{Deserialize, Serialize};
use std::f64::consts::LN_10;
use std::fmt::Write as _;
use std::sync::OnceLock;

/// Case B intrinsic Balmer decrement `Hα / Hβ` at `T_e = 10^4 K`, `n_e = 10^2 cm^-3`
/// (Osterbrock & Ferland 2006).
pub const BALMER_CASE_B_HA_HB: f64 = 2.86;

/// Theoretical `[O III] λ5007 / λ4959` doublet flux ratio (Storey & Zeippen 2000).
pub const OIII_5007_4959_RATIO: f64 = 2.98;

/// Rest-frame wavelengths (Angstroms) of standard optical/NIRSpec nebular lines.
pub const WAVE_OII_3726_A: f64 = 3726.03;
pub const WAVE_OII_3729_A: f64 = 3728.82;
pub const WAVE_OIII_4363_A: f64 = 4363.21;
pub const WAVE_HBETA_4861_A: f64 = 4861.33;
pub const WAVE_OIII_4959_A: f64 = 4958.91;
pub const WAVE_OIII_5007_A: f64 = 5006.84;
pub const WAVE_OI_6300_A: f64 = 6300.30;
pub const WAVE_HALPHA_6563_A: f64 = 6562.80;
pub const WAVE_NII_6584_A: f64 = 6583.45;
pub const WAVE_SII_6716_A: f64 = 6716.44;
pub const WAVE_SII_6731_A: f64 = 6730.82;

/// Sanders et al. (2016, ApJ 816, 23, Table 1) `[S II] λ6716 / λ6731` density constants.
pub const SII_NE_A: f64 = 0.4315;
pub const SII_NE_B: f64 = 2107.0;
pub const SII_NE_C: f64 = 627.1;

/// Sanders et al. (2016, ApJ 816, 23, Table 1) `[O II] λ3729 / λ3726` density constants.
pub const OII_NE_A: f64 = 0.3771;
pub const OII_NE_B: f64 = 2468.0;
pub const OII_NE_C: f64 = 638.4;

/// Dust attenuation / extinction law selection.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum DustLaw {
    /// Cardelli, Clayton & Mathis (1989) Milky Way extinction (`R_V = 3.1`).
    #[default]
    Cardelli89,
    /// Calzetti et al. (2000) starburst attenuation (`R_V = 4.05`).
    Calzetti00,
}

impl DustLaw {
    pub fn r_v(self) -> f64 {
        match self {
            Self::Cardelli89 => 3.1,
            Self::Calzetti00 => 4.05,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Cardelli89 => "Cardelli et al. (1989) R_V = 3.1",
            Self::Calzetti00 => "Calzetti et al. (2000) R_V = 4.05",
        }
    }
}

/// Curated JWST CEERS / JADES / GLASS & local reference benchmark IDs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum JwstNebularPresetId {
    JadesGsZ7,
    Ceers1019,
    GlassSmacs04590,
    Ceers1027Z5,
    LocalStarForming,
    LocalSeyfert2,
    LocalLinerRetired,
}

/// Observed rest-frame emission-line fluxes (arbitrary consistent flux units, e.g. `10^-19 erg s^-1 cm^-2`).
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct NebularLineFluxes {
    /// `[O II] λ3726` flux (optional; used for `[O II]` density and `R23`/`O32`).
    #[serde(default)]
    pub oii_3726: Option<f64>,
    /// `[O II] λ3729` flux (optional; used for `[O II]` density and `R23`/`O32`).
    #[serde(default)]
    pub oii_3729: Option<f64>,
    /// Auroral `[O III] λ4363` flux (optional; enables direct `T_e` method).
    #[serde(default)]
    pub oiii_4363: Option<f64>,
    /// `Hβ λ4861` flux (required positive).
    pub hbeta_4861: f64,
    /// `[O III] λ4959` flux (optional; defaults to `oiii_5007 / 2.98` when omitted).
    #[serde(default)]
    pub oiii_4959: Option<f64>,
    /// `[O III] λ5007` flux (required positive).
    pub oiii_5007: f64,
    /// `[O I] λ6300` flux (optional; enables VO87 `[O I]` diagram).
    #[serde(default)]
    pub oi_6300: Option<f64>,
    /// `Hα λ6563` flux (required positive).
    pub halpha_6563: f64,
    /// `[N II] λ6584` flux (required positive for classic BPT / WHAN).
    pub nii_6584: f64,
    /// `[S II] λ6716` flux (optional; enables VO87 `[S II]` diagram and `n_e`).
    #[serde(default)]
    pub sii_6716: Option<f64>,
    /// `[S II] λ6731` flux (optional; enables VO87 `[S II]` diagram and `n_e`).
    #[serde(default)]
    pub sii_6731: Option<f64>,
    /// Rest-frame `EW(Hα)` in Angstroms (optional; enables WHAN diagram).
    #[serde(default)]
    pub ew_halpha_angstrom: Option<f64>,
}

/// Request payload for `POST /api/jwst-nebular/analyze`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JwstNebularRequest {
    /// Optional preset ID; if provided and `fluxes` is `None`, loads that benchmark's fluxes.
    #[serde(default)]
    pub preset_id: Option<JwstNebularPresetId>,
    /// Optional custom target label.
    #[serde(default)]
    pub label: Option<String>,
    /// Spectroscopic redshift `z` (used for high-z `z > 4` JWST BPT shift & observed wavelengths).
    #[serde(default)]
    pub redshift: Option<f64>,
    /// Dust attenuation law for Balmer-decrement dereddening.
    #[serde(default)]
    pub dust_law: DustLaw,
    /// Whether to apply Balmer-decrement dereddening to line ratios and metallicities (default true).
    #[serde(default = "default_true")]
    pub apply_dust_correction: bool,
    /// Optional explicit line fluxes overriding the preset.
    #[serde(default)]
    pub fluxes: Option<NebularLineFluxes>,
}

fn default_true() -> bool {
    true
}

/// BPT `[N II]` diagram classification.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BptNiiClass {
    StarForming,
    Composite,
    Seyfert,
    Liner,
}

impl BptNiiClass {
    pub fn label(self) -> &'static str {
        match self {
            Self::StarForming => "Star-Forming",
            Self::Composite => "Composite",
            Self::Seyfert => "AGN (Seyfert)",
            Self::Liner => "AGN (LINER)",
        }
    }
}

/// VO87 `[S II]` and `[O I]` diagram classification.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Vo87Class {
    StarForming,
    Seyfert,
    Liner,
}

impl Vo87Class {
    pub fn label(self) -> &'static str {
        match self {
            Self::StarForming => "Star-Forming",
            Self::Seyfert => "Seyfert",
            Self::Liner => "LINER",
        }
    }
}

/// WHAN diagram classification (Cid Fernandes et al. 2011).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WhanClass {
    PureStarForming,
    StrongAgn,
    WeakAgn,
    Retired,
    Passive,
}

impl WhanClass {
    pub fn label(self) -> &'static str {
        match self {
            Self::PureStarForming => "SF (Pure Star-Forming)",
            Self::StrongAgn => "sAGN (Strong AGN)",
            Self::WeakAgn => "wAGN (Weak AGN)",
            Self::Retired => "RG (Retired Galaxy)",
            Self::Passive => "PG (Passive / Line-less)",
        }
    }
}

/// Sensitivity regime for doublet electron density indicators.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DensityRegime {
    LowDensityLimit,
    Sensitive,
    HighDensityLimit,
}

/// Doublet electron density measurement.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ElectronDensityEstimate {
    pub doublet: String,
    pub ratio: f64,
    pub low_density_asymptote: f64,
    pub high_density_asymptote: f64,
    pub ne_cm3: f64,
    pub regime: DensityRegime,
}

/// Balmer-decrement dust extinction summary.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DustExtinctionResult {
    pub law: DustLaw,
    pub law_label: String,
    pub r_v: f64,
    pub observed_ha_hb: f64,
    pub intrinsic_ha_hb: f64,
    pub k_hbeta: f64,
    pub k_halpha: f64,
    pub e_b_minus_v: f64,
    pub a_v_mag: f64,
    pub applied: bool,
}

/// Direct `T_e` electron temperature and ionic/total oxygen abundance.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DirectTeResult {
    pub oiii_4363_to_5007: f64,
    pub r_o3_ratio: f64,
    pub te_oiii_k: f64,
    pub te_oii_k: f64,
    pub log_o2plus_h: f64,
    pub log_o1plus_h: Option<f64>,
    pub direct_12_plus_log_oh: f64,
    pub z_over_zsun: f64,
}

/// Strong-line metallicity indicators (`R23`, `O3N2`, `N2`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StrongLineMetallicity {
    pub log_n2: f64,
    pub o3n2_index: f64,
    pub log_r23: Option<f64>,
    pub log_o32: Option<f64>,
    pub oh_n2_pp04_linear: f64,
    pub oh_n2_pp04_cubic: f64,
    pub oh_o3n2_pp04: f64,
    pub oh_o3n2_marino13: f64,
    pub oh_r23_branch: Option<String>,
    pub oh_r23_sanders24: Option<f64>,
    pub log_u_o32: Option<f64>,
}

/// 2D curve point for plotting diagnostic demarcations.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct CurvePoint {
    pub x: f64,
    pub y: f64,
}

/// Precomputed demarcation curves for BPT, VO87, and WHAN diagrams.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiagnosticCurves {
    pub bpt_nii_ke01: Vec<CurvePoint>,
    pub bpt_nii_ka03: Vec<CurvePoint>,
    pub bpt_nii_highz_jwst: Vec<CurvePoint>,
    pub bpt_nii_schawinski07: Vec<CurvePoint>,
    pub vo87_sii_ke01: Vec<CurvePoint>,
    pub vo87_sii_ke06_sy_liner: Vec<CurvePoint>,
    pub vo87_oi_ke01: Vec<CurvePoint>,
    pub vo87_oi_ke06_sy_liner: Vec<CurvePoint>,
}

/// Full BPT / VO87 / WHAN diagnostic coordinates and classifications.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiagnosticClassification {
    pub log_nii_ha: f64,
    pub log_oiii_hb: f64,
    pub bpt_nii_class: BptNiiClass,
    pub bpt_highz_shift_dx: f64,
    pub bpt_highz_shift_dy: f64,
    pub highz_jwst_sf_compatible: bool,
    pub highz_jwst_note: Option<String>,
    pub log_sii_ha: Option<f64>,
    pub vo87_sii_class: Option<Vo87Class>,
    pub log_oi_ha: Option<f64>,
    pub vo87_oi_class: Option<Vo87Class>,
    pub ew_halpha_angstrom: Option<f64>,
    pub log_ew_halpha: Option<f64>,
    pub whan_class: Option<WhanClass>,
}

/// Curated JWST / local benchmark preset specification.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JwstNebularPresetSpec {
    pub id: JwstNebularPresetId,
    pub label: String,
    pub survey: String,
    pub instrument: String,
    pub redshift: f64,
    pub citation: String,
    pub summary: String,
    pub fluxes: NebularLineFluxes,
}

/// Benchmark point plotted on BPT / VO87 / WHAN overlays for comparison.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BenchmarkPlotPoint {
    pub id: JwstNebularPresetId,
    pub label: String,
    pub survey: String,
    pub redshift: f64,
    pub log_nii_ha: f64,
    pub log_oiii_hb: f64,
    pub log_sii_ha: Option<f64>,
    pub log_oi_ha: Option<f64>,
    pub log_ew_halpha: Option<f64>,
    pub bpt_nii_class: BptNiiClass,
}

/// Complete analysis result returned by [`analyze_jwst_nebular`] and `POST /api/jwst-nebular/analyze`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JwstNebularAnalysisResult {
    pub label: String,
    pub preset_id: Option<JwstNebularPresetId>,
    pub redshift: f64,
    pub observed_fluxes: NebularLineFluxes,
    pub dereddened_fluxes: NebularLineFluxes,
    pub dust: DustExtinctionResult,
    pub diagnostics: DiagnosticClassification,
    pub ne_sii: Option<ElectronDensityEstimate>,
    pub ne_oii: Option<ElectronDensityEstimate>,
    pub adopted_ne_cm3: f64,
    pub direct_te: Option<DirectTeResult>,
    pub strong_line: StrongLineMetallicity,
    pub curves: DiagnosticCurves,
    pub benchmarks: Vec<BenchmarkPlotPoint>,
    pub csv: String,
    pub apj_latex: String,
}

// ============================================================================
// Extinction / Attenuation Curves & Balmer Decrement
// ============================================================================

/// Cardelli, Clayton & Mathis (1989, ApJ 345, 245) optical/NIR `k(λ) = A(λ) / E(B-V)`
/// for `R_V = 3.1` (wavelength in Angstroms).
pub fn cardelli89_k_lambda(lambda_angstrom: f64) -> f64 {
    if !lambda_angstrom.is_finite() {
        return 0.0;
    }
    const R_V: f64 = 3.1;
    let x = 1.0e4 / lambda_angstrom.max(1000.0); // inverse microns
    let (a, b) = if x < 1.1 {
        // Infrared
        let x161 = x.powf(1.61);
        (0.574 * x161, -0.527 * x161)
    } else if x <= 3.3 {
        // Optical / NIR polynomial in y = x - 1.82 via Horner's method
        let y = x - 1.82;
        let a = 1.0
            + y * (0.17699
                + y * (-0.50447
                    + y * (-0.02427
                        + y * (0.72085 + y * (0.01979 + y * (-0.77530 + 0.32999 * y))))));
        let b = y
            * (1.41338
                + y * (2.28305
                    + y * (1.07233
                        + y * (-5.38434 + y * (-0.62251 + y * (5.30260 - 2.09002 * y))))));
        (a, b)
    } else if x <= 8.0 {
        // Near-UV (3.3 < x <= 8.0 um^-1), Cardelli, Clayton & Mathis (1989) Eqs. (4a)-(4b)
        let (fa, fb) = if x >= 5.9 {
            let d = x - 5.9;
            let d2 = d * d;
            (d2 * (-0.04473 - 0.009779 * d), d2 * (0.2130 + 0.1207 * d))
        } else {
            (0.0, 0.0)
        };
        let dx_a = x - 4.67;
        let dx_b = x - 4.62;
        let a = 1.752 - 0.316 * x - 0.104 / (dx_a * dx_a + 0.341) + fa;
        let b = -3.090 + 1.825 * x + 1.206 / (dx_b * dx_b + 0.263) + fb;
        (a, b)
    } else {
        // Far-UV (8.0 < x <= 10.0 um^-1), Cardelli, Clayton & Mathis (1989) Eqs. (5a)-(5b)
        let d = x - 8.0;
        let a = -1.073 + d * (-0.628 + d * (0.137 - 0.070 * d));
        let b = 13.670 + d * (4.257 + d * (-0.420 + 0.374 * d));
        (a, b)
    };
    (a * R_V + b).max(0.0)
}

#[inline]
const fn cardelli89_k_lambda_optical_const(lambda_angstrom: f64) -> f64 {
    const R_V: f64 = 3.1;
    let x = 1.0e4 / lambda_angstrom;
    let y = x - 1.82;
    let a = 1.0
        + y * (0.17699
            + y * (-0.50447
                + y * (-0.02427
                    + y * (0.72085 + y * (0.01979 + y * (-0.77530 + 0.32999 * y))))));
    let b = y
        * (1.41338
            + y * (2.28305
                + y * (1.07233
                    + y * (-5.38434 + y * (-0.62251 + y * (5.30260 - 2.09002 * y))))));
    (a * R_V + b).max(0.0)
}

/// Calzetti et al. (2000, ApJ 533, 682) starburst attenuation `k(λ)` (`R_V = 4.05`,
/// wavelength in Angstroms).
pub const fn calzetti00_k_lambda(lambda_angstrom: f64) -> f64 {
    const R_V: f64 = 4.05;
    let raw = lambda_angstrom * 1.0e-4;
    let lam_um = if raw.is_nan() || raw < 0.12 {
        0.12
    } else if raw > 2.20 {
        2.20
    } else {
        raw
    };
    let inv = 1.0 / lam_um;
    let k = if lam_um < 0.63 {
        2.659 * (-2.156 + inv * (1.509 + inv * (-0.198 + 0.011 * inv))) + R_V
    } else {
        2.659 * (-1.857 + 1.040 * inv) + R_V
    };
    if k > 0.0 { k } else { 0.0 }
}

#[derive(Clone, Copy)]
struct LineDustK {
    oii_3726: f64,
    oii_3729: f64,
    oiii_4363: f64,
    hbeta_4861: f64,
    oiii_4959: f64,
    oiii_5007: f64,
    oi_6300: f64,
    halpha_6563: f64,
    nii_6584: f64,
    sii_6716: f64,
    sii_6731: f64,
}

const CARDELLI89_LINE_K: LineDustK = LineDustK {
    oii_3726: cardelli89_k_lambda_optical_const(WAVE_OII_3726_A),
    oii_3729: cardelli89_k_lambda_optical_const(WAVE_OII_3729_A),
    oiii_4363: cardelli89_k_lambda_optical_const(WAVE_OIII_4363_A),
    hbeta_4861: cardelli89_k_lambda_optical_const(WAVE_HBETA_4861_A),
    oiii_4959: cardelli89_k_lambda_optical_const(WAVE_OIII_4959_A),
    oiii_5007: cardelli89_k_lambda_optical_const(WAVE_OIII_5007_A),
    oi_6300: cardelli89_k_lambda_optical_const(WAVE_OI_6300_A),
    halpha_6563: cardelli89_k_lambda_optical_const(WAVE_HALPHA_6563_A),
    nii_6584: cardelli89_k_lambda_optical_const(WAVE_NII_6584_A),
    sii_6716: cardelli89_k_lambda_optical_const(WAVE_SII_6716_A),
    sii_6731: cardelli89_k_lambda_optical_const(WAVE_SII_6731_A),
};

const CALZETTI00_LINE_K: LineDustK = LineDustK {
    oii_3726: calzetti00_k_lambda(WAVE_OII_3726_A),
    oii_3729: calzetti00_k_lambda(WAVE_OII_3729_A),
    oiii_4363: calzetti00_k_lambda(WAVE_OIII_4363_A),
    hbeta_4861: calzetti00_k_lambda(WAVE_HBETA_4861_A),
    oiii_4959: calzetti00_k_lambda(WAVE_OIII_4959_A),
    oiii_5007: calzetti00_k_lambda(WAVE_OIII_5007_A),
    oi_6300: calzetti00_k_lambda(WAVE_OI_6300_A),
    halpha_6563: calzetti00_k_lambda(WAVE_HALPHA_6563_A),
    nii_6584: calzetti00_k_lambda(WAVE_NII_6584_A),
    sii_6716: calzetti00_k_lambda(WAVE_SII_6716_A),
    sii_6731: calzetti00_k_lambda(WAVE_SII_6731_A),
};

#[inline]
const fn line_dust_k(law: DustLaw) -> &'static LineDustK {
    match law {
        DustLaw::Cardelli89 => &CARDELLI89_LINE_K,
        DustLaw::Calzetti00 => &CALZETTI00_LINE_K,
    }
}

/// Evaluate `k(λ)` for the chosen dust law at rest wavelength `lambda_angstrom` (Å).
pub fn dust_k_lambda(law: DustLaw, lambda_angstrom: f64) -> f64 {
    match law {
        DustLaw::Cardelli89 => cardelli89_k_lambda(lambda_angstrom),
        DustLaw::Calzetti00 => calzetti00_k_lambda(lambda_angstrom),
    }
}

/// Compute `E(B-V)` from the observed Balmer decrement `F(Hα) / F(Hβ)` assuming intrinsic Case B
/// `2.86`. Returns `0.0` when `F(Hα) / F(Hβ) <= 2.86`.
pub fn balmer_decrement_ebv(obs_ha_hb: f64, law: DustLaw) -> f64 {
    if !obs_ha_hb.is_finite() || obs_ha_hb <= BALMER_CASE_B_HA_HB {
        return 0.0;
    }
    let lk = line_dust_k(law);
    balmer_decrement_ebv_with_k(obs_ha_hb, lk.hbeta_4861, lk.halpha_6563)
}

#[inline]
fn balmer_decrement_ebv_with_k(obs_ha_hb: f64, k_hb: f64, k_ha: f64) -> f64 {
    if !obs_ha_hb.is_finite() || obs_ha_hb <= BALMER_CASE_B_HA_HB {
        return 0.0;
    }
    let delta_k = (k_hb - k_ha).max(1.0e-6);
    ((2.5 / delta_k) * (obs_ha_hb / BALMER_CASE_B_HA_HB).log10()).max(0.0)
}

/// Deredden an emission-line flux at rest wavelength `lambda_angstrom` (Å) given `E(B-V)`.
pub fn deredden_flux(flux: f64, lambda_angstrom: f64, ebv: f64, law: DustLaw) -> f64 {
    if !flux.is_finite() || flux == 0.0 {
        return 0.0;
    }
    if !ebv.is_finite() || ebv <= 0.0 {
        return flux;
    }
    let k_lam = dust_k_lambda(law, lambda_angstrom);
    let exponent = (0.4 * LN_10 * k_lam * ebv).min(700.0);
    let out = flux * exponent.exp();
    if out.is_finite() { out } else { 0.0 }
}

// ============================================================================
// BPT / VO87 / WHAN Demarcation Curves & Classifiers
// ============================================================================

/// Kewley et al. (2001, ApJ 556, 121) extreme starburst demarcation for `[N II]/Hα` BPT.
/// Valid for `x = log10([N II]/Hα) < 0.47`.
pub fn kewley01_bpt_nii(x: f64) -> Option<f64> {
    if x.is_finite() && x < 0.47 {
        let y = 0.61 / (x - 0.47) + 1.19;
        y.is_finite().then_some(y)
    } else {
        None
    }
}

/// Kauffmann et al. (2003, MNRAS 346, 1055) pure star-forming demarcation for `[N II]/Hα` BPT.
/// Valid for `x = log10([N II]/Hα) < 0.05`.
pub fn kauffmann03_bpt_nii(x: f64) -> Option<f64> {
    if x.is_finite() && x < 0.05 {
        let y = 0.61 / (x - 0.05) + 1.30;
        y.is_finite().then_some(y)
    } else {
        None
    }
}

/// Schawinski et al. (2007) Seyfert/LINER divider in `[N II]` BPT: `y = 1.05 * x + 0.45`.
pub fn schawinski07_sy_liner_nii(x: f64) -> f64 {
    1.05 * x + 0.45
}

/// High-redshift (`z > 4`) JWST shifted starburst locus (Kewley et al. 2013 cosmic evolution +
/// JWST high-z low-metallicity/high-ionization offset for `z > 4`, Cameron+23 / Scholtz+23).
pub fn jwst_highz_bpt_shift(redshift: f64) -> (f64, f64) {
    if !redshift.is_finite() {
        return (0.0, 0.0);
    }
    if redshift <= 4.0 {
        let z_clamped = redshift.clamp(0.0, 4.0);
        // Smooth cosmic evolution up to z=4 (Kewley+13)
        let dx = -0.03 * z_clamped;
        let dy = 0.05 * z_clamped;
        (dx, dy)
    } else {
        // Additional JWST z > 4 high-ionization, low-N/O shift
        let frac = ((redshift - 4.0) / 4.0).clamp(0.0, 1.0);
        let dx = -0.12 - 0.28 * frac;
        let dy = 0.20 + 0.22 * frac;
        (dx, dy)
    }
}

/// Redshift-shifted extreme starburst boundary for `[N II]` BPT at redshift `z`.
pub fn jwst_highz_bpt_nii_curve(x: f64, redshift: f64) -> Option<f64> {
    if !x.is_finite() || !redshift.is_finite() {
        return None;
    }
    let (dx, dy) = jwst_highz_bpt_shift(redshift);
    let x_shifted = x - dx;
    if x_shifted < 0.47 {
        let y = 0.61 / (x_shifted - 0.47) + 1.19 + dy;
        y.is_finite().then_some(y)
    } else {
        None
    }
}

/// Classify a galaxy in the classic `[N II]` BPT diagram using Kewley+01, Kauffmann+03, and
/// Schawinski+07 boundaries.
pub fn classify_bpt_nii(log_nii_ha: f64, log_oiii_hb: f64) -> BptNiiClass {
    if let Some(y_ka03) = kauffmann03_bpt_nii(log_nii_ha) {
        if log_oiii_hb <= y_ka03 {
            return BptNiiClass::StarForming;
        }
    }
    if let Some(y_ke01) = kewley01_bpt_nii(log_nii_ha) {
        if log_oiii_hb <= y_ke01 {
            return BptNiiClass::Composite;
        }
    }
    if log_oiii_hb >= schawinski07_sy_liner_nii(log_nii_ha) {
        BptNiiClass::Seyfert
    } else {
        BptNiiClass::Liner
    }
}

/// Kewley et al. (2001) extreme starburst demarcation for VO87 `[S II]/Hα` (`x < 0.32`).
pub fn kewley01_vo87_sii(x: f64) -> Option<f64> {
    if x.is_finite() && x < 0.32 {
        let y = 0.72 / (x - 0.32) + 1.30;
        y.is_finite().then_some(y)
    } else {
        None
    }
}

/// Kewley et al. (2006) Seyfert/LINER demarcation for VO87 `[S II]/Hα`: `y = 1.89 * x + 0.76`.
pub fn kewley06_sy_liner_sii(x: f64) -> f64 {
    1.89 * x + 0.76
}

/// Classify a galaxy in the VO87 `[S II]` diagram.
pub fn classify_vo87_sii(log_sii_ha: f64, log_oiii_hb: f64) -> Vo87Class {
    if let Some(y_ke01) = kewley01_vo87_sii(log_sii_ha) {
        if log_oiii_hb <= y_ke01 {
            return Vo87Class::StarForming;
        }
    }
    if log_oiii_hb >= kewley06_sy_liner_sii(log_sii_ha) {
        Vo87Class::Seyfert
    } else {
        Vo87Class::Liner
    }
}

/// Kewley et al. (2001) extreme starburst demarcation for VO87 `[O I]/Hα` (`x < -0.59`).
pub fn kewley01_vo87_oi(x: f64) -> Option<f64> {
    if x.is_finite() && x < -0.59 {
        let y = 0.73 / (x + 0.59) + 1.33;
        y.is_finite().then_some(y)
    } else {
        None
    }
}

/// Kewley et al. (2006) Seyfert/LINER demarcation for VO87 `[O I]/Hα`: `y = 1.18 * x + 1.30`.
pub fn kewley06_sy_liner_oi(x: f64) -> f64 {
    1.18 * x + 1.30
}

/// Classify a galaxy in the VO87 `[O I]` diagram.
pub fn classify_vo87_oi(log_oi_ha: f64, log_oiii_hb: f64) -> Vo87Class {
    if let Some(y_ke01) = kewley01_vo87_oi(log_oi_ha) {
        if log_oiii_hb <= y_ke01 {
            return Vo87Class::StarForming;
        }
    }
    if log_oiii_hb >= kewley06_sy_liner_oi(log_oi_ha) {
        Vo87Class::Seyfert
    } else {
        Vo87Class::Liner
    }
}

/// Classify a galaxy in the WHAN diagram (Cid Fernandes et al. 2011, MNRAS 413, 1687).
pub fn classify_whan(log_nii_ha: f64, ew_halpha_angstrom: f64) -> WhanClass {
    if ew_halpha_angstrom < 0.5 {
        WhanClass::Passive
    } else if ew_halpha_angstrom < 3.0 {
        WhanClass::Retired
    } else if log_nii_ha < -0.40 {
        WhanClass::PureStarForming
    } else if ew_halpha_angstrom < 6.0 {
        WhanClass::WeakAgn
    } else {
        WhanClass::StrongAgn
    }
}

// ============================================================================
// Electron Density n_e ([S II] & [O II]) and Direct T_e Metallicity
// ============================================================================

/// Invert a collisionally excited doublet ratio `R = F_blue / F_red` to electron density `n_e`
/// (`cm^-3`) using the Sanders et al. (2016) formula `n_e(R) = (c * R - a * b) / (a - R)`,
/// scaled by `sqrt(T_e / 10^4 K)`.
pub fn doublet_electron_density(
    doublet: &str,
    ratio: f64,
    a: f64,
    b: f64,
    c: f64,
    te_k: f64,
) -> ElectronDensityEstimate {
    let r_low = (a * b) / c;
    let r_high = a;
    let te_eff = if te_k.is_finite() {
        te_k.clamp(3_000.0, 40_000.0)
    } else {
        1.0e4
    };
    let t_scale = (te_eff / 1.0e4).sqrt();

    if !ratio.is_finite() || ratio >= r_low - 1.0e-4 {
        ElectronDensityEstimate {
            doublet: doublet.to_string(),
            ratio: if ratio.is_finite() { ratio } else { r_low },
            low_density_asymptote: r_low,
            high_density_asymptote: r_high,
            ne_cm3: 10.0 * t_scale,
            regime: DensityRegime::LowDensityLimit,
        }
    } else if ratio <= r_high + 1.0e-4 {
        ElectronDensityEstimate {
            doublet: doublet.to_string(),
            ratio,
            low_density_asymptote: r_low,
            high_density_asymptote: r_high,
            ne_cm3: 1.0e5 * t_scale,
            regime: DensityRegime::HighDensityLimit,
        }
    } else {
        let ne_1e4 = (c * ratio - a * b) / (a - ratio);
        ElectronDensityEstimate {
            doublet: doublet.to_string(),
            ratio,
            low_density_asymptote: r_low,
            high_density_asymptote: r_high,
            ne_cm3: (ne_1e4 * t_scale).clamp(1.0, 1.0e5),
            regime: DensityRegime::Sensitive,
        }
    }
}

/// Forward `[S II] λ6716 / λ6731` doublet ratio as a function of `n_e` (`cm^-3`) at `10^4 K`.
pub fn sii_ratio_from_ne(ne_cm3: f64) -> f64 {
    if ne_cm3.is_infinite() && ne_cm3.is_sign_positive() {
        return SII_NE_A;
    }
    let ne = if ne_cm3.is_finite() {
        ne_cm3.max(0.0)
    } else {
        0.0
    };
    SII_NE_A * (ne + SII_NE_B) / (ne + SII_NE_C)
}

/// Forward `[O II] λ3729 / λ3726` doublet ratio as a function of `n_e` (`cm^-3`) at `10^4 K`.
pub fn oii_ratio_from_ne(ne_cm3: f64) -> f64 {
    if ne_cm3.is_infinite() && ne_cm3.is_sign_positive() {
        return OII_NE_A;
    }
    let ne = if ne_cm3.is_finite() {
        ne_cm3.max(0.0)
    } else {
        0.0
    };
    OII_NE_A * (ne + OII_NE_B) / (ne + OII_NE_C)
}

/// Compute `n_e` from `[S II] λ6716 / λ6731` (Sanders et al. 2016).
pub fn electron_density_sii(ratio_6716_6731: f64, te_k: f64) -> ElectronDensityEstimate {
    doublet_electron_density(
        "[S II] 6716/6731",
        ratio_6716_6731,
        SII_NE_A,
        SII_NE_B,
        SII_NE_C,
        te_k,
    )
}

/// Compute `n_e` from `[O II] λ3729 / λ3726` (Sanders et al. 2016).
pub fn electron_density_oii(ratio_3729_3726: f64, te_k: f64) -> ElectronDensityEstimate {
    doublet_electron_density(
        "[O II] 3729/3726",
        ratio_3729_3726,
        OII_NE_A,
        OII_NE_B,
        OII_NE_C,
        te_k,
    )
}

/// Solve for `T_e([O III])` in Kelvin from `R_O3 = (F_4959 + F_5007) / F_4363` using the
/// Izotov et al. (2006, A&A 448, 955, Eq. 1–2) iterative relation.
pub fn direct_te_oiii_k(r_o3_ratio: f64) -> Option<f64> {
    if !r_o3_ratio.is_finite() || r_o3_ratio <= 10.0 {
        return None;
    }
    let log_r = r_o3_ratio.log10();
    let mut t3 = 1.5_f64; // initial guess 15,000 K
    for _ in 0..12 {
        let ct = (8.44 + t3 * (-1.09 + t3 * (0.5 - 0.08 * t3))).max(0.5);
        let denom = log_r - ct.log10();
        if denom <= 0.05 {
            return None;
        }
        let next_t3 = (1.432 / denom).clamp(0.4, 3.8);
        if (next_t3 - t3).abs() < 1.0e-7 {
            t3 = next_t3;
            break;
        }
        t3 = next_t3;
    }
    Some(t3 * 1.0e4)
}

/// Compute direct `T_e` oxygen abundance (`12 + log(O/H)`) from `[O III] λ4363, λ4959, λ5007`,
/// `Hβ`, optional `[O II] λλ3726,3729`, and `n_e` (`cm^-3`) following Izotov et al. (2006) &
/// Pérez-Montero (2017).
pub fn compute_direct_te_metallicity(
    f_4363: f64,
    f_4959: f64,
    f_5007: f64,
    f_hbeta: f64,
    f_oii_sum: Option<f64>,
    ne_cm3: f64,
) -> Option<DirectTeResult> {
    if !f_4363.is_finite()
        || !f_4959.is_finite()
        || !f_5007.is_finite()
        || !f_hbeta.is_finite()
        || f_4363 <= 0.0
        || f_4959 < 0.0
        || f_5007 <= 0.0
        || f_hbeta <= 0.0
    {
        return None;
    }
    let r_o3 = (f_4959 + f_5007) / f_4363;
    let te_oiii_k = direct_te_oiii_k(r_o3)?;
    Some(compute_direct_te_metallicity_with_te(
        f_4363,
        f_4959,
        f_5007,
        f_hbeta,
        f_oii_sum,
        ne_cm3,
        r_o3,
        te_oiii_k,
    ))
}

#[allow(clippy::too_many_arguments)]
fn compute_direct_te_metallicity_with_te(
    f_4363: f64,
    f_4959: f64,
    f_5007: f64,
    f_hbeta: f64,
    f_oii_sum: Option<f64>,
    ne_cm3: f64,
    r_o3: f64,
    te_oiii_k: f64,
) -> DirectTeResult {
    let t3 = te_oiii_k * 1.0e-4;
    // Garnett (1992) low-ionization zone temperature relation
    let t2 = (0.7 * t3 + 0.3).clamp(0.5, 2.8);
    let te_oii_k = t2 * 1.0e4;
    let inv_hb = 1.0 / f_hbeta;

    // Izotov et al. (2006) Eq. 3: 12 + log(O2+ / H+)
    let log_o2plus_h = ((f_4959 + f_5007) * inv_hb).log10()
        + 6.200
        + 1.251 / t3
        - 0.55 * t3.log10()
        - 0.014 * t3;

    // Izotov et al. (2006) Eq. 4: 12 + log(O+ / H+)
    let ne_eff = if ne_cm3.is_finite() {
        ne_cm3.clamp(0.0, 1.0e8)
    } else {
        100.0
    };
    let log_o1plus_h = f_oii_sum
        .filter(|&v| v.is_finite() && v > 0.0)
        .map(|oii| {
            let x_e = 1.0e-4 * ne_eff / t2.sqrt();
            (oii * inv_hb).log10()
                + 5.961
                + 1.676 / t2
                - 0.40 * t2.log10()
                - 0.034 * t2
                + (1.0 + 1.35 * x_e).log10()
        });

    let o2_lin = ((log_o2plus_h - 12.0) * LN_10).exp();
    let o1_lin = log_o1plus_h
        .map(|v| ((v - 12.0) * LN_10).exp())
        .unwrap_or(0.0);
    let direct_12_plus_log_oh = 12.0 + (o2_lin + o1_lin).log10();
    // Solar oxygen abundance 12 + log(O/H)_sun = 8.69 (Asplund et al. 2009)
    let z_over_zsun = ((direct_12_plus_log_oh - 8.69) * LN_10).exp();

    DirectTeResult {
        oiii_4363_to_5007: f_4363 / f_5007,
        r_o3_ratio: r_o3,
        te_oiii_k,
        te_oii_k,
        log_o2plus_h,
        log_o1plus_h,
        direct_12_plus_log_oh,
        z_over_zsun,
    }
}

/// Compute strong-line metallicity calibrations (`N2`, `O3N2`, `R23`) and `O32` ionization parameter.
pub fn compute_strong_line_metallicity(
    f_oiii_5007: f64,
    f_oiii_4959: f64,
    f_hbeta: f64,
    f_nii_6584: f64,
    f_halpha: f64,
    f_oii_sum: Option<f64>,
) -> StrongLineMetallicity {
    let sanitize_pos = |v: f64| if v.is_finite() { v.max(0.0) } else { 0.0 };
    let f_oiii_5007 = sanitize_pos(f_oiii_5007);
    let f_oiii_4959 = sanitize_pos(f_oiii_4959);
    let f_hbeta = sanitize_pos(f_hbeta);
    let f_nii_6584 = sanitize_pos(f_nii_6584);
    let f_halpha = sanitize_pos(f_halpha);
    let inv_ha = 1.0 / f_halpha.max(1.0e-30);
    let inv_hb = 1.0 / f_hbeta.max(1.0e-30);
    let log_n2 = (f_nii_6584 * inv_ha).clamp(1.0e-12, 1.0e12).log10();
    let log_o3 = (f_oiii_5007 * inv_hb).clamp(1.0e-12, 1.0e12).log10();
    let o3n2_index = log_o3 - log_n2;

    // Pettini & Pagel (2004): N2 calibrated over [-2.5, -0.3]
    let log_n2_pp04 = log_n2.clamp(-2.5, -0.3);
    let oh_n2_pp04_linear = 8.90 + 0.57 * log_n2_pp04;
    let oh_n2_pp04_cubic =
        9.37 + log_n2_pp04 * (2.03 + log_n2_pp04 * (1.26 + 0.32 * log_n2_pp04));
    let o3n2_pp04 = o3n2_index.clamp(-1.0, 2.5);
    let oh_o3n2_pp04 = 8.73 - 0.32 * o3n2_pp04;
    // Marino et al. (2013)
    let o3n2_m13 = o3n2_index.clamp(-1.1, 1.7);
    let oh_o3n2_marino13 = 8.533 - 0.214 * o3n2_m13;

    let (log_r23, log_o32, oh_r23_branch, oh_r23_sanders24, log_u_o32) =
        if let Some(oii) = f_oii_sum.filter(|&v| v.is_finite() && v > 0.0) {
            let r23 = ((oii + f_oiii_4959 + f_oiii_5007) * inv_hb).clamp(1.0e-12, 1.0e12);
            let lr23 = r23.log10();
            let lo32 = (f_oiii_5007 / oii).clamp(1.0e-12, 1.0e12).log10();

            // Select R23 branch using N2 and O32 (turnover near 12+log(O/H) ~ 8.0, log R23 ~ 0.96)
            let lower_branch = log_n2 < -1.1 || lo32 > 0.45;
            let branch = if lower_branch {
                "lower (metal-poor)".to_string()
            } else {
                "upper (metal-rich)".to_string()
            };
            // Sanders et al. (2024) / Nakajima et al. (2022) quadratic R23 inversion around turnover
            // log R23 = 0.965 - 0.62 * (x - 8.05)^2  =>  x = 8.05 ± sqrt((0.965 - log R23) / 0.62)
            let delta = (0.965 - lr23).max(0.0);
            let offset = (delta * (1.0 / 0.62)).sqrt();
            let oh_r23 = if lower_branch {
                (8.05 - offset).clamp(6.8, 8.05)
            } else {
                (8.05 + offset).clamp(8.05, 9.1)
            };
            // Strom et al. (2018) / Papovich+22 O32 -> log U approximation
            let log_u = -2.74 + 0.80 * lo32;
            (Some(lr23), Some(lo32), Some(branch), Some(oh_r23), Some(log_u))
        } else {
            (None, None, None, None, None)
        };

    StrongLineMetallicity {
        log_n2,
        o3n2_index,
        log_r23,
        log_o32,
        oh_n2_pp04_linear,
        oh_n2_pp04_cubic,
        oh_o3n2_pp04,
        oh_o3n2_marino13,
        oh_r23_branch,
        oh_r23_sanders24,
        log_u_o32,
    }
}

// ============================================================================
// Demarcation Curve Sampling & Curated JWST Benchmark Presets
// ============================================================================

const STEP_BPT: f64 = 2.8 / 80.0;
const STEP_SII: f64 = 2.4 / 80.0;
const STEP_OI: f64 = 2.5 / 80.0;

fn sample_highz_jwst_curve(z_curve: f64) -> Vec<CurvePoint> {
    let (hz_dx, hz_dy) = jwst_highz_bpt_shift(z_curve);
    let mut bpt_nii_highz_jwst = Vec::with_capacity(81);
    for i in 0..=80 {
        let x = -2.2 + (i as f64) * STEP_BPT;
        let x_shifted = x - hz_dx;
        if x_shifted < 0.47 {
            let y = 0.61 / (x_shifted - 0.47) + 1.19 + hz_dy;
            if (-1.5..=1.6).contains(&y) {
                bpt_nii_highz_jwst.push(CurvePoint { x, y });
            }
        }
    }
    bpt_nii_highz_jwst
}

fn static_diagnostic_curves_z6() -> &'static DiagnosticCurves {
    static CURVES_Z6: OnceLock<DiagnosticCurves> = OnceLock::new();
    CURVES_Z6.get_or_init(|| {
        let mut bpt_nii_ke01 = Vec::with_capacity(81);
        let mut bpt_nii_ka03 = Vec::with_capacity(81);
        let mut bpt_nii_schawinski07 = Vec::with_capacity(32);
        let mut vo87_sii_ke01 = Vec::with_capacity(81);
        let mut vo87_sii_ke06_sy_liner = Vec::with_capacity(32);
        let mut vo87_oi_ke01 = Vec::with_capacity(81);
        let mut vo87_oi_ke06_sy_liner = Vec::with_capacity(48);

        for i in 0..=80 {
            let x = -2.2 + (i as f64) * STEP_BPT;
            if let Some(y) = kewley01_bpt_nii(x) {
                if (-1.5..=1.6).contains(&y) {
                    bpt_nii_ke01.push(CurvePoint { x, y });
                }
            }
            if let Some(y) = kauffmann03_bpt_nii(x) {
                if (-1.5..=1.6).contains(&y) {
                    bpt_nii_ka03.push(CurvePoint { x, y });
                }
            }
            if (-0.18..=0.55).contains(&x) {
                let y = schawinski07_sy_liner_nii(x);
                if (-1.5..=1.6).contains(&y) {
                    bpt_nii_schawinski07.push(CurvePoint { x, y });
                }
            }
        }

        for i in 0..=80 {
            let x = -1.8 + (i as f64) * STEP_SII;
            if let Some(y) = kewley01_vo87_sii(x) {
                if (-1.5..=1.6).contains(&y) {
                    vo87_sii_ke01.push(CurvePoint { x, y });
                }
            }
            if (-0.31..=0.55).contains(&x) {
                let y = kewley06_sy_liner_sii(x);
                if (-1.5..=1.6).contains(&y) {
                    vo87_sii_ke06_sy_liner.push(CurvePoint { x, y });
                }
            }
        }

        for i in 0..=80 {
            let x = -2.6 + (i as f64) * STEP_OI;
            if let Some(y) = kewley01_vo87_oi(x) {
                if (-1.5..=1.6).contains(&y) {
                    vo87_oi_ke01.push(CurvePoint { x, y });
                }
            }
            if (-1.13..=0.1).contains(&x) {
                let y = kewley06_sy_liner_oi(x);
                if (-1.5..=1.6).contains(&y) {
                    vo87_oi_ke06_sy_liner.push(CurvePoint { x, y });
                }
            }
        }

        DiagnosticCurves {
            bpt_nii_ke01,
            bpt_nii_ka03,
            bpt_nii_highz_jwst: sample_highz_jwst_curve(6.0),
            bpt_nii_schawinski07,
            vo87_sii_ke01,
            vo87_sii_ke06_sy_liner,
            vo87_oi_ke01,
            vo87_oi_ke06_sy_liner,
        }
    })
}

/// Sample all BPT and VO87 demarcation curves for interactive plotting.
pub fn sample_diagnostic_curves(redshift: f64) -> DiagnosticCurves {
    let base = static_diagnostic_curves_z6();
    if redshift <= 4.0 || redshift == 6.0 {
        return base.clone();
    }
    DiagnosticCurves {
        bpt_nii_ke01: base.bpt_nii_ke01.clone(),
        bpt_nii_ka03: base.bpt_nii_ka03.clone(),
        bpt_nii_highz_jwst: sample_highz_jwst_curve(redshift),
        bpt_nii_schawinski07: base.bpt_nii_schawinski07.clone(),
        vo87_sii_ke01: base.vo87_sii_ke01.clone(),
        vo87_sii_ke06_sy_liner: base.vo87_sii_ke06_sy_liner.clone(),
        vo87_oi_ke01: base.vo87_oi_ke01.clone(),
        vo87_oi_ke06_sy_liner: base.vo87_oi_ke06_sy_liner.clone(),
    }
}

#[derive(Clone, Copy)]
struct StaticPresetSpec {
    id: JwstNebularPresetId,
    label: &'static str,
    survey: &'static str,
    instrument: &'static str,
    redshift: f64,
    citation: &'static str,
    summary: &'static str,
    fluxes: NebularLineFluxes,
}

const STATIC_PRESETS: [StaticPresetSpec; 7] = [
    StaticPresetSpec {
        id: JwstNebularPresetId::JadesGsZ7,
        label: "JADES-GS-z7.28 (Direct Tₑ)",
        survey: "JADES",
        instrument: "JWST NIRSpec MSA + MIRI",
        redshift: 7.28,
        citation: "Cameron et al. (2023); Laseter et al. (2024)",
        summary: "Metal-poor z = 7.28 starburst with strong [O III] 4363 and high-z BPT offset.",
        fluxes: NebularLineFluxes {
            oii_3726: Some(18.0),
            oii_3729: Some(21.0),
            oiii_4363: Some(15.2),
            hbeta_4861: 100.0,
            oiii_4959: Some(225.0),
            oiii_5007: 670.0,
            oi_6300: Some(2.6),
            halpha_6563: 295.0,
            nii_6584: 9.5,
            sii_6716: Some(9.8),
            sii_6731: Some(9.2),
            ew_halpha_angstrom: Some(640.0),
        },
    },
    StaticPresetSpec {
        id: JwstNebularPresetId::Ceers1019,
        label: "CEERS-1019 (z = 8.68 AGN/SF)",
        survey: "CEERS",
        instrument: "JWST NIRSpec Prism + G395M",
        redshift: 8.68,
        citation: "Larson et al. (2023); Tang et al. (2023)",
        summary: "Epoch-of-reionization z = 8.68 broad-line AGN host with extreme [O III]/Hβ.",
        fluxes: NebularLineFluxes {
            oii_3726: Some(32.0),
            oii_3729: Some(28.0),
            oiii_4363: Some(18.5),
            hbeta_4861: 100.0,
            oiii_4959: Some(252.0),
            oiii_5007: 750.0,
            oi_6300: Some(8.5),
            halpha_6563: 312.0,
            nii_6584: 48.0,
            sii_6716: Some(15.0),
            sii_6731: Some(17.5),
            ew_halpha_angstrom: Some(520.0),
        },
    },
    StaticPresetSpec {
        id: JwstNebularPresetId::GlassSmacs04590,
        label: "SMACS 0723 / GLASS s04590 (z = 8.50)",
        survey: "GLASS / ERO",
        instrument: "JWST NIRSpec MSA",
        redshift: 8.50,
        citation: "Curti et al. (2023); Trump et al. (2023)",
        summary: "Ultra-low-metallicity z = 8.50 ERO benchmark with hot Tₑ ~ 20,000 K.",
        fluxes: NebularLineFluxes {
            oii_3726: Some(12.5),
            oii_3729: Some(14.5),
            oiii_4363: Some(14.0),
            hbeta_4861: 100.0,
            oiii_4959: Some(128.0),
            oiii_5007: 382.0,
            oi_6300: Some(1.8),
            halpha_6563: 288.0,
            nii_6584: 4.2,
            sii_6716: Some(6.2),
            sii_6731: Some(5.4),
            ew_halpha_angstrom: Some(780.0),
        },
    },
    StaticPresetSpec {
        id: JwstNebularPresetId::Ceers1027Z5,
        label: "CEERS-1027 (z = 5.27 Starburst)",
        survey: "CEERS",
        instrument: "JWST NIRSpec G235M + G395M",
        redshift: 5.27,
        citation: "Sanders et al. (2024)",
        summary: "Moderate-dust z = 5.27 galaxy with resolved [S II] & [O II] doublets.",
        fluxes: NebularLineFluxes {
            oii_3726: Some(58.0),
            oii_3729: Some(65.0),
            oiii_4363: Some(8.4),
            hbeta_4861: 100.0,
            oiii_4959: Some(186.0),
            oiii_5007: 555.0,
            oi_6300: Some(5.2),
            halpha_6563: 336.0,
            nii_6584: 26.0,
            sii_6716: Some(22.0),
            sii_6731: Some(20.5),
            ew_halpha_angstrom: Some(390.0),
        },
    },
    StaticPresetSpec {
        id: JwstNebularPresetId::LocalStarForming,
        label: "SDSS Local H II Reference (z = 0.05)",
        survey: "SDSS DR7",
        instrument: "Optical Fiber Reference",
        redshift: 0.05,
        citation: "Kauffmann et al. (2003)",
        summary: "Canonical local star-forming H II region below the Kauffmann+03 curve.",
        fluxes: NebularLineFluxes {
            oii_3726: Some(92.0),
            oii_3729: Some(125.0),
            oiii_4363: None,
            hbeta_4861: 100.0,
            oiii_4959: Some(47.0),
            oiii_5007: 140.0,
            oi_6300: Some(5.0),
            halpha_6563: 315.0,
            nii_6584: 62.0,
            sii_6716: Some(46.0),
            sii_6731: Some(34.0),
            ew_halpha_angstrom: Some(48.0),
        },
    },
    StaticPresetSpec {
        id: JwstNebularPresetId::LocalSeyfert2,
        label: "Local Seyfert 2 AGN (z = 0.08)",
        survey: "SDSS / Kewley+06",
        instrument: "Optical / NIRSpec Reference",
        redshift: 0.08,
        citation: "Kewley et al. (2006); Cid Fernandes et al. (2011)",
        summary: "Classical narrow-line Seyfert 2 above Kewley+01 across BPT, VO87, and WHAN.",
        fluxes: NebularLineFluxes {
            oii_3726: Some(120.0),
            oii_3729: Some(112.0),
            oiii_4363: Some(16.0),
            hbeta_4861: 100.0,
            oiii_4959: Some(318.0),
            oiii_5007: 950.0,
            oi_6300: Some(68.0),
            halpha_6563: 360.0,
            nii_6584: 340.0,
            sii_6716: Some(115.0),
            sii_6731: Some(110.0),
            ew_halpha_angstrom: Some(45.0),
        },
    },
    StaticPresetSpec {
        id: JwstNebularPresetId::LocalLinerRetired,
        label: "Local LINER / Retired Galaxy (z = 0.04)",
        survey: "SDSS / WHAN",
        instrument: "Optical Reference",
        redshift: 0.04,
        citation: "Cid Fernandes et al. (2011)",
        summary: "Low-EW(Hα) retired galaxy that mimics LINER ratios in BPT/VO87.",
        fluxes: NebularLineFluxes {
            oii_3726: Some(95.0),
            oii_3729: Some(120.0),
            oiii_4363: None,
            hbeta_4861: 100.0,
            oiii_4959: Some(50.0),
            oiii_5007: 150.0,
            oi_6300: Some(72.0),
            halpha_6563: 310.0,
            nii_6584: 390.0,
            sii_6716: Some(145.0),
            sii_6731: Some(118.0),
            ew_halpha_angstrom: Some(1.8),
        },
    },
];

#[inline]
const fn find_static_preset(id: JwstNebularPresetId) -> &'static StaticPresetSpec {
    match id {
        JwstNebularPresetId::JadesGsZ7 => &STATIC_PRESETS[0],
        JwstNebularPresetId::Ceers1019 => &STATIC_PRESETS[1],
        JwstNebularPresetId::GlassSmacs04590 => &STATIC_PRESETS[2],
        JwstNebularPresetId::Ceers1027Z5 => &STATIC_PRESETS[3],
        JwstNebularPresetId::LocalStarForming => &STATIC_PRESETS[4],
        JwstNebularPresetId::LocalSeyfert2 => &STATIC_PRESETS[5],
        JwstNebularPresetId::LocalLinerRetired => &STATIC_PRESETS[6],
    }
}

/// Return curated JWST CEERS / JADES / GLASS high-z and local benchmark presets.
pub fn get_jwst_nebular_presets() -> Vec<JwstNebularPresetSpec> {
    let mut out = Vec::with_capacity(STATIC_PRESETS.len());
    for p in &STATIC_PRESETS {
        out.push(JwstNebularPresetSpec {
            id: p.id,
            label: p.label.to_string(),
            survey: p.survey.to_string(),
            instrument: p.instrument.to_string(),
            redshift: p.redshift,
            citation: p.citation.to_string(),
            summary: p.summary.to_string(),
            fluxes: p.fluxes,
        });
    }
    out
}

#[cfg(test)]
fn find_preset(id: JwstNebularPresetId) -> &'static StaticPresetSpec {
    find_static_preset(id)
}

// ============================================================================
// Main Analysis Pipeline & Export Formatters
// ============================================================================

/// Run the full JWST NIRSpec/MIRI emission-line diagnostic analysis.
pub fn analyze_jwst_nebular(req: &JwstNebularRequest) -> Result<JwstNebularAnalysisResult, String> {
    let preset = req.preset_id.map(find_static_preset);
    let fluxes = match (req.fluxes, preset) {
        (Some(f), _) => f,
        (None, Some(p)) => p.fluxes,
        (None, None) => STATIC_PRESETS[0].fluxes,
    };

    if !fluxes.hbeta_4861.is_finite() || fluxes.hbeta_4861 <= 0.0 {
        return Err("Hbeta 4861 flux must be positive and finite".to_string());
    }
    if !fluxes.oiii_5007.is_finite() || fluxes.oiii_5007 <= 0.0 {
        return Err("[O III] 5007 flux must be positive and finite".to_string());
    }
    if !fluxes.halpha_6563.is_finite() || fluxes.halpha_6563 <= 0.0 {
        return Err("Halpha 6563 flux must be positive and finite".to_string());
    }
    if !fluxes.nii_6584.is_finite() || fluxes.nii_6584 <= 0.0 {
        return Err("[N II] 6584 flux must be positive and finite".to_string());
    }

    if let Some(z) = req.redshift {
        if !z.is_finite() {
            return Err("Redshift must be finite".to_string());
        }
    }

    let redshift = req
        .redshift
        .or_else(|| preset.map(|p| p.redshift))
        .filter(|z| z.is_finite())
        .unwrap_or(7.28)
        .clamp(0.0, 20.0);

    let label = req
        .label
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .or_else(|| preset.map(|p| p.label.to_string()))
        .unwrap_or_else(|| format!("JWST Target (z = {redshift:.2})"));

    // 1. Balmer decrement dust extinction using compile-time k(lambda) table across all 11 lines
    let obs_ha_hb = fluxes.halpha_6563 / fluxes.hbeta_4861;
    let lk = line_dust_k(req.dust_law);
    let k_hb = lk.hbeta_4861;
    let k_ha = lk.halpha_6563;
    let ebv = balmer_decrement_ebv_with_k(obs_ha_hb, k_hb, k_ha);
    let r_v = req.dust_law.r_v();
    let a_v_mag = r_v * ebv;
    let applied_ebv = if req.apply_dust_correction { ebv } else { 0.0 };

    let dust = DustExtinctionResult {
        law: req.dust_law,
        law_label: req.dust_law.label().to_string(),
        r_v,
        observed_ha_hb: obs_ha_hb,
        intrinsic_ha_hb: BALMER_CASE_B_HA_HB,
        k_hbeta: k_hb,
        k_halpha: k_ha,
        e_b_minus_v: ebv,
        a_v_mag,
        applied: req.apply_dust_correction,
    };

    let dered = if applied_ebv <= 0.0 {
        NebularLineFluxes {
            oii_3726: fluxes.oii_3726.filter(|&v| v.is_finite() && v > 0.0),
            oii_3729: fluxes.oii_3729.filter(|&v| v.is_finite() && v > 0.0),
            oiii_4363: fluxes.oiii_4363.filter(|&v| v.is_finite() && v > 0.0),
            hbeta_4861: fluxes.hbeta_4861,
            oiii_4959: fluxes.oiii_4959.filter(|&v| v.is_finite() && v > 0.0),
            oiii_5007: fluxes.oiii_5007,
            oi_6300: fluxes.oi_6300.filter(|&v| v.is_finite() && v > 0.0),
            halpha_6563: fluxes.halpha_6563,
            nii_6584: fluxes.nii_6584,
            sii_6716: fluxes.sii_6716.filter(|&v| v.is_finite() && v > 0.0),
            sii_6731: fluxes.sii_6731.filter(|&v| v.is_finite() && v > 0.0),
            ew_halpha_angstrom: fluxes
                .ew_halpha_angstrom
                .filter(|&v| v.is_finite() && v > 0.0),
        }
    } else {
        let dered_exp_scale = 0.4 * LN_10 * applied_ebv;
        let dered_opt = |opt: Option<f64>, k_lam: f64| -> Option<f64> {
            opt.filter(|&v| v.is_finite() && v > 0.0)
                .map(|v| v * (dered_exp_scale * k_lam).exp())
        };
        NebularLineFluxes {
            oii_3726: dered_opt(fluxes.oii_3726, lk.oii_3726),
            oii_3729: dered_opt(fluxes.oii_3729, lk.oii_3729),
            oiii_4363: dered_opt(fluxes.oiii_4363, lk.oiii_4363),
            hbeta_4861: fluxes.hbeta_4861 * (dered_exp_scale * k_hb).exp(),
            oiii_4959: dered_opt(fluxes.oiii_4959, lk.oiii_4959),
            oiii_5007: fluxes.oiii_5007 * (dered_exp_scale * lk.oiii_5007).exp(),
            oi_6300: dered_opt(fluxes.oi_6300, lk.oi_6300),
            halpha_6563: fluxes.halpha_6563 * (dered_exp_scale * k_ha).exp(),
            nii_6584: fluxes.nii_6584 * (dered_exp_scale * lk.nii_6584).exp(),
            sii_6716: dered_opt(fluxes.sii_6716, lk.sii_6716),
            sii_6731: dered_opt(fluxes.sii_6731, lk.sii_6731),
            ew_halpha_angstrom: fluxes
                .ew_halpha_angstrom
                .filter(|&v| v.is_finite() && v > 0.0),
        }
    };

    let f_4959 = dered
        .oiii_4959
        .unwrap_or(dered.oiii_5007 / OIII_5007_4959_RATIO);
    let f_oii_sum = match (dered.oii_3726, dered.oii_3729) {
        (Some(a), Some(b)) if a > 0.0 && b > 0.0 => Some(a + b),
        _ => None,
    };

    // 2. Direct T_e([O III]) computed once and reused for both density scaling and abundance
    let direct_te_pair = dered.oiii_4363.and_then(|f4363| {
        if f4363 <= 0.0 || dered.oiii_5007 <= 0.0 || dered.hbeta_4861 <= 0.0 {
            return None;
        }
        let r_o3 = (f_4959 + dered.oiii_5007) / f4363;
        direct_te_oiii_k(r_o3).map(|te_k| (f4363, r_o3, te_k))
    });
    let prelim_te_k = direct_te_pair.map(|(_, _, te_k)| te_k).unwrap_or(1.0e4);

    // 3. Electron density n_e from [S II] and [O II] doublets
    let ne_sii = match (dered.sii_6716, dered.sii_6731) {
        (Some(f16), Some(f31)) if f31 > 0.0 => Some(electron_density_sii(f16 / f31, prelim_te_k)),
        _ => None,
    };
    let ne_oii = match (dered.oii_3729, dered.oii_3726) {
        (Some(f29), Some(f26)) if f26 > 0.0 => Some(electron_density_oii(f29 / f26, prelim_te_k)),
        _ => None,
    };
    let adopted_ne_cm3 = ne_sii
        .as_ref()
        .map(|d| d.ne_cm3)
        .or_else(|| ne_oii.as_ref().map(|d| d.ne_cm3))
        .unwrap_or(100.0);

    // 4. Direct T_e metallicity (reusing precomputed T_e([O III]))
    let direct_te = direct_te_pair.map(|(f4363, r_o3, te_oiii_k)| {
        compute_direct_te_metallicity_with_te(
            f4363,
            f_4959,
            dered.oiii_5007,
            dered.hbeta_4861,
            f_oii_sum,
            adopted_ne_cm3,
            r_o3,
            te_oiii_k,
        )
    });

    // 5. Strong-line metallicities
    let strong_line = compute_strong_line_metallicity(
        dered.oiii_5007,
        f_4959,
        dered.hbeta_4861,
        dered.nii_6584,
        dered.halpha_6563,
        f_oii_sum,
    );

    // 6. BPT, VO87, and WHAN diagnostics
    let log_nii_ha = (dered.nii_6584 / dered.halpha_6563).log10();
    let log_oiii_hb = (dered.oiii_5007 / dered.hbeta_4861).log10();
    let bpt_nii_class = classify_bpt_nii(log_nii_ha, log_oiii_hb);
    let (bpt_highz_shift_dx, bpt_highz_shift_dy) = jwst_highz_bpt_shift(redshift);
    let highz_jwst_sf_compatible = jwst_highz_bpt_nii_curve(log_nii_ha, redshift)
        .is_some_and(|y_lim| log_oiii_hb <= y_lim);

    let highz_jwst_note = if redshift > 4.0 {
        if bpt_nii_class != BptNiiClass::StarForming && highz_jwst_sf_compatible {
            Some(format!(
                "At z = {redshift:.2}, low-metallicity high-ionization starbursts shift above local Ka03/Ke01 lines; compatible with z > 4 JWST SF locus."
            ))
        } else {
            Some(format!(
                "Evaluated with z = {redshift:.2} JWST high-z BPT shift (dx = {bpt_highz_shift_dx:+.2}, dy = {bpt_highz_shift_dy:+.2} dex)."
            ))
        }
    } else {
        None
    };

    let (log_sii_ha, vo87_sii_class) = match (dered.sii_6716, dered.sii_6731) {
        (Some(a), Some(b)) if a + b > 0.0 => {
            let x = ((a + b) / dered.halpha_6563).log10();
            (Some(x), Some(classify_vo87_sii(x, log_oiii_hb)))
        }
        _ => (None, None),
    };

    let (log_oi_ha, vo87_oi_class) = match dered.oi_6300 {
        Some(oi) if oi > 0.0 => {
            let x = (oi / dered.halpha_6563).log10();
            (Some(x), Some(classify_vo87_oi(x, log_oiii_hb)))
        }
        _ => (None, None),
    };

    let (ew_halpha_angstrom, log_ew_halpha, whan_class) = match dered.ew_halpha_angstrom {
        Some(ew) if ew > 0.0 => (
            Some(ew),
            Some(ew.log10()),
            Some(classify_whan(log_nii_ha, ew)),
        ),
        _ => (None, None, None),
    };

    let diagnostics = DiagnosticClassification {
        log_nii_ha,
        log_oiii_hb,
        bpt_nii_class,
        bpt_highz_shift_dx,
        bpt_highz_shift_dy,
        highz_jwst_sf_compatible,
        highz_jwst_note,
        log_sii_ha,
        vo87_sii_class,
        log_oi_ha,
        vo87_oi_class,
        ew_halpha_angstrom,
        log_ew_halpha,
        whan_class,
    };

    let curves = sample_diagnostic_curves(redshift);
    let benchmarks = build_benchmark_plot_points();

    let mut result = JwstNebularAnalysisResult {
        label,
        preset_id: req.preset_id,
        redshift,
        observed_fluxes: fluxes,
        dereddened_fluxes: dered,
        dust,
        diagnostics,
        ne_sii,
        ne_oii,
        adopted_ne_cm3,
        direct_te,
        strong_line,
        curves,
        benchmarks,
        csv: String::new(),
        apj_latex: String::new(),
    };
    result.csv = format_jwst_nebular_csv(&result);
    result.apj_latex = format_jwst_nebular_apj_latex(&result);
    Ok(result)
}

fn build_benchmark_plot_points() -> Vec<BenchmarkPlotPoint> {
    static BENCHMARKS: OnceLock<Vec<BenchmarkPlotPoint>> = OnceLock::new();
    BENCHMARKS
        .get_or_init(|| {
            let mut out = Vec::with_capacity(STATIC_PRESETS.len());
            for p in &STATIC_PRESETS {
                let f = &p.fluxes;
                let inv_ha = 1.0 / f.halpha_6563;
                let log_nii_ha = (f.nii_6584 * inv_ha).log10();
                let log_oiii_hb = (f.oiii_5007 / f.hbeta_4861).log10();
                let log_sii_ha = match (f.sii_6716, f.sii_6731) {
                    (Some(a), Some(b)) if a + b > 0.0 => Some(((a + b) * inv_ha).log10()),
                    _ => None,
                };
                let log_oi_ha = f
                    .oi_6300
                    .filter(|&v| v > 0.0)
                    .map(|v| (v * inv_ha).log10());
                let log_ew_halpha = f.ew_halpha_angstrom.filter(|&v| v > 0.0).map(f64::log10);
                let bpt_nii_class = classify_bpt_nii(log_nii_ha, log_oiii_hb);
                out.push(BenchmarkPlotPoint {
                    id: p.id,
                    label: p.label.to_string(),
                    survey: p.survey.to_string(),
                    redshift: p.redshift,
                    log_nii_ha,
                    log_oiii_hb,
                    log_sii_ha,
                    log_oi_ha,
                    log_ew_halpha,
                    bpt_nii_class,
                });
            }
            out
        })
        .clone()
}

/// Export nebular diagnostic results as RFC 4180 CSV.
pub fn format_jwst_nebular_csv(res: &JwstNebularAnalysisResult) -> String {
    let mut out = String::with_capacity(1024);
    out.push_str("parameter,value,units\ntarget,\"");
    for ch in res.label.chars() {
        if ch == '"' {
            out.push_str("\"\"");
        } else {
            out.push(ch);
        }
    }
    out.push_str("\",\n");
    let _ = writeln!(out, "redshift,{:.4},", res.redshift);
    let _ = writeln!(out, "observed_ha_hb,{:.4},", res.dust.observed_ha_hb);
    let _ = writeln!(out, "e_b_minus_v,{:.4},mag", res.dust.e_b_minus_v);
    let _ = writeln!(out, "a_v,{:.4},mag", res.dust.a_v_mag);
    let _ = writeln!(out, "log10_nii_ha,{:.4},dex", res.diagnostics.log_nii_ha);
    let _ = writeln!(out, "log10_oiii_hb,{:.4},dex", res.diagnostics.log_oiii_hb);
    let _ = writeln!(
        out,
        "bpt_nii_class,{},",
        res.diagnostics.bpt_nii_class.label()
    );
    if let (Some(x), Some(cls)) = (res.diagnostics.log_sii_ha, res.diagnostics.vo87_sii_class) {
        let _ = writeln!(out, "log10_sii_ha,{:.4},dex", x);
        let _ = writeln!(out, "vo87_sii_class,{},", cls.label());
    }
    if let (Some(x), Some(cls)) = (res.diagnostics.log_oi_ha, res.diagnostics.vo87_oi_class) {
        let _ = writeln!(out, "log10_oi_ha,{:.4},dex", x);
        let _ = writeln!(out, "vo87_oi_class,{},", cls.label());
    }
    if let (Some(ew), Some(cls)) = (
        res.diagnostics.ew_halpha_angstrom,
        res.diagnostics.whan_class,
    ) {
        let _ = writeln!(out, "ew_halpha,{:.2},Angstrom", ew);
        let _ = writeln!(out, "whan_class,{},", cls.label());
    }
    let _ = writeln!(out, "adopted_ne,{:.1},cm^-3", res.adopted_ne_cm3);
    if let Some(te) = &res.direct_te {
        let _ = writeln!(out, "te_oiii,{:.0},K", te.te_oiii_k);
        let _ = writeln!(out, "te_oii,{:.0},K", te.te_oii_k);
        let _ = writeln!(
            out,
            "direct_12_plus_log_oh,{:.3},dex",
            te.direct_12_plus_log_oh
        );
    }
    let _ = writeln!(
        out,
        "oh_o3n2_pp04,{:.3},dex",
        res.strong_line.oh_o3n2_pp04
    );
    let _ = writeln!(
        out,
        "oh_n2_pp04_linear,{:.3},dex",
        res.strong_line.oh_n2_pp04_linear
    );
    if let Some(oh_r23) = res.strong_line.oh_r23_sanders24 {
        let _ = writeln!(out, "oh_r23_sanders24,{:.3},dex", oh_r23);
    }
    out
}

use crate::text_util::escape_latex as escape_latex_text;

/// Export nebular diagnostic results as an ApJ `deluxetable` LaTeX snippet.
pub fn format_jwst_nebular_apj_latex(res: &JwstNebularAnalysisResult) -> String {
    let mut out = String::with_capacity(1400);
    let escaped_label = escape_latex_text(&res.label);
    let _ = writeln!(out, "\\begin{{deluxetable}}{{lcc}}");
    let _ = writeln!(
        out,
        "\\tablecaption{{JWST NIRSpec/MIRI Nebular Diagnostics: {} ($z = {:.2}$)}}",
        escaped_label, res.redshift
    );
    let _ = writeln!(
        out,
        "\\tablehead{{\\colhead{{Diagnostic}} & \\colhead{{Value}} & \\colhead{{Reference / Notes}}}}"
    );
    let _ = writeln!(out, "\\startdata");
    let _ = writeln!(
        out,
        "$\\log_{{10}}([\\mathrm{{N\\,II}}]\\,6584 / \\mathrm{{H}}\\alpha)$ & ${:+.3}$ & BPT: {} \\\\",
        res.diagnostics.log_nii_ha,
        res.diagnostics.bpt_nii_class.label()
    );
    let _ = writeln!(
        out,
        "$\\log_{{10}}([\\mathrm{{O\\,III}}]\\,5007 / \\mathrm{{H}}\\beta)$ & ${:+.3}$ & Ke01 / Ka03 \\\\",
        res.diagnostics.log_oiii_hb
    );
    if let (Some(ew), Some(cls)) = (
        res.diagnostics.ew_halpha_angstrom,
        res.diagnostics.whan_class,
    ) {
        let _ = writeln!(
            out,
            "$\\mathrm{{EW}}(\\mathrm{{H}}\\alpha)$ & ${:.1}\\,\\mathrm{{\\AA}}$ & WHAN: {} \\\\",
            ew,
            cls.label()
        );
    }
    let _ = writeln!(
        out,
        "$E(B-V)$ ($\\mathrm{{H}}\\alpha/\\mathrm{{H}}\\beta = {:.2}$) & ${:.3}$\\,mag & {} \\\\",
        res.dust.observed_ha_hb,
        res.dust.e_b_minus_v,
        escape_latex_text(&res.dust.law_label)
    );
    let _ = writeln!(
        out,
        "$n_e$ & ${:.0}\\,\\mathrm{{cm}}^{{-3}}$ & Sanders et al. (2016) \\\\",
        res.adopted_ne_cm3
    );
    if let Some(te) = &res.direct_te {
        let _ = writeln!(
            out,
            "$T_e([\\mathrm{{O\\,III}}])$ & ${:.0}$\\,K & Izotov et al. (2006) \\\\",
            te.te_oiii_k
        );
        let _ = writeln!(
            out,
            "$12 + \\log(\\mathrm{{O}}/\\mathrm{{H}})_{{\\mathrm{{direct}}}}$ & ${:.3}$ & $Z = {:.2}\\,Z_\\odot$ \\\\",
            te.direct_12_plus_log_oh, te.z_over_zsun
        );
    }
    let _ = writeln!(
        out,
        "$12 + \\log(\\mathrm{{O}}/\\mathrm{{H}})_{{\\mathrm{{O3N2}}}}$ & ${:.3}$ & Pettini \\& Pagel (2004) \\\\",
        res.strong_line.oh_o3n2_pp04
    );
    let _ = writeln!(
        out,
        "$12 + \\log(\\mathrm{{O}}/\\mathrm{{H}})_{{\\mathrm{{N2}}}}$ & ${:.3}$ & Pettini \\& Pagel (2004) \\\\",
        res.strong_line.oh_n2_pp04_linear
    );
    if let Some(oh_r23) = res.strong_line.oh_r23_sanders24 {
        let _ = writeln!(
            out,
            "$12 + \\log(\\mathrm{{O}}/\\mathrm{{H}})_{{\\mathrm{{R23}}}}$ & ${:.3}$ & Sanders et al. (2024) \\\\",
            oh_r23
        );
    }
    let _ = writeln!(out, "\\enddata");
    let _ = writeln!(out, "\\end{{deluxetable}}");
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn balmer_decrement_zero_extinction_at_case_b_286() {
        assert_eq!(balmer_decrement_ebv(2.86, DustLaw::Cardelli89), 0.0);
        assert_eq!(balmer_decrement_ebv(2.86, DustLaw::Calzetti00), 0.0);
        assert_eq!(balmer_decrement_ebv(2.50, DustLaw::Cardelli89), 0.0);

        // Positive reddening for Ha/Hb > 2.86
        let ebv_ccm = balmer_decrement_ebv(4.0, DustLaw::Cardelli89);
        let ebv_cal = balmer_decrement_ebv(4.0, DustLaw::Calzetti00);
        assert!(ebv_ccm > 0.25 && ebv_ccm < 0.45, "ebv_ccm={ebv_ccm}");
        assert!(ebv_cal > 0.20 && ebv_cal < 0.40, "ebv_cal={ebv_cal}");

        // Dereddening recovers intrinsic Ha/Hb = 2.86 exactly
        let ha_corr = deredden_flux(4.0, WAVE_HALPHA_6563_A, ebv_ccm, DustLaw::Cardelli89);
        let hb_corr = deredden_flux(1.0, WAVE_HBETA_4861_A, ebv_ccm, DustLaw::Cardelli89);
        assert!(
            ((ha_corr / hb_corr) - BALMER_CASE_B_HA_HB).abs() < 1.0e-6,
            "dereddened Ha/Hb = {}",
            ha_corr / hb_corr
        );
    }

    #[test]
    fn sii_and_oii_doublet_low_and_high_density_asymptotes() {
        // [S II] low-density limit ~ 1.4498, high-density limit ~ 0.4315
        let r_low_sii = sii_ratio_from_ne(0.0);
        let r_high_sii = sii_ratio_from_ne(1.0e8);
        assert!((r_low_sii - 1.4498).abs() < 1.0e-3, "r_low_sii={r_low_sii}");
        assert!(
            (r_high_sii - 0.4315).abs() < 1.0e-3,
            "r_high_sii={r_high_sii}"
        );

        let est_low = electron_density_sii(1.46, 1.0e4);
        assert_eq!(est_low.regime, DensityRegime::LowDensityLimit);
        let est_high = electron_density_sii(0.42, 1.0e4);
        assert_eq!(est_high.regime, DensityRegime::HighDensityLimit);

        // Exact round-trip in sensitive regime (n_e = 1000 cm^-3)
        let r_1000 = sii_ratio_from_ne(1000.0);
        let est_mid = electron_density_sii(r_1000, 1.0e4);
        assert_eq!(est_mid.regime, DensityRegime::Sensitive);
        assert!(
            (est_mid.ne_cm3 - 1000.0).abs() < 1.0e-3,
            "round-trip ne={}",
            est_mid.ne_cm3
        );

        // [O II] round-trip at n_e = 500 cm^-3
        let r_oii_500 = oii_ratio_from_ne(500.0);
        let est_oii = electron_density_oii(r_oii_500, 1.0e4);
        assert_eq!(est_oii.regime, DensityRegime::Sensitive);
        assert!((est_oii.ne_cm3 - 500.0).abs() < 1.0e-3);
    }

    #[test]
    fn bpt_kewley_kauffmann_and_whan_classifications() {
        // Pure SF: below Kauffmann+03
        assert_eq!(classify_bpt_nii(-0.8, 0.2), BptNiiClass::StarForming);
        // Composite: between Ka03 and Ke01 at x = -0.2 (y_Ka03 = -1.14, y_Ke01 = 0.28)
        assert_eq!(classify_bpt_nii(-0.2, 0.0), BptNiiClass::Composite);
        // Seyfert: above Ke01 and above Schawinski+07
        assert_eq!(classify_bpt_nii(0.0, 0.9), BptNiiClass::Seyfert);
        // LINER: above Ke01 and below Schawinski+07
        assert_eq!(classify_bpt_nii(0.2, 0.1), BptNiiClass::Liner);

        // VO87 [S II] & [O I]
        assert_eq!(classify_vo87_sii(-0.8, 0.0), Vo87Class::StarForming);
        assert_eq!(classify_vo87_sii(-0.1, 0.9), Vo87Class::Seyfert);
        assert_eq!(classify_vo87_sii(0.1, 0.2), Vo87Class::Liner);
        assert_eq!(classify_vo87_oi(-1.8, 0.0), Vo87Class::StarForming);
        assert_eq!(classify_vo87_oi(-0.7, 0.9), Vo87Class::Seyfert);
        assert_eq!(classify_vo87_oi(-0.5, 0.2), Vo87Class::Liner);

        // WHAN (Cid Fernandes+11)
        assert_eq!(classify_whan(-0.6, 25.0), WhanClass::PureStarForming);
        assert_eq!(classify_whan(-0.1, 15.0), WhanClass::StrongAgn);
        assert_eq!(classify_whan(-0.1, 4.5), WhanClass::WeakAgn);
        assert_eq!(classify_whan(0.0, 1.5), WhanClass::Retired);
        assert_eq!(classify_whan(0.0, 0.2), WhanClass::Passive);
    }

    #[test]
    fn direct_te_oiii_4363_and_all_presets_succeed() {
        // Canonical metal-poor H II region: [O III] 4363 / 5007 ~ 0.02 -> T_e ~ 15,000 - 17,000 K
        let te = compute_direct_te_metallicity(13.4, 224.0, 670.0, 100.0, Some(40.0), 200.0)
            .expect("direct Te must succeed");
        assert!(
            te.te_oiii_k > 13_000.0 && te.te_oiii_k < 20_000.0,
            "te_oiii_k={}",
            te.te_oiii_k
        );
        assert!(
            te.direct_12_plus_log_oh > 7.2 && te.direct_12_plus_log_oh < 8.2,
            "12+log(O/H)={}",
            te.direct_12_plus_log_oh
        );

        // Every curated JWST & local preset analyzes cleanly and exports CSV + LaTeX
        for preset in get_jwst_nebular_presets() {
            let res = analyze_jwst_nebular(&JwstNebularRequest {
                preset_id: Some(preset.id),
                label: None,
                redshift: None,
                dust_law: DustLaw::Cardelli89,
                apply_dust_correction: true,
                fluxes: None,
            })
            .expect("preset analysis should succeed");
            assert!(res.csv.contains("log10_nii_ha"));
            assert!(res.apj_latex.contains("\\begin{deluxetable}"));
            assert!(!res.curves.bpt_nii_ke01.is_empty());
            assert!(!res.curves.bpt_nii_ka03.is_empty());
            assert!(!res.curves.bpt_nii_highz_jwst.is_empty());
        }
    }

    #[test]
    fn oii_single_component_does_not_fabricate_doublet_sum() {
        let base_fluxes = NebularLineFluxes {
            oii_3726: Some(18.0),
            oii_3729: Some(21.0),
            oiii_4363: Some(15.2),
            hbeta_4861: 100.0,
            oiii_4959: Some(225.0),
            oiii_5007: 670.0,
            oi_6300: None,
            halpha_6563: 286.0,
            nii_6584: 10.0,
            sii_6716: None,
            sii_6731: None,
            ew_halpha_angstrom: None,
        };

        // Both components present -> [O II]-dependent diagnostics are computed
        let full = analyze_jwst_nebular(&JwstNebularRequest {
            preset_id: None,
            label: Some("Both O II".to_string()),
            redshift: Some(7.0),
            dust_law: DustLaw::Cardelli89,
            apply_dust_correction: true,
            fluxes: Some(base_fluxes),
        })
        .expect("full doublet should succeed");
        assert!(full.ne_oii.is_some());
        assert!(full.strong_line.log_r23.is_some());
        assert!(full.strong_line.log_o32.is_some());
        assert!(full.strong_line.oh_r23_sanders24.is_some());
        assert!(full.strong_line.log_u_o32.is_some());
        assert!(
            full.direct_te
                .as_ref()
                .and_then(|t| t.log_o1plus_h)
                .is_some()
        );

        // Only lambda3726 supplied -> must NOT treat single line as full doublet
        let mut only_3726 = base_fluxes;
        only_3726.oii_3729 = None;
        let res_3726 = analyze_jwst_nebular(&JwstNebularRequest {
            preset_id: None,
            label: Some("Only 3726".to_string()),
            redshift: Some(7.0),
            dust_law: DustLaw::Cardelli89,
            apply_dust_correction: true,
            fluxes: Some(only_3726),
        })
        .expect("single 3726 should still analyze non-OII diagnostics");
        assert!(res_3726.ne_oii.is_none());
        assert!(res_3726.strong_line.log_r23.is_none());
        assert!(res_3726.strong_line.log_o32.is_none());
        assert!(res_3726.strong_line.oh_r23_branch.is_none());
        assert!(res_3726.strong_line.oh_r23_sanders24.is_none());
        assert!(res_3726.strong_line.log_u_o32.is_none());
        assert!(
            res_3726
                .direct_te
                .as_ref()
                .and_then(|t| t.log_o1plus_h)
                .is_none()
        );

        // Only lambda3729 supplied -> must NOT treat single line as full doublet
        let mut only_3729 = base_fluxes;
        only_3729.oii_3726 = None;
        let res_3729 = analyze_jwst_nebular(&JwstNebularRequest {
            preset_id: None,
            label: Some("Only 3729".to_string()),
            redshift: Some(7.0),
            dust_law: DustLaw::Cardelli89,
            apply_dust_correction: true,
            fluxes: Some(only_3729),
        })
        .expect("single 3729 should still analyze non-OII diagnostics");
        assert!(res_3729.ne_oii.is_none());
        assert!(res_3729.strong_line.log_r23.is_none());
        assert!(res_3729.strong_line.log_o32.is_none());
        assert!(res_3729.strong_line.oh_r23_branch.is_none());
        assert!(res_3729.strong_line.oh_r23_sanders24.is_none());
        assert!(res_3729.strong_line.log_u_o32.is_none());
        assert!(
            res_3729
                .direct_te
                .as_ref()
                .and_then(|t| t.log_o1plus_h)
                .is_none()
        );
    }

    #[test]
    fn latex_export_escapes_all_tex_special_characters_in_custom_label() {
        let nasty_label = r"JADES_100% & #1 {a} $x^2$ ~ \foo";
        let expected_escaped =
            r"JADES\_100\% \& \#1 \{a\} \$x\textasciicircum{}2\$ \textasciitilde{} \textbackslash{}foo";
        assert_eq!(escape_latex_text(nasty_label), expected_escaped);

        let res = analyze_jwst_nebular(&JwstNebularRequest {
            preset_id: Some(JwstNebularPresetId::JadesGsZ7),
            label: Some(nasty_label.to_string()),
            redshift: None,
            dust_law: DustLaw::Cardelli89,
            apply_dust_correction: true,
            fluxes: None,
        })
        .expect("custom label analysis should succeed");

        let caption_line = res
            .apj_latex
            .lines()
            .find(|l| l.starts_with("\\tablecaption{"))
            .expect("tablecaption line must exist");
        assert!(
            caption_line.contains(expected_escaped),
            "caption did not escape all TeX specials: {caption_line}"
        );
        assert!(
            !caption_line.contains("100%"),
            "unescaped percent sign found in caption: {caption_line}"
        );
    }

    #[test]
    fn analyze_jwst_nebular_rejects_non_finite_redshift_and_filters_non_finite_optional_fluxes() {
        // 1. Non-finite req.redshift must be rejected
        for bad_z in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            let err = analyze_jwst_nebular(&JwstNebularRequest {
                preset_id: Some(JwstNebularPresetId::JadesGsZ7),
                label: None,
                redshift: Some(bad_z),
                dust_law: DustLaw::Cardelli89,
                apply_dust_correction: true,
                fluxes: None,
            })
            .unwrap_err();
            assert!(
                err.to_lowercase().contains("redshift"),
                "expected redshift error for z={bad_z}, got: {err}"
            );
        }

        // 2. Non-finite optional emission-line fluxes (NaN / +inf) must be filtered out
        let mut fluxes = find_preset(JwstNebularPresetId::JadesGsZ7).fluxes;
        fluxes.oii_3726 = Some(f64::INFINITY);
        fluxes.oii_3729 = Some(f64::NAN);
        fluxes.oiii_4363 = Some(f64::INFINITY);
        fluxes.oiii_4959 = Some(f64::INFINITY);
        fluxes.oi_6300 = Some(f64::INFINITY);
        fluxes.sii_6716 = Some(f64::INFINITY);
        fluxes.sii_6731 = Some(f64::NAN);
        fluxes.ew_halpha_angstrom = Some(f64::INFINITY);

        let res = analyze_jwst_nebular(&JwstNebularRequest {
            preset_id: None,
            label: Some("NonFinite Optional Test".to_string()),
            redshift: Some(7.0),
            dust_law: DustLaw::Cardelli89,
            apply_dust_correction: true,
            fluxes: Some(fluxes),
        })
        .expect("analysis should succeed with non-finite optional fluxes filtered out");

        assert!(res.dereddened_fluxes.oii_3726.is_none());
        assert!(res.dereddened_fluxes.oii_3729.is_none());
        assert!(res.dereddened_fluxes.oiii_4363.is_none());
        assert!(res.dereddened_fluxes.oiii_4959.is_none());
        assert!(res.dereddened_fluxes.oi_6300.is_none());
        assert!(res.dereddened_fluxes.sii_6716.is_none());
        assert!(res.dereddened_fluxes.sii_6731.is_none());
        assert!(res.dereddened_fluxes.ew_halpha_angstrom.is_none());
        assert!(res.ne_oii.is_none());
        assert!(res.ne_sii.is_none());
        assert!(res.direct_te.is_none());
    }

    #[test]
    fn strong_line_metallicity_extreme_primordial_zero_and_super_solar_nii() {
        // Primordial [N II]/Halpha = 1e-5, zero [N II] = 0.0, and super-solar [N II]/Halpha = 2.0
        for f_nii in [0.0_f64, 1.0e-5, 1.0e-3, 0.2, 2.0] {
            let sl = compute_strong_line_metallicity(5.0, 1.67, 1.0, f_nii, 2.86, Some(1.2));
            assert!(sl.log_n2.is_finite(), "log_n2 not finite for f_nii={f_nii}");
            assert!(sl.o3n2_index.is_finite(), "o3n2_index not finite for f_nii={f_nii}");
            assert!(
                sl.oh_n2_pp04_linear.is_finite() && (7.0..=9.0).contains(&sl.oh_n2_pp04_linear),
                "oh_n2_pp04_linear out of bounds for f_nii={f_nii}: {}",
                sl.oh_n2_pp04_linear
            );
            assert!(
                sl.oh_n2_pp04_cubic.is_finite() && (7.0..=9.0).contains(&sl.oh_n2_pp04_cubic),
                "oh_n2_pp04_cubic out of bounds for f_nii={f_nii}: {}",
                sl.oh_n2_pp04_cubic
            );
            assert!(
                sl.oh_o3n2_pp04.is_finite() && (7.0..=9.5).contains(&sl.oh_o3n2_pp04),
                "oh_o3n2_pp04 out of bounds for f_nii={f_nii}: {}",
                sl.oh_o3n2_pp04
            );
            assert!(
                sl.oh_o3n2_marino13.is_finite() && (7.5..=9.2).contains(&sl.oh_o3n2_marino13),
                "oh_o3n2_marino13 out of bounds for f_nii={f_nii}: {}",
                sl.oh_o3n2_marino13
            );
        }
    }

    #[test]
    fn cardelli89_far_uv_branch_matches_ccm89_eqs_5a_5b() {
        // Cardelli, Clayton & Mathis (1989) Eqs. (5a)-(5b) for 8.0 < x <= 10.0 um^-1 (R_V = 3.1):
        // At 1100 A (x = 9.0909): k = 13.073; at 1032 A (O VI, x = 9.6899): k = 15.019.
        let k_1100 = cardelli89_k_lambda(1100.0);
        let k_1032 = cardelli89_k_lambda(1032.0);
        assert!(
            (k_1100 - 13.073).abs() < 0.02,
            "CCM89 k(1100 A) expected 13.073, got {k_1100:.4}"
        );
        assert!(
            (k_1032 - 15.019).abs() < 0.02,
            "CCM89 k(1032 A) expected 15.019, got {k_1032:.4}"
        );
        // Continuity at x = 8.0 um^-1 (1250 A)
        let k_lo = cardelli89_k_lambda(1250.1);
        let k_hi = cardelli89_k_lambda(1249.9);
        assert!(
            (k_hi - k_lo).abs() < 0.05,
            "CCM89 discontinuity at 1250 A: k(1250.1)={k_lo:.4}, k(1249.9)={k_hi:.4}"
        );
    }

    #[test]
    fn wave95a_jwst_nebular_golden_parity() {
        let rel = |a: f64, b: f64| (a - b).abs() / b.abs().max(1.0e-30);

        // 1. CCM89 & Calzetti00 Horner/reciprocal parity across IR, optical, NUV, FUV
        for &lam in &[1050.0_f64, 1500.0, 2175.0, 3727.0, 4861.33, 6562.8, 12000.0] {
            let x = 1.0e4 / lam.max(1000.0);
            let k_ccm_ref = if x < 1.1 {
                let x161 = x.powf(1.61);
                (0.574 * x161 + (-0.527 * x161) / 3.1) * 3.1
            } else if x <= 3.3 {
                let y = x - 1.82;
                let a = 1.0 + 0.17699 * y - 0.50447 * y.powi(2) - 0.02427 * y.powi(3)
                    + 0.72085 * y.powi(4) + 0.01979 * y.powi(5) - 0.77530 * y.powi(6)
                    + 0.32999 * y.powi(7);
                let b = 1.41338 * y + 2.28305 * y.powi(2) + 1.07233 * y.powi(3)
                    - 5.38434 * y.powi(4) - 0.62251 * y.powi(5) + 5.30260 * y.powi(6)
                    - 2.09002 * y.powi(7);
                (a + b / 3.1) * 3.1
            } else if x <= 8.0 {
                let fa = if x >= 5.9 {
                    let d = x - 5.9;
                    -0.04473 * d.powi(2) - 0.009779 * d.powi(3)
                } else {
                    0.0
                };
                let fb = if x >= 5.9 {
                    let d = x - 5.9;
                    0.2130 * d.powi(2) + 0.1207 * d.powi(3)
                } else {
                    0.0
                };
                let a = 1.752 - 0.316 * x - 0.104 / ((x - 4.67).powi(2) + 0.341) + fa;
                let b = -3.090 + 1.825 * x + 1.206 / ((x - 4.62).powi(2) + 0.263) + fb;
                (a + b / 3.1) * 3.1
            } else {
                let d = x - 8.0;
                let a = -1.073 - 0.628 * d + 0.137 * d.powi(2) - 0.070 * d.powi(3);
                let b = 13.670 + 4.257 * d - 0.420 * d.powi(2) + 0.374 * d.powi(3);
                (a + b / 3.1) * 3.1
            };
            assert!(
                rel(cardelli89_k_lambda(lam), k_ccm_ref) <= 1.0e-12,
                "CCM89 mismatch at {lam}"
            );

            let lum = (lam / 1.0e4).clamp(0.12, 2.20);
            let k_cal_ref = if lum < 0.63 {
                2.659 * (-2.156 + 1.509 / lum - 0.198 / lum.powi(2) + 0.011 / lum.powi(3)) + 4.05
            } else {
                2.659 * (-1.857 + 1.040 / lum) + 4.05
            };
            assert!(
                rel(calzetti00_k_lambda(lam), k_cal_ref) <= 1.0e-12,
                "Calzetti00 mismatch at {lam}"
            );
        }

        // 2. Direct T_e and strong-line parity against explicit reference
        let te_res = compute_direct_te_metallicity(15.2, 225.0, 670.0, 100.0, Some(39.0), 350.0)
            .expect("direct Te must succeed");
        let t2 = (0.7 * (te_res.te_oiii_k / 1.0e4) + 0.3).clamp(0.5, 2.8);
        let x_e_ref = 1.0e-4 * 350.0 * t2.powf(-0.5);
        let log_o1_ref = (39.0 / 100.0_f64).log10() + 5.961 + 1.676 / t2 - 0.40 * t2.log10()
            - 0.034 * t2
            + (1.0 + 1.35 * x_e_ref).log10();
        assert!(rel(te_res.log_o1plus_h.unwrap(), log_o1_ref) <= 1.0e-12);

        // 3. Full pipeline + hoisted curve sampling parity
        let req = JwstNebularRequest {
            preset_id: Some(JwstNebularPresetId::JadesGsZ7),
            label: None,
            redshift: Some(7.28),
            dust_law: DustLaw::Calzetti00,
            apply_dust_correction: true,
            fluxes: None,
        };
        let res = analyze_jwst_nebular(&req).unwrap();
        assert!(!res.curves.bpt_nii_highz_jwst.is_empty());
        for pt in &res.curves.bpt_nii_highz_jwst {
            let y_ref = jwst_highz_bpt_nii_curve(pt.x, 7.28).unwrap();
            assert!(rel(pt.y, y_ref) <= 1.0e-12);
        }
        assert!(res.csv.contains("direct_12_plus_log_oh"));
        assert!(res.apj_latex.contains("\\begin{deluxetable}"));
    }

    #[test]
    fn wave112b_jwst_nebular_golden_parity() {
        // 1. Compile-time const LineDustK bit-exact parity against runtime dust_k_lambda
        for law in [DustLaw::Cardelli89, DustLaw::Calzetti00] {
            let lk = line_dust_k(law);
            for (got, wave) in [
                (lk.oii_3726, WAVE_OII_3726_A),
                (lk.oii_3729, WAVE_OII_3729_A),
                (lk.oiii_4363, WAVE_OIII_4363_A),
                (lk.hbeta_4861, WAVE_HBETA_4861_A),
                (lk.oiii_4959, WAVE_OIII_4959_A),
                (lk.oiii_5007, WAVE_OIII_5007_A),
                (lk.oi_6300, WAVE_OI_6300_A),
                (lk.halpha_6563, WAVE_HALPHA_6563_A),
                (lk.nii_6584, WAVE_NII_6584_A),
                (lk.sii_6716, WAVE_SII_6716_A),
                (lk.sii_6731, WAVE_SII_6731_A),
            ] {
                let expected = dust_k_lambda(law, wave);
                assert_eq!(got.to_bits(), expected.to_bits(), "{law:?} @ {wave}");
            }
        }

        // 2. Cached diagnostic curves parity across z <= 4.0, z == 6.0, and z > 4.0
        let c_z05 = sample_diagnostic_curves(0.05);
        let c_z40 = sample_diagnostic_curves(4.0);
        let c_z60 = sample_diagnostic_curves(6.0);
        let c_z85 = sample_diagnostic_curves(8.5);
        assert_eq!(c_z05.bpt_nii_ke01, c_z85.bpt_nii_ke01);
        assert_eq!(c_z05.bpt_nii_ka03, c_z85.bpt_nii_ka03);
        assert_eq!(c_z05.vo87_sii_ke01, c_z85.vo87_sii_ke01);
        assert_eq!(c_z05.vo87_oi_ke01, c_z85.vo87_oi_ke01);
        assert_eq!(c_z05.bpt_nii_highz_jwst, c_z40.bpt_nii_highz_jwst);
        assert_eq!(c_z05.bpt_nii_highz_jwst, c_z60.bpt_nii_highz_jwst);
        assert_ne!(c_z05.bpt_nii_highz_jwst, c_z85.bpt_nii_highz_jwst);

        // 3. Full dereddening + strong-line + CSV quote escaping parity across all presets & laws
        for preset in get_jwst_nebular_presets() {
            for law in [DustLaw::Cardelli89, DustLaw::Calzetti00] {
                for apply in [true, false] {
                    let res = analyze_jwst_nebular(&JwstNebularRequest {
                        preset_id: Some(preset.id),
                        label: Some(format!("Target \"{}\"", preset.label)),
                        redshift: None,
                        dust_law: law,
                        apply_dust_correction: apply,
                        fluxes: None,
                    })
                    .unwrap();
                    let ebv_used = if apply { res.dust.e_b_minus_v } else { 0.0 };
                    let expected_o3 = deredden_flux(
                        preset.fluxes.oiii_5007,
                        WAVE_OIII_5007_A,
                        ebv_used,
                        law,
                    );
                    assert!(
                        (res.dereddened_fluxes.oiii_5007 - expected_o3).abs()
                            <= 1e-12 * expected_o3.max(1.0)
                    );
                    assert!(res.csv.contains(&format!("target,\"Target \"\"{}\"\"\",", preset.label)));
                    assert_eq!(res.benchmarks.len(), 7);
                }
            }
        }
    }
}
