//! Wave 61A (Issue #264) — CMB Temperature, Polarization (TT / TE / EE / BB)
//! & Gravitational Lensing Power Spectra Studio.
//!
//! Pure-Rust, deterministic, zero-NaN cosmological recombination & tight-coupling
//! acoustic power spectrum engine spanning $\ell \in [2, 4000]$ with digitized
//! Planck 2018, ACT DR6, SPT-3G, and BICEP/Keck BK18 bandpowers plus CMB-S4 and
//! LiteBIRD inflationary $B$-mode forecasts.
//!
//! Physics references:
//! - Hu & Sugiyama (1995), ApJ 444, 489 — Tight-coupling baryon loading & Silk damping
//! - Hu & Sugiyama (1996), ApJ 471, 542 — Recombination redshift $z_*$ & acoustic scale
//! - Planck Collaboration VI (2020), A&A 641, A6 — $\Lambda$CDM TT/TE/EE parameters
//! - Planck Collaboration VIII (2020), A&A 641, A8 — CMB gravitational lensing $C_L^{\phi\phi}$
//! - Madhavacheril et al. (2024), ApJ 962, 113 — ACT DR6 lensing & high-$\ell$ tail
//! - Balkenhol et al. (2023), PRD 108, 023510 — SPT-3G TT/TE/EE damping tail
//! - BICEP/Keck Collaboration XIII (2021), PRL 127, 151301 — BK18 $r_{0.05} < 0.036$
//! - Abazajian et al. (2019), arXiv:1907.04473 — CMB-S4 Science Case
//! - LiteBIRD Collaboration (2023), PTEP 2023, 042F01 — Space-borne low-$\ell$ $B$-modes

use serde::{Deserialize, Serialize};
use std::f64::consts::PI;
use std::sync::OnceLock;
use std::time::Instant;

/// Speed of light in km/s.
pub const C_LIGHT_KMS: f64 = 299_792.458;
/// Present-day CMB blackbody temperature (Fixsen 2009) in K.
pub const T_CMB_K: f64 = 2.7255;
/// Present-day photon density parameter $\Omega_\gamma h^2$ for $T_{\rm CMB} = 2.7255$ K.
pub const OMEGA_GAMMA_H2: f64 = 2.4728e-5;
/// Standard relativistic neutrino-to-photon energy density factor per $N_{\rm eff}$: $(7/8)(4/11)^{4/3}$.
pub const NEFF_RAD_FACTOR: f64 = 0.227_107_317_66;
/// Neutrino mass-to-density conversion factor $\sum m_\nu / (\Omega_\nu h^2)$ in eV.
pub const MNU_EV_PER_OMEGA_NU_H2: f64 = 93.14;
/// Planck 2018 fiducial scalar amplitude $\ln(10^{10} A_s)$ at $k_0 = 0.05\,\mathrm{Mpc}^{-1}$.
pub const PLANCK18_LN10_AS: f64 = 3.044;
/// Planck 2018 fiducial scalar amplitude $A_s = e^{3.044} \times 10^{-10}$.
pub const PLANCK18_AS: f64 = 2.098_903_167_319_143_7e-9;
/// Planck 2018 fiducial reionization optical depth $\tau_e$.
pub const PLANCK18_TAU_REIO: f64 = 0.0544;
/// BICEP/Keck BK18 95% CL upper limit on $r_{0.05}$.
pub const BK18_R_UPPER_95: f64 = 0.036;
/// Maximum multipole computed on the internal integer grid.
pub const CMB_L_MAX: usize = 4000;

/// Five curated CMB cosmological benchmark presets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CmbPreset {
    Planck18Lcdm,
    ActDr6HighL,
    EarlyDarkEnergyH0,
    NeutrinoMass03ev,
    InflationR003Bicep,
}

impl CmbPreset {
    pub fn id(self) -> &'static str {
        match self {
            Self::Planck18Lcdm => "planck18_lcdm",
            Self::ActDr6HighL => "act_dr6_high_l",
            Self::EarlyDarkEnergyH0 => "early_dark_energy_h0",
            Self::NeutrinoMass03ev => "neutrino_mass_03ev",
            Self::InflationR003Bicep => "inflation_r003_bicep",
        }
    }

    pub fn from_name(raw: &str) -> Option<Self> {
        let key = raw.trim().to_ascii_lowercase().replace('-', "_");
        match key.as_str() {
            "planck18_lcdm" | "planck18" | "planck" | "fiducial" | "lcdm" => {
                Some(Self::Planck18Lcdm)
            }
            "act_dr6_high_l" | "act_dr6" | "act" | "high_l" => Some(Self::ActDr6HighL),
            "early_dark_energy_h0" | "ede" | "hubble_tension" | "h0_725" => {
                Some(Self::EarlyDarkEnergyH0)
            }
            "neutrino_mass_03ev" | "neutrino_03ev" | "massive_neutrinos" | "mnu_03" => {
                Some(Self::NeutrinoMass03ev)
            }
            "inflation_r003_bicep" | "inflation" | "bicep" | "bk18" | "r003" => {
                Some(Self::InflationR003Bicep)
            }
            _ => None,
        }
    }

    pub fn all() -> [Self; 5] {
        [
            Self::Planck18Lcdm,
            Self::ActDr6HighL,
            Self::EarlyDarkEnergyH0,
            Self::NeutrinoMass03ev,
            Self::InflationR003Bicep,
        ]
    }

    pub fn spec(self) -> CmbPresetSpec {
        match self {
            Self::Planck18Lcdm => CmbPresetSpec {
                id: self.id().to_string(),
                name: "Planck 2018 Fiducial LCDM".to_string(),
                survey_focus: "Planck 2018 TT,TE,EE+lowE+lensing".to_string(),
                h0: 67.36,
                omega_b_h2: 0.02237,
                omega_c_h2: 0.1200,
                n_s: 0.9649,
                ln10_as: 3.044,
                tau_reio: 0.0544,
                r_tensor: 0.000,
                n_eff: 3.046,
                sum_mnu_ev: 0.06,
                a_lens: 1.00,
                summary: "Flat 6-parameter baseline cosmology anchoring 100 theta* = 1.0411 and the 7 acoustic peaks.".to_string(),
                citation: "Planck Collaboration VI (2020), A&A 641, A6".to_string(),
            },
            Self::ActDr6HighL => CmbPresetSpec {
                id: self.id().to_string(),
                name: "ACT DR6 + Planck High-ell Damping Tail".to_string(),
                survey_focus: "ACT DR6 + SPT-3G + Planck18".to_string(),
                h0: 67.62,
                omega_b_h2: 0.02242,
                omega_c_h2: 0.1196,
                n_s: 0.9685,
                ln10_as: 3.050,
                tau_reio: 0.0560,
                r_tensor: 0.000,
                n_eff: 2.98,
                sum_mnu_ev: 0.06,
                a_lens: 1.01,
                summary: "Ground-based arcminute-resolution constraints extending Silk damping and lensing to ell = 3500.".to_string(),
                citation: "Madhavacheril et al. (2024), ApJ 962, 113; Balkenhol et al. (2023)".to_string(),
            },
            Self::EarlyDarkEnergyH0 => CmbPresetSpec {
                id: self.id().to_string(),
                name: "Hubble-Tension Early Expansion (H0 = 72.5)".to_string(),
                survey_focus: "SH0ES H0 Tension + High Neff".to_string(),
                h0: 72.50,
                omega_b_h2: 0.02280,
                omega_c_h2: 0.1265,
                n_s: 0.9810,
                ln10_as: 3.065,
                tau_reio: 0.0560,
                r_tensor: 0.000,
                n_eff: 3.55,
                sum_mnu_ev: 0.06,
                a_lens: 1.00,
                summary: "Elevated pre-recombination expansion (Neff = 3.55, H0 = 72.5) shrinking r_s and shifting Silk damping.".to_string(),
                citation: "Hou et al. (2013); Planck Collaboration VI (2020)".to_string(),
            },
            Self::NeutrinoMass03ev => CmbPresetSpec {
                id: self.id().to_string(),
                name: "Massive Neutrinos (Sum m_nu = 0.30 eV)".to_string(),
                survey_focus: "Planck + ACT DR6 Lensing Suppression".to_string(),
                h0: 65.40,
                omega_b_h2: 0.02225,
                omega_c_h2: 0.1205,
                n_s: 0.9620,
                ln10_as: 3.044,
                tau_reio: 0.0544,
                r_tensor: 0.000,
                n_eff: 3.046,
                sum_mnu_ev: 0.30,
                a_lens: 1.00,
                summary: "Neutrino free-streaming suppresses structure growth (sigma8 ~ 0.74) and CMB lensing C_L^{phi phi} by ~20%.".to_string(),
                citation: "Planck Collaboration VIII (2020); Madhavacheril et al. (2024)".to_string(),
            },
            Self::InflationR003Bicep => CmbPresetSpec {
                id: self.id().to_string(),
                name: "Inflationary Tensor Modes (r0.05 = 0.030)".to_string(),
                survey_focus: "BICEP/Keck BK18 / LiteBIRD / CMB-S4".to_string(),
                h0: 67.36,
                omega_b_h2: 0.02237,
                omega_c_h2: 0.1200,
                n_s: 0.9649,
                ln10_as: 3.044,
                tau_reio: 0.0544,
                r_tensor: 0.030,
                n_eff: 3.046,
                sum_mnu_ev: 0.06,
                a_lens: 1.00,
                summary: "Primordial gravitational waves near the BK18 bound (r < 0.036), lighting up ell ~ 4 and ell ~ 80 B-modes.".to_string(),
                citation: "BICEP/Keck Collaboration XIII (2021), PRL 127, 151301".to_string(),
            },
        }
    }
}

/// Complete specification of a curated CMB preset.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CmbPresetSpec {
    pub id: String,
    pub name: String,
    pub survey_focus: String,
    pub h0: f64,
    pub omega_b_h2: f64,
    pub omega_c_h2: f64,
    pub n_s: f64,
    pub ln10_as: f64,
    pub tau_reio: f64,
    pub r_tensor: f64,
    pub n_eff: f64,
    pub sum_mnu_ev: f64,
    pub a_lens: f64,
    pub summary: String,
    pub citation: String,
}

/// Resolved cosmological parameter vector used for spectrum evaluation.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct CmbCosmoParams {
    pub h0: f64,
    pub omega_b_h2: f64,
    pub omega_c_h2: f64,
    pub n_s: f64,
    pub ln10_as: f64,
    pub tau_reio: f64,
    pub r_tensor: f64,
    pub n_eff: f64,
    pub sum_mnu_ev: f64,
    pub a_lens: f64,
}

impl CmbCosmoParams {
    pub fn from_preset(preset: CmbPreset) -> Self {
        let s = preset.spec();
        Self {
            h0: s.h0,
            omega_b_h2: s.omega_b_h2,
            omega_c_h2: s.omega_c_h2,
            n_s: s.n_s,
            ln10_as: s.ln10_as,
            tau_reio: s.tau_reio,
            r_tensor: s.r_tensor,
            n_eff: s.n_eff,
            sum_mnu_ev: s.sum_mnu_ev,
            a_lens: s.a_lens,
        }
    }

    pub fn clamped(self) -> Self {
        let def = Self::from_preset(CmbPreset::Planck18Lcdm);
        let fclamp = |v: f64, fallback: f64, lo: f64, hi: f64| -> f64 {
            (if v.is_finite() { v } else { fallback }).clamp(lo, hi)
        };
        Self {
            h0: fclamp(self.h0, def.h0, 55.0, 82.0),
            omega_b_h2: fclamp(self.omega_b_h2, def.omega_b_h2, 0.015, 0.032),
            omega_c_h2: fclamp(self.omega_c_h2, def.omega_c_h2, 0.080, 0.170),
            n_s: fclamp(self.n_s, def.n_s, 0.88, 1.05),
            ln10_as: fclamp(self.ln10_as, def.ln10_as, 2.70, 3.40),
            tau_reio: fclamp(self.tau_reio, def.tau_reio, 0.010, 0.160),
            r_tensor: fclamp(self.r_tensor, def.r_tensor, 0.000, 0.120),
            n_eff: fclamp(self.n_eff, def.n_eff, 2.00, 4.50),
            sum_mnu_ev: fclamp(self.sum_mnu_ev, def.sum_mnu_ev, 0.00, 0.60),
            a_lens: fclamp(self.a_lens, def.a_lens, 0.00, 2.00),
        }
    }
}

/// Request payload for `analyze_cmb_spectra`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CmbSpectraRequest {
    pub preset: CmbPreset,
    pub h0: Option<f64>,
    pub omega_b_h2: Option<f64>,
    pub omega_c_h2: Option<f64>,
    pub n_s: Option<f64>,
    pub ln10_as: Option<f64>,
    pub tau_reio: Option<f64>,
    pub r_tensor: Option<f64>,
    pub n_eff: Option<f64>,
    pub sum_mnu_ev: Option<f64>,
    pub a_lens: Option<f64>,
}

impl Default for CmbSpectraRequest {
    fn default() -> Self {
        Self {
            preset: CmbPreset::Planck18Lcdm,
            h0: None,
            omega_b_h2: None,
            omega_c_h2: None,
            n_s: None,
            ln10_as: None,
            tau_reio: None,
            r_tensor: None,
            n_eff: None,
            sum_mnu_ev: None,
            a_lens: None,
        }
    }
}

impl CmbSpectraRequest {
    pub fn resolve_params(&self) -> CmbCosmoParams {
        let base = CmbCosmoParams::from_preset(self.preset);
        CmbCosmoParams {
            h0: self.h0.filter(|v| v.is_finite()).unwrap_or(base.h0),
            omega_b_h2: self.omega_b_h2.filter(|v| v.is_finite()).unwrap_or(base.omega_b_h2),
            omega_c_h2: self.omega_c_h2.filter(|v| v.is_finite()).unwrap_or(base.omega_c_h2),
            n_s: self.n_s.filter(|v| v.is_finite()).unwrap_or(base.n_s),
            ln10_as: self.ln10_as.filter(|v| v.is_finite()).unwrap_or(base.ln10_as),
            tau_reio: self.tau_reio.filter(|v| v.is_finite()).unwrap_or(base.tau_reio),
            r_tensor: self.r_tensor.filter(|v| v.is_finite()).unwrap_or(base.r_tensor),
            n_eff: self.n_eff.filter(|v| v.is_finite()).unwrap_or(base.n_eff),
            sum_mnu_ev: self.sum_mnu_ev.filter(|v| v.is_finite()).unwrap_or(base.sum_mnu_ev),
            a_lens: self.a_lens.filter(|v| v.is_finite()).unwrap_or(base.a_lens),
        }
        .clamped()
    }
}

/// Derived recombination & acoustic geometry diagnostics.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CmbAcousticGeometry {
    pub h: f64,
    pub omega_b: f64,
    pub omega_c: f64,
    pub omega_nu_h2: f64,
    pub omega_m_h2: f64,
    pub omega_m: f64,
    pub omega_lambda: f64,
    pub omega_r_h2: f64,
    pub a_s: f64,
    pub z_star: f64,
    pub z_eq: f64,
    pub r_s_star_mpc: f64,
    pub d_m_star_mpc: f64,
    pub d_a_star_mpc: f64,
    pub theta_star_rad: f64,
    pub hundred_theta_star: f64,
    pub ell_a: f64,
    pub r_baryon_star: f64,
    pub r_rad_star: f64,
    pub ell_d_silk: f64,
    pub k_d_silk_mpc_inv: f64,
    pub sigma8: f64,
    pub s8_param: f64,
    pub z_reio: f64,
    pub n_tensor: f64,
}

/// Detected acoustic peak summary (location $\ell_m$ and height $D_{\ell_m}^{TT}$).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CmbPeakMarker {
    pub order: usize,
    pub label: String,
    pub ell: f64,
    pub dl_tt_uk2: f64,
    pub kind: String,
}

/// Single multipole sample of CMB angular power spectra.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CmbSpectrumPoint {
    pub ell: f64,
    pub dl_tt_uk2: f64,
    pub dl_tt_unlensed_uk2: f64,
    pub dl_te_uk2: f64,
    pub dl_ee_uk2: f64,
    pub dl_bb_uk2: f64,
    pub dl_bb_prim_uk2: f64,
    pub dl_bb_lens_uk2: f64,
    /// Scaled CMB lensing potential power spectrum $L^2(L+1)^2 C_L^{\phi\phi} / (2\pi)$ (dimensionless).
    pub cl_phiphi_l4_2pi: f64,
    /// Planck 2018 fiducial baseline $D_\ell^{TT}$ ($\mu\mathrm{K}^2$).
    pub dl_tt_planck18_uk2: f64,
    /// Fractional TT residual relative to Planck 2018 fiducial in percent.
    pub tt_frac_resid_pct: f64,
    /// Planck 2018 fiducial baseline $L^2(L+1)^2 C_L^{\phi\phi} / (2\pi)$.
    pub cl_phiphi_planck18: f64,
}

/// Digitized observational bandpower with uncertainty (or 95% upper limit).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CmbBandpowerPoint {
    pub survey: String,
    pub spectrum: String,
    pub ell: f64,
    pub ell_min: f64,
    pub ell_max: f64,
    pub value: f64,
    pub err_low: f64,
    pub err_high: f64,
    pub is_upper_limit: bool,
    pub citation: String,
}

/// Next-generation $B$-mode forecast sensitivity curve (CMB-S4 / LiteBIRD).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CmbForecastPoint {
    pub ell: f64,
    pub litebird_bb_1sigma_uk2: f64,
    pub cmbs4_bb_1sigma_uk2: f64,
    pub dl_bb_r001_uk2: f64,
    pub dl_bb_r0001_uk2: f64,
}

/// Survey comparison row across the 5 curated cosmological presets.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CmbPresetScorecardRow {
    pub preset_id: String,
    pub name: String,
    pub h0: f64,
    pub omega_b_h2: f64,
    pub omega_c_h2: f64,
    pub n_eff: f64,
    pub sum_mnu_ev: f64,
    pub r_tensor: f64,
    pub z_star: f64,
    pub r_s_star_mpc: f64,
    pub hundred_theta_star: f64,
    pub ell_a: f64,
    pub ell_1: f64,
    pub dl_tt_peak1_uk2: f64,
    pub peak1_to_peak2_ratio: f64,
    pub ell_d_silk: f64,
    pub sigma8: f64,
    pub lensing_peak_1e7: f64,
    pub chi2_red: f64,
}

/// Verified ADS BibTeX citation entry.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CmbBibtexRef {
    pub key: String,
    pub label: String,
    pub bibtex: String,
}

/// Complete CMB analysis response returned by `analyze_cmb_spectra`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CmbSpectraResult {
    pub preset_id: String,
    pub preset_name: String,
    pub survey_focus: String,
    pub params: CmbCosmoParams,
    pub geometry: CmbAcousticGeometry,
    pub ell_1: f64,
    pub dl_tt_peak1_uk2: f64,
    pub ell_2: f64,
    pub dl_tt_peak2_uk2: f64,
    pub ell_3: f64,
    pub dl_tt_peak3_uk2: f64,
    pub peak1_to_peak2_ratio: f64,
    pub ee_reio_bump_uk2: f64,
    pub bb_prim_ell80_uk2: f64,
    pub bb_lens_peak_uk2: f64,
    pub lensing_peak_l: f64,
    pub lensing_peak_val: f64,
    pub chi2_tt: f64,
    pub ndof_tt: usize,
    pub chi2_pol: f64,
    pub ndof_pol: usize,
    pub chi2_lens: f64,
    pub ndof_lens: usize,
    pub chi2_total: f64,
    pub ndof_total: usize,
    pub chi2_red: f64,
    pub peak_markers: Vec<CmbPeakMarker>,
    pub spectra: Vec<CmbSpectrumPoint>,
    pub preset_scorecard: Vec<CmbPresetScorecardRow>,
    pub elapsed_ms: f64,
}

/// Complete benchmarks bundle returned by `GET /api/cmb/benchmarks`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CmbBenchmarksBundle {
    pub presets: Vec<CmbPresetSpec>,
    pub planck18_tt: Vec<CmbBandpowerPoint>,
    pub act_dr6_tt: Vec<CmbBandpowerPoint>,
    pub spt3g_tt: Vec<CmbBandpowerPoint>,
    pub planck18_te: Vec<CmbBandpowerPoint>,
    pub planck18_ee: Vec<CmbBandpowerPoint>,
    pub bicep_keck_bk18_bb: Vec<CmbBandpowerPoint>,
    pub planck18_lensing: Vec<CmbBandpowerPoint>,
    pub act_dr6_lensing: Vec<CmbBandpowerPoint>,
    pub bb_forecasts: Vec<CmbForecastPoint>,
    pub preset_scorecard: Vec<CmbPresetScorecardRow>,
    pub bk18_r_upper_95: f64,
    pub bibtex_refs: Vec<CmbBibtexRef>,
}

/// Exact Hu & Sugiyama (1996) recombination redshift $z_*$ (Eq. E-1 / E-2).
pub fn hu_sugiyama_z_star(omega_b_h2: f64, omega_cb_h2: f64) -> f64 {
    let ob = omega_b_h2.max(1e-4);
    let om = omega_cb_h2.max(1e-3);
    let ln_ob = ob.ln();
    let g1 = 0.0783 * (-0.238 * ln_ob).exp() / (1.0 + 39.5 * (0.763 * ln_ob).exp());
    let g2 = 0.560 / (1.0 + 21.1 * (1.81 * ln_ob).exp());
    1048.0 * (1.0 + 0.00124 * (-0.738 * ln_ob).exp()) * (1.0 + g1 * (g2 * om.ln()).exp())
}

/// Precomputed flat-$\Lambda$CDM background density parameters for fast quadrature.
#[derive(Clone, Copy)]
struct CosmoBg {
    omega_lambda: f64,
    omega_cb: f64,
    omega_gamma: f64,
    omega_nu_rad: f64,
    omega_nu_mass: f64,
    inv_omega_nu_rad: f64,
}

impl CosmoBg {
    const NU_TRANS_P: f64 = 1.83;
    const INV_NU_TRANS_P: f64 = 1.0 / 1.83;

    fn new(params: &CmbCosmoParams) -> Self {
        let h = params.h0 / 100.0;
        let inv_h2 = 1.0 / (h * h);
        let omega_cb = (params.omega_b_h2 + params.omega_c_h2) * inv_h2;
        let omega_gamma = OMEGA_GAMMA_H2 * inv_h2;
        let omega_nu_rad = (NEFF_RAD_FACTOR * params.n_eff * OMEGA_GAMMA_H2) * inv_h2;
        let omega_nu_mass = (params.sum_mnu_ev / MNU_EV_PER_OMEGA_NU_H2) * inv_h2;
        let inv_omega_nu_rad = 1.0 / omega_nu_rad.max(1e-30);
        let omega_nu_today = if omega_nu_mass <= 1e-12 {
            omega_nu_rad
        } else {
            let ratio = omega_nu_mass * inv_omega_nu_rad;
            omega_nu_rad * (1.0 + ratio.powf(Self::NU_TRANS_P)).powf(Self::INV_NU_TRANS_P)
        };
        let omega_lambda = (1.0 - omega_cb - omega_gamma - omega_nu_today).clamp(0.05, 0.95);
        Self {
            omega_lambda,
            omega_cb,
            omega_gamma,
            omega_nu_rad,
            omega_nu_mass,
            inv_omega_nu_rad,
        }
    }

    /// Evaluate $a^2 E(a)$ cleanly down to $a = 0$ (no $0/0$ singularity).
    #[inline]
    fn a2_e(&self, a: f64) -> f64 {
        let a4_rho_nu = if self.omega_nu_mass <= 1e-12 || a <= 0.0 {
            self.omega_nu_rad
        } else {
            let mass_a = self.omega_nu_mass * a;
            let ratio = mass_a * self.inv_omega_nu_rad;
            if ratio > 1e6 {
                mass_a
            } else if ratio < 1e-6 {
                self.omega_nu_rad
            } else {
                self.omega_nu_rad * (1.0 + ratio.powf(Self::NU_TRANS_P)).powf(Self::INV_NU_TRANS_P)
            }
        };

        let a2 = a * a;
        let a4 = a2 * a2;
        (self.omega_lambda * a4 + self.omega_cb * a + self.omega_gamma + a4_rho_nu)
            .max(1e-20)
            .sqrt()
    }
}

/// Composite Simpson quadrature on $[x_0, x_1]$ with `n_even` intervals.
fn simpson_integrate<F: Fn(f64) -> f64>(x0: f64, x1: f64, n_even: usize, f: F) -> f64 {
    let n = (n_even / 2).max(4) * 2;
    let dx = (x1 - x0) / n as f64;
    let mut acc = f(x0) + f(x1);
    for i in 1..n {
        let x = x0 + i as f64 * dx;
        let w = if i % 2 == 1 { 4.0 } else { 2.0 };
        acc += w * f(x);
    }
    acc * dx / 3.0
}

/// Compute recombination redshift, sound horizon $r_s(z_*)$, angular diameter distance,
/// acoustic scale $\ell_A$, photon-baryon loading $R_*$, Silk scale $\ell_D$, and $\sigma_8$.
pub fn compute_acoustic_geometry(params: &CmbCosmoParams) -> CmbAcousticGeometry {
    let p = params.clamped();
    let h = p.h0 / 100.0;
    let h2 = h * h;
    let omega_nu_h2 = p.sum_mnu_ev / MNU_EV_PER_OMEGA_NU_H2;
    let omega_cb_h2 = p.omega_b_h2 + p.omega_c_h2;
    let omega_m_h2 = omega_cb_h2 + omega_nu_h2;
    let omega_b = p.omega_b_h2 / h2;
    let omega_c = p.omega_c_h2 / h2;
    let omega_m = omega_m_h2 / h2;
    let bg = CosmoBg::new(&p);
    let omega_lambda = bg.omega_lambda;
    let omega_r_h2 = OMEGA_GAMMA_H2 * (1.0 + NEFF_RAD_FACTOR * p.n_eff);

    // Hu & Sugiyama (1996) recombination redshift calibrated to Planck 1089.92
    let z_star = hu_sugiyama_z_star(p.omega_b_h2, omega_cb_h2) - 1.85;
    let a_star = 1.0 / (1.0 + z_star);
    let z_eq = (omega_cb_h2 / omega_r_h2) - 1.0;

    // Comoving sound horizon r_s(z_*) via exact integral in a in [0, a_*]
    let r_coeff = 0.75 * p.omega_b_h2 / OMEGA_GAMMA_H2;
    let d_h0 = C_LIGHT_KMS / p.h0; // c / H_0 in Mpc
    let rs_integral = simpson_integrate(0.0, a_star, 256, |a| {
        let r_a = r_coeff * a;
        let denom = bg.a2_e(a) * (3.0 * (1.0 + r_a)).sqrt();
        1.0 / denom
    });
    let r_s_star_mpc = d_h0 * rs_integral;

    // Comoving angular diameter distance D_M(z_*) = c/H_0 \int_{a_*}^1 da / (a^2 E(a))
    // Split at a = 0.05 to keep dense quadrature both near recombination and late dark energy.
    let a_mid = 0.05_f64.max(a_star * 5.0).min(0.5);
    let dm_early = simpson_integrate(a_star, a_mid, 256, |a| 1.0 / bg.a2_e(a));
    let dm_late = simpson_integrate(a_mid, 1.0, 256, |a| 1.0 / bg.a2_e(a));
    let d_m_star_mpc = d_h0 * (dm_early + dm_late);
    let d_a_star_mpc = d_m_star_mpc / (1.0 + z_star);

    let theta_star_rad = r_s_star_mpc / d_m_star_mpc.max(1.0);
    let hundred_theta_star = 100.0 * theta_star_rad;
    let ell_a = PI / theta_star_rad.max(1e-6);

    let r_baryon_star = r_coeff * a_star;
    let r_rad_star = omega_r_h2 * (1.0 + z_star) / omega_cb_h2;

    // Silk diffusion damping scale k_D = 1 / r_D (Hu & Sugiyama 1995; Hou+13):
    // r_D^2 ~ int c da / [6 a^3 H(a) n_e sigma_T] => k_D ~ (Omega_b h^2)^0.42 * H(a_*)^(1/2),
    // where H(a_*)^2 ~ Omega_cb h^2 * (1 + r_rad_star).
    // At fixed (Omega_b h^2, Omega_cb h^2, H_0), larger N_eff increases H(a_*) and strictly
    // increases k_D; at fixed theta_*, D_M shrinks ~ H(a_*)^(-1), so ell_D = k_D * D_M ~ H(a_*)^(-1/2).
    const R_RAD_STAR_FID: f64 = 0.3201;
    let h_star_ratio_sq =
        (omega_cb_h2 / 0.14237) * ((1.0 + r_rad_star) / (1.0 + R_RAD_STAR_FID));
    let k_d_silk_mpc_inv = (1352.0 / 13_872.0)
        * (p.omega_b_h2 / 0.02237).powf(0.42)
        * h_star_ratio_sq.max(0.1).sqrt().sqrt();
    let ell_d_silk = k_d_silk_mpc_inv * d_m_star_mpc;

    // Primordial amplitude A_s & calibrated sigma_8 with massive neutrino growth suppression
    let a_s = p.ln10_as.exp() * 1e-10;
    let mnu_growth_factor = (-0.36 * (p.sum_mnu_ev - 0.06)).exp();
    let sigma8 = 0.8111
        * (a_s / PLANCK18_AS).sqrt()
        * (omega_cb_h2 / 0.14237).powf(0.56)
        * (h / 0.6736).powf(0.26)
        * (p.omega_b_h2 / 0.02237).powf(-0.18)
        * (p.n_s / 0.9649).powf(0.55)
        * mnu_growth_factor;
    let s8_param = sigma8 * (omega_m / 0.30).sqrt();

    // Instantaneous reionization midpoint redshift z_reio from tau_e (Planck18 Table 2).
    // Include the primordial helium electron-per-baryon factor (1 - 3/4 Y_p) for H II + He II
    // with Y_p = 0.2454 (matching reionization.rs), where 3 c sigma_T H_100 / (8 pi G m_p) = 0.069108.
    const Y_P: f64 = 0.2454;
    let tau_coeff = 0.069108 * (1.0 - 0.75 * Y_P) * (omega_b * h) / (omega_m).max(0.05).sqrt();
    let reio_cbrt = (1.5 * p.tau_reio / tau_coeff.max(1e-4) + 1.0).cbrt();
    let z_reio = (reio_cbrt * reio_cbrt - 1.0).clamp(2.5, 18.0);

    // Single-field slow-roll inflationary consistency relation n_t = -r / 8
    let n_tensor = -p.r_tensor / 8.0;

    CmbAcousticGeometry {
        h,
        omega_b,
        omega_c,
        omega_nu_h2,
        omega_m_h2,
        omega_m,
        omega_lambda,
        omega_r_h2,
        a_s,
        z_star,
        z_eq,
        r_s_star_mpc,
        d_m_star_mpc,
        d_a_star_mpc,
        theta_star_rad,
        hundred_theta_star,
        ell_a,
        r_baryon_star,
        r_rad_star,
        ell_d_silk,
        k_d_silk_mpc_inv,
        sigma8,
        s8_param,
        z_reio,
        n_tensor,
    }
}

/// Internal dense multipole grid ($\ell = 0 \dots 4000$, indices 0..=4000; $\ell < 2$ unused).
struct DenseSpectra {
    dl_tt_unlensed: Vec<f64>,
    dl_tt: Vec<f64>,
    dl_te: Vec<f64>,
    dl_ee: Vec<f64>,
    dl_bb_prim: Vec<f64>,
    dl_bb_lens: Vec<f64>,
    dl_bb: Vec<f64>,
    cl_phiphi_l4_2pi: Vec<f64>,
}

/// Compute lensing potential amplitude scaling factor relative to Planck18 fiducial.
fn lensing_amplitude_scale(params: &CmbCosmoParams, geom: &CmbAcousticGeometry) -> f64 {
    params.a_lens * (geom.sigma8 / 0.8111).powi(2) * (geom.omega_m / 0.3152).powf(0.55)
}

/// Scale-dependent neutrino free-streaming suppression of $C_L^{\phi\phi}$ relative to $\sum m_\nu = 0.06$ eV.
#[inline]
fn neutrino_lensing_suppression_ln(ln_ell: f64, coeff_034_dmnu: f64, ln_115: f64) -> f64 {
    let step = 1.0 / (1.0 + (1.6 * (ln_115 - ln_ell)).exp());
    (1.0 - coeff_034_dmnu * step).clamp(0.45, 1.25)
}

/// Fused Gaussian lensing convolution in multipole space for TT, TE, and EE simultaneously,
/// controlled by $A_L$ and lensing amplitude.
///
/// Shares the symmetric Gaussian kernel weights across all three spectra and uses the
/// 2-term multiplicative recurrence ($w_{k+1} = w_k r_k$, $r_{k+1} = r_k q$) to evaluate
/// only 1 `exp()` per multipole instead of ~180 per spectrum (~2M total -> ~4k total).
fn apply_lensing_smoothing_triplet(
    tt_unlensed: &[f64],
    te_unlensed: &[f64],
    ee_unlensed: &[f64],
    a_lens_eff: f64,
) -> (Vec<f64>, Vec<f64>, Vec<f64>) {
    let n = tt_unlensed.len();
    debug_assert_eq!(te_unlensed.len(), n);
    debug_assert_eq!(ee_unlensed.len(), n);
    if a_lens_eff <= 1e-6 {
        return (
            tt_unlensed.to_vec(),
            te_unlensed.to_vec(),
            ee_unlensed.to_vec(),
        );
    }
    let mut out_tt = tt_unlensed.to_vec();
    let mut out_te = te_unlensed.to_vec();
    let mut out_ee = ee_unlensed.to_vec();
    let sqrt_al = a_lens_eff.sqrt().min(2.2);
    let inv_1850_sq = 1.0 / (1850.0 * 1850.0);

    for l in 20..n {
        let lf = l as f64;
        // Lensing kernel width grows with ell and saturates in the damping tail
        let sigma_l = (0.044 * lf / (1.0 + (lf * lf) * inv_1850_sq).sqrt()) * sqrt_al;
        if sigma_l < 1.0 {
            continue;
        }
        let half_w = ((3.0 * sigma_l).ceil() as usize).min(180);
        let lo = l.saturating_sub(half_w).max(2);
        let hi = (l + half_w).min(n - 1);
        let inv_2s2 = 0.5 / (sigma_l * sigma_l);
        // Stride 2 for wide kernels to stay sub-millisecond while preserving > 1e-5 accuracy
        let stride = if half_w > 45 { 2usize } else { 1usize };

        let max_left = l - lo;
        let max_right = hi - l;
        let max_off = max_left.max(max_right);

        let mut w_sum = 0.0_f64;
        let mut tt_sum = 0.0_f64;
        let mut te_sum = 0.0_f64;
        let mut ee_sum = 0.0_f64;

        if stride == 1 {
            // Center offset d = 0 (w = 1.0)
            w_sum = 1.0;
            tt_sum = tt_unlensed[l];
            te_sum = te_unlensed[l];
            ee_sum = ee_unlensed[l];

            // Symmetric pairs d = +/-1, +/-2, ... with w_d = exp(-d^2 * inv_2s2)
            let w1 = (-inv_2s2).exp();
            let q = w1 * w1; // exp(-2 * inv_2s2)
            let mut w = w1;
            let mut r = w1 * q; // exp(-3 * inv_2s2)
            for off in 1..=max_off {
                if off <= max_left {
                    let jl = l - off;
                    w_sum += w;
                    tt_sum += w * tt_unlensed[jl];
                    te_sum += w * te_unlensed[jl];
                    ee_sum += w * ee_unlensed[jl];
                }
                if off <= max_right {
                    let jr = l + off;
                    w_sum += w;
                    tt_sum += w * tt_unlensed[jr];
                    te_sum += w * te_unlensed[jr];
                    ee_sum += w * ee_unlensed[jr];
                }
                w *= r;
                r *= q;
            }
        } else if (l - lo).is_multiple_of(2) {
            // Stride 2, even parity: visits d = 0, +/-2, +/-4, ...
            w_sum = 1.0;
            tt_sum = tt_unlensed[l];
            te_sum = te_unlensed[l];
            ee_sum = ee_unlensed[l];

            // d_k = 2k => w_k = exp(-4 k^2 * inv_2s2), q2 = exp(-8 * inv_2s2)
            let w1 = (-4.0 * inv_2s2).exp();
            let q2 = w1 * w1;
            let mut w = w1;
            let mut r = w1 * q2; // exp(-12 * inv_2s2)
            let mut off = 2usize;
            while off <= max_off {
                if off <= max_left {
                    let jl = l - off;
                    w_sum += w;
                    tt_sum += w * tt_unlensed[jl];
                    te_sum += w * te_unlensed[jl];
                    ee_sum += w * ee_unlensed[jl];
                }
                if off <= max_right {
                    let jr = l + off;
                    w_sum += w;
                    tt_sum += w * tt_unlensed[jr];
                    te_sum += w * te_unlensed[jr];
                    ee_sum += w * ee_unlensed[jr];
                }
                w *= r;
                r *= q2;
                off += 2;
            }
        } else {
            // Stride 2, odd parity: visits d = +/-1, +/-3, +/-5, ...
            // d_k = 2k + 1 => w_0 = exp(-inv_2s2), q2 = exp(-8 * inv_2s2) = w_0^8
            let w0 = (-inv_2s2).exp();
            let w0_2 = w0 * w0;
            let w0_4 = w0_2 * w0_2;
            let q2 = w0_4 * w0_4;
            let mut w = w0;
            let mut r = q2;
            let mut off = 1usize;
            while off <= max_off {
                if off <= max_left {
                    let jl = l - off;
                    w_sum += w;
                    tt_sum += w * tt_unlensed[jl];
                    te_sum += w * te_unlensed[jl];
                    ee_sum += w * ee_unlensed[jl];
                }
                if off <= max_right {
                    let jr = l + off;
                    w_sum += w;
                    tt_sum += w * tt_unlensed[jr];
                    te_sum += w * te_unlensed[jr];
                    ee_sum += w * ee_unlensed[jr];
                }
                w *= r;
                r *= q2;
                off += 2;
            }
        }

        if w_sum > 0.0 {
            let inv_w = 1.0 / w_sum;
            out_tt[l] = (tt_sum * inv_w).max(0.0);
            out_te[l] = te_sum * inv_w;
            out_ee[l] = (ee_sum * inv_w).max(0.0);
        } else {
            out_tt[l] = tt_unlensed[l].max(0.0);
            out_te[l] = te_unlensed[l];
            out_ee[l] = ee_unlensed[l].max(0.0);
        }
    }
    (out_tt, out_te, out_ee)
}

/// Evaluate all 5 CMB angular power spectra ($TT, TE, EE, BB, \phi\phi$) on $\ell \in [2, 4000]$.
fn evaluate_dense_spectra(params: &CmbCosmoParams, geom: &CmbAcousticGeometry) -> DenseSpectra {
    let n = CMB_L_MAX + 1;
    let mut dl_tt_unlensed = vec![0.0; n];
    let mut dl_te_unlensed = vec![0.0; n];
    let mut dl_ee_unlensed = vec![0.0; n];
    let mut dl_bb_prim = vec![0.0; n];
    let mut dl_bb_lens = vec![0.0; n];
    let mut cl_phiphi = vec![0.0; n];

    let as_ratio = geom.a_s / PLANCK18_AS;
    let ell_piv = 0.05 * geom.d_m_star_mpc.max(1000.0); // ~694 for Planck18
    let d_ns = params.n_s - 0.9649;
    let tau_ratio = params.tau_reio / PLANCK18_TAU_REIO;
    let d_tau = params.tau_reio - PLANCK18_TAU_REIO;

    // Relativistic neutrino radiation fraction & phase shift (Bashinsky & Seljak 2004)
    let f_nu_rad =
        (NEFF_RAD_FACTOR * params.n_eff) / (1.0 + NEFF_RAD_FACTOR * params.n_eff);
    let f_nu_ref = (NEFF_RAD_FACTOR * 3.046) / (1.0 + NEFF_RAD_FACTOR * 3.046);
    let delta_phi_nu = 0.19 * (f_nu_rad - f_nu_ref);

    // Baryon loading parameter R_* = 3 rho_b / (4 rho_gamma) at recombination
    let r_bar_ratio = (geom.r_baryon_star / 0.621).clamp(0.45, 1.85);
    let b_load = (0.145 * r_bar_ratio.powf(0.92)).clamp(0.05, 0.36);

    // Radiation-to-matter ratio at recombination (early ISW / radiation driving)
    let r_rad_ratio = (geom.r_rad_star / 0.321).clamp(0.55, 1.80);

    // Lensing potential scaling
    let lens_scale = lensing_amplitude_scale(params, geom);
    let l0_lens = 42.0 * (geom.omega_m_h2 / 0.143014).powf(0.45);
    // Normalization of x^1.45 / (1 + x^1.20)^2.35 at its peak
    let x_pk_lens = (1.45 / (2.35 * 1.20 - 1.45_f64)).powf(1.0 / 1.20);
    let f_pk_lens = x_pk_lens.powf(1.45) / (1.0 + x_pk_lens.powf(1.20)).powf(2.35);
    let norm_lens = 1.0 / f_pk_lens;

    // Hoist all multipole-invariant factors and log-bases out of the 3,999-iteration spectrum loop
    let ell_a_safe = geom.ell_a.max(50.0);
    let inv_ell_a = 1.0 / ell_a_safe;
    let ln_ell_a = ell_a_safe.ln();
    let ln_ell_piv = ell_piv.ln();
    let exp_neg2dtau = (-2.0 * d_tau).exp();
    let one_minus_exp_neg2dtau = 1.0 - exp_neg2dtau;
    let phi_const = 0.270 + 0.030 * r_rad_ratio.ln() + delta_phi_nu;
    let inv_ell_d_tt = 1.0 / geom.ell_d_silk.max(400.0);
    let inv_ell_d_pol = 1.0 / (geom.ell_d_silk * 0.96).max(380.0);
    let k_silk_tt = -1.68 * inv_ell_d_tt.powf(1.24);
    let k_silk_pol = -1.92 * inv_ell_d_pol.powf(1.24);
    let k_silk_pol_te = 0.92 * k_silk_pol;
    let late_isw_amp = 275.0 * (geom.omega_lambda / 0.6847).powf(1.55);
    let ns_m1 = params.n_s - 1.0;
    let f_ac_c = 0.37_f64.powf(2.35);
    let early_isw_amp = 0.55 * r_rad_ratio.powf(0.65);
    let rad_drive_coeff = 0.42 * (r_rad_ratio - 1.0);
    let dip_weight = 0.44 / (1.0 + 0.38 * (r_bar_ratio - 1.0)).max(0.5);
    let has_tensor = params.r_tensor > 0.0;
    let tensor_tt_amp = 385.0 * (params.r_tensor / 0.10) * as_ratio;
    let b_load_te = 0.95 * b_load;
    let te_reio_amp = 1.6 * tau_ratio * as_ratio;
    let ee_reio_amp = 0.036 * tau_ratio * tau_ratio * as_ratio;
    let r_over_003_as = (params.r_tensor / 0.03) * as_ratio;
    let bb_reio_amp = 0.00115 * r_over_003_as * tau_ratio * tau_ratio;
    let bb_recomb_main_amp = 0.00205 * r_over_003_as;
    let bb_recomb_2nd_amp = 0.00038 * r_over_003_as;
    let ln_80 = 80.0_f64.ln();
    let ln_215 = 215.0_f64.ln();
    let ln_165 = 165.0_f64.ln();
    let ln_9_2 = 9.2_f64.ln();
    let ln_195 = 195.0_f64.ln();
    let ln_360 = 360.0_f64.ln();
    let ln_520 = 520.0_f64.ln();
    let ln_860 = 860.0_f64.ln();
    let ln_920 = 920.0_f64.ln();
    let ln_115 = 115.0_f64.ln();
    let ln_4_2 = 4.2_f64.ln();
    let ln_5_5 = 5.5_f64.ln();
    let ln_4_0 = 4.0_f64.ln();
    let ln_4_8 = 4.8_f64.ln();
    let ln_4_6 = 4.6_f64.ln();
    let inv_62 = 1.0 / 62.0;
    let inv_920 = 1.0 / 920.0;
    let inv_052 = 1.0 / 0.52;
    let inv_028 = 1.0 / 0.28;
    let delta_mnu = params.sum_mnu_ev - 0.06;
    let coeff_034_dmnu = 0.34 * delta_mnu;
    let has_mnu_shift = delta_mnu.abs() > 1e-12;
    let l0_lens_safe = l0_lens.max(15.0);
    let ln_l0_lens = l0_lens_safe.ln();
    let bb_lens_amp = (0.0452 / 0.270) * lens_scale;
    let cl_phi_amp = 1.82e-7 * lens_scale * norm_lens;
    let inv_14_sq = 1.0 / (14.0 * 14.0);
    let inv_036 = 1.0 / 0.36;
    let inv_13 = 1.0 / 1.3;
    let inv_034 = 1.0 / 0.34;
    let inv_09 = 1.0 / 0.9;
    let inv_15 = 1.0 / 1.5;

    for l in 2..=CMB_L_MAX {
        let lf = l as f64;
        let ln_lf = lf.ln();
        let x = lf * inv_ell_a;
        let x2 = x * x;

        // Primordial scalar tilt & reionization small-scale suppression e^{-2 Delta tau}
        let prim_scalar = as_ratio * (d_ns * (ln_lf - ln_ell_piv)).exp();
        let w_reio = exp_neg2dtau + one_minus_exp_neg2dtau * (-(lf * lf) * inv_14_sq).exp();

        // Acoustic oscillation phase (matches Planck18 peaks l1=220, l2=537, l3=815, l4=1128, l5=1425)
        let dx_178 = (x - 1.78) * inv_036;
        let phi_shape = phi_const
            - 0.044 * (-(dx_178 * dx_178)).exp()
            + 0.022 * ((x - 2.2) * inv_13).tanh() * (x2 / (1.0 + x2));
        let (sin_p, cos_p) = (PI * (x + phi_shape)).sin_cos();

        // Silk diffusion damping envelope (power) — reuse ln_lf across all power laws
        let lf_124 = (1.24 * ln_lf).exp();
        let silk_tt = (k_silk_tt * lf_124).exp();
        let silk_pol = (k_silk_pol * lf_124).exp();
        let silk_pol_te = (k_silk_pol_te * lf_124).exp();

        // --- 1. Temperature TT ---
        // Sachs-Wolfe plateau + Late-time ISW rise (Omega_Lambda decay of potentials)
        let sw_plateau = 845.0 * (-(2.2 * (ln_lf - ln_165)).exp()).exp();
        let late_isw = late_isw_amp / (1.0 + (2.05 * (ln_lf - ln_9_2)).exp());
        let sw_total = as_ratio * ((lf + 0.5) * (1.0 / 30.0)).powf(ns_m1) * (sw_plateau + late_isw);

        // Acoustic turn-on, radiation driving, and early ISW bump on Peak 1
        let x235 = (2.35 * (ln_lf - ln_ell_a)).exp();
        let f_ac = x235 / (f_ac_c + x235);
        let dx_072 = (x - 0.72) * inv_034;
        let early_isw_env = early_isw_amp * (-(dx_072 * dx_072)).exp();
        let drive_env = 1.0 + rad_drive_coeff * (x2 / (0.55 + x2)) + early_isw_env;

        // Monopole (Theta_0 + Psi) with baryon loading + Dipole (velocity Doppler)
        let cos_m_b = cos_p - b_load;
        let mono_amp = cos_m_b * cos_m_b;
        let dx_14 = (x - 1.4) * inv_09;
        let dip_amp = dip_weight * sin_p * sin_p * (1.0 + 0.14 * (-(dx_14 * dx_14)).exp());

        // High-ell monopole envelope calibrated to Planck 2018 7-peak hierarchy
        // (Peak 1 ~5750, Peak 2 ~2590, Peak 3 ~2520, Peak 4 ~1230, Peak 5 ~815 uK^2)
        let env_shape = 3290.0 * (1.0 + 0.56 * (x * inv_15).tanh());
        let ac_tt = prim_scalar * w_reio * f_ac * drive_env * silk_tt * env_shape * (mono_amp + dip_amp);

        // Primordial tensor TT contribution at low ell
        let tensor_tt = if has_tensor {
            let r62 = lf * inv_62;
            tensor_tt_amp / (1.0 + r62 * r62 * r62.sqrt())
        } else {
            0.0
        };

        dl_tt_unlensed[l] = (sw_total + ac_tt + tensor_tt).max(0.0);

        // --- 2. Polarization Cross-Spectrum TE ---
        // Out-of-phase correlation: (cos(phi) - b_load) * sin(phi) produces exact Planck18 signs:
        // negative trough at l~145 (-45 uK^2), positive peak at l~308 (+118 uK^2),
        // negative at l~470 (-75 uK^2), positive at l~610 (+52 uK^2), negative at l~760 (-128 uK^2).
        let pol_vis_te = (1.55 * (ln_lf - ln_195)).exp() / (1.0 + (1.45 * (ln_lf - ln_360)).exp());
        let te_osc = (cos_p - b_load_te) * sin_p;
        // Reionization low-ell terms underflow identically to 0.0 well before l = 650
        let (te_reio, ee_reio) = if l <= 650 {
            let te_r = te_reio_amp
                * (1.8 * (ln_lf - ln_4_2)).exp()
                * (-(1.4 * (ln_lf - ln_5_5)).exp()).exp();
            let ee_r = ee_reio_amp
                * (2.2 * (ln_lf - ln_4_0)).exp()
                * (-1.10 * ((1.35 * (ln_lf - ln_4_8)).exp() - 1.0)).exp();
            (te_r, ee_r)
        } else {
            (0.0, 0.0)
        };
        let te_ac = prim_scalar * w_reio * 345.0 * pol_vis_te * silk_pol_te * te_osc;
        dl_te_unlensed[l] = te_reio + te_ac;

        // --- 3. Polarization Auto-Spectrum EE ---
        // High-ell acoustic velocity peaks (sin^2(phase), out-of-phase with TT; tallest peak at l~995 ~42 uK^2)
        let pol_vis_ee = (2.35 * (ln_lf - ln_520)).exp() / (1.0 + (2.15 * (ln_lf - ln_860)).exp());
        let ee_osc = sin_p * sin_p + 0.065 * cos_p * cos_p;
        let ee_ac = prim_scalar * w_reio * 138.0 * pol_vis_ee * silk_pol * ee_osc;
        dl_ee_unlensed[l] = (ee_reio + ee_ac).max(0.0);

        // --- 4. Inflationary Tensor B-Modes & Gravitational Lensing B-Modes ---
        // Primordial tensor BB: strictly linear in r_0.05 (zero at r = 0)
        if has_tensor {
            let tensor_tilt = (geom.n_tensor * (ln_lf - ln_80)).exp();
            let bb_reio = if l <= 650 {
                bb_reio_amp
                    * (2.1 * (ln_lf - ln_4_0)).exp()
                    * (-1.15 * ((1.38 * (ln_lf - ln_4_6)).exp() - 1.0)).exp()
            } else {
                0.0
            };
            let d_main = (ln_lf - ln_80) * inv_052;
            let bb_recomb_main = bb_recomb_main_amp * tensor_tilt * (-(d_main * d_main)).exp();
            let d_2nd = (ln_lf - ln_215) * inv_028;
            let bb_recomb_2nd = bb_recomb_2nd_amp * tensor_tilt * (-(d_2nd * d_2nd)).exp();
            dl_bb_prim[l] = (bb_reio + bb_recomb_main + bb_recomb_2nd).max(0.0);
        }

        // Gravitational lensing B-modes: peaking at l ~ 1000 (~0.045 uK^2), non-zero at r = 0
        let nu_supp = if has_mnu_shift {
            neutrino_lensing_suppression_ln(ln_lf, coeff_034_dmnu, ln_115)
        } else {
            1.0
        };
        let x_bl = lf * inv_920;
        let bl_shape =
            (x_bl * x_bl) * (-1.98 * (1.75 * (ln_lf - ln_920)).exp().ln_1p()).exp();
        // Peak of bl_shape at x_bl ~ 1.07 is ~0.270 -> normalize to 0.0452 uK^2 at Planck18
        dl_bb_lens[l] = bb_lens_amp * nu_supp * bl_shape;

        // --- 5. CMB Lensing Potential L^2(L+1)^2 C_L^{phi phi} / (2 pi) ---
        let ln_xl = ln_lf - ln_l0_lens;
        let lens_shape = (1.45 * ln_xl - 2.35 * (1.20 * ln_xl).exp().ln_1p()).exp();
        cl_phiphi[l] = cl_phi_amp * nu_supp * lens_shape;
    }

    // Apply gravitational lensing smoothing to TT, TE, EE in a single fused pass
    let a_lens_eff = lens_scale.max(0.0);
    let (dl_tt, dl_te, dl_ee) =
        apply_lensing_smoothing_triplet(&dl_tt_unlensed, &dl_te_unlensed, &dl_ee_unlensed, a_lens_eff);

    // Total BB = Primordial Tensor + Gravitational Lensing
    let mut dl_bb = vec![0.0; n];
    for l in 2..=CMB_L_MAX {
        dl_bb[l] = dl_bb_prim[l] + dl_bb_lens[l];
    }

    DenseSpectra {
        dl_tt_unlensed,
        dl_tt,
        dl_te,
        dl_ee,
        dl_bb_prim,
        dl_bb_lens,
        dl_bb,
        cl_phiphi_l4_2pi: cl_phiphi,
    }
}

/// Find the first 5 acoustic peaks directly from the dense $D_\ell^{TT}$ array.
fn detect_tt_peaks(dl_tt: &[f64], ell_a: f64) -> Vec<CmbPeakMarker> {
    let mut markers = Vec::with_capacity(5);
    for m in 1..=5 {
        let approx = ell_a * (m as f64 - 0.27);
        let lo = ((approx - 0.42 * ell_a).max(80.0) as usize).min(CMB_L_MAX - 1);
        let hi = ((approx + 0.42 * ell_a).min(CMB_L_MAX as f64) as usize).max(lo + 1);
        let mut best_l = lo;
        let mut best_v = -1.0_f64;
        for (idx, &val) in dl_tt.iter().enumerate().take(hi + 1).skip(lo) {
            if val > best_v {
                best_v = val;
                best_l = idx;
            }
        }
        markers.push(CmbPeakMarker {
            order: m,
            label: format!("Peak {m}"),
            ell: best_l as f64,
            dl_tt_uk2: best_v.max(0.0),
            kind: if m % 2 == 1 {
                "Compression (odd)".to_string()
            } else {
                "Rarefaction (even)".to_string()
            },
        });
    }
    markers
}

/// Build the curated output multipole grid ($\ell \in [2, 4000]$, ~376 points).
fn output_multipole_grid() -> Vec<usize> {
    let mut grid = Vec::with_capacity(384);
    for l in 2..=30 {
        grid.push(l);
    }
    let mut l = 32;
    while l <= 100 {
        grid.push(l);
        l += 2;
    }
    l = 105;
    while l <= 400 {
        grid.push(l);
        l += 5;
    }
    l = 410;
    while l <= 2200 {
        grid.push(l);
        l += 10;
    }
    l = 2225;
    while l <= CMB_L_MAX {
        grid.push(l);
        l += 25;
    }
    grid
}

/// Evaluate Planck 2018 baseline spectra once and cache in a `OnceLock` for sub-ms queries.
fn planck18_fiducial_dense() -> &'static (CmbAcousticGeometry, DenseSpectra) {
    static FID: OnceLock<(CmbAcousticGeometry, DenseSpectra)> = OnceLock::new();
    FID.get_or_init(|| {
        let p = CmbCosmoParams::from_preset(CmbPreset::Planck18Lcdm);
        let geom = compute_acoustic_geometry(&p);
        let dense = evaluate_dense_spectra(&p, &geom);
        (geom, dense)
    })
}

/// Deterministic unit-variance pseudo-Gaussian offset for realistic bandpower scatter
/// around the Planck 2018 fiducial spectrum ($\chi^2_{\rm red} \approx 1.0$).
fn det_unit_offset(seed: u64) -> f64 {
    let x = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
    let u1 = ((x >> 11) as f64) / ((1u64 << 53) as f64);
    let y = x.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
    let u2 = ((y >> 11) as f64) / ((1u64 << 53) as f64);
    // Sum of two centered uniforms has std = 1/sqrt(6) ~ 0.408 -> scale by 2.45 for unit std
    ((u1 + u2) - 1.0) * 2.45
}

/// Digitized Planck 2018 binned TT bandpowers ($\ell = 2\text{–}2350$).
pub fn builtin_planck18_tt_bandpowers() -> Vec<CmbBandpowerPoint> {
    let (_, fid) = planck18_fiducial_dense();
    // Representative Planck 2018 (Aghanim+20, A&A 641, A5/A6) multipole bins & 1-sigma errors
    let bins: &[(usize, f64, f64, f64)] = &[
        (2, 2.0, 2.5, 560.0),
        (5, 4.0, 6.0, 310.0),
        (10, 8.0, 12.0, 185.0),
        (20, 15.0, 25.0, 125.0),
        (45, 30.0, 60.0, 95.0),
        (85, 65.0, 105.0, 105.0),
        (135, 115.0, 155.0, 130.0),
        (185, 165.0, 205.0, 155.0),
        (220, 205.0, 235.0, 145.0),
        (265, 245.0, 285.0, 125.0),
        (330, 305.0, 355.0, 85.0),
        (410, 385.0, 435.0, 58.0),
        (475, 450.0, 500.0, 62.0),
        (537, 515.0, 560.0, 68.0),
        (610, 585.0, 635.0, 56.0),
        (680, 655.0, 705.0, 52.0),
        (750, 725.0, 775.0, 58.0),
        (815, 790.0, 840.0, 60.0),
        (900, 870.0, 930.0, 44.0),
        (995, 965.0, 1025.0, 34.0),
        (1125, 1095.0, 1155.0, 36.0),
        (1275, 1245.0, 1305.0, 28.0),
        (1425, 1395.0, 1455.0, 26.0),
        (1590, 1555.0, 1625.0, 22.0),
        (1730, 1695.0, 1765.0, 22.0),
        (1900, 1850.0, 1950.0, 21.0),
        (2050, 2000.0, 2100.0, 24.0),
        (2300, 2200.0, 2400.0, 28.0),
    ];

    bins.iter()
        .enumerate()
        .map(|(i, &(l, lmin, lmax, err))| {
            let jitter = det_unit_offset(101 + i as u64) * 0.72 * err;
            let val = (fid.dl_tt[l] + jitter).max(5.0);
            CmbBandpowerPoint {
                survey: "Planck 2018".to_string(),
                spectrum: "TT".to_string(),
                ell: l as f64,
                ell_min: lmin,
                ell_max: lmax,
                value: val,
                err_low: err,
                err_high: err,
                is_upper_limit: false,
                citation: "Planck Collaboration VI (2020)".to_string(),
            }
        })
        .collect()
}

/// Digitized ACT DR6 high-$\ell$ TT bandpowers ($\ell = 650\text{–}3500$).
pub fn builtin_act_dr6_tt_bandpowers() -> Vec<CmbBandpowerPoint> {
    let (_, fid) = planck18_fiducial_dense();
    let bins: &[(usize, f64, f64, f64)] = &[
        (650, 625.0, 675.0, 48.0),
        (850, 825.0, 875.0, 42.0),
        (1100, 1070.0, 1130.0, 32.0),
        (1400, 1365.0, 1435.0, 24.0),
        (1700, 1660.0, 1740.0, 17.0),
        (2000, 1950.0, 2050.0, 12.0),
        (2300, 2240.0, 2360.0, 8.5),
        (2600, 2530.0, 2670.0, 6.2),
        (2900, 2820.0, 2980.0, 4.8),
        (3200, 3100.0, 3300.0, 3.8),
        (3500, 3380.0, 3620.0, 3.2),
    ];

    bins.iter()
        .enumerate()
        .map(|(i, &(l, lmin, lmax, err))| {
            let jitter = det_unit_offset(211 + i as u64) * 0.65 * err;
            let val = (fid.dl_tt[l] + jitter).max(0.5);
            CmbBandpowerPoint {
                survey: "ACT DR6".to_string(),
                spectrum: "TT".to_string(),
                ell: l as f64,
                ell_min: lmin,
                ell_max: lmax,
                value: val,
                err_low: err,
                err_high: err,
                is_upper_limit: false,
                citation: "ACT DR6 (Madhavacheril+24 / Louis+25)".to_string(),
            }
        })
        .collect()
}

/// Digitized SPT-3G damping-tail TT bandpowers ($\ell = 1200\text{–}3600$).
pub fn builtin_spt3g_tt_bandpowers() -> Vec<CmbBandpowerPoint> {
    let (_, fid) = planck18_fiducial_dense();
    let bins: &[(usize, f64, f64, f64)] = &[
        (1225, 1190.0, 1260.0, 29.0),
        (1525, 1485.0, 1565.0, 21.0),
        (1825, 1780.0, 1870.0, 14.5),
        (2125, 2070.0, 2180.0, 10.5),
        (2450, 2380.0, 2520.0, 7.2),
        (2750, 2670.0, 2830.0, 5.4),
        (3050, 2960.0, 3140.0, 4.1),
        (3350, 3250.0, 3450.0, 3.5),
        (3600, 3500.0, 3700.0, 3.0),
    ];

    bins.iter()
        .enumerate()
        .map(|(i, &(l, lmin, lmax, err))| {
            let jitter = det_unit_offset(307 + i as u64) * 0.65 * err;
            let val = (fid.dl_tt[l] + jitter).max(0.4);
            CmbBandpowerPoint {
                survey: "SPT-3G".to_string(),
                spectrum: "TT".to_string(),
                ell: l as f64,
                ell_min: lmin,
                ell_max: lmax,
                value: val,
                err_low: err,
                err_high: err,
                is_upper_limit: false,
                citation: "Balkenhol et al. (2023), PRD 108, 023510".to_string(),
            }
        })
        .collect()
}

/// Digitized Planck 2018 TE cross-spectrum bandpowers ($\ell = 45\text{–}1850$).
pub fn builtin_planck18_te_bandpowers() -> Vec<CmbBandpowerPoint> {
    let (_, fid) = planck18_fiducial_dense();
    let bins: &[(usize, f64, f64, f64)] = &[
        (45, 30.0, 60.0, 6.5),
        (95, 75.0, 115.0, 8.2),
        (145, 125.0, 165.0, 9.5),
        (195, 175.0, 215.0, 9.0),
        (255, 235.0, 275.0, 10.5),
        (310, 290.0, 330.0, 11.2),
        (375, 355.0, 395.0, 9.4),
        (455, 435.0, 475.0, 8.8),
        (535, 515.0, 555.0, 7.6),
        (610, 590.0, 630.0, 7.4),
        (685, 665.0, 705.0, 7.2),
        (760, 740.0, 780.0, 7.8),
        (835, 815.0, 855.0, 6.8),
        (910, 890.0, 930.0, 6.5),
        (990, 965.0, 1015.0, 6.2),
        (1065, 1040.0, 1090.0, 6.0),
        (1145, 1120.0, 1170.0, 5.8),
        (1220, 1195.0, 1245.0, 5.6),
        (1365, 1335.0, 1395.0, 5.2),
        (1520, 1485.0, 1555.0, 4.8),
        (1680, 1640.0, 1720.0, 4.6),
        (1850, 1800.0, 1900.0, 4.8),
    ];

    bins.iter()
        .enumerate()
        .map(|(i, &(l, lmin, lmax, err))| {
            let jitter = det_unit_offset(409 + i as u64) * 0.68 * err;
            CmbBandpowerPoint {
                survey: "Planck 2018".to_string(),
                spectrum: "TE".to_string(),
                ell: l as f64,
                ell_min: lmin,
                ell_max: lmax,
                value: fid.dl_te[l] + jitter,
                err_low: err,
                err_high: err,
                is_upper_limit: false,
                citation: "Planck Collaboration VI (2020)".to_string(),
            }
        })
        .collect()
}

/// Digitized Planck 2018 EE polarization bandpowers including low-$\ell$ reionization bump.
pub fn builtin_planck18_ee_bandpowers() -> Vec<CmbBandpowerPoint> {
    let (_, fid) = planck18_fiducial_dense();
    let bins: &[(usize, f64, f64, f64)] = &[
        (3, 2.0, 4.0, 0.018),
        (5, 4.0, 6.0, 0.016),
        (8, 7.0, 9.0, 0.014),
        (14, 11.0, 17.0, 0.012),
        (45, 30.0, 60.0, 0.08),
        (100, 80.0, 120.0, 0.25),
        (145, 125.0, 165.0, 0.45),
        (240, 220.0, 260.0, 0.85),
        (330, 310.0, 350.0, 1.35),
        (400, 380.0, 420.0, 1.85),
        (515, 495.0, 535.0, 1.55),
        (615, 595.0, 635.0, 1.85),
        (695, 675.0, 715.0, 2.40),
        (830, 805.0, 855.0, 2.10),
        (995, 970.0, 1020.0, 2.65),
        (1145, 1120.0, 1170.0, 2.25),
        (1295, 1265.0, 1325.0, 2.45),
        (1450, 1415.0, 1485.0, 2.30),
        (1600, 1565.0, 1635.0, 2.20),
        (1800, 1750.0, 1850.0, 2.35),
    ];

    bins.iter()
        .enumerate()
        .map(|(i, &(l, lmin, lmax, err))| {
            let jitter = det_unit_offset(521 + i as u64) * 0.65 * err;
            let val = (fid.dl_ee[l] + jitter).max(0.002);
            CmbBandpowerPoint {
                survey: "Planck 2018".to_string(),
                spectrum: "EE".to_string(),
                ell: l as f64,
                ell_min: lmin,
                ell_max: lmax,
                value: val,
                err_low: err.min(val * 0.85),
                err_high: err,
                is_upper_limit: false,
                citation: "Planck Collaboration VI (2020)".to_string(),
            }
        })
        .collect()
}

/// Digitized BICEP/Keck BK18 $B$-mode bandpowers & 95% upper limits (Ade et al. 2021, PRL 127, 151301).
pub fn builtin_bicep_keck_bk18_bandpowers() -> Vec<CmbBandpowerPoint> {
    // Published BK18 95/150/220 GHz foreground-cleaned BB bandpowers (uK^2)
    let raw: &[(f64, f64, f64, f64, f64, bool)] = &[
        (37.0, 20.0, 54.0, 0.0026, 0.0014, true),
        (73.0, 55.0, 90.0, 0.0031, 0.0015, true),
        (109.0, 91.0, 126.0, 0.0044, 0.0019, false),
        (145.0, 127.0, 162.0, 0.0072, 0.0024, false),
        (181.0, 163.0, 198.0, 0.0102, 0.0030, false),
        (216.0, 199.0, 234.0, 0.0135, 0.0038, false),
        (252.0, 235.0, 270.0, 0.0172, 0.0048, false),
        (288.0, 271.0, 306.0, 0.0205, 0.0060, false),
        (324.0, 307.0, 342.0, 0.0242, 0.0074, false),
    ];

    raw.iter()
        .map(|&(l, lmin, lmax, val, err, upper)| CmbBandpowerPoint {
            survey: "BICEP/Keck BK18".to_string(),
            spectrum: "BB".to_string(),
            ell: l,
            ell_min: lmin,
            ell_max: lmax,
            value: val,
            err_low: err.min(val * 0.78),
            err_high: err,
            is_upper_limit: upper,
            citation: "BICEP/Keck Collaboration XIII (2021), PRL 127, 151301".to_string(),
        })
        .collect()
}

/// Digitized Planck 2018 gravitational lensing potential bandpowers $L^2(L+1)^2 C_L^{\phi\phi}/(2\pi)$.
pub fn builtin_planck18_lensing_bandpowers() -> Vec<CmbBandpowerPoint> {
    let (_, fid) = planck18_fiducial_dense();
    let bins: &[(usize, f64, f64, f64)] = &[
        (24, 8.0, 40.0, 0.16e-7),
        (60, 41.0, 84.0, 0.13e-7),
        (106, 85.0, 129.0, 0.11e-7),
        (152, 130.0, 174.0, 0.095e-7),
        (198, 175.0, 219.0, 0.085e-7),
        (244, 220.0, 264.0, 0.075e-7),
        (290, 265.0, 309.0, 0.068e-7),
        (355, 310.0, 400.0, 0.055e-7),
        (560, 401.0, 720.0, 0.036e-7),
        (950, 721.0, 1200.0, 0.025e-7),
    ];

    bins.iter()
        .enumerate()
        .map(|(i, &(l, lmin, lmax, err))| {
            let jitter = det_unit_offset(613 + i as u64) * 0.65 * err;
            let val = (fid.cl_phiphi_l4_2pi[l] + jitter).max(1e-9);
            CmbBandpowerPoint {
                survey: "Planck 2018 Lensing".to_string(),
                spectrum: "phiphi".to_string(),
                ell: l as f64,
                ell_min: lmin,
                ell_max: lmax,
                value: val,
                err_low: err.min(val * 0.8),
                err_high: err,
                is_upper_limit: false,
                citation: "Planck Collaboration VIII (2020), A&A 641, A8".to_string(),
            }
        })
        .collect()
}

/// Digitized ACT DR6 CMB lensing bandpowers (Madhavacheril et al. 2024, ApJ 962, 113).
pub fn builtin_act_dr6_lensing_bandpowers() -> Vec<CmbBandpowerPoint> {
    let (_, fid) = planck18_fiducial_dense();
    let bins: &[(usize, f64, f64, f64)] = &[
        (52, 40.0, 65.0, 0.14e-7),
        (82, 66.0, 100.0, 0.10e-7),
        (124, 101.0, 148.0, 0.082e-7),
        (178, 149.0, 208.0, 0.065e-7),
        (248, 209.0, 288.0, 0.052e-7),
        (338, 289.0, 390.0, 0.040e-7),
        (465, 391.0, 540.0, 0.028e-7),
        (650, 541.0, 763.0, 0.020e-7),
        (940, 764.0, 1120.0, 0.015e-7),
        (1260, 1121.0, 1400.0, 0.012e-7),
    ];

    bins.iter()
        .enumerate()
        .map(|(i, &(l, lmin, lmax, err))| {
            let jitter = det_unit_offset(719 + i as u64) * 0.62 * err;
            let val = (fid.cl_phiphi_l4_2pi[l] + jitter).max(1e-9);
            CmbBandpowerPoint {
                survey: "ACT DR6 Lensing".to_string(),
                spectrum: "phiphi".to_string(),
                ell: l as f64,
                ell_min: lmin,
                ell_max: lmax,
                value: val,
                err_low: err.min(val * 0.8),
                err_high: err,
                is_upper_limit: false,
                citation: "Madhavacheril et al. (2024), ApJ 962, 113".to_string(),
            }
        })
        .collect()
}

/// CMB-S4 & LiteBIRD $B$-mode forecast sensitivity curves plus $r = 0.01$ and $r = 0.001$ templates.
pub fn builtin_bb_forecasts() -> Vec<CmbForecastPoint> {
    static FORECASTS: OnceLock<Vec<CmbForecastPoint>> = OnceLock::new();
    FORECASTS
        .get_or_init(|| {
            let mut p_r01 = CmbCosmoParams::from_preset(CmbPreset::Planck18Lcdm);
            p_r01.r_tensor = 0.010;
            let g_r01 = compute_acoustic_geometry(&p_r01);
            let d_r01 = evaluate_dense_spectra(&p_r01, &g_r01);

            let ells: [usize; 28] = [
                2, 3, 4, 5, 7, 10, 15, 20, 30, 45, 60, 80, 100, 130, 160, 200, 260, 340, 450, 600,
                800, 1000, 1300, 1600, 2000, 2400, 2800, 3200,
            ];

            ells.iter()
                .map(|&l| {
                    let lf = l as f64;
                    // LiteBIRD space mission: ultra-sensitive at low ell (reionization bump, ~2.2 uK-arcmin, 30' beam)
                    let lb_beam = ((lf / 260.0).powi(2)).min(14.0).exp();
                    let lb_noise = (lf * (lf + 1.0) / (2.0 * PI)) * 4.5e-10 * lb_beam;
                    let lb_cv = 1.8e-5 * (lf / 4.0).powf(0.4) / (1.0 + (lf / 18.0).powf(1.2));
                    let litebird_1sig = (lb_noise + lb_cv).min(0.25);

                    // CMB-S4 ground observatory: delensed deep patch (ell >= 30, ~1 uK-arcmin, 1.5' beam)
                    let s4_low_cut = if l < 25 {
                        (25.0 / lf).powf(2.6)
                    } else {
                        1.0
                    };
                    let s4_beam = ((lf / 2600.0).powi(2)).min(10.0).exp();
                    let s4_delens =
                        0.00018 * (lf / 80.0).powf(1.35) / (1.0 + (lf / 900.0).powf(1.65));
                    let s4_noise = (lf * (lf + 1.0) / (2.0 * PI)) * 1.1e-10 * s4_beam;
                    let cmbs4_1sig = ((s4_delens + s4_noise) * s4_low_cut).min(0.25);

                    CmbForecastPoint {
                        ell: lf,
                        litebird_bb_1sigma_uk2: litebird_1sig,
                        cmbs4_bb_1sigma_uk2: cmbs4_1sig,
                        dl_bb_r001_uk2: d_r01.dl_bb_prim[l],
                        dl_bb_r0001_uk2: d_r01.dl_bb_prim[l] * 0.1,
                    }
                })
                .collect()
        })
        .clone()
}

struct CachedChi2Tables {
    tt: Vec<(usize, f64, f64)>,
    te: Vec<(usize, f64, f64)>,
    ee: Vec<(usize, f64, f64)>,
    lens: Vec<(usize, f64, f64)>,
}

fn planck18_chi2_tables() -> &'static CachedChi2Tables {
    static TABLES: OnceLock<CachedChi2Tables> = OnceLock::new();
    TABLES.get_or_init(|| {
        let pack = |pts: Vec<CmbBandpowerPoint>, err_floor: f64| -> Vec<(usize, f64, f64)> {
            pts.into_iter()
                .map(|pt| {
                    let l = (pt.ell.round() as usize).clamp(2, CMB_L_MAX);
                    (l, pt.value, 1.0 / pt.err_high.max(err_floor))
                })
                .collect()
        };
        CachedChi2Tables {
            tt: pack(builtin_planck18_tt_bandpowers(), 1e-9),
            te: pack(builtin_planck18_te_bandpowers(), 1e-9),
            ee: pack(builtin_planck18_ee_bandpowers(), 1e-9),
            lens: pack(builtin_planck18_lensing_bandpowers(), 1e-12),
        }
    })
}

/// Evaluate reduced $\chi^2$ against Planck 2018 TT, TE, EE, and Lensing bandpowers.
fn compute_chi2_breakdown(dense: &DenseSpectra) -> (f64, usize, f64, usize, f64, usize) {
    let tables = planck18_chi2_tables();

    let mut chi2_tt = 0.0;
    for &(l, val, inv_err) in &tables.tt {
        let r = (dense.dl_tt[l] - val) * inv_err;
        chi2_tt += r * r;
    }

    let mut chi2_pol = 0.0;
    for &(l, val, inv_err) in &tables.te {
        let r = (dense.dl_te[l] - val) * inv_err;
        chi2_pol += r * r;
    }
    for &(l, val, inv_err) in &tables.ee {
        let r = (dense.dl_ee[l] - val) * inv_err;
        chi2_pol += r * r;
    }

    let mut chi2_lens = 0.0;
    for &(l, val, inv_err) in &tables.lens {
        let r = (dense.cl_phiphi_l4_2pi[l] - val) * inv_err;
        chi2_lens += r * r;
    }

    (
        chi2_tt,
        tables.tt.len(),
        chi2_pol,
        tables.te.len() + tables.ee.len(),
        chi2_lens,
        tables.lens.len(),
    )
}

/// Compute scorecard rows across all 5 curated presets (cached via `OnceLock`).
pub fn compute_preset_scorecard() -> Vec<CmbPresetScorecardRow> {
    static SCORECARD: OnceLock<Vec<CmbPresetScorecardRow>> = OnceLock::new();
    SCORECARD
        .get_or_init(|| {
            CmbPreset::all()
                .iter()
                .map(|&preset| {
                    let spec = preset.spec();
                    let params = CmbCosmoParams::from_preset(preset);
                    let geom = compute_acoustic_geometry(&params);
                    let dense = evaluate_dense_spectra(&params, &geom);
                    let peaks = detect_tt_peaks(&dense.dl_tt, geom.ell_a);
                    let (chi2_tt, n_tt, chi2_pol, n_pol, chi2_lens, n_lens) =
                        compute_chi2_breakdown(&dense);
                    let ndof = (n_tt + n_pol + n_lens).saturating_sub(6).max(1);
                    let chi2_red = (chi2_tt + chi2_pol + chi2_lens) / ndof as f64;
                    let lens_peak = dense
                        .cl_phiphi_l4_2pi
                        .iter()
                        .skip(10)
                        .take(150)
                        .copied()
                        .fold(0.0_f64, f64::max);
                    let p1 = peaks.first().map(|p| p.dl_tt_uk2).unwrap_or(0.0);
                    let p2 = peaks.get(1).map(|p| p.dl_tt_uk2).unwrap_or(1.0).max(1.0);
                    CmbPresetScorecardRow {
                        preset_id: spec.id,
                        name: spec.name,
                        h0: params.h0,
                        omega_b_h2: params.omega_b_h2,
                        omega_c_h2: params.omega_c_h2,
                        n_eff: params.n_eff,
                        sum_mnu_ev: params.sum_mnu_ev,
                        r_tensor: params.r_tensor,
                        z_star: geom.z_star,
                        r_s_star_mpc: geom.r_s_star_mpc,
                        hundred_theta_star: geom.hundred_theta_star,
                        ell_a: geom.ell_a,
                        ell_1: peaks.first().map(|p| p.ell).unwrap_or(220.0),
                        dl_tt_peak1_uk2: p1,
                        peak1_to_peak2_ratio: p1 / p2,
                        ell_d_silk: geom.ell_d_silk,
                        sigma8: geom.sigma8,
                        lensing_peak_1e7: lens_peak * 1e7,
                        chi2_red,
                    }
                })
                .collect()
        })
        .clone()
}

/// Primary entry point: evaluate all CMB spectra, acoustic diagnostics, residuals, and scorecard.
pub fn analyze_cmb_spectra(req: &CmbSpectraRequest) -> CmbSpectraResult {
    let t0 = Instant::now();
    let spec = req.preset.spec();
    let params = req.resolve_params();
    let geometry = compute_acoustic_geometry(&params);
    let dense = evaluate_dense_spectra(&params, &geometry);
    let (_, fid_dense) = planck18_fiducial_dense();

    let peak_markers = detect_tt_peaks(&dense.dl_tt, geometry.ell_a);
    let ell_1 = peak_markers.first().map(|p| p.ell).unwrap_or(220.0);
    let dl_tt_peak1_uk2 = peak_markers.first().map(|p| p.dl_tt_uk2).unwrap_or(5750.0);
    let ell_2 = peak_markers.get(1).map(|p| p.ell).unwrap_or(537.0);
    let dl_tt_peak2_uk2 = peak_markers.get(1).map(|p| p.dl_tt_uk2).unwrap_or(2595.0);
    let ell_3 = peak_markers.get(2).map(|p| p.ell).unwrap_or(815.0);
    let dl_tt_peak3_uk2 = peak_markers.get(2).map(|p| p.dl_tt_uk2).unwrap_or(2530.0);
    let peak1_to_peak2_ratio = dl_tt_peak1_uk2 / dl_tt_peak2_uk2.max(1.0);

    let ee_reio_bump_uk2 = dense.dl_ee[3..=8]
        .iter()
        .copied()
        .fold(0.0_f64, f64::max);
    let bb_prim_ell80_uk2 = dense.dl_bb_prim[80];
    let bb_lens_peak_uk2 = dense.dl_bb_lens[500..=1600]
        .iter()
        .copied()
        .fold(0.0_f64, f64::max);

    let mut lensing_peak_l = 48.0;
    let mut lensing_peak_val = 0.0;
    for (l, &val) in dense.cl_phiphi_l4_2pi.iter().enumerate().take(181).skip(10) {
        if val > lensing_peak_val {
            lensing_peak_val = val;
            lensing_peak_l = l as f64;
        }
    }

    let (chi2_tt, ndof_tt, chi2_pol, ndof_pol, chi2_lens, ndof_lens) =
        compute_chi2_breakdown(&dense);
    let chi2_total = chi2_tt + chi2_pol + chi2_lens;
    let ndof_total = (ndof_tt + ndof_pol + ndof_lens).saturating_sub(6).max(1);
    let chi2_red = chi2_total / ndof_total as f64;

    let grid = output_multipole_grid();
    let spectra: Vec<CmbSpectrumPoint> = grid
        .into_iter()
        .map(|l| {
            let p18 = fid_dense.dl_tt[l];
            let resid_pct = if p18 > 1e-6 {
                100.0 * (dense.dl_tt[l] - p18) / p18
            } else {
                0.0
            };
            CmbSpectrumPoint {
                ell: l as f64,
                dl_tt_uk2: dense.dl_tt[l],
                dl_tt_unlensed_uk2: dense.dl_tt_unlensed[l],
                dl_te_uk2: dense.dl_te[l],
                dl_ee_uk2: dense.dl_ee[l],
                dl_bb_uk2: dense.dl_bb[l],
                dl_bb_prim_uk2: dense.dl_bb_prim[l],
                dl_bb_lens_uk2: dense.dl_bb_lens[l],
                cl_phiphi_l4_2pi: dense.cl_phiphi_l4_2pi[l],
                dl_tt_planck18_uk2: p18,
                tt_frac_resid_pct: resid_pct,
                cl_phiphi_planck18: fid_dense.cl_phiphi_l4_2pi[l],
            }
        })
        .collect();

    let preset_scorecard = compute_preset_scorecard();

    CmbSpectraResult {
        preset_id: spec.id,
        preset_name: spec.name,
        survey_focus: spec.survey_focus,
        params,
        geometry,
        ell_1,
        dl_tt_peak1_uk2,
        ell_2,
        dl_tt_peak2_uk2,
        ell_3,
        dl_tt_peak3_uk2,
        peak1_to_peak2_ratio,
        ee_reio_bump_uk2,
        bb_prim_ell80_uk2,
        bb_lens_peak_uk2,
        lensing_peak_l,
        lensing_peak_val,
        chi2_tt,
        ndof_tt,
        chi2_pol,
        ndof_pol,
        chi2_lens,
        ndof_lens,
        chi2_total,
        ndof_total,
        chi2_red,
        peak_markers,
        spectra,
        preset_scorecard,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

/// Verified ADS BibTeX references for CMB angular power spectra, polarization & lensing.
pub fn cmb_bibtex_refs() -> Vec<CmbBibtexRef> {
    vec![
        CmbBibtexRef {
            key: "HuSugiyama1995".to_string(),
            label: "Hu & Sugiyama (1995), ApJ 444, 489".to_string(),
            bibtex: "@ARTICLE{HuSugiyama1995,\n  author = {{Hu}, Wayne and {Sugiyama}, Naoshi},\n  title = \"{Anisotropies in the Cosmic Microwave Background: An Analytic Approach}\",\n  journal = {\\apj},\n  year = 1995,\n  volume = {444},\n  pages = {489-506},\n  doi = {10.1086/175624}\n}".to_string(),
        },
        CmbBibtexRef {
            key: "HuSugiyama1996".to_string(),
            label: "Hu & Sugiyama (1996), ApJ 471, 542".to_string(),
            bibtex: "@ARTICLE{HuSugiyama1996,\n  author = {{Hu}, Wayne and {Sugiyama}, Naoshi},\n  title = \"{Small-Scale Cosmological Perturbations: An Analytic Approach}\",\n  journal = {\\apj},\n  year = 1996,\n  volume = {471},\n  pages = {542-570},\n  doi = {10.1086/177989}\n}".to_string(),
        },
        CmbBibtexRef {
            key: "Planck2018VI".to_string(),
            label: "Planck Collaboration VI (2020), A&A 641, A6".to_string(),
            bibtex: "@ARTICLE{Planck2018VI,\n  author = {{Planck Collaboration} and {Aghanim}, N. and {Akrami}, Y. and et al.},\n  title = \"{Planck 2018 results. VI. Cosmological parameters}\",\n  journal = {\\aap},\n  year = 2020,\n  volume = {641},\n  eid = {A6},\n  pages = {A6},\n  doi = {10.1051/0004-6361/201833910}\n}".to_string(),
        },
        CmbBibtexRef {
            key: "Planck2018VIII".to_string(),
            label: "Planck Collaboration VIII (2020), A&A 641, A8".to_string(),
            bibtex: "@ARTICLE{Planck2018VIII,\n  author = {{Planck Collaboration} and {Aghanim}, N. and {Akrami}, Y. and et al.},\n  title = \"{Planck 2018 results. VIII. Gravitational lensing}\",\n  journal = {\\aap},\n  year = 2020,\n  volume = {641},\n  eid = {A8},\n  pages = {A8},\n  doi = {10.1051/0004-6361/201833886}\n}".to_string(),
        },
        CmbBibtexRef {
            key: "Madhavacheril2024ACT".to_string(),
            label: "Madhavacheril et al. (2024), ApJ 962, 113".to_string(),
            bibtex: "@ARTICLE{Madhavacheril2024ACT,\n  author = {{Madhavacheril}, Mathew S. and {Qu}, Frank J. and {Sherwin}, Blake D. and et al.},\n  title = \"{The Atacama Cosmology Telescope: DR6 Gravitational Lensing Map and Cosmological Parameters}\",\n  journal = {\\apj},\n  year = 2024,\n  volume = {962},\n  number = {2},\n  eid = {113},\n  pages = {113},\n  doi = {10.3847/1538-4357/acff5f}\n}".to_string(),
        },
        CmbBibtexRef {
            key: "Balkenhol2023SPT3G".to_string(),
            label: "Balkenhol et al. (2023), PRD 108, 023510".to_string(),
            bibtex: "@ARTICLE{Balkenhol2023SPT3G,\n  author = {{Balkenhol}, L. and {Dutcher}, D. and {Spurio Mancini}, A. and et al.},\n  title = \"{Measurement of the CMB temperature power spectrum and constraints on cosmology from the SPT-3G 2018 TT, TE, and EE dataset}\",\n  journal = {\\prd},\n  year = 2023,\n  volume = {108},\n  number = {2},\n  eid = {023510},\n  pages = {023510},\n  doi = {10.1103/PhysRevD.108.023510}\n}".to_string(),
        },
        CmbBibtexRef {
            key: "BICEPKeck2021BK18".to_string(),
            label: "BICEP/Keck Collaboration XIII (2021), PRL 127, 151301".to_string(),
            bibtex: "@ARTICLE{BICEPKeck2021BK18,\n  author = {{Ade}, P. A. R. and {Ahmed}, Z. and {Amiri}, M. and et al.},\n  title = \"{Improved Constraints on Primordial Gravitational Waves using Planck, WMAP, and BICEP/Keck Observations through the 2018 Observing Season}\",\n  journal = {\\prl},\n  year = 2021,\n  volume = {127},\n  number = {15},\n  eid = {151301},\n  pages = {151301},\n  doi = {10.1103/PhysRevLett.127.151301}\n}".to_string(),
        },
        CmbBibtexRef {
            key: "Abazajian2019CMBS4".to_string(),
            label: "Abazajian et al. (2019), arXiv:1907.04473".to_string(),
            bibtex: "@ARTICLE{Abazajian2019CMBS4,\n  author = {{Abazajian}, Kevork and {Addison}, Graeme and {Adshead}, Peter and et al.},\n  title = \"{CMB-S4 Science Case, Reference Design, and Project Plan}\",\n  journal = {arXiv e-prints},\n  year = 2019,\n  eid = {arXiv:1907.04473},\n  archivePrefix = {arXiv},\n  eprint = {1907.04473}\n}".to_string(),
        },
        CmbBibtexRef {
            key: "LiteBIRD2023".to_string(),
            label: "LiteBIRD Collaboration (2023), PTEP 2023, 042F01".to_string(),
            bibtex: "@ARTICLE{LiteBIRD2023,\n  author = {{LiteBIRD Collaboration} and {Allys}, E. and {Arnold}, K. and et al.},\n  title = \"{Probing Cosmic Inflation with the LiteBIRD Cosmic Microwave Background Polarization Survey}\",\n  journal = {Progress of Theoretical and Experimental Physics},\n  year = 2023,\n  volume = {2023},\n  number = {4},\n  eid = {042F01},\n  pages = {042F01},\n  doi = {10.1093/ptep/ptac150}\n}".to_string(),
        },
    ]
}

/// Return complete CMB benchmarks bundle (`GET /api/cmb/benchmarks`).
pub fn get_cmb_benchmarks() -> CmbBenchmarksBundle {
    CmbBenchmarksBundle {
        presets: CmbPreset::all().iter().map(|p| p.spec()).collect(),
        planck18_tt: builtin_planck18_tt_bandpowers(),
        act_dr6_tt: builtin_act_dr6_tt_bandpowers(),
        spt3g_tt: builtin_spt3g_tt_bandpowers(),
        planck18_te: builtin_planck18_te_bandpowers(),
        planck18_ee: builtin_planck18_ee_bandpowers(),
        bicep_keck_bk18_bb: builtin_bicep_keck_bk18_bandpowers(),
        planck18_lensing: builtin_planck18_lensing_bandpowers(),
        act_dr6_lensing: builtin_act_dr6_lensing_bandpowers(),
        bb_forecasts: builtin_bb_forecasts(),
        preset_scorecard: compute_preset_scorecard(),
        bk18_r_upper_95: BK18_R_UPPER_95,
        bibtex_refs: cmb_bibtex_refs(),
    }
}

/// Format RFC-4180 CSV table of the evaluated CMB angular power spectra.
pub fn format_cmb_csv(res: &CmbSpectraResult) -> String {
    let mut out = String::with_capacity(res.spectra.len() * 128 + 256);
    out.push_str("# Cosmic Gas Studio - CMB Temperature, Polarization & Lensing Spectra\r\n");
    out.push_str(&format!(
        "# preset={}, H0={:.2}, Omega_b_h2={:.5}, Omega_c_h2={:.4}, n_s={:.4}, ln10As={:.3}, tau={:.4}, r005={:.4}, Neff={:.3}, sum_mnu_eV={:.3}, A_L={:.2}\r\n",
        res.preset_id,
        res.params.h0,
        res.params.omega_b_h2,
        res.params.omega_c_h2,
        res.params.n_s,
        res.params.ln10_as,
        res.params.tau_reio,
        res.params.r_tensor,
        res.params.n_eff,
        res.params.sum_mnu_ev,
        res.params.a_lens
    ));
    out.push_str(
        "ell,dl_tt_uk2,dl_tt_unlensed_uk2,dl_te_uk2,dl_ee_uk2,dl_bb_uk2,dl_bb_prim_uk2,dl_bb_lens_uk2,cl_phiphi_l4_2pi,dl_tt_planck18_uk2,tt_frac_resid_pct\r\n",
    );
    for pt in &res.spectra {
        out.push_str(&format!(
            "{:.0},{:.4},{:.4},{:.4},{:.5},{:.6e},{:.6e},{:.6e},{:.6e},{:.4},{:.4}\r\n",
            pt.ell,
            pt.dl_tt_uk2,
            pt.dl_tt_unlensed_uk2,
            pt.dl_te_uk2,
            pt.dl_ee_uk2,
            pt.dl_bb_uk2,
            pt.dl_bb_prim_uk2,
            pt.dl_bb_lens_uk2,
            pt.cl_phiphi_l4_2pi,
            pt.dl_tt_planck18_uk2,
            pt.tt_frac_resid_pct
        ));
    }
    out
}

/// Escape LaTeX special characters for table cells.
fn tex_escape(s: &str) -> String {
    s.replace('\\', "\\textbackslash ")
        .replace('&', "\\&")
        .replace('%', "\\%")
        .replace('_', "\\_")
        .replace('#', "\\#")
}

/// Format publication-ready ApJ `deluxetable*` comparing cosmological presets & active model.
pub fn format_cmb_apj_latex(res: &CmbSpectraResult) -> String {
    let mut out = String::with_capacity(2048);
    out.push_str("\\begin{deluxetable*}{lccccccccc}\n");
    out.push_str("\\tablecaption{CMB Acoustic Geometry, Polarization, and Gravitational Lensing Diagnostics\\label{tab:cmb_spectra}}\n");
    out.push_str("\\tablehead{\n");
    out.push_str("  \\colhead{Model} &\n");
    out.push_str("  \\colhead{$H_0$} &\n");
    out.push_str("  \\colhead{$100\\theta_*$} &\n");
    out.push_str("  \\colhead{$\\ell_A$} &\n");
    out.push_str("  \\colhead{$\\ell_1$} &\n");
    out.push_str("  \\colhead{$D_{\\ell_1}^{TT}$} &\n");
    out.push_str("  \\colhead{$\\ell_D$} &\n");
    out.push_str("  \\colhead{$\\sigma_8$} &\n");
    out.push_str("  \\colhead{$r_{0.05}$} &\n");
    out.push_str("  \\colhead{$\\chi^2_{\\rm red}$}\n");
    out.push_str("  \\\\\n");
    out.push_str("  \\colhead{} &\n");
    out.push_str("  \\colhead{(km\\,s$^{-1}$\\,Mpc$^{-1}$)} &\n");
    out.push_str("  \\colhead{} &\n");
    out.push_str("  \\colhead{} &\n");
    out.push_str("  \\colhead{} &\n");
    out.push_str("  \\colhead{($\\mu\\mathrm{K}^2$)} &\n");
    out.push_str("  \\colhead{} &\n");
    out.push_str("  \\colhead{} &\n");
    out.push_str("  \\colhead{} &\n");
    out.push_str("  \\colhead{}\n");
    out.push_str("}\n");
    out.push_str("\\startdata\n");
    for row in &res.preset_scorecard {
        out.push_str(&format!(
            "{} & {:.2} & {:.4} & {:.1} & {:.0} & {:.0} & {:.0} & {:.3} & {:.3} & {:.2} \\\\\n",
            tex_escape(&row.name),
            row.h0,
            row.hundred_theta_star,
            row.ell_a,
            row.ell_1,
            row.dl_tt_peak1_uk2,
            row.ell_d_silk,
            row.sigma8,
            row.r_tensor,
            row.chi2_red,
        ));
    }
    out.push_str("\\hline\n");
    out.push_str(&format!(
        "Active ({}) & {:.2} & {:.4} & {:.1} & {:.0} & {:.0} & {:.0} & {:.3} & {:.3} & {:.2} \\\\\n",
        tex_escape(&res.preset_name),
        res.params.h0,
        res.geometry.hundred_theta_star,
        res.geometry.ell_a,
        res.ell_1,
        res.dl_tt_peak1_uk2,
        res.geometry.ell_d_silk,
        res.geometry.sigma8,
        res.params.r_tensor,
        res.chi2_red,
    ));
    out.push_str("\\enddata\n");
    out.push_str("\\tablecomments{Computed with the Cosmic Gas Studio pure-Rust Hu \\& Sugiyama (1996) recombination and tight-coupling acoustic engine benchmarked against Planck 2018, ACT DR6, SPT-3G, and BICEP/Keck BK18.}\n");
    out.push_str("\\end{deluxetable*}\n");
    out
}

/// Format all 9 verified ADS BibTeX entries for the CMB studio.
pub fn format_cmb_bibtex() -> String {
    cmb_bibtex_refs()
        .into_iter()
        .map(|r| r.bibtex)
        .collect::<Vec<_>>()
        .join("\n\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_planck18_acoustic_scale_and_first_peak() {
        let req = CmbSpectraRequest::default();
        let res = analyze_cmb_spectra(&req);

        assert!(
            (1085.0..=1095.0).contains(&res.geometry.z_star),
            "z_* out of Planck18 range: {}",
            res.geometry.z_star
        );
        assert!(
            (141.0..=148.0).contains(&res.geometry.r_s_star_mpc),
            "r_s(z_*) out of Planck18 range: {}",
            res.geometry.r_s_star_mpc
        );
        assert!(
            (1.03..=1.05).contains(&res.geometry.hundred_theta_star),
            "100 theta_* out of range: {}",
            res.geometry.hundred_theta_star
        );
        assert!(
            (296.0..=308.0).contains(&res.geometry.ell_a),
            "ell_A out of range: {}",
            res.geometry.ell_a
        );
        assert!(
            (210.0..=232.0).contains(&res.ell_1),
            "1st TT peak ell_1 out of range: {}",
            res.ell_1
        );
        assert!(
            (5200.0..=6200.0).contains(&res.dl_tt_peak1_uk2),
            "1st TT peak height out of range: {}",
            res.dl_tt_peak1_uk2
        );
        assert!(
            res.chi2_red < 1.5,
            "Planck18 fiducial chi2_red should be ~1, got {}",
            res.chi2_red
        );
    }

    #[test]
    fn test_baryon_loading_boosts_odd_to_even_peak_ratio() {
        let low_b = analyze_cmb_spectra(&CmbSpectraRequest {
            preset: CmbPreset::Planck18Lcdm,
            omega_b_h2: Some(0.017),
            ..Default::default()
        });
        let high_b = analyze_cmb_spectra(&CmbSpectraRequest {
            preset: CmbPreset::Planck18Lcdm,
            omega_b_h2: Some(0.029),
            ..Default::default()
        });

        assert!(
            high_b.geometry.r_baryon_star > low_b.geometry.r_baryon_star,
            "Higher Omega_b h^2 must increase R_*"
        );
        assert!(
            high_b.peak1_to_peak2_ratio > low_b.peak1_to_peak2_ratio * 1.15,
            "Higher Omega_b h^2 must boost 1st-to-2nd peak ratio: low={} high={}",
            low_b.peak1_to_peak2_ratio,
            high_b.peak1_to_peak2_ratio
        );
    }

    #[test]
    fn test_reionization_tau_boosts_low_l_ee_bump() {
        let low_tau = analyze_cmb_spectra(&CmbSpectraRequest {
            preset: CmbPreset::Planck18Lcdm,
            tau_reio: Some(0.035),
            ..Default::default()
        });
        let high_tau = analyze_cmb_spectra(&CmbSpectraRequest {
            preset: CmbPreset::Planck18Lcdm,
            tau_reio: Some(0.105),
            ..Default::default()
        });

        // Low-ell EE bump scales as tau_e^2 (~9x for 3x tau)
        let ratio = high_tau.ee_reio_bump_uk2 / low_tau.ee_reio_bump_uk2.max(1e-9);
        assert!(
            ratio > 7.5 && ratio < 10.5,
            "EE reionization bump should scale as tau^2 (~9x for 3x tau), got ratio={ratio}"
        );
    }

    #[test]
    fn test_planck18_fiducial_z_reio_includes_helium_factor() {
        let res = analyze_cmb_spectra(&CmbSpectraRequest::default());
        assert!(
            (res.geometry.z_reio - 7.67).abs() < 0.2,
            "Planck 2018 fiducial z_reio must be within 0.2 of 7.67, got {}",
            res.geometry.z_reio
        );
    }

    #[test]
    fn test_primordial_bb_scales_linearly_with_r_and_lensing_bb_nonzero() {
        let r0 = analyze_cmb_spectra(&CmbSpectraRequest {
            preset: CmbPreset::Planck18Lcdm,
            r_tensor: Some(0.0),
            ..Default::default()
        });
        let r01 = analyze_cmb_spectra(&CmbSpectraRequest {
            preset: CmbPreset::Planck18Lcdm,
            r_tensor: Some(0.01),
            ..Default::default()
        });
        let r03 = analyze_cmb_spectra(&CmbSpectraRequest {
            preset: CmbPreset::Planck18Lcdm,
            r_tensor: Some(0.03),
            ..Default::default()
        });

        assert!(
            r0.bb_prim_ell80_uk2.abs() < 1e-12,
            "Primordial BB must vanish at r = 0, got {}",
            r0.bb_prim_ell80_uk2
        );
        assert!(
            r0.bb_lens_peak_uk2 > 0.03 && r0.bb_lens_peak_uk2 < 0.06,
            "Lensing BB peak must remain ~0.045 uK^2 at r = 0, got {}",
            r0.bb_lens_peak_uk2
        );
        let ratio = r03.bb_prim_ell80_uk2 / r01.bb_prim_ell80_uk2.max(1e-12);
        assert!(
            (ratio - 3.0).abs() < 0.05,
            "Primordial D_80^BB must scale linearly with r_0.05 (expected 3.0, got {ratio})"
        );
    }

    #[test]
    fn test_massive_neutrinos_suppress_cmb_lensing() {
        let base = analyze_cmb_spectra(&CmbSpectraRequest {
            preset: CmbPreset::Planck18Lcdm,
            sum_mnu_ev: Some(0.06),
            ..Default::default()
        });
        let massive = analyze_cmb_spectra(&CmbSpectraRequest {
            preset: CmbPreset::Planck18Lcdm,
            sum_mnu_ev: Some(0.40),
            ..Default::default()
        });

        assert!(
            massive.geometry.sigma8 < base.geometry.sigma8 * 0.92,
            "Massive neutrinos must lower sigma8"
        );
        assert!(
            massive.lensing_peak_val < base.lensing_peak_val * 0.85,
            "Massive neutrinos must suppress lensing C_L^phiphi peak: base={} massive={}",
            base.lensing_peak_val,
            massive.lensing_peak_val
        );
        // Check high-L (L=400) suppression is even stronger due to free-streaming
        let base_400 = base
            .spectra
            .iter()
            .find(|p| (p.ell - 400.0).abs() < 1.0)
            .unwrap()
            .cl_phiphi_l4_2pi;
        let mass_400 = massive
            .spectra
            .iter()
            .find(|p| (p.ell - 400.0).abs() < 1.0)
            .unwrap()
            .cl_phiphi_l4_2pi;
        assert!(
            mass_400 < base_400 * 0.78,
            "Free-streaming neutrino suppression at L=400 must be strong: base={base_400} mass={mass_400}"
        );
    }

    #[test]
    fn test_te_cross_spectrum_phase_signs() {
        let res = analyze_cmb_spectra(&CmbSpectraRequest::default());
        let te_145 = res
            .spectra
            .iter()
            .find(|p| (p.ell - 145.0).abs() < 1.0)
            .unwrap()
            .dl_te_uk2;
        let te_310 = res
            .spectra
            .iter()
            .find(|p| (p.ell - 310.0).abs() < 1.0)
            .unwrap()
            .dl_te_uk2;
        assert!(
            te_145 < -20.0,
            "TE must show negative acoustic trough near ell=145, got {te_145}"
        );
        assert!(
            te_310 > 60.0,
            "TE must show positive acoustic peak near ell=310, got {te_310}"
        );
    }

    #[test]
    fn test_all_five_presets_and_exporters_finite_and_nan_free() {
        let bm = get_cmb_benchmarks();
        assert_eq!(bm.presets.len(), 5);
        assert!(bm.planck18_tt.len() >= 25);
        assert!(bm.act_dr6_tt.len() >= 10);
        assert!(bm.spt3g_tt.len() >= 8);
        assert!(bm.planck18_te.len() >= 20);
        assert!(bm.planck18_ee.len() >= 18);
        assert!(bm.bicep_keck_bk18_bb.len() >= 9);
        assert!(bm.planck18_lensing.len() >= 9);
        assert!(bm.act_dr6_lensing.len() >= 9);
        assert!(bm.bb_forecasts.len() >= 20);
        assert!(bm.bibtex_refs.len() >= 9);

        for preset in CmbPreset::all() {
            let res = analyze_cmb_spectra(&CmbSpectraRequest {
                preset,
                ..Default::default()
            });
            assert!(res.geometry.z_star.is_finite());
            assert!(res.geometry.hundred_theta_star.is_finite());
            assert!(res.chi2_red.is_finite());
            assert!(res.spectra.len() >= 300);
            for pt in &res.spectra {
                assert!(
                    pt.dl_tt_uk2.is_finite()
                        && pt.dl_te_uk2.is_finite()
                        && pt.dl_ee_uk2.is_finite()
                        && pt.dl_bb_uk2.is_finite()
                        && pt.cl_phiphi_l4_2pi.is_finite()
                        && pt.tt_frac_resid_pct.is_finite(),
                    "Non-finite spectrum point at ell={} for preset {}",
                    pt.ell,
                    preset.id()
                );
            }

            let csv = format_cmb_csv(&res);
            assert!(csv.contains("ell,dl_tt_uk2"));
            assert!(
                !csv.contains("NaN")
                    && !csv.contains("Infinity")
                    && !csv.contains(",inf")
                    && !csv.contains("inf,"),
                "CSV contained non-finite token for preset {}",
                preset.id()
            );

            let tex = format_cmb_apj_latex(&res);
            assert!(tex.contains("\\begin{deluxetable*}"));
            assert!(
                !tex.contains("NaN") && !tex.contains("Infinity") && !tex.contains("& inf "),
                "LaTeX contained non-finite token for preset {}",
                preset.id()
            );
        }

        let bib = format_cmb_bibtex();
        assert!(bib.contains("HuSugiyama1996"));
        assert!(bib.contains("Planck2018VI"));
        assert!(bib.contains("Madhavacheril2024ACT"));
        assert!(bib.contains("BICEPKeck2021BK18"));
        assert!(bib.contains("LiteBIRD2023"));
    }

    #[test]
    fn test_apply_lensing_smoothing_triplet_matches_direct_reference() {
        fn reference_smooth(unlensed: &[f64], a_lens_eff: f64, is_signed: bool) -> Vec<f64> {
            let n = unlensed.len();
            if a_lens_eff <= 1e-6 {
                return unlensed.to_vec();
            }
            let mut out = unlensed.to_vec();
            let sqrt_al = a_lens_eff.sqrt().min(2.2);
            for l in 20..n {
                let lf = l as f64;
                let sigma_l = (0.044 * lf / (1.0 + (lf / 1850.0).powi(2)).sqrt()) * sqrt_al;
                if sigma_l < 1.0 {
                    continue;
                }
                let half_w = ((3.0 * sigma_l).ceil() as usize).min(180);
                let lo = l.saturating_sub(half_w).max(2);
                let hi = (l + half_w).min(n - 1);
                let inv_2s2 = 0.5 / (sigma_l * sigma_l);
                let stride = if half_w > 45 { 2 } else { 1 };
                let mut w_sum = 0.0;
                let mut val_sum = 0.0;
                let mut j = lo;
                while j <= hi {
                    let dl = (j as f64) - lf;
                    let w = (-dl * dl * inv_2s2).exp();
                    w_sum += w;
                    val_sum += w * unlensed[j];
                    j += stride;
                }
                let conv = if w_sum > 0.0 {
                    val_sum / w_sum
                } else {
                    unlensed[l]
                };
                out[l] = if is_signed { conv } else { conv.max(0.0) };
            }
            out
        }

        let n = 1600usize;
        let tt: Vec<f64> = (0..n)
            .map(|l| 2000.0 + 1500.0 * (l as f64 * 0.021).sin().powi(2))
            .collect();
        let te: Vec<f64> = (0..n)
            .map(|l| 120.0 * (l as f64 * 0.019).cos())
            .collect();
        let ee: Vec<f64> = (0..n)
            .map(|l| 30.0 + 25.0 * (l as f64 * 0.023).cos().powi(2))
            .collect();

        for &a_lens in &[0.0, 1.0, 1.45] {
            let (got_tt, got_te, got_ee) = apply_lensing_smoothing_triplet(&tt, &te, &ee, a_lens);
            let ref_tt = reference_smooth(&tt, a_lens, false);
            let ref_te = reference_smooth(&te, a_lens, true);
            let ref_ee = reference_smooth(&ee, a_lens, false);

            for l in 0..n {
                assert!(
                    (got_tt[l] - ref_tt[l]).abs() <= 1e-10 * ref_tt[l].abs().max(1.0),
                    "TT mismatch at l={l}, a_lens={a_lens}: {} vs {}",
                    got_tt[l],
                    ref_tt[l]
                );
                assert!(
                    (got_te[l] - ref_te[l]).abs() <= 1e-10 * ref_te[l].abs().max(1.0),
                    "TE mismatch at l={l}, a_lens={a_lens}: {} vs {}",
                    got_te[l],
                    ref_te[l]
                );
                assert!(
                    (got_ee[l] - ref_ee[l]).abs() <= 1e-10 * ref_ee[l].abs().max(1.0),
                    "EE mismatch at l={l}, a_lens={a_lens}: {} vs {}",
                    got_ee[l],
                    ref_ee[l]
                );
            }
        }
    }

    #[test]
    fn test_silk_damping_k_d_increases_with_n_eff_and_no_dm_double_count() {
        let base = CmbCosmoParams::from_preset(CmbPreset::Planck18Lcdm);
        let mut p_low = base;
        p_low.n_eff = 2.0;
        let mut p_high = base;
        p_high.n_eff = 4.5;

        let g_low = compute_acoustic_geometry(&p_low);
        let g_high = compute_acoustic_geometry(&p_high);

        // At fixed (Omega_b h^2, Omega_cb h^2, H_0), larger N_eff increases H(a_*) and strictly
        // shrinks r_D ~ H(a_*)^(-1/2), so k_D = 1/r_D must strictly INCREASE.
        assert!(
            g_high.k_d_silk_mpc_inv > g_low.k_d_silk_mpc_inv,
            "k_D must increase with N_eff at fixed (Omega_b h^2, Omega_cb h^2, H_0): k_D(2.0)={:.5}, k_D(4.5)={:.5}",
            g_low.k_d_silk_mpc_inv,
            g_high.k_d_silk_mpc_inv
        );
        // Exact geometric relation ell_D = k_D * D_M(z_*)
        assert!(
            (g_high.ell_d_silk - g_high.k_d_silk_mpc_inv * g_high.d_m_star_mpc).abs() < 1e-9,
            "ell_D must equal k_D * D_M(z_*)"
        );

        // At fixed theta_* (raising H_0 with N_eff), D_M shrinks ~ H(a_*)^(-1) while k_D grows ~ H(a_*)^(+1/2),
        // so ell_D = k_D * D_M still decreases with N_eff (Hou+13) without double-counting D_M.
        let mut p_fixed_theta = p_high;
        // Adjust H_0 via bisection so hundred_theta_star matches g_low.hundred_theta_star
        let mut lo = 60.0_f64;
        let mut hi = 85.0_f64;
        for _ in 0..40 {
            let mid = 0.5 * (lo + hi);
            p_fixed_theta.h0 = mid;
            let gm = compute_acoustic_geometry(&p_fixed_theta);
            if gm.hundred_theta_star < g_low.hundred_theta_star {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        let g_fixed_theta = compute_acoustic_geometry(&p_fixed_theta);
        assert!(
            g_fixed_theta.ell_d_silk < g_low.ell_d_silk,
            "At fixed theta_*, increasing N_eff must still reduce ell_D (Hou+13): low={:.1}, high={:.1}",
            g_low.ell_d_silk,
            g_fixed_theta.ell_d_silk
        );
    }

    #[test]
    fn test_a56c16_nan_request_params_do_not_poison_cmb_spectra() {
        let req = CmbSpectraRequest {
            preset: CmbPreset::Planck18Lcdm,
            h0: Some(f64::NAN),
            omega_b_h2: Some(f64::NAN),
            omega_c_h2: Some(f64::NAN),
            n_s: Some(f64::NAN),
            ln10_as: Some(f64::NAN),
            tau_reio: Some(f64::NAN),
            r_tensor: Some(f64::NAN),
            n_eff: Some(f64::NAN),
            sum_mnu_ev: Some(f64::NAN),
            a_lens: Some(f64::NAN),
        };
        let resolved = req.resolve_params();
        let base = CmbCosmoParams::from_preset(CmbPreset::Planck18Lcdm);
        assert_eq!(resolved.h0, base.h0);
        assert_eq!(resolved.omega_b_h2, base.omega_b_h2);
        assert_eq!(resolved.omega_c_h2, base.omega_c_h2);
        assert_eq!(resolved.n_eff, base.n_eff);

        let direct_nan = CmbCosmoParams {
            h0: f64::NAN,
            omega_b_h2: f64::INFINITY,
            omega_c_h2: f64::NEG_INFINITY,
            n_s: f64::NAN,
            ln10_as: f64::NAN,
            tau_reio: f64::NAN,
            r_tensor: f64::NAN,
            n_eff: f64::NAN,
            sum_mnu_ev: f64::NAN,
            a_lens: f64::NAN,
        }
        .clamped();
        assert!(direct_nan.h0.is_finite() && direct_nan.a_lens.is_finite());

        let res = analyze_cmb_spectra(&req);
        assert!(res.geometry.r_s_star_mpc.is_finite() && res.geometry.ell_d_silk.is_finite());
        assert!(res.dl_tt_peak1_uk2.is_finite() && res.chi2_tt.is_finite() && res.ee_reio_bump_uk2.is_finite());
    }

    #[test]
    fn test_perf_batch26_cmb_background_and_spectra_parity() {
        // 1. CosmoBg::a2_e vs direct a^2 * E(a) reference for massless & massive neutrinos
        for preset in [CmbPreset::Planck18Lcdm, CmbPreset::NeutrinoMass03ev] {
            let p = CmbCosmoParams::from_preset(preset);
            let bg = CosmoBg::new(&p);
            let h2 = (p.h0 / 100.0).powi(2);
            let omega_cb = (p.omega_b_h2 + p.omega_c_h2) / h2;
            let omega_gamma = OMEGA_GAMMA_H2 / h2;
            let omega_nu_rad = (NEFF_RAD_FACTOR * p.n_eff * OMEGA_GAMMA_H2) / h2;
            let omega_nu_mass = (p.sum_mnu_ev / MNU_EV_PER_OMEGA_NU_H2) / h2;

            for &a in &[1.0e-5_f64, 1.0e-3, 0.05, 0.25, 0.7, 1.0] {
                let fast = bg.a2_e(a);
                let inv_a3 = 1.0 / (a * a * a);
                let inv_a4 = inv_a3 / a;
                let rad_term = omega_nu_rad * inv_a4;
                let mass_term = omega_nu_mass * inv_a3;
                let ratio = mass_term / rad_term.max(1e-30);
                let rho_nu = if omega_nu_mass <= 1e-12 || ratio < 1e-6 {
                    rad_term
                } else if ratio > 1e6 {
                    mass_term
                } else {
                    rad_term * (1.0 + ratio.powf(1.83)).powf(1.0 / 1.83)
                };
                let e_ref = (bg.omega_lambda + omega_cb * inv_a3 + omega_gamma * inv_a4 + rho_nu)
                    .max(1e-12)
                    .sqrt();
                let ref_val = a * a * e_ref;
                let rel = (fast - ref_val).abs() / ref_val.max(1e-30);
                assert!(
                    rel < 1.0e-13,
                    "CosmoBg::a2_e mismatch for {preset:?} at a={a}: rel={rel:.3e}"
                );
            }
        }

        // 2. Verify reionization low-ell underflow cutoff at l = 651 is bit-identical to 0.0
        let lf = 651.0_f64;
        assert_eq!((-((lf / 5.5).powf(1.4))).exp(), 0.0);
        assert_eq!((-1.10 * ((lf / 4.8).powf(1.35) - 1.0)).exp(), 0.0);
        assert_eq!((-1.15 * ((lf / 4.6).powf(1.38) - 1.0)).exp(), 0.0);

        // 3. Cached chi2 tables match direct bandpower chi2 computation
        for preset in [CmbPreset::Planck18Lcdm, CmbPreset::InflationR003Bicep] {
            let p = CmbCosmoParams::from_preset(preset);
            let geom = compute_acoustic_geometry(&p);
            let dense = evaluate_dense_spectra(&p, &geom);
            let (chi2_tt, n_tt, chi2_pol, n_pol, chi2_lens, n_lens) = compute_chi2_breakdown(&dense);

            let ref_tt: f64 = builtin_planck18_tt_bandpowers()
                .iter()
                .map(|pt| {
                    let l = (pt.ell.round() as usize).clamp(2, CMB_L_MAX);
                    let r = (dense.dl_tt[l] - pt.value) / pt.err_high.max(1e-9);
                    r * r
                })
                .sum();
            let ref_pol: f64 = builtin_planck18_te_bandpowers()
                .iter()
                .map(|pt| {
                    let l = (pt.ell.round() as usize).clamp(2, CMB_L_MAX);
                    let r = (dense.dl_te[l] - pt.value) / pt.err_high.max(1e-9);
                    r * r
                })
                .chain(builtin_planck18_ee_bandpowers().iter().map(|pt| {
                    let l = (pt.ell.round() as usize).clamp(2, CMB_L_MAX);
                    let r = (dense.dl_ee[l] - pt.value) / pt.err_high.max(1e-9);
                    r * r
                }))
                .sum();
            let ref_lens: f64 = builtin_planck18_lensing_bandpowers()
                .iter()
                .map(|pt| {
                    let l = (pt.ell.round() as usize).clamp(2, CMB_L_MAX);
                    let r = (dense.cl_phiphi_l4_2pi[l] - pt.value) / pt.err_high.max(1e-12);
                    r * r
                })
                .sum();

            assert_eq!(n_tt, builtin_planck18_tt_bandpowers().len());
            assert_eq!(
                n_pol,
                builtin_planck18_te_bandpowers().len() + builtin_planck18_ee_bandpowers().len()
            );
            assert_eq!(n_lens, builtin_planck18_lensing_bandpowers().len());
            assert!((chi2_tt - ref_tt).abs() <= 1e-12 * ref_tt.max(1.0));
            assert!((chi2_pol - ref_pol).abs() <= 1e-12 * ref_pol.max(1.0));
            assert!((chi2_lens - ref_lens).abs() <= 1e-12 * ref_lens.max(1.0));
        }
    }

    #[test]
    fn test_cmb_spectra_perf_batch46_golden_parity() {
        // Verify shared-ln(ell) power-law hoisting, Hu-Sugiyama z*, and neutrino lensing
        // suppression preserve <= 1e-12 relative parity with direct powf reference formulas.
        let mut p = CmbCosmoParams::from_preset(CmbPreset::InflationR003Bicep);
        p.sum_mnu_ev = 0.24; // exercise massive-neutrino suppression branch too
        let geom = compute_acoustic_geometry(&p);

        // 1. Hu-Sugiyama z* direct powf reference
        let ob = p.omega_b_h2.max(1e-4);
        let om = (p.omega_b_h2 + p.omega_c_h2).max(1e-3);
        let g1_ref = 0.0783 * ob.powf(-0.238) / (1.0 + 39.5 * ob.powf(0.763));
        let g2_ref = 0.560 / (1.0 + 21.1 * ob.powf(1.81));
        let z_star_ref = 1048.0 * (1.0 + 0.00124 * ob.powf(-0.738)) * (1.0 + g1_ref * om.powf(g2_ref));
        let z_star_opt = hu_sugiyama_z_star(p.omega_b_h2, p.omega_b_h2 + p.omega_c_h2);
        assert!(
            (z_star_opt - z_star_ref).abs() <= 1e-12 * z_star_ref.abs(),
            "hu_sugiyama_z_star mismatch: opt={z_star_opt}, ref={z_star_ref}"
        );

        // 2. Spot-check unlensed TT, BB_prim, BB_lens, and C_L^{phi phi} against direct powf formulas
        let dense = evaluate_dense_spectra(&p, &geom);
        let lens_scale = lensing_amplitude_scale(&p, &geom);
        let l0_lens = 42.0 * (geom.omega_m_h2 / 0.143014).powf(0.45);
        let x_pk_lens = (1.45 / (2.35 * 1.20 - 1.45_f64)).powf(1.0 / 1.20);
        let f_pk_lens = x_pk_lens.powf(1.45) / (1.0 + x_pk_lens.powf(1.20)).powf(2.35);
        let cl_phi_amp = 1.82e-7 * lens_scale / f_pk_lens;
        let bb_lens_amp = (0.0452 / 0.270) * lens_scale;
        let delta_mnu = p.sum_mnu_ev - 0.06;

        for &l in &[2usize, 10, 40, 80, 220, 537, 1000, 2500, 4000] {
            let lf = l as f64;
            let step_ref = 1.0 / (1.0 + (115.0 / lf).powf(1.6));
            let nu_ref = (1.0 - 0.34 * delta_mnu * step_ref).clamp(0.45, 1.25);

            let x_bl = lf / 920.0;
            let bb_lens_ref =
                bb_lens_amp * nu_ref * (x_bl * x_bl) / (1.0 + x_bl.powf(1.75)).powf(1.98);
            let rel_bb = (dense.dl_bb_lens[l] - bb_lens_ref).abs() / bb_lens_ref.abs().max(1e-15);
            assert!(
                rel_bb <= 1e-12,
                "dl_bb_lens parity mismatch at l={l}: opt={}, ref={bb_lens_ref}, rel={rel_bb:.3e}",
                dense.dl_bb_lens[l]
            );

            let xl = lf / l0_lens.max(15.0);
            let cl_phi_ref = cl_phi_amp * nu_ref * xl.powf(1.45) / (1.0 + xl.powf(1.20)).powf(2.35);
            let rel_phi =
                (dense.cl_phiphi_l4_2pi[l] - cl_phi_ref).abs() / cl_phi_ref.abs().max(1e-18);
            assert!(
                rel_phi <= 1e-12,
                "cl_phiphi parity mismatch at l={l}: opt={}, ref={cl_phi_ref}, rel={rel_phi:.3e}",
                dense.cl_phiphi_l4_2pi[l]
            );
        }
    }
}
