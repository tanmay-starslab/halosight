//! Gamma-Ray Bursts (GRBs), Relativistic Structured-Jet Afterglows (GW170817 / BOAT 221009A)
//! & Synchrotron Closure Observatory (`grb_afterglow`).
//!
//! Pure-Rust, zero-NaN, deterministic relativistic fireball & structured-jet afterglow engine:
//! - Blandford & McKee (1976) self-similar relativistic blastwave dynamics in uniform ISM ($k = 0$)
//!   and Wolf-Rayet stellar wind ($k = 2$, Chevalier & Li 2000) circumburst media.
//! - Sari, Piran & Narayan (1998) and Granot & Sari (2002) broadband smooth broken power-law
//!   synchrotron spectra ($\nu_a, \nu_m, \nu_c, F_{\nu,\max}$) plus Sari & Esin (2001) inverse-Compton
//!   (SSC) VHE GeV-TeV component with Klein-Nishina cutoff and EBL pair-production attenuation.
//! - Concentric-ring $(\theta, \phi)$ relativistic structured-jet integrator ($E(\theta) = E_0
//!   \exp[-\theta^2/(2\theta_c^2)]$ or power-law / top-hat) solving the Equal Arrival Time Surface
//!   (EATS) and relativistic Doppler beaming $\delta = [\Gamma(1 - \beta\cos\alpha_{\rm los})]^{-1}$
//!   to reproduce both monotonic on-axis decay with jet break ($t_j$) and the GW170817 / GRB 170817A
//!   off-axis rising light curve peaking at $t_{\rm peak} \approx 140\text{--}170\text{ d}$ followed by
//!   steep $t^{-p}$ decay.
//! - Exact synchrotron closure relations $(\alpha, \beta)$ across slow/fast cooling, ISM/Wind, and
//!   pre/post jet-break regimes, plus the 14-object Amati ($E_{p,i}$ vs. $E_{\rm iso}$) Long/Short plane.
//! - Publication exporters: RFC-4180 CSV, ApJ `deluxetable*` LaTeX, and ADS BibTeX.

use crate::gw_smbh::planck18_luminosity_distance_mpc;
use serde::{Deserialize, Serialize};
use std::fmt::Write as _;
use std::sync::OnceLock;
use std::time::Instant;

// ---------------------------------------------------------------------------
// Physical Constants (CGS)
// ---------------------------------------------------------------------------

pub const C_CGS: f64 = 2.997_924_58e10; // cm s^-1
pub const M_PROTON_G: f64 = 1.672_621_92e-24; // g
pub const M_ELECTRON_G: f64 = 9.109_383_70e-28; // g
pub const Q_ELECTRON_ESU: f64 = 4.803_204_71e-10; // statC
pub const SIGMA_THOMSON_CM2: f64 = 6.652_458_73e-25; // cm^2
pub const H_PLANCK_CGS: f64 = 6.626_070_15e-27; // erg s
pub const EV_TO_ERG: f64 = 1.602_176_634e-12; // erg eV^-1
pub const KEV_TO_HZ: f64 = (1.0e3 * EV_TO_ERG) / H_PLANCK_CGS; // 2.41799e17 Hz keV^-1
pub const TEV_TO_HZ: f64 = (1.0e12 * EV_TO_ERG) / H_PLANCK_CGS; // 2.41799e26 Hz TeV^-1
pub const MJY_TO_CGS: f64 = 1.0e-26; // erg s^-1 cm^-2 Hz^-1 per mJy
pub const MPC_TO_CM: f64 = 3.085_677_58e24; // cm Mpc^-1
pub const SEC_PER_DAY: f64 = 86_400.0; // s day^-1
pub const WIND_A_STAR_CGS: f64 = 5.0e11; // g cm^-1 for Mdot=1e-5 Msun/yr, vw=1000 km/s

/// Standard multi-band observing frequencies (Hz).
pub const NU_RADIO_3GHZ: f64 = 3.0e9;
pub const NU_SUBMM_100GHZ: f64 = 1.0e11;
pub const NU_OPTICAL_R: f64 = 4.8e14; // r-band (~625 nm)
pub const NU_XRAY_1KEV: f64 = KEV_TO_HZ; // 2.418e17 Hz
pub const NU_GEV_1GEV: f64 = 1.0e6 * KEV_TO_HZ; // 2.418e23 Hz
pub const NU_VHE_1TEV: f64 = TEV_TO_HZ; // 2.418e26 Hz

// ---------------------------------------------------------------------------
// Enums & Input Request Types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum GrbPreset {
    #[default]
    Grb170817aGw,
    Grb221009aBoat,
    Grb190114cTev,
    Grb130427a,
    Grb090510Short,
}

impl GrbPreset {
    pub const ALL: [GrbPreset; 5] = [
        GrbPreset::Grb170817aGw,
        GrbPreset::Grb221009aBoat,
        GrbPreset::Grb190114cTev,
        GrbPreset::Grb130427a,
        GrbPreset::Grb090510Short,
    ];

    pub fn id(self) -> &'static str {
        match self {
            Self::Grb170817aGw => "grb170817a_gw",
            Self::Grb221009aBoat => "grb221009a_boat",
            Self::Grb190114cTev => "grb190114c_tev",
            Self::Grb130427a => "grb130427a",
            Self::Grb090510Short => "grb090510_short",
        }
    }

    pub fn from_name(raw: &str) -> Option<Self> {
        let key = raw.trim().to_ascii_lowercase().replace(['-', ' '], "_");
        match key.as_str() {
            "grb170817a_gw" | "grb170817a" | "gw170817" | "170817a" => Some(Self::Grb170817aGw),
            "grb221009a_boat" | "grb221009a" | "boat" | "221009a" => Some(Self::Grb221009aBoat),
            "grb190114c_tev" | "grb190114c" | "190114c" | "magic" => Some(Self::Grb190114cTev),
            "grb130427a" | "130427a" | "wind" => Some(Self::Grb130427a),
            "grb090510_short" | "grb090510" | "090510" | "short" => Some(Self::Grb090510Short),
            _ => None,
        }
    }

    pub fn spec(self) -> GrbPresetSpec {
        match self {
            Self::Grb170817aGw => GrbPresetSpec {
                id: self.id().to_string(),
                name: "GRB 170817A / GW170817 (Off-Axis Structured Jet)".to_string(),
                short_label: "GRB 170817A".to_string(),
                grb_class: "Short BNS".to_string(),
                medium_kind: MediumKind::Ism,
                density_k: 0,
                jet_structure: JetStructureKind::Gaussian,
                log10_ek_iso_erg: 52.48, // 3.0e52 erg core isotropic-equivalent kinetic energy
                log10_n0_or_astar: -3.0, // n0 = 1e-3 cm^-3
                electron_p: 2.17,
                log10_eps_e: -1.0,  // 0.10
                log10_eps_b: -3.0,  // 1e-3
                theta_j_deg: 4.5,   // Gaussian core width
                theta_v_deg: 22.0,  // Off-axis viewing angle
                gamma_0: 250.0,
                redshift: 0.0099,
                sed_epoch_days: 155.0,
                prompt_log10_eiso_erg: 46.72,
                prompt_epi_kev: 185.0,
                reference: "Abbott+17; Mooley+18; Troja+19".to_string(),
                notes: "Binary neutron star merger in NGC 4993 (d_L ~ 40 Mpc). Off-axis structured Gaussian jet produces iconic t^+0.8 rise peaking at ~155 d followed by steep t^-p decay.".to_string(),
            },
            Self::Grb221009aBoat => GrbPresetSpec {
                id: self.id().to_string(),
                name: "GRB 221009A (BOAT: Brightest of All Time)".to_string(),
                short_label: "GRB 221009A".to_string(),
                grb_class: "Long Collapsar".to_string(),
                medium_kind: MediumKind::Ism,
                density_k: 0,
                jet_structure: JetStructureKind::Gaussian,
                log10_ek_iso_erg: 55.0,  // 1.0e55 erg
                log10_n0_or_astar: -0.7, // 0.20 cm^-3
                electron_p: 2.25,
                log10_eps_e: -1.1, // 0.08
                log10_eps_b: -3.5, // 3.16e-4 -> strong SSC TeV!
                theta_j_deg: 1.6,
                theta_v_deg: 0.0,
                gamma_0: 560.0,
                redshift: 0.151,
                sed_epoch_days: 0.05,
                prompt_log10_eiso_erg: 55.0,
                prompt_epi_kev: 3040.0,
                reference: "Burns+23; LHAASO+23; O'Connor+23".to_string(),
                notes: "Record-setting E_iso ~ 10^55 erg long GRB at z = 0.151 with ultra-narrow core (1.6 deg) and >10 TeV LHAASO SSC detection.".to_string(),
            },
            Self::Grb190114cTev => GrbPresetSpec {
                id: self.id().to_string(),
                name: "GRB 190114C (MAGIC VHE TeV SSC)".to_string(),
                short_label: "GRB 190114C".to_string(),
                grb_class: "Long Collapsar".to_string(),
                medium_kind: MediumKind::Ism,
                density_k: 0,
                jet_structure: JetStructureKind::Gaussian,
                log10_ek_iso_erg: 53.9,  // 8.0e53 erg
                log10_n0_or_astar: -0.3, // 0.50 cm^-3
                electron_p: 2.40,
                log10_eps_e: -1.15, // 0.07
                log10_eps_b: -4.1,  // 8e-5 -> bright TeV SSC hump
                theta_j_deg: 4.0,
                theta_v_deg: 0.0,
                gamma_0: 350.0,
                redshift: 0.4245,
                sed_epoch_days: 0.01,
                prompt_log10_eiso_erg: 53.48,
                prompt_epi_kev: 1420.0,
                reference: "MAGIC Collaboration (2019, Nature)".to_string(),
                notes: "First unambiguous sub-TeV (0.2-1 TeV) GRB afterglow detection by MAGIC, establishing inverse-Compton SSC emission alongside Swift XRT/UVOT.".to_string(),
            },
            Self::Grb130427a => GrbPresetSpec {
                id: self.id().to_string(),
                name: "GRB 130427A (Wolf-Rayet Wind Medium)".to_string(),
                short_label: "GRB 130427A".to_string(),
                grb_class: "Long Collapsar".to_string(),
                medium_kind: MediumKind::Wind,
                density_k: 2,
                jet_structure: JetStructureKind::Gaussian,
                log10_ek_iso_erg: 54.15, // 1.4e54 erg
                log10_n0_or_astar: -1.5, // A* = 0.032 weak Wolf-Rayet wind
                electron_p: 2.22,
                log10_eps_e: -0.92, // 0.12
                log10_eps_b: -2.7,  // 2.0e-3
                theta_j_deg: 3.4,
                theta_v_deg: 0.0,
                gamma_0: 400.0,
                redshift: 0.340,
                sed_epoch_days: 0.5,
                prompt_log10_eiso_erg: 53.91,
                prompt_epi_kev: 1410.0,
                reference: "Perley+14; Maselli+14; Ackermann+14".to_string(),
                notes: "Nearby ultra-luminous collapsar (SN 2013cq) expanding into a k = 2 stellar wind medium (n ~ r^-2) with 95 GeV Fermi-LAT photons.".to_string(),
            },
            Self::Grb090510Short => GrbPresetSpec {
                id: self.id().to_string(),
                name: "GRB 090510 (On-Axis Short GeV GRB)".to_string(),
                short_label: "GRB 090510".to_string(),
                grb_class: "Short BNS".to_string(),
                medium_kind: MediumKind::Ism,
                density_k: 0,
                jet_structure: JetStructureKind::Gaussian,
                log10_ek_iso_erg: 53.18, // 1.5e53 erg
                log10_n0_or_astar: -3.0, // low halo density 1e-3 cm^-3
                electron_p: 2.40,
                log10_eps_e: -0.7, // 0.20
                log10_eps_b: -3.0, // 1e-3
                theta_j_deg: 2.0,
                theta_v_deg: 0.0,
                gamma_0: 900.0,
                redshift: 0.903,
                sed_epoch_days: 0.02,
                prompt_log10_eiso_erg: 52.58,
                prompt_epi_kev: 8370.0,
                reference: "De Pasquale+10; Ackermann+10".to_string(),
                notes: "Ultra-relativistic on-axis short GRB in a tenuous halo medium (n_0 = 10^-3 cm^-3) with 31 GeV Fermi-LAT emission constraining Lorentz invariance.".to_string(),
            },
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum MediumKind {
    #[default]
    Ism,
    Wind,
}

impl MediumKind {
    pub fn density_k(self) -> u8 {
        match self {
            Self::Ism => 0,
            Self::Wind => 2,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Ism => "Uniform ISM (k = 0)",
            Self::Wind => "Stellar Wind (k = 2)",
        }
    }

    pub fn from_k_or_name(k: Option<u8>, name: Option<&str>) -> Option<Self> {
        if let Some(kv) = k {
            return match kv {
                0 => Some(Self::Ism),
                2 => Some(Self::Wind),
                _ => None,
            };
        }
        name.and_then(|s| match s.trim().to_ascii_lowercase().as_str() {
            "ism" | "constant" | "uniform" | "k0" | "0" => Some(Self::Ism),
            "wind" | "stellar_wind" | "wr" | "k2" | "2" => Some(Self::Wind),
            _ => None,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum JetStructureKind {
    #[default]
    Gaussian,
    PowerLaw,
    TopHat,
}

impl JetStructureKind {
    pub fn label(self) -> &'static str {
        match self {
            Self::Gaussian => "Gaussian Structured Jet",
            Self::PowerLaw => "Power-Law Structured Jet",
            Self::TopHat => "Uniform Top-Hat Jet",
        }
    }

    pub fn from_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().replace(['-', ' '], "_").as_str() {
            "gaussian" | "gauss" => Some(Self::Gaussian),
            "power_law" | "powerlaw" | "pl" => Some(Self::PowerLaw),
            "top_hat" | "tophat" | "uniform" => Some(Self::TopHat),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GrbPresetSpec {
    pub id: String,
    pub name: String,
    pub short_label: String,
    pub grb_class: String,
    pub medium_kind: MediumKind,
    pub density_k: u8,
    pub jet_structure: JetStructureKind,
    pub log10_ek_iso_erg: f64,
    pub log10_n0_or_astar: f64,
    pub electron_p: f64,
    pub log10_eps_e: f64,
    pub log10_eps_b: f64,
    pub theta_j_deg: f64,
    pub theta_v_deg: f64,
    pub gamma_0: f64,
    pub redshift: f64,
    pub sed_epoch_days: f64,
    pub prompt_log10_eiso_erg: f64,
    pub prompt_epi_kev: f64,
    pub reference: String,
    pub notes: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GrbAfterglowRequest {
    pub preset: GrbPreset,
    pub medium_kind: MediumKind,
    pub jet_structure: JetStructureKind,
    /// $\log_{10}(E_{K,\rm iso} / \mathrm{erg})$ in $[49.0, 55.5]$.
    pub log10_ek_iso_erg: f64,
    /// $\log_{10}(n_0 / \mathrm{cm}^{-3})$ for ISM or $\log_{10}(A_*)$ for Wind, in $[-5.0, 2.0]$.
    pub log10_n0_or_astar: f64,
    /// Electron power-law index $p \in [2.05, 2.90]$.
    pub electron_p: f64,
    /// $\log_{10}(\epsilon_e) \in [-3.0, -0.3]$.
    pub log10_eps_e: f64,
    /// $\log_{10}(\epsilon_B) \in [-5.5, -0.5]$.
    pub log10_eps_b: f64,
    /// Jet half-opening / Gaussian core angle $\theta_j$ in degrees $[0.8, 25.0]$.
    pub theta_j_deg: f64,
    /// Observer viewing angle $\theta_v$ in degrees $[0.0, 60.0]$.
    pub theta_v_deg: f64,
    /// Initial bulk Lorentz factor $\Gamma_0 \in [20, 1200]$.
    pub gamma_0: f64,
    /// Cosmological redshift $z \in [0.002, 8.0]$.
    pub redshift: f64,
    /// Observer-frame epoch (days) for the broadband synchrotron + SSC SED snapshot.
    pub sed_epoch_days: f64,
}

impl GrbAfterglowRequest {
    pub fn from_preset(preset: GrbPreset) -> Self {
        let s = preset.spec();
        Self {
            preset,
            medium_kind: s.medium_kind,
            jet_structure: s.jet_structure,
            log10_ek_iso_erg: s.log10_ek_iso_erg,
            log10_n0_or_astar: s.log10_n0_or_astar,
            electron_p: s.electron_p,
            log10_eps_e: s.log10_eps_e,
            log10_eps_b: s.log10_eps_b,
            theta_j_deg: s.theta_j_deg,
            theta_v_deg: s.theta_v_deg,
            gamma_0: s.gamma_0,
            redshift: s.redshift,
            sed_epoch_days: s.sed_epoch_days,
        }
    }

    pub fn sanitized(&self) -> Self {
        let mut r = self.clone();
        r.log10_ek_iso_erg = sanitize_finite(r.log10_ek_iso_erg, 52.48).clamp(49.0, 55.5);
        r.log10_n0_or_astar = sanitize_finite(r.log10_n0_or_astar, -3.0).clamp(-5.0, 2.0);
        r.electron_p = sanitize_finite(r.electron_p, 2.2).clamp(2.05, 2.90);
        r.log10_eps_e = sanitize_finite(r.log10_eps_e, -1.0).clamp(-3.0, -0.3);
        r.log10_eps_b = sanitize_finite(r.log10_eps_b, -3.0).clamp(-5.5, -0.5);
        r.theta_j_deg = sanitize_finite(r.theta_j_deg, 4.5).clamp(0.8, 25.0);
        r.theta_v_deg = sanitize_finite(r.theta_v_deg, 0.0).clamp(0.0, 60.0);
        r.gamma_0 = sanitize_finite(r.gamma_0, 300.0).clamp(20.0, 1200.0);
        r.redshift = sanitize_finite(r.redshift, 0.15).clamp(0.002, 8.0);
        r.sed_epoch_days = sanitize_finite(r.sed_epoch_days, 1.0).clamp(1.0e-3, 1.0e3);
        r
    }
}

impl Default for GrbAfterglowRequest {
    fn default() -> Self {
        Self::from_preset(GrbPreset::Grb170817aGw)
    }
}

// ---------------------------------------------------------------------------
// Output Result & Benchmark Data Structures
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GrbLightCurvePoint {
    pub t_days: f64,
    /// Structured-jet observer flux densities in mJy.
    pub f_radio_3ghz_mjy: f64,
    pub f_submm_100ghz_mjy: f64,
    pub f_optical_r_mjy: f64,
    pub f_xray_1kev_mjy: f64,
    pub f_gev_1gev_mjy: f64,
    pub f_tev_1tev_mjy: f64,
    /// On-axis ($\theta_v = 0$) reference 3 GHz radio flux in mJy for comparison.
    pub f_radio_on_axis_mjy: f64,
    /// Bulk Lorentz factor $\Gamma(t)$ along the jet core axis.
    pub gamma_core: f64,
    /// Characteristic frequencies along the jet core (Hz).
    pub nu_a_hz: f64,
    pub nu_m_hz: f64,
    pub nu_c_hz: f64,
    pub compton_y: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JetAngularPoint {
    pub theta_deg: f64,
    pub e_iso_erg: f64,
    pub e_norm: f64,
    pub gamma_0_theta: f64,
    pub doppler_at_sed_epoch: f64,
    pub doppler_at_peak: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GrbSedPoint {
    pub freq_hz: f64,
    pub f_nu_syn_mjy: f64,
    pub f_nu_ssc_mjy: f64,
    pub f_nu_total_mjy: f64,
    /// $\nu F_\nu$ in $\mathrm{erg\,s^{-1}\,cm^{-2}}$.
    pub nu_fnu_syn_cgs: f64,
    pub nu_fnu_ssc_intrinsic_cgs: f64,
    pub nu_fnu_ssc_obs_cgs: f64,
    pub nu_fnu_total_obs_cgs: f64,
    pub ebl_tau: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ObservatorySensitivity {
    pub name: String,
    pub freq_min_hz: f64,
    pub freq_max_hz: f64,
    pub nu_fnu_limit_cgs: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClosureRelationEntry {
    pub regime_id: String,
    pub regime_label: String,
    pub medium: String,
    pub cooling_regime: String,
    pub spectral_segment: String,
    pub beta_formula: String,
    pub alpha_formula: String,
    pub beta_val: f64,
    pub alpha_val: f64,
    pub delta_alpha_jet_break: f64,
    pub alpha_post_jet_break: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClosureTrackPoint {
    pub p: f64,
    pub beta_slow_opt: f64,
    pub alpha_ism_slow_opt: f64,
    pub alpha_wind_slow_opt: f64,
    pub beta_above_nuc: f64,
    pub alpha_above_nuc: f64,
    pub alpha_post_jb_edge_ism: f64,
    pub alpha_post_jb_spread: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AmatiGrbPoint {
    pub id: String,
    pub name: String,
    pub grb_class: String,
    pub redshift: f64,
    pub log10_eiso_erg: f64,
    pub epi_kev: f64,
    pub has_vhe_tev: bool,
    pub is_off_axis: bool,
    pub reference: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Gw170817ObsPoint {
    pub t_days: f64,
    pub band: String,
    pub freq_hz: f64,
    pub flux_mjy: f64,
    pub flux_err_mjy: f64,
    pub instrument: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GrbBenchmarkRow {
    pub preset_id: String,
    pub name: String,
    pub grb_class: String,
    pub medium: String,
    pub redshift: f64,
    pub d_l_mpc: f64,
    pub log10_ek_iso_erg: f64,
    pub log10_e_true_erg: f64,
    pub theta_j_deg: f64,
    pub theta_v_deg: f64,
    pub t_jet_days: f64,
    pub t_peak_radio_days: f64,
    pub peak_radio_mjy: f64,
    pub peak_xray_cgs: f64,
    pub compton_y_1d: f64,
    pub reference: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GrbBibtexRef {
    pub key: String,
    pub citation: String,
    pub bibtex: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GrbBenchmarksBundle {
    pub presets: Vec<GrbPresetSpec>,
    pub amati_catalog: Vec<AmatiGrbPoint>,
    pub gw170817_obs_points: Vec<Gw170817ObsPoint>,
    pub observatories: Vec<ObservatorySensitivity>,
    pub bibtex_refs: Vec<GrbBibtexRef>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GrbAfterglowResult {
    pub preset_id: String,
    pub preset_name: String,
    pub grb_class: String,
    pub medium_kind: MediumKind,
    pub medium_label: String,
    pub density_k: u8,
    pub jet_structure: JetStructureKind,
    pub jet_structure_label: String,
    pub log10_ek_iso_erg: f64,
    pub log10_n0_or_astar: f64,
    pub electron_p: f64,
    pub eps_e: f64,
    pub eps_b: f64,
    pub theta_j_deg: f64,
    pub theta_v_deg: f64,
    pub gamma_0: f64,
    pub redshift: f64,
    pub d_l_mpc: f64,
    pub sed_epoch_days: f64,
    // Derived relativistic diagnostics
    pub beaming_factor_fb: f64,
    pub log10_e_true_erg: f64,
    pub t_dec_days: f64,
    pub t_jet_days: f64,
    pub t_nr_days: f64,
    pub t_peak_radio_days: f64,
    pub peak_radio_3ghz_mjy: f64,
    pub peak_xray_1kev_mjy: f64,
    pub gamma_at_sed_epoch: f64,
    pub nu_a_at_sed_hz: f64,
    pub nu_m_at_sed_hz: f64,
    pub nu_c_at_sed_hz: f64,
    pub cooling_regime_at_sed: String,
    pub compton_y_at_sed: f64,
    pub delta_alpha_jet_break: f64,
    pub alpha_xray_sed: f64,
    pub beta_xray_sed: f64,
    pub alpha_opt_sed: f64,
    pub beta_opt_sed: f64,
    pub alpha_late_radio: f64,
    pub active_prompt_log10_eiso: f64,
    pub active_prompt_epi_kev: f64,
    // Curves & tables
    pub light_curves: Vec<GrbLightCurvePoint>,
    pub jet_profile: Vec<JetAngularPoint>,
    pub sed: Vec<GrbSedPoint>,
    pub observatories: Vec<ObservatorySensitivity>,
    pub closure_table: Vec<ClosureRelationEntry>,
    pub closure_tracks: Vec<ClosureTrackPoint>,
    pub amati_catalog: Vec<AmatiGrbPoint>,
    pub gw170817_obs_points: Vec<Gw170817ObsPoint>,
    pub benchmark_scorecard: Vec<GrbBenchmarkRow>,
    pub elapsed_ms: f64,
}

// ---------------------------------------------------------------------------
// Core Relativistic Blastwave & Synchrotron Physics
// ---------------------------------------------------------------------------

#[inline]
fn sanitize_finite(v: f64, fallback: f64) -> f64 {
    if v.is_finite() {
        v
    } else {
        fallback
    }
}

/// Exact Planck18 luminosity distance $d_L(z)$ in Mpc, clamping $z \ge 10^{-4}$ safely.
pub fn grb_luminosity_distance_mpc(z: f64) -> f64 {
    let zc = sanitize_finite(z, 0.1).max(1.0e-4);
    planck18_luminosity_distance_mpc(zc).max(0.4)
}

/// Cancellation-free evaluation of $1 - \beta \cos\alpha$ for ultrarelativistic flows:
/// $1 - \beta \cos\alpha = \frac{1}{\Gamma^2 (1 + \beta)} + 2 \beta \sin^2(\alpha / 2)$.
#[inline]
fn one_minus_beta_cos(gamma: f64, beta: f64, alpha_rad: f64) -> f64 {
    let sin_half = (0.5 * alpha_rad).sin();
    1.0 / (gamma * gamma * (1.0 + beta)) + 2.0 * beta * sin_half * sin_half
}

/// Beaming correction factor $f_b = 1 - \cos\theta_j$ for a double-sided jet (or Gaussian effective solid angle).
pub fn beaming_factor_fb(theta_j_deg: f64, structure: JetStructureKind) -> f64 {
    let th = theta_j_deg.to_radians().clamp(1.0e-3, std::f64::consts::FRAC_PI_2);
    let sin_half = (0.5 * th).sin();
    let base = 2.0 * sin_half * sin_half;
    match structure {
        // Gaussian jet E(theta) = E0 exp(-theta^2 / 2 theta_c^2) integrates to 2 * (1 - cos theta_c) = 2 * th^2 / 2 = th^2
        JetStructureKind::Gaussian => (2.0 * base).clamp(1.0e-6, 1.0),
        JetStructureKind::PowerLaw => (2.4 * base).clamp(1.0e-6, 1.0),
        JetStructureKind::TopHat => base.clamp(1.0e-6, 1.0),
    }
}

/// Blandford-McKee self-similar bulk Lorentz factor $\Gamma_{\rm BM}(t)$ (pure asymptotic power law).
pub fn blandford_mckee_gamma(
    ek_iso_erg: f64,
    n0_or_astar: f64,
    medium: MediumKind,
    z: f64,
    t_obs_days: f64,
) -> f64 {
    let t_src_s = (t_obs_days.max(1.0e-7) * SEC_PER_DAY) / (1.0 + z.max(0.0));
    match medium {
        MediumKind::Ism => {
            let denom = 1024.0 * std::f64::consts::PI * n0_or_astar.max(1.0e-8) * M_PROTON_G * C_CGS.powi(5) * t_src_s.powi(3);
            ((17.0 * ek_iso_erg.max(1.0e40)) / denom).sqrt().sqrt().sqrt()
        }
        MediumKind::Wind => {
            let a_cgs = WIND_A_STAR_CGS * n0_or_astar.max(1.0e-8);
            let denom = 128.0 * std::f64::consts::PI * a_cgs * C_CGS.powi(3) * t_src_s;
            ((9.0 * ek_iso_erg.max(1.0e40)) / denom).sqrt().sqrt()
        }
    }
}

/// Smooth coasting $\to$ Blandford-McKee $\to$ trans-relativistic Lorentz factor $\Gamma(t) \ge 1.0001$.
pub fn blastwave_gamma_at_time(
    ek_iso_erg: f64,
    n0_or_astar: f64,
    medium: MediumKind,
    gamma_0: f64,
    z: f64,
    t_obs_days: f64,
) -> f64 {
    let g0 = gamma_0.clamp(1.5, 2000.0);
    let g_bm = blandford_mckee_gamma(ek_iso_erg, n0_or_astar, medium, z, t_obs_days);
    let excess = (g0 - 1.0) / (1.0 + ((g0 - 1.0) / g_bm.max(1.0e-6)).powi(2)).sqrt();
    (1.0 + excess).max(1.0001)
}

/// Observer-frame deceleration time $t_{\rm dec}$ in days (when $\Gamma_{\rm BM}(t_{\rm dec}) = \Gamma_0$).
pub fn deceleration_time_days(
    ek_iso_erg: f64,
    n0_or_astar: f64,
    medium: MediumKind,
    gamma_0: f64,
    z: f64,
) -> f64 {
    let g0 = gamma_0.clamp(2.0, 2000.0);
    let z1 = 1.0 + z.max(0.0);
    let t_src_s = match medium {
        MediumKind::Ism => {
            let num = 17.0 * ek_iso_erg.max(1.0e40);
            let den = 1024.0 * std::f64::consts::PI * n0_or_astar.max(1.0e-8) * M_PROTON_G * C_CGS.powi(5) * g0.powi(8);
            (num / den).cbrt()
        }
        MediumKind::Wind => {
            let a_cgs = WIND_A_STAR_CGS * n0_or_astar.max(1.0e-8);
            let num = 9.0 * ek_iso_erg.max(1.0e40);
            let den = 128.0 * std::f64::consts::PI * a_cgs * C_CGS.powi(3) * g0.powi(4);
            num / den
        }
    };
    (z1 * t_src_s / SEC_PER_DAY).clamp(1.0e-7, 1.0e6)
}

/// Exact jet-break time $t_j$ in days when $\Gamma_{\rm BM}(t_j) = 1 / \theta_j$ (Sari, Piran & Halpern 1999).
pub fn jet_break_time_days(
    ek_iso_erg: f64,
    n0_or_astar: f64,
    medium: MediumKind,
    theta_j_deg: f64,
    z: f64,
) -> f64 {
    let th = theta_j_deg.to_radians().clamp(1.0e-3, 1.2);
    let g_jb = (1.0 / th).max(1.1);
    let z1 = 1.0 + z.max(0.0);
    let t_src_s = match medium {
        MediumKind::Ism => {
            let num = 17.0 * ek_iso_erg.max(1.0e40);
            let den = 1024.0 * std::f64::consts::PI * n0_or_astar.max(1.0e-8) * M_PROTON_G * C_CGS.powi(5) * g_jb.powi(8);
            (num / den).cbrt()
        }
        MediumKind::Wind => {
            let a_cgs = WIND_A_STAR_CGS * n0_or_astar.max(1.0e-8);
            let num = 9.0 * ek_iso_erg.max(1.0e40);
            let den = 128.0 * std::f64::consts::PI * a_cgs * C_CGS.powi(3) * g_jb.powi(4);
            num / den
        }
    };
    (z1 * t_src_s / SEC_PER_DAY).clamp(1.0e-5, 1.0e6)
}

/// Non-relativistic Sedov-Taylor transition time $t_{\rm NR}$ in days when $\Gamma_{\rm BM}(t_{\rm NR}) = \sqrt{2}$.
pub fn non_relativistic_time_days(
    ek_iso_erg: f64,
    n0_or_astar: f64,
    medium: MediumKind,
    z: f64,
) -> f64 {
    let z1 = 1.0 + z.max(0.0);
    let g_nr = std::f64::consts::SQRT_2;
    let t_src_s = match medium {
        MediumKind::Ism => {
            let num = 17.0 * ek_iso_erg.max(1.0e40);
            let den = 1024.0 * std::f64::consts::PI * n0_or_astar.max(1.0e-8) * M_PROTON_G * C_CGS.powi(5) * g_nr.powi(8);
            (num / den).cbrt()
        }
        MediumKind::Wind => {
            let a_cgs = WIND_A_STAR_CGS * n0_or_astar.max(1.0e-8);
            let num = 9.0 * ek_iso_erg.max(1.0e40);
            let den = 128.0 * std::f64::consts::PI * a_cgs * C_CGS.powi(3) * g_nr.powi(4);
            num / den
        }
    };
    (z1 * t_src_s / SEC_PER_DAY).clamp(1.0e-2, 1.0e8)
}

/// Characteristic synchrotron & SSC parameters for a spherical-equivalent blastwave patch at time `t_days`.
#[derive(Debug, Clone, Copy)]
pub struct SynchrotronState {
    pub gamma: f64,
    pub nu_a_hz: f64,
    pub nu_m_hz: f64,
    pub nu_c_hz: f64,
    pub f_nu_max_mjy: f64,
    pub compton_y: f64,
    pub gamma_m: f64,
    pub gamma_c: f64,
    pub nu_syn_max_hz: f64,
    pub fast_cooling: bool,
}

/// Precomputed time-invariant synchrotron coefficients for a single blastwave ring/shell.
#[derive(Debug, Clone, Copy)]
struct SynchrotronRingPrecomp {
    medium: MediumKind,
    g0_m1: f64,
    bm_day_coeff: f64,
    inv_z1: f64,
    t_dec: f64,
    t_dec_sq: f64,
    t_nr: f64,
    inv_t_nr: f64,
    half_pm2: f64,
    thick_exp_a: f64,
    thick_exp_m: f64,
    eps_bar_mp_me: f64,
    ratio_eb: f64,
    fmax_base: f64,
    num_base: f64,
    nuc0_base: f64,
    nua_base: f64,
}

impl SynchrotronRingPrecomp {
    #[allow(clippy::too_many_arguments)]
    fn new(
        ek_iso_erg: f64,
        n0_or_astar: f64,
        medium: MediumKind,
        p: f64,
        eps_e: f64,
        eps_b: f64,
        gamma_0: f64,
        z: f64,
        d_l_mpc: f64,
    ) -> Self {
        let e52 = (ek_iso_erg / 1.0e52).max(1.0e-12);
        let n_val = n0_or_astar.max(1.0e-8);
        let z1 = 1.0 + z.max(0.0);
        let inv_z1 = 1.0 / z1;
        let d28 = (d_l_mpc * MPC_TO_CM) / 1.0e28;
        let inv_d28_sq = 1.0 / (d28 * d28);
        let eps_b_sqrt = eps_b.sqrt();
        let e52_sqrt = e52.sqrt();
        let z1_sqrt = z1.sqrt();
        let eps_bar = eps_e * (p - 2.0) / (p - 1.0);
        let p_abs_factor = ((p - 1.0) / (3.0 * p + 2.0)).powf(0.6);
        let eps_b_m15 = 1.0 / (eps_b * eps_b_sqrt);
        let eps_b_02 = eps_b.powf(0.2);

        let t_dec = deceleration_time_days(ek_iso_erg, n_val, medium, gamma_0, z);
        let t_nr = non_relativistic_time_days(ek_iso_erg, n_val, medium, z);
        let ratio_eb = (eps_e / eps_b.max(1.0e-9)).clamp(1.0e-4, 1.0e6);
        let g0_m1 = gamma_0.clamp(1.5, 2000.0) - 1.0;

        // Precompute Blandford-McKee Lorentz factor at t_obs_days = 1.0 so eval(t) avoids C^5/pi/m_p
        let bm_day_coeff = blandford_mckee_gamma(ek_iso_erg, n_val, medium, z, 1.0);

        let (fmax_base, num_base, nuc0_base, nua_base) = match medium {
            MediumKind::Ism => {
                let fmax = 9.93 * (p + 0.14) * z1 * eps_b_sqrt * n_val.sqrt() * e52 * inv_d28_sq;
                let num = 3.73e15 * (p - 0.67) * eps_bar * eps_bar * eps_b_sqrt * e52_sqrt * z1_sqrt;
                let nuc0 = 6.37e13
                    * (p - 0.46)
                    * (-1.16 * p).exp()
                    * eps_b_m15
                    * (1.0 / n_val)
                    * (1.0 / e52_sqrt)
                    * (1.0 / z1_sqrt);
                let nua = 1.24e9
                    * p_abs_factor
                    * inv_z1
                    * (1.0 / eps_bar)
                    * eps_b_02
                    * n_val.powf(0.6)
                    * e52.powf(0.2);
                (fmax, num, nuc0, nua)
            }
            MediumKind::Wind => {
                let fmax = 7.7 * (p + 0.12) * (z1 * z1_sqrt) * eps_b_sqrt * n_val * e52_sqrt * inv_d28_sq;
                let num = 4.02e15 * (p - 0.69) * eps_bar * eps_bar * eps_b_sqrt * e52_sqrt * z1_sqrt;
                let nuc0 = 4.40e10
                    * (3.45 - p).max(0.2)
                    * (0.45 * p).exp()
                    * eps_b_m15
                    * (1.0 / (n_val * n_val))
                    * e52_sqrt
                    * (1.0 / (z1 * z1_sqrt));
                let nua = 8.31e9
                    * p_abs_factor
                    * z1.powf(-0.4)
                    * (1.0 / eps_bar)
                    * eps_b_02
                    * n_val.powf(1.2)
                    * e52.powf(-0.4);
                (fmax, num, nuc0, nua)
            }
        };

        let thick_denom = 3.0 * (p + 4.0);
        Self {
            medium,
            g0_m1,
            bm_day_coeff,
            inv_z1,
            t_dec,
            t_dec_sq: t_dec * t_dec,
            t_nr,
            inv_t_nr: 1.0 / t_nr,
            half_pm2: 0.5 * (p - 2.0),
            thick_exp_a: 10.0 / thick_denom,
            thick_exp_m: (3.0 * p + 2.0) / thick_denom,
            eps_bar_mp_me: eps_bar * (M_PROTON_G / M_ELECTRON_G),
            ratio_eb,
            fmax_base,
            num_base,
            nuc0_base,
            nua_base,
        }
    }

    #[inline]
    fn gamma_at_time(&self, t_days: f64) -> f64 {
        let td = t_days.max(1.0e-7);
        let g_bm = match self.medium {
            MediumKind::Ism => self.bm_day_coeff / (td * td * td).sqrt().sqrt().sqrt(),
            MediumKind::Wind => self.bm_day_coeff / td.sqrt().sqrt(),
        };
        let r = self.g0_m1 / g_bm.max(1.0e-6);
        (1.0 + self.g0_m1 / (1.0 + r * r).sqrt()).max(1.0001)
    }

    #[inline]
    fn eval(&self, t_days: f64) -> SynchrotronState {
        let td = t_days.max(1.0e-6);
        let coast_ratio = td / (td + self.t_dec);
        let td_eff = (td * td + self.t_dec_sq).sqrt();
        let td_eff_sqrt = td_eff.sqrt();
        let inv_td_eff_sqrt = 1.0 / td_eff_sqrt;
        let inv_td_eff_15 = inv_td_eff_sqrt / td_eff;

        let gamma = self.gamma_at_time(td);

        let (mut f_nu_max, nu_m, nu_c_no_ic, nu_a_slow) = match self.medium {
            MediumKind::Ism => {
                let fmax_coast = self.fmax_base * (coast_ratio * coast_ratio * coast_ratio);
                let num = self.num_base * inv_td_eff_15;
                let nuc0 = self.nuc0_base * inv_td_eff_sqrt;
                let nua = self.nua_base;
                (fmax_coast, num, nuc0, nua)
            }
            MediumKind::Wind => {
                let fmax_coast = self.fmax_base * inv_td_eff_sqrt * coast_ratio;
                let num = self.num_base * inv_td_eff_15;
                let nuc0 = self.nuc0_base * td_eff_sqrt;
                let nua = self.nua_base * td_eff.powf(-0.6);
                (fmax_coast, num, nuc0, nua)
            }
        };

        // Deep non-relativistic suppression for t >> t_NR (smooth Sedov-Taylor transition)
        if td > self.t_nr {
            let nr_factor = (td * self.inv_t_nr).powf(-0.35);
            f_nu_max *= nr_factor;
        }

        // Solve Compton Y parameter self-consistently (Sari & Esin 2001):
        let y = if nu_c_no_ic <= nu_m {
            // When nu_c_no_ic <= nu_m, nu_c_iter = nu_c_no_ic / (1 + y)^2 <= nu_m for all y >= 0,
            // so eta_c == 1.0 and y_next is invariant across all 5 relaxation iterations.
            let x = self.ratio_eb;
            let y_next = (2.0 * x / (1.0 + (1.0 + 4.0 * x).sqrt())).clamp(0.0, 40.0);
            y_next * (31.0 / 32.0)
        } else {
            let half_pm2 = self.half_pm2;
            let base_ratio = nu_m / nu_c_no_ic;
            let mut y_acc = 0.0_f64;
            for _ in 0..5 {
                let one_p_y = 1.0 + y_acc;
                let ratio = base_ratio * (one_p_y * one_p_y);
                let eta_c = if ratio >= 1.0 {
                    1.0
                } else {
                    ratio.powf(half_pm2).clamp(1.0e-6, 1.0)
                };
                let x = eta_c * self.ratio_eb;
                let y_next = 2.0 * x / (1.0 + (1.0 + 4.0 * x).sqrt());
                y_acc = 0.5 * y_acc + 0.5 * y_next.clamp(0.0, 40.0);
            }
            y_acc
        };
        let one_p_y = 1.0 + y;
        let nu_c = (nu_c_no_ic / (one_p_y * one_p_y)).max(1.0e6);
        let fast_cooling = nu_c < nu_m;

        let nu_a = if fast_cooling {
            (nu_a_slow * (nu_m / nu_c).sqrt()).min(nu_c * 100.0)
        } else if nu_a_slow > nu_m {
            nu_a_slow.powf(self.thick_exp_a) * nu_m.powf(self.thick_exp_m)
        } else {
            nu_a_slow
        };

        let gamma_m = (self.eps_bar_mp_me * gamma).max(2.0);
        let gamma_c = (gamma_m * (nu_c / nu_m.max(1.0)).sqrt()).clamp(2.0, 1.0e9);
        let nu_syn_max_hz = (1.2e22 * gamma * self.inv_z1).max(1.0e20);

        SynchrotronState {
            gamma,
            nu_a_hz: nu_a.clamp(1.0e6, 1.0e18),
            nu_m_hz: nu_m.clamp(1.0e6, 1.0e22),
            nu_c_hz: nu_c.clamp(1.0e6, 1.0e24),
            f_nu_max_mjy: f_nu_max.max(1.0e-30),
            compton_y: y,
            gamma_m,
            gamma_c,
            nu_syn_max_hz,
            fast_cooling,
        }
    }
}

/// Compute Granot & Sari (2002) / Sari, Piran & Narayan (1998) synchrotron breaks and Sari & Esin (2001)
/// inverse-Compton $Y$ parameter self-consistently for a given spherical-equivalent patch.
#[allow(clippy::too_many_arguments)]
pub fn compute_synchrotron_state(
    ek_iso_erg: f64,
    n0_or_astar: f64,
    medium: MediumKind,
    p: f64,
    eps_e: f64,
    eps_b: f64,
    gamma_0: f64,
    z: f64,
    d_l_mpc: f64,
    t_days: f64,
) -> SynchrotronState {
    SynchrotronRingPrecomp::new(
        ek_iso_erg,
        n0_or_astar,
        medium,
        p,
        eps_e,
        eps_b,
        gamma_0,
        z,
        d_l_mpc,
    )
    .eval(t_days)
}

#[derive(Debug, Clone, Copy)]
enum SynchrotronRegime {
    SlowThickLowA { exp_mid: f64 },
    SlowThickHighA { exp_hi_a: f64 },
    FastLowA { exp_hi: f64 },
    FastMidA { exp_hi: f64 },
    FastHighA { exp_hi_a: f64 },
}

/// Frequency-independent precomputed synchrotron spectrum evaluator for a single patch state.
#[derive(Debug, Clone, Copy)]
struct SynchrotronPatchPrecomp {
    regime: SynchrotronRegime,
    inv_nu_a: f64,
    inv_nu_m: f64,
    inv_nu_c: f64,
    inv_nu_syn_max: f64,
    prefactor: f64,
}

impl SynchrotronPatchPrecomp {
    const S: f64 = 1.85;
    const INV_NEG_S: f64 = -1.0 / Self::S;
    const INV_S: f64 = 1.0 / Self::S;
    const NEG_25S: f64 = -2.5 * Self::S;
    const HALF_S: f64 = 0.5 * Self::S;
    const NEG_HALF_S: f64 = -0.5 * Self::S;
    const FIVE_S_OVER_3: f64 = (5.0 / 3.0) * Self::S;
    const FAST_MID_EXP: f64 = Self::S * (1.0 / 3.0 + 0.5);

    #[inline]
    fn new(st: &SynchrotronState, p: f64) -> Self {
        let inv_nu_a = 1.0 / st.nu_a_hz;
        let inv_nu_m = 1.0 / st.nu_m_hz;
        let inv_nu_c = 1.0 / st.nu_c_hz;
        let inv_nu_syn_max = 1.0 / st.nu_syn_max_hz;
        let (regime, norm_scale) = if !st.fast_cooling {
            if st.nu_a_hz <= st.nu_m_hz {
                (
                    SynchrotronRegime::SlowThickLowA {
                        exp_mid: Self::S * (1.0 / 3.0 + 0.5 * (p - 1.0)),
                    },
                    (st.nu_a_hz * inv_nu_m).cbrt(),
                )
            } else {
                (
                    SynchrotronRegime::SlowThickHighA {
                        exp_hi_a: 0.5 * (p - 1.0) * Self::S,
                    },
                    (st.nu_a_hz * inv_nu_m).powf(-0.5 * (p - 1.0)),
                )
            }
        } else if st.nu_a_hz <= st.nu_c_hz {
            (
                SynchrotronRegime::FastLowA {
                    exp_hi: Self::S * 0.5 * (p - 1.0),
                },
                (st.nu_a_hz * inv_nu_c).cbrt(),
            )
        } else if st.nu_a_hz <= st.nu_m_hz {
            (
                SynchrotronRegime::FastMidA {
                    exp_hi: Self::S * 0.5 * (p - 1.0),
                },
                (st.nu_c_hz * inv_nu_a).sqrt(),
            )
        } else {
            (
                SynchrotronRegime::FastHighA {
                    exp_hi_a: 0.5 * p * Self::S,
                },
                (st.nu_c_hz * inv_nu_m).sqrt() * (st.nu_a_hz * inv_nu_m).powf(-0.5 * p),
            )
        };
        Self {
            regime,
            inv_nu_a,
            inv_nu_m,
            inv_nu_c,
            inv_nu_syn_max,
            prefactor: st.f_nu_max_mjy * norm_scale,
        }
    }

    #[inline]
    fn eval_low_a(x_a: f64) -> f64 {
        // Exact algebraic factorization of (x_a^(-2s) + x_a^(-s/3))^(-1/s):
        //   x_a >= 1: x_a^(1/3) * (1 + x_a^(-5s/3))^(-1/s)
        //   x_a <  1: x_a^2     * (1 + x_a^(+5s/3))^(-1/s)
        // Eliminates both powf() calls in asymptotic regimes (5s/3 ~ 3.083 => 1e6^(-5s/3) < 1e-18).
        if x_a >= 1.0e6 {
            x_a.cbrt()
        } else if x_a <= 1.0e-6 {
            x_a * x_a
        } else if x_a >= 1.0 {
            x_a.cbrt() * (1.0 + x_a.powf(-Self::FIVE_S_OVER_3)).powf(Self::INV_NEG_S)
        } else {
            (x_a * x_a) * (1.0 + x_a.powf(Self::FIVE_S_OVER_3)).powf(Self::INV_NEG_S)
        }
    }

    #[inline]
    fn eval_cool(x_c: f64) -> f64 {
        if x_c <= 1.0e-18 {
            1.0
        } else if x_c >= 1.0e18 {
            1.0 / x_c.sqrt()
        } else {
            (1.0 + x_c.powf(Self::HALF_S)).powf(Self::INV_NEG_S)
        }
    }

    #[inline]
    fn eval_low_c(x_c: f64) -> f64 {
        if x_c >= 1.0e18 {
            1.0
        } else {
            (1.0 + x_c.powf(Self::NEG_HALF_S)).powf(Self::INV_S)
        }
    }

    #[inline]
    fn eval_fnu_mjy(&self, nu_hz: f64) -> f64 {
        let nu = nu_hz.max(1.0e6);
        let x_a = nu * self.inv_nu_a;
        let x_c = nu * self.inv_nu_c;
        let shape = match self.regime {
            SynchrotronRegime::SlowThickLowA { exp_mid } => {
                let x_m = nu * self.inv_nu_m;
                let low = Self::eval_low_a(x_a);
                let mid_high = (1.0 + x_m.powf(exp_mid)).powf(Self::INV_NEG_S);
                let cool = Self::eval_cool(x_c);
                low * mid_high * cool
            }
            SynchrotronRegime::SlowThickHighA { exp_hi_a } => {
                let ln_xa = x_a.ln();
                let ssa = ((ln_xa * Self::NEG_25S).exp() + (ln_xa * exp_hi_a).exp())
                    .powf(Self::INV_NEG_S);
                let cool = Self::eval_cool(x_c);
                ssa * cool
            }
            SynchrotronRegime::FastLowA { exp_hi } => {
                let x_m = nu * self.inv_nu_m;
                let low = Self::eval_low_a(x_a);
                let mid = (1.0 + x_c.powf(Self::FAST_MID_EXP)).powf(Self::INV_NEG_S);
                let high = (1.0 + x_m.powf(exp_hi)).powf(Self::INV_NEG_S);
                low * mid * high
            }
            SynchrotronRegime::FastMidA { exp_hi } => {
                let x_m = nu * self.inv_nu_m;
                let low_c = Self::eval_low_c(x_c);
                let ln_xa = x_a.ln();
                let ssa = ((ln_xa * Self::NEG_25S).exp() + (ln_xa * Self::HALF_S).exp())
                    .powf(Self::INV_NEG_S);
                let high = (1.0 + x_m.powf(exp_hi)).powf(Self::INV_NEG_S);
                low_c * ssa * high
            }
            SynchrotronRegime::FastHighA { exp_hi_a } => {
                let low_c = Self::eval_low_c(x_c);
                let ln_xa = x_a.ln();
                let ssa = ((ln_xa * Self::NEG_25S).exp() + (ln_xa * exp_hi_a).exp())
                    .powf(Self::INV_NEG_S);
                low_c * ssa
            }
        };
        let burnoff = (-nu * self.inv_nu_syn_max).exp();
        (self.prefactor * shape * burnoff).max(1.0e-35)
    }
}

/// Evaluate Granot & Sari (2002) smooth broken power-law synchrotron flux density $F_\nu^{\rm syn}$ (mJy).
pub fn synchrotron_fnu_mjy(nu_hz: f64, st: &SynchrotronState, p: f64) -> f64 {
    SynchrotronPatchPrecomp::new(st, p).eval_fnu_mjy(nu_hz)
}

/// Precomputed redshift factor `0.75 * z^1.25` for EBL optical depth.
#[inline]
fn ebl_z_factor(z: f64) -> f64 {
    if z <= 1.0e-4 {
        0.0
    } else {
        0.75 * z.powf(1.25)
    }
}

/// Evaluate EBL optical depth using a hoisted `z_factor = ebl_z_factor(z)`.
#[inline]
fn ebl_optical_depth_with_z_factor(nu_hz: f64, z_factor: f64) -> f64 {
    const INV_TEV_018: f64 = 1.0 / (0.18 * TEV_TO_HZ);
    const MIN_NU_HZ: f64 = 0.03 * TEV_TO_HZ;
    if z_factor <= 0.0 || nu_hz <= MIN_NU_HZ {
        return 0.0;
    }
    let e_term = (nu_hz * INV_TEV_018).powf(1.55);
    (z_factor * e_term).clamp(0.0, 60.0)
}

/// Parametric Extragalactic Background Light (EBL) optical depth $\tau_{\rm EBL}(\nu, z)$
/// matching Gilmore+12 / Franceschini+08 across 30 GeV - 20 TeV.
pub fn ebl_optical_depth(nu_hz: f64, z: f64) -> f64 {
    ebl_optical_depth_with_z_factor(nu_hz, ebl_z_factor(z))
}

/// Precomputed frequency-independent SSC parameters for a single synchrotron state.
#[derive(Debug, Clone, Copy)]
struct SscPatchPrecomp {
    inv_nu_low_ic: f64,
    inv_nu_peak_ic: f64,
    inv_nu_kn: f64,
    exp_mid: f64,
    exp_hi: f64,
    norm_scale: f64,
}

impl SscPatchPrecomp {
    const S: f64 = 1.6;
    const INV_NEG_S: f64 = -1.0 / Self::S;
    // 2.0^(-1.0 / 1.6) = 2^(-0.625)
    const TWO_POW_INV_NEG_S: f64 = 0.648_419_777_325_504_8;

    #[inline]
    fn new(st: &SynchrotronState, p: f64, z: f64) -> Option<Self> {
        if st.compton_y < 1.0e-4 {
            return None;
        }
        let syn_pre = SynchrotronPatchPrecomp::new(st, p);
        Self::new_with_syn(st, &syn_pre, p, z)
    }

    #[inline]
    fn new_with_syn(
        st: &SynchrotronState,
        syn_pre: &SynchrotronPatchPrecomp,
        p: f64,
        z: f64,
    ) -> Option<Self> {
        if st.compton_y < 1.0e-4 {
            return None;
        }
        // Characteristic SSC frequencies: nu_m^SSC ~ 2 gamma_m^2 nu_m, nu_c^SSC ~ 2 gamma_c^2 nu_c
        let nu_m_ic = (2.0 * st.gamma_m * st.gamma_m * st.nu_m_hz).clamp(1.0e18, 1.0e28);
        let nu_c_ic = (2.0 * st.gamma_c * st.gamma_c * st.nu_c_hz).clamp(1.0e18, 1.0e29);
        // Klein-Nishina cutoff energy: E_KN ~ Gamma * m_e c^2 * min(gamma_c, gamma_m) / (1+z)
        let gamma_kn = st.gamma_c.max(st.gamma_m).min(1.0e7);
        const ME_C2_OVER_H: f64 = M_ELECTRON_G * C_CGS * C_CGS / H_PLANCK_CGS;
        let nu_kn = (st.gamma * gamma_kn * ME_C2_OVER_H / (1.0 + z)).clamp(1.0e24, 1.0e28);

        // Peak synchrotron nu*F_nu occurs near nu_peak_syn = max(nu_m, nu_c) (slow) or nu_m (fast)
        let nu_peak_syn = if st.fast_cooling {
            st.nu_m_hz
        } else {
            st.nu_c_hz.max(st.nu_m_hz)
        };
        let f_peak_syn = syn_pre.eval_fnu_mjy(nu_peak_syn);
        let nu_fnu_peak_syn = nu_peak_syn * f_peak_syn;

        // Peak SSC nu*F_nu ~ Y * (nu*F_nu)_peak_syn, peaking near nu_peak_ic = max(nu_m_ic, nu_c_ic)
        let nu_peak_ic = nu_m_ic.max(nu_c_ic).min(nu_kn * 1.5);
        let nu_low_ic = nu_m_ic.min(nu_c_ic).min(nu_peak_ic * 0.5);

        let inv_nu_low_ic = 1.0 / nu_low_ic;
        let inv_nu_peak_ic = 1.0 / nu_peak_ic;
        let inv_nu_kn = 1.0 / nu_kn;

        let alpha_low = 1.0 / 3.0;
        let alpha_mid = if st.fast_cooling { -0.5 } else { -0.5 * (p - 1.0) };
        let alpha_hi = -0.5 * p;
        let exp_mid = Self::S * (alpha_low - alpha_mid);
        let exp_hi = Self::S * (alpha_mid - alpha_hi);

        // Evaluate shape at peak to normalize nu * F_nu_peak_ic = Y * nu_fnu_peak_syn
        let x_low_pk = nu_peak_ic * inv_nu_low_ic;
        let shape_pk = x_low_pk.cbrt()
            * (1.0 + x_low_pk.powf(exp_mid)).powf(Self::INV_NEG_S)
            * Self::TWO_POW_INV_NEG_S
            * (1.0 + (nu_peak_ic * inv_nu_kn).powf(1.4)).recip();

        let f_nu_peak_ic = (st.compton_y * nu_fnu_peak_syn / nu_peak_ic.max(1.0)).max(1.0e-35);
        let norm_scale = f_nu_peak_ic / shape_pk.max(1.0e-30);
        Some(Self {
            inv_nu_low_ic,
            inv_nu_peak_ic,
            inv_nu_kn,
            exp_mid,
            exp_hi,
            norm_scale,
        })
    }

    #[inline]
    fn intrinsic_fnu_mjy(&self, nu_hz: f64) -> f64 {
        let nu = nu_hz.max(1.0e12);
        let x_low = nu * self.inv_nu_low_ic;
        let x_hi = nu * self.inv_nu_peak_ic;
        let shape_raw = x_low.cbrt()
            * (1.0 + x_low.powf(self.exp_mid)).powf(Self::INV_NEG_S)
            * (1.0 + x_hi.powf(self.exp_hi)).powf(Self::INV_NEG_S);
        let kn_cut = (1.0 + (nu * self.inv_nu_kn).powf(1.4)).recip();
        (self.norm_scale * (shape_raw * kn_cut)).max(1.0e-35)
    }
}

/// Evaluate Sari & Esin (2001) Synchrotron Self-Compton (SSC) flux density $F_\nu^{\rm SSC}$ (mJy),
/// returning `(intrinsic_mjy, ebl_attenuated_mjy, ebl_tau)`.
pub fn ssc_fnu_mjy(nu_hz: f64, st: &SynchrotronState, p: f64, z: f64) -> (f64, f64, f64) {
    let nu = nu_hz.max(1.0e12);
    let Some(pre) = SscPatchPrecomp::new(st, p, z) else {
        return (1.0e-35, 1.0e-35, 0.0);
    };
    let intrinsic = pre.intrinsic_fnu_mjy(nu);
    let tau = ebl_optical_depth(nu, z);
    let attenuated = (intrinsic * (-tau).exp()).max(1.0e-35);
    (intrinsic, attenuated, tau)
}

// ---------------------------------------------------------------------------
// Structured Off-Axis Jet Integrator (Gaussian / Power-Law / Top-Hat)
// ---------------------------------------------------------------------------

/// Angular energy and initial Lorentz factor profile $E(\theta), \Gamma_0(\theta)$ of a structured jet.
pub fn jet_angular_energy_and_gamma0(
    theta_rad: f64,
    theta_c_rad: f64,
    ek_core_erg: f64,
    gamma_0_core: f64,
    structure: JetStructureKind,
) -> (f64, f64) {
    let ratio = theta_rad / theta_c_rad.max(1.0e-4);
    let factor = match structure {
        JetStructureKind::Gaussian => (-0.5 * ratio * ratio).exp(),
        JetStructureKind::PowerLaw => {
            let d = 1.0 + 0.25 * ratio * ratio;
            1.0 / (d * d)
        }
        JetStructureKind::TopHat => {
            if theta_rad <= theta_c_rad {
                1.0
            } else {
                0.0
            }
        }
    };
    let e_theta = (ek_core_erg * factor).max(1.0e38);
    let g0_theta = (1.0 + (gamma_0_core - 1.0) * factor.sqrt()).max(1.5);
    (e_theta, g0_theta)
}

/// Solve the Equal Arrival Time Surface (EATS) equation $x + u \, x^{1/4} = 1$ (ISM)
/// or $x + u \, x^{1/2} = 1$ (Wind) for $x = t_{\rm on} / t_{\rm obs} \in (10^{-10}, 1]$.
#[inline]
fn solve_eats_ratio(u: f64, medium: MediumKind) -> f64 {
    if u <= 1.0e-9 {
        return 1.0;
    }
    match medium {
        MediumKind::Wind => {
            // Rationalized Citardauq root of y^2 + u y - 1 = 0 avoids cancellation and u^2 overflow
            let y = 2.0 / (u + u.hypot(2.0));
            (y * y).clamp(1.0e-10, 1.0)
        }
        MediumKind::Ism => {
            // Quartic in y = x^(1/4): y^4 + u y - 1 = 0, solved to 1e-10 in 6 Newton steps
            let mut y = if u > 2.0 {
                (1.0 / u).min(0.99)
            } else {
                (1.0 / (1.0 + u)).sqrt().sqrt()
            };
            for _ in 0..7 {
                let y3 = y * y * y;
                let f = y * y3 + u * y - 1.0;
                let df = 4.0 * y3 + u;
                y = (y - f / df).clamp(1.0e-4, 1.0);
            }
            (y * y * y * y).clamp(1.0e-10, 1.0)
        }
    }
}

/// Precomputed epoch-invariant angular geometry and synchrotron ring parameters
/// for a structured relativistic jet.
struct StructuredJetRing {
    d_omega: f64,
    syn_precomp: SynchrotronRingPrecomp,
    one_minus_cos: [f64; 16],
    n_phi: usize,
}

struct StructuredJetGrid {
    medium_kind: MediumKind,
    electron_p: f64,
    redshift: f64,
    ebl_z_fac: f64,
    t_spread_opt: Option<f64>,
    spread_exp_pow: f64,
    rings: Vec<StructuredJetRing>,
}

impl StructuredJetGrid {
    fn new(req: &GrbAfterglowRequest, d_l_mpc: f64) -> Self {
        let ek_core = 10.0_f64.powf(req.log10_ek_iso_erg);
        let n_val = 10.0_f64.powf(req.log10_n0_or_astar);
        let eps_e = 10.0_f64.powf(req.log10_eps_e);
        let eps_b = 10.0_f64.powf(req.log10_eps_b);
        let th_c = req.theta_j_deg.to_radians();
        let th_v = req.theta_v_deg.to_radians();

        // Angular truncation of structured wings
        let th_max = match req.jet_structure {
            JetStructureKind::TopHat => th_c,
            JetStructureKind::Gaussian => (4.2 * th_c).min(0.95),
            JetStructureKind::PowerLaw => (5.0 * th_c).min(1.05),
        };

        // High-accuracy ring discretization (18 polar rings x 16 azimuthal sectors = 288 patches;
        // symmetry in phi in [0, pi] doubles effective resolution to 32 sectors).
        // When viewing strictly on-axis (sin_v < 1e-12), all phi sectors are identical,
        // so collapsing to n_phi = 1 with d_phi = PI is mathematically exact.
        const N_THETA: usize = 18;
        let sin_v = th_v.sin();
        let axisymmetric = sin_v.abs() < 1.0e-12;
        let n_phi = if axisymmetric { 1usize } else { 16usize };
        let d_phi = std::f64::consts::PI / (n_phi as f64);

        let mut sin_half_phi_sq = [0.0_f64; 16];
        for (j, slot) in sin_half_phi_sq.iter_mut().enumerate().take(n_phi) {
            let phi = ((j as f64) + 0.5) * d_phi;
            let sh = (0.5 * phi).sin();
            *slot = sh * sh;
        }

        // Precompute non-uniform polar grid concentrating resolution in the jet core (0 .. th_c)
        // and smoothly covering the wings out to th_max.
        let mut th_edges = [0.0_f64; N_THETA + 1];
        for (i, slot) in th_edges.iter_mut().enumerate() {
            let u = (i as f64) / (N_THETA as f64);
            *slot = th_max * u.powf(1.35);
        }

        // Core jet-break time & sideways-expansion factor for late-time steepening (t >> t_j)
        let t_j_core =
            jet_break_time_days(ek_core, n_val, req.medium_kind, req.theta_j_deg, req.redshift);
        let off_axis_ratio = th_v / th_c.max(1.0e-3);
        let t_spread_opt = if off_axis_ratio > 1.25 {
            let t_spread = t_j_core
                * off_axis_ratio.powf(match req.medium_kind {
                    MediumKind::Ism => 8.0 / 3.0,
                    MediumKind::Wind => 4.0,
                })
                * 1.15;
            Some(t_spread.max(1.0e-4))
        } else {
            None
        };
        let spread_exp_pow = -(0.92 * req.electron_p) / 5.0;

        let mut rings = Vec::with_capacity(N_THETA);
        for i in 0..N_THETA {
            let th0 = th_edges[i];
            let th1 = th_edges[i + 1];
            let th_mid = 0.5 * (th0 + th1);
            let d_cos_th = (th0.cos() - th1.cos()).max(0.0);
            if d_cos_th <= 0.0 {
                continue;
            }
            let (e_th, g0_th) = jet_angular_energy_and_gamma0(
                th_mid,
                th_c,
                ek_core,
                req.gamma_0,
                req.jet_structure,
            );
            if e_th <= 1.0e39 {
                continue;
            }

            let sin_t = th_mid.sin();
            let sin_half_dth = (0.5 * (th_mid - th_v)).sin();
            let sin_half_dth_sq = sin_half_dth * sin_half_dth;
            let mut one_minus_cos = [0.0_f64; 16];
            if axisymmetric {
                one_minus_cos[0] = (2.0 * sin_half_dth_sq).clamp(0.0, 2.0);
            } else {
                let sin_t_sin_v = sin_t * sin_v;
                for (slot, &sh_phi_sq) in one_minus_cos
                    .iter_mut()
                    .zip(sin_half_phi_sq.iter())
                    .take(n_phi)
                {
                    *slot = (2.0 * (sin_half_dth_sq + sin_t_sin_v * sh_phi_sq)).clamp(0.0, 2.0);
                }
            }

            let syn_precomp = SynchrotronRingPrecomp::new(
                e_th,
                n_val,
                req.medium_kind,
                req.electron_p,
                eps_e,
                eps_b,
                g0_th,
                req.redshift,
                d_l_mpc,
            );

            // Exact solid-angle normalization: factor 2 accounts for phi in [0, pi] <-> [pi, 2pi] mirror symmetry.
            let d_omega = 2.0 * d_cos_th * d_phi;
            rings.push(StructuredJetRing {
                d_omega,
                syn_precomp,
                one_minus_cos,
                n_phi,
            });
        }

        Self {
            medium_kind: req.medium_kind,
            electron_p: req.electron_p,
            redshift: req.redshift,
            ebl_z_fac: ebl_z_factor(req.redshift),
            t_spread_opt,
            spread_exp_pow,
            rings,
        }
    }

    fn integrate_into(
        &self,
        t_obs_days: f64,
        freqs_hz: &[f64],
        syn_total: &mut Vec<f64>,
        ssc_total: &mut Vec<f64>,
    ) {
        syn_total.clear();
        syn_total.resize(freqs_hz.len(), 0.0_f64);
        ssc_total.clear();
        ssc_total.resize(freqs_hz.len(), 0.0_f64);

        let extra_spread_exp = if let Some(t_spread) = self.t_spread_opt {
            let r = t_obs_days / t_spread;
            (1.0 + r.powi(5)).powf(self.spread_exp_pow)
        } else {
            1.0
        };

        let has_high_freq = freqs_hz.iter().any(|&nu| nu >= 1.0e21);

        for ring in &self.rings {
            // On-axis Lorentz factor of this ring at t_obs_days (using hoisted BM coefficient)
            let g_on_ref = ring.syn_precomp.gamma_at_time(t_obs_days);
            let two_g_on_sq = 2.0 * g_on_ref * g_on_ref;

            for &one_minus_cos in &ring.one_minus_cos[..ring.n_phi] {
                // EATS: find on-axis equivalent time t_on for this patch
                let u_eats = two_g_on_sq * one_minus_cos;
                let x_eats = solve_eats_ratio(u_eats, self.medium_kind);
                let t_on = (t_obs_days * x_eats).max(1.0e-6);

                let st = ring.syn_precomp.eval(t_on);

                let g = st.gamma;
                let inv_g2 = 1.0 / (g * g);
                let beta = (1.0 - inv_g2).max(0.0).sqrt();
                // Exact Doppler ratio a_dop = delta / delta_0 = (1 - beta) / (1 - beta cos alpha)
                let one_minus_beta = inv_g2 / (1.0 + beta);
                let denom = (one_minus_beta + beta * one_minus_cos).max(1.0e-30);
                let a_dop = (one_minus_beta / denom).clamp(1.0e-6, 1.0);
                let inv_a_dop = 1.0 / a_dop;

                let omega_beam = if beta > 1.0e-3 {
                    let r_b = one_minus_beta / (1.0 + beta);
                    (std::f64::consts::PI * one_minus_beta / beta) * (1.0 - r_b * r_b)
                } else {
                    4.0 * std::f64::consts::PI
                };
                // Weight with exact Doppler beaming a_dop^3 * (dOmega / omega_beam)
                let weight =
                    (ring.d_omega / omega_beam.max(1.0e-12)) * (a_dop * a_dop * a_dop) * extra_spread_exp;

                let syn_pre = SynchrotronPatchPrecomp::new(&st, self.electron_p);
                let ssc_pre = if has_high_freq {
                    SscPatchPrecomp::new_with_syn(&st, &syn_pre, self.electron_p, self.redshift)
                } else {
                    None
                };

                for (k, &nu_obs) in freqs_hz.iter().enumerate() {
                    let nu_on = nu_obs * inv_a_dop;
                    let f_syn = syn_pre.eval_fnu_mjy(nu_on);
                    syn_total[k] += weight * f_syn;
                    if nu_obs >= 1.0e21 {
                        // Accumulate intrinsic SSC flux here; intergalactic EBL absorption is applied
                        // once after angular integration at observer-frame nu_obs.
                        let intr = match ssc_pre {
                            Some(ref pre) => pre.intrinsic_fnu_mjy(nu_on),
                            None => 1.0e-35,
                        };
                        ssc_total[k] += weight * intr;
                    }
                }
            }
        }

        // Apply cosmological EBL pair-production attenuation exp(-tau_EBL(nu_obs, z))
        // (Franceschini et al. 2008, A&A, 487, 837; Dominguez et al. 2011, MNRAS, 410, 2556)
        // strictly at observer-frame frequency nu_obs, independent of jet-patch Doppler factor.
        if has_high_freq && self.ebl_z_fac > 0.0 {
            for (k, &nu_obs) in freqs_hz.iter().enumerate() {
                if nu_obs >= 1.0e21 {
                    let tau = ebl_optical_depth_with_z_factor(nu_obs, self.ebl_z_fac);
                    ssc_total[k] *= (-tau).exp();
                }
            }
        }

        for v in syn_total.iter_mut() {
            if !v.is_finite() || *v < 1.0e-35 {
                *v = 1.0e-35;
            }
        }
        for v in ssc_total.iter_mut() {
            if !v.is_finite() || *v < 1.0e-35 {
                *v = 1.0e-35;
            }
        }
    }
}

/// Integrate structured relativistic jet flux density across concentric angular rings $(\theta_i, \phi_j)$
/// for a batch of observing frequencies at observer time `t_obs_days`.
///
/// Returns `(syn_fluxes_mjy, ssc_obs_fluxes_mjy)` matching `freqs_hz`.
pub fn integrate_structured_jet_fluxes(
    req: &GrbAfterglowRequest,
    d_l_mpc: f64,
    t_obs_days: f64,
    freqs_hz: &[f64],
) -> (Vec<f64>, Vec<f64>) {
    let grid = StructuredJetGrid::new(req, d_l_mpc);
    let mut syn_total = Vec::with_capacity(freqs_hz.len());
    let mut ssc_total = Vec::with_capacity(freqs_hz.len());
    grid.integrate_into(t_obs_days, freqs_hz, &mut syn_total, &mut ssc_total);
    (syn_total, ssc_total)
}

// ---------------------------------------------------------------------------
// Closure Relations, Amati Catalog & Observational Benchmarks
// ---------------------------------------------------------------------------

/// Build the exact synchrotron closure relations table $(\alpha, \beta)$ for electron index `p`
/// (Sari, Piran & Narayan 1998; Chevalier & Li 2000; Zhang & Meszaros 2004).
pub fn build_closure_table(p: f64) -> Vec<ClosureRelationEntry> {
    let beta_slow_mid = 0.5 * (p - 1.0);
    let beta_fast_mid = 0.5;
    let beta_high = 0.5 * p;

    let alpha_ism_slow_mid = 0.75 * (p - 1.0);
    let alpha_wind_slow_mid = 0.25 * (3.0 * p - 1.0);
    let alpha_high = 0.25 * (3.0 * p - 2.0);
    let alpha_fast_mid = 0.25;

    vec![
        ClosureRelationEntry {
            regime_id: "ism_slow_mid".to_string(),
            regime_label: "ISM Slow Cooling (nu_m < nu < nu_c)".to_string(),
            medium: "ISM (k = 0)".to_string(),
            cooling_regime: "Slow".to_string(),
            spectral_segment: "nu_m < nu < nu_c".to_string(),
            beta_formula: "(p - 1) / 2".to_string(),
            alpha_formula: "3(p - 1) / 4 = 3 beta / 2".to_string(),
            beta_val: beta_slow_mid,
            alpha_val: alpha_ism_slow_mid,
            delta_alpha_jet_break: 0.75,
            alpha_post_jet_break: alpha_ism_slow_mid + 0.75,
        },
        ClosureRelationEntry {
            regime_id: "wind_slow_mid".to_string(),
            regime_label: "Wind Slow Cooling (nu_m < nu < nu_c)".to_string(),
            medium: "Wind (k = 2)".to_string(),
            cooling_regime: "Slow".to_string(),
            spectral_segment: "nu_m < nu < nu_c".to_string(),
            beta_formula: "(p - 1) / 2".to_string(),
            alpha_formula: "(3p - 1) / 4 = (3 beta + 1) / 2".to_string(),
            beta_val: beta_slow_mid,
            alpha_val: alpha_wind_slow_mid,
            delta_alpha_jet_break: 0.50,
            alpha_post_jet_break: alpha_wind_slow_mid + 0.50,
        },
        ClosureRelationEntry {
            regime_id: "ism_wind_high".to_string(),
            regime_label: "ISM / Wind High Freq (nu > max(nu_m, nu_c))".to_string(),
            medium: "ISM & Wind".to_string(),
            cooling_regime: "Slow / Fast".to_string(),
            spectral_segment: "nu > max(nu_m, nu_c)".to_string(),
            beta_formula: "p / 2".to_string(),
            alpha_formula: "(3p - 2) / 4 = (3 beta - 1) / 2".to_string(),
            beta_val: beta_high,
            alpha_val: alpha_high,
            delta_alpha_jet_break: 0.75,
            alpha_post_jet_break: p,
        },
        ClosureRelationEntry {
            regime_id: "ism_fast_mid".to_string(),
            regime_label: "ISM Fast Cooling (nu_c < nu < nu_m)".to_string(),
            medium: "ISM (k = 0)".to_string(),
            cooling_regime: "Fast".to_string(),
            spectral_segment: "nu_c < nu < nu_m".to_string(),
            beta_formula: "1 / 2".to_string(),
            alpha_formula: "1 / 4 = beta / 2".to_string(),
            beta_val: beta_fast_mid,
            alpha_val: alpha_fast_mid,
            delta_alpha_jet_break: 0.75,
            alpha_post_jet_break: alpha_fast_mid + 0.75,
        },
        ClosureRelationEntry {
            regime_id: "wind_fast_mid".to_string(),
            regime_label: "Wind Fast Cooling (nu_c < nu < nu_m)".to_string(),
            medium: "Wind (k = 2)".to_string(),
            cooling_regime: "Fast".to_string(),
            spectral_segment: "nu_c < nu < nu_m".to_string(),
            beta_formula: "1 / 2".to_string(),
            alpha_formula: "1 / 4 = beta / 2".to_string(),
            beta_val: beta_fast_mid,
            alpha_val: alpha_fast_mid,
            delta_alpha_jet_break: 0.50,
            alpha_post_jet_break: alpha_fast_mid + 0.50,
        },
        ClosureRelationEntry {
            regime_id: "post_jb_spread".to_string(),
            regime_label: "Post Jet-Break Sideways Spreading (nu_m < nu)".to_string(),
            medium: "ISM & Wind".to_string(),
            cooling_regime: "Post-Break".to_string(),
            spectral_segment: "nu > nu_m".to_string(),
            beta_formula: "(p - 1) / 2 or p / 2".to_string(),
            alpha_formula: "p = 2 beta + 1 (or 2 beta)".to_string(),
            beta_val: beta_slow_mid,
            alpha_val: p,
            delta_alpha_jet_break: p - alpha_ism_slow_mid,
            alpha_post_jet_break: p,
        },
    ]
}

/// Build continuous closure-relation loci as a function of $p \in [2.05, 3.0]$ for Tab 3 plotting.
pub fn build_closure_tracks() -> Vec<ClosureTrackPoint> {
    let n = 40usize;
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        let p = 2.05 + (0.95 * (i as f64)) / ((n - 1) as f64);
        out.push(ClosureTrackPoint {
            p,
            beta_slow_opt: 0.5 * (p - 1.0),
            alpha_ism_slow_opt: 0.75 * (p - 1.0),
            alpha_wind_slow_opt: 0.25 * (3.0 * p - 1.0),
            beta_above_nuc: 0.5 * p,
            alpha_above_nuc: 0.25 * (3.0 * p - 2.0),
            alpha_post_jb_edge_ism: 0.75 * p,
            alpha_post_jb_spread: p,
        });
    }
    out
}

/// 14 curated landmark Long & Short GRBs on the Amati ($E_{p,i}$ vs. $E_{\rm iso}$) plane.
pub fn builtin_amati_catalog() -> Vec<AmatiGrbPoint> {
    vec![
        // Long Collapsar GRBs (8)
        AmatiGrbPoint {
            id: "grb221009a".to_string(),
            name: "GRB 221009A (BOAT)".to_string(),
            grb_class: "Long".to_string(),
            redshift: 0.151,
            log10_eiso_erg: 55.00,
            epi_kev: 3040.0,
            has_vhe_tev: true,
            is_off_axis: false,
            reference: "Burns+23; LHAASO+23".to_string(),
        },
        AmatiGrbPoint {
            id: "grb080916c".to_string(),
            name: "GRB 080916C".to_string(),
            grb_class: "Long".to_string(),
            redshift: 4.35,
            log10_eiso_erg: 54.94,
            epi_kev: 2760.0,
            has_vhe_tev: false,
            is_off_axis: false,
            reference: "Abdo+09 (Science)".to_string(),
        },
        AmatiGrbPoint {
            id: "grb990123".to_string(),
            name: "GRB 990123".to_string(),
            grb_class: "Long".to_string(),
            redshift: 1.60,
            log10_eiso_erg: 54.38,
            epi_kev: 2030.0,
            has_vhe_tev: false,
            is_off_axis: false,
            reference: "Amati+02".to_string(),
        },
        AmatiGrbPoint {
            id: "grb130427a".to_string(),
            name: "GRB 130427A".to_string(),
            grb_class: "Long".to_string(),
            redshift: 0.340,
            log10_eiso_erg: 53.91,
            epi_kev: 1410.0,
            has_vhe_tev: false,
            is_off_axis: false,
            reference: "Perley+14; Maselli+14".to_string(),
        },
        AmatiGrbPoint {
            id: "grb180720b".to_string(),
            name: "GRB 180720B (H.E.S.S.)".to_string(),
            grb_class: "Long".to_string(),
            redshift: 0.653,
            log10_eiso_erg: 53.78,
            epi_kev: 1052.0,
            has_vhe_tev: true,
            is_off_axis: false,
            reference: "Abdalla+19 (Nature)".to_string(),
        },
        AmatiGrbPoint {
            id: "grb190114c".to_string(),
            name: "GRB 190114C (MAGIC)".to_string(),
            grb_class: "Long".to_string(),
            redshift: 0.4245,
            log10_eiso_erg: 53.48,
            epi_kev: 1420.0,
            has_vhe_tev: true,
            is_off_axis: false,
            reference: "MAGIC+19 (Nature)".to_string(),
        },
        AmatiGrbPoint {
            id: "grb030329".to_string(),
            name: "GRB 030329 / SN 2003dh".to_string(),
            grb_class: "Long".to_string(),
            redshift: 0.1685,
            log10_eiso_erg: 52.26,
            epi_kev: 79.0,
            has_vhe_tev: false,
            is_off_axis: false,
            reference: "Hjorth+03; Amati+06".to_string(),
        },
        AmatiGrbPoint {
            id: "grb060218".to_string(),
            name: "GRB 060218 / SN 2006aj".to_string(),
            grb_class: "Long".to_string(),
            redshift: 0.0331,
            log10_eiso_erg: 49.73,
            epi_kev: 4.9,
            has_vhe_tev: false,
            is_off_axis: false,
            reference: "Campana+06; Amati+07".to_string(),
        },
        // Short BNS Merger GRBs (6)
        AmatiGrbPoint {
            id: "grb090510".to_string(),
            name: "GRB 090510".to_string(),
            grb_class: "Short".to_string(),
            redshift: 0.903,
            log10_eiso_erg: 52.58,
            epi_kev: 8370.0,
            has_vhe_tev: false,
            is_off_axis: false,
            reference: "Ackermann+10".to_string(),
        },
        AmatiGrbPoint {
            id: "grb211211a".to_string(),
            name: "GRB 211211A (BNS + KN)".to_string(),
            grb_class: "Short".to_string(),
            redshift: 0.076,
            log10_eiso_erg: 51.88,
            epi_kev: 697.0,
            has_vhe_tev: false,
            is_off_axis: false,
            reference: "Rastinejad+22; Troja+22".to_string(),
        },
        AmatiGrbPoint {
            id: "grb061006".to_string(),
            name: "GRB 061006".to_string(),
            grb_class: "Short".to_string(),
            redshift: 0.438,
            log10_eiso_erg: 51.30,
            epi_kev: 955.0,
            has_vhe_tev: false,
            is_off_axis: false,
            reference: "Zhang+09; D'Avanzo+14".to_string(),
        },
        AmatiGrbPoint {
            id: "grb051221a".to_string(),
            name: "GRB 051221A".to_string(),
            grb_class: "Short".to_string(),
            redshift: 0.546,
            log10_eiso_erg: 51.45,
            epi_kev: 622.0,
            has_vhe_tev: false,
            is_off_axis: false,
            reference: "Soderberg+06".to_string(),
        },
        AmatiGrbPoint {
            id: "grb130603b".to_string(),
            name: "GRB 130603B (KN)".to_string(),
            grb_class: "Short".to_string(),
            redshift: 0.356,
            log10_eiso_erg: 51.32,
            epi_kev: 900.0,
            has_vhe_tev: false,
            is_off_axis: false,
            reference: "Tanvir+13; Berger+13".to_string(),
        },
        AmatiGrbPoint {
            id: "grb170817a".to_string(),
            name: "GRB 170817A (GW170817)".to_string(),
            grb_class: "Short".to_string(),
            redshift: 0.0099,
            log10_eiso_erg: 46.72,
            epi_kev: 185.0,
            has_vhe_tev: false,
            is_off_axis: true,
            reference: "Abbott+17; Goldstein+17".to_string(),
        },
    ]
}

/// Digitized VLA 3 GHz (Hallinan+17, Mooley+18, Makhathini+21) and Chandra 1 keV
/// (Troja+17, 19, 20; Hajela+19) observed afterglow points for GW170817 / GRB 170817A.
pub fn builtin_gw170817_obs_points() -> Vec<Gw170817ObsPoint> {
    vec![
        // VLA 3 GHz (mJy)
        Gw170817ObsPoint { t_days: 16.4, band: "Radio 3 GHz".to_string(), freq_hz: NU_RADIO_3GHZ, flux_mjy: 0.0187, flux_err_mjy: 0.0063, instrument: "VLA".to_string() },
        Gw170817ObsPoint { t_days: 31.3, band: "Radio 3 GHz".to_string(), freq_hz: NU_RADIO_3GHZ, flux_mjy: 0.0340, flux_err_mjy: 0.0040, instrument: "VLA".to_string() },
        Gw170817ObsPoint { t_days: 54.4, band: "Radio 3 GHz".to_string(), freq_hz: NU_RADIO_3GHZ, flux_mjy: 0.0480, flux_err_mjy: 0.0060, instrument: "VLA".to_string() },
        Gw170817ObsPoint { t_days: 93.1, band: "Radio 3 GHz".to_string(), freq_hz: NU_RADIO_3GHZ, flux_mjy: 0.0700, flux_err_mjy: 0.0060, instrument: "VLA".to_string() },
        Gw170817ObsPoint { t_days: 115.0, band: "Radio 3 GHz".to_string(), freq_hz: NU_RADIO_3GHZ, flux_mjy: 0.0962, flux_err_mjy: 0.0080, instrument: "VLA".to_string() },
        Gw170817ObsPoint { t_days: 163.0, band: "Radio 3 GHz".to_string(), freq_hz: NU_RADIO_3GHZ, flux_mjy: 0.0973, flux_err_mjy: 0.0110, instrument: "VLA".to_string() },
        Gw170817ObsPoint { t_days: 217.0, band: "Radio 3 GHz".to_string(), freq_hz: NU_RADIO_3GHZ, flux_mjy: 0.0605, flux_err_mjy: 0.0075, instrument: "VLA".to_string() },
        Gw170817ObsPoint { t_days: 294.0, band: "Radio 3 GHz".to_string(), freq_hz: NU_RADIO_3GHZ, flux_mjy: 0.0363, flux_err_mjy: 0.0045, instrument: "VLA".to_string() },
        Gw170817ObsPoint { t_days: 581.0, band: "Radio 3 GHz".to_string(), freq_hz: NU_RADIO_3GHZ, flux_mjy: 0.0089, flux_err_mjy: 0.0022, instrument: "VLA".to_string() },
        // Chandra 1 keV (converted to mJy via 1 keV flux density)
        Gw170817ObsPoint { t_days: 8.9, band: "X-ray 1 keV".to_string(), freq_hz: NU_XRAY_1KEV, flux_mjy: 5.2e-7, flux_err_mjy: 1.6e-7, instrument: "Chandra".to_string() },
        Gw170817ObsPoint { t_days: 15.1, band: "X-ray 1 keV".to_string(), freq_hz: NU_XRAY_1KEV, flux_mjy: 7.4e-7, flux_err_mjy: 1.8e-7, instrument: "Chandra".to_string() },
        Gw170817ObsPoint { t_days: 109.0, band: "X-ray 1 keV".to_string(), freq_hz: NU_XRAY_1KEV, flux_mjy: 3.1e-6, flux_err_mjy: 5.0e-7, instrument: "Chandra".to_string() },
        Gw170817ObsPoint { t_days: 160.0, band: "X-ray 1 keV".to_string(), freq_hz: NU_XRAY_1KEV, flux_mjy: 3.4e-6, flux_err_mjy: 5.5e-7, instrument: "Chandra".to_string() },
        Gw170817ObsPoint { t_days: 260.0, band: "X-ray 1 keV".to_string(), freq_hz: NU_XRAY_1KEV, flux_mjy: 1.5e-6, flux_err_mjy: 3.5e-7, instrument: "Chandra".to_string() },
        Gw170817ObsPoint { t_days: 358.0, band: "X-ray 1 keV".to_string(), freq_hz: NU_XRAY_1KEV, flux_mjy: 7.5e-7, flux_err_mjy: 2.2e-7, instrument: "Chandra".to_string() },
        Gw170817ObsPoint { t_days: 582.0, band: "X-ray 1 keV".to_string(), freq_hz: NU_XRAY_1KEV, flux_mjy: 2.8e-7, flux_err_mjy: 1.0e-7, instrument: "Chandra".to_string() },
    ]
}

/// Multi-band observatory sensitivity floor markers for Tab 2 broadband SED.
pub fn builtin_observatories() -> Vec<ObservatorySensitivity> {
    vec![
        ObservatorySensitivity {
            name: "VLA (1-15 GHz)".to_string(),
            freq_min_hz: 1.0e9,
            freq_max_hz: 1.5e10,
            nu_fnu_limit_cgs: 1.0e-18,
        },
        ObservatorySensitivity {
            name: "ALMA (100-350 GHz)".to_string(),
            freq_min_hz: 9.0e10,
            freq_max_hz: 3.5e11,
            nu_fnu_limit_cgs: 1.0e-16,
        },
        ObservatorySensitivity {
            name: "Rubin LSST (Optical)".to_string(),
            freq_min_hz: 3.0e14,
            freq_max_hz: 9.0e14,
            nu_fnu_limit_cgs: 3.0e-15,
        },
        ObservatorySensitivity {
            name: "Chandra / Swift XRT".to_string(),
            freq_min_hz: 1.0e17,
            freq_max_hz: 2.4e18,
            nu_fnu_limit_cgs: 3.0e-15,
        },
        ObservatorySensitivity {
            name: "Fermi-LAT (GeV)".to_string(),
            freq_min_hz: 2.4e22,
            freq_max_hz: 2.4e25,
            nu_fnu_limit_cgs: 1.0e-10,
        },
        ObservatorySensitivity {
            name: "CTA / LHAASO (TeV)".to_string(),
            freq_min_hz: 2.4e25,
            freq_max_hz: 2.4e27,
            nu_fnu_limit_cgs: 3.0e-12,
        },
    ]
}

pub fn grb_bibtex_refs() -> Vec<GrbBibtexRef> {
    vec![
        GrbBibtexRef {
            key: "Blandford1976".to_string(),
            citation: "Blandford & McKee (1976, Phys. Fluids 19, 1130) — Self-similar relativistic blastwave".to_string(),
            bibtex: "@ARTICLE{Blandford1976,\n  author = {{Blandford}, R.~D. and {McKee}, C.~F.},\n  title = \"{Fluid dynamics of relativistic blast waves}\",\n  journal = {Physics of Fluids},\n  year = 1976,\n  volume = {19},\n  pages = {1130-1138},\n  doi = {10.1063/1.861619}\n}".to_string(),
        },
        GrbBibtexRef {
            key: "Sari1998".to_string(),
            citation: "Sari, Piran & Narayan (1998, ApJ 497, L17) — Synchrotron spectra & light curves of GRB afterglows".to_string(),
            bibtex: "@ARTICLE{Sari1998,\n  author = {{Sari}, Re'em and {Piran}, Tsvi and {Narayan}, Ramesh},\n  title = \"{Spectra and Light Curves of Gamma-Ray Burst Afterglows}\",\n  journal = {\\apjl},\n  year = 1998,\n  volume = {497},\n  pages = {L17-L20},\n  doi = {10.1086/311269}\n}".to_string(),
        },
        GrbBibtexRef {
            key: "Granot2002".to_string(),
            citation: "Granot & Sari (2002, ApJ 568, 820) — Shape of spectral breaks in GRB afterglows (ISM & Wind)".to_string(),
            bibtex: "@ARTICLE{Granot2002,\n  author = {{Granot}, Jonathan and {Sari}, Re'em},\n  title = \"{The Shape of Spectral Breaks in Gamma-Ray Burst Afterglows}\",\n  journal = {\\apj},\n  year = 2002,\n  volume = {568},\n  pages = {820-829},\n  doi = {10.1086/338966}\n}".to_string(),
        },
        GrbBibtexRef {
            key: "Amati2002".to_string(),
            citation: "Amati et al. (2002, A&A 390, 81) — Intrinsic spectra and E_p,i - E_iso relation".to_string(),
            bibtex: "@ARTICLE{Amati2002,\n  author = {{Amati}, L. and others},\n  title = \"{Intrinsic spectra and energetics of BeppoSAX Gamma-Ray Bursts with known redshifts}\",\n  journal = {\\aap},\n  year = 2002,\n  volume = {390},\n  pages = {81-89},\n  doi = {10.1051/0004-6361:20020722}\n}".to_string(),
        },
        GrbBibtexRef {
            key: "Abbott2017".to_string(),
            citation: "Abbott et al. (2017, ApJL 848, L12) — Multi-messenger observations of GW170817 / GRB 170817A".to_string(),
            bibtex: "@ARTICLE{Abbott2017,\n  author = {{Abbott}, B.~P. and others},\n  title = \"{Multi-messenger Observations of a Binary Neutron Star Merger}\",\n  journal = {\\apjl},\n  year = 2017,\n  volume = {848},\n  pages = {L12},\n  doi = {10.3847/2041-8213/aa91c9}\n}".to_string(),
        },
        GrbBibtexRef {
            key: "Mooley2018".to_string(),
            citation: "Mooley et al. (2018, Nature 561, 355) — Superluminal motion & structured jet in GW170817".to_string(),
            bibtex: "@ARTICLE{Mooley2018,\n  author = {{Mooley}, K.~P. and others},\n  title = \"{Superluminal motion of a relativistic jet in the neutron-star merger GW170817}\",\n  journal = {\\nat},\n  year = 2018,\n  volume = {561},\n  pages = {355-359},\n  doi = {10.1038/s41586-018-0486-3}\n}".to_string(),
        },
        GrbBibtexRef {
            key: "Troja2019".to_string(),
            citation: "Troja et al. (2019, MNRAS 489, 1919) — Year-long X-ray/radio monitoring of GRB 170817A".to_string(),
            bibtex: "@ARTICLE{Troja2019,\n  author = {{Troja}, E. and others},\n  title = \"{A year in the life of GW 170817: the rise and fall of a structured jet from a binary neutron star merger}\",\n  journal = {\\mnras},\n  year = 2019,\n  volume = {489},\n  pages = {1919-1926},\n  doi = {10.1093/mnras/stz2248}\n}".to_string(),
        },
        GrbBibtexRef {
            key: "MAGIC2019".to_string(),
            citation: "MAGIC Collaboration (2019, Nature 575, 455) — Teraelectronvolt SSC emission from GRB 190114C".to_string(),
            bibtex: "@ARTICLE{MAGIC2019,\n  author = {{MAGIC Collaboration} and others},\n  title = \"{Teraelectronvolt emission from the gamma-ray burst GRB 190114C}\",\n  journal = {\\nat},\n  year = 2019,\n  volume = {575},\n  pages = {455-458},\n  doi = {10.1038/s41586-019-1750-x}\n}".to_string(),
        },
        GrbBibtexRef {
            key: "Burns2023".to_string(),
            citation: "Burns et al. (2023, ApJL 946, L31) — GRB 221009A: The BOAT (Brightest of All Time)".to_string(),
            bibtex: "@ARTICLE{Burns2023,\n  author = {{Burns}, Eric and others},\n  title = \"{GRB 221009A: The Boat}\",\n  journal = {\\apjl},\n  year = 2023,\n  volume = {946},\n  pages = {L31},\n  doi = {10.3847/2041-8213/acc39c}\n}".to_string(),
        },
    ]
}

pub fn get_grb_benchmarks() -> GrbBenchmarksBundle {
    GrbBenchmarksBundle {
        presets: GrbPreset::ALL.iter().map(|p| p.spec()).collect(),
        amati_catalog: builtin_amati_catalog(),
        gw170817_obs_points: builtin_gw170817_obs_points(),
        observatories: builtin_observatories(),
        bibtex_refs: grb_bibtex_refs(),
    }
}

// ---------------------------------------------------------------------------
// Main Analysis Pipeline
// ---------------------------------------------------------------------------

/// Compute compact scorecard row for a given preset (fast path for all 5 presets).
fn compute_benchmark_row(preset: GrbPreset) -> GrbBenchmarkRow {
    let spec = preset.spec();
    let req = GrbAfterglowRequest::from_preset(preset);
    let d_l_mpc = grb_luminosity_distance_mpc(req.redshift);
    let ek_iso = 10.0_f64.powf(req.log10_ek_iso_erg);
    let n_val = 10.0_f64.powf(req.log10_n0_or_astar);
    let eps_e = 10.0_f64.powf(req.log10_eps_e);
    let eps_b = 10.0_f64.powf(req.log10_eps_b);
    let fb = beaming_factor_fb(req.theta_j_deg, req.jet_structure);
    let log10_e_true = (ek_iso * fb).log10();
    let t_jet_days = jet_break_time_days(ek_iso, n_val, req.medium_kind, req.theta_j_deg, req.redshift);

    let st_1d = compute_synchrotron_state(
        ek_iso,
        n_val,
        req.medium_kind,
        req.electron_p,
        eps_e,
        eps_b,
        req.gamma_0,
        req.redshift,
        d_l_mpc,
        1.0,
    );

    // Coarse 28-point log time scan from 1e-2 to 1e3 days reusing one StructuredJetGrid
    let grid = StructuredJetGrid::new(&req, d_l_mpc);
    let bands = [NU_RADIO_3GHZ, NU_XRAY_1KEV];
    let mut syn_buf = Vec::with_capacity(2);
    let mut ssc_buf = Vec::with_capacity(2);
    let mut best_t_radio = 1.0_f64;
    let mut best_f_radio = 0.0_f64;
    let mut best_f_xray = 0.0_f64;
    for i in 0..28 {
        let log_t = -2.0 + (5.0 * (i as f64)) / 27.0;
        let t = 10.0_f64.powf(log_t);
        grid.integrate_into(t, &bands, &mut syn_buf, &mut ssc_buf);
        if syn_buf[0] > best_f_radio {
            best_f_radio = syn_buf[0];
            best_t_radio = t;
        }
        if syn_buf[1] > best_f_xray {
            best_f_xray = syn_buf[1];
        }
    }

    let peak_xray_cgs = best_f_xray * MJY_TO_CGS * NU_XRAY_1KEV;

    GrbBenchmarkRow {
        preset_id: spec.id,
        name: spec.short_label,
        grb_class: spec.grb_class,
        medium: match spec.medium_kind {
            MediumKind::Ism => "ISM (k=0)".to_string(),
            MediumKind::Wind => "Wind (k=2)".to_string(),
        },
        redshift: spec.redshift,
        d_l_mpc,
        log10_ek_iso_erg: spec.log10_ek_iso_erg,
        log10_e_true_erg: log10_e_true,
        theta_j_deg: spec.theta_j_deg,
        theta_v_deg: spec.theta_v_deg,
        t_jet_days,
        t_peak_radio_days: best_t_radio,
        peak_radio_mjy: best_f_radio,
        peak_xray_cgs,
        compton_y_1d: st_1d.compton_y,
        reference: spec.reference,
    }
}

/// Execute complete Wave 63A GRB Relativistic Structured-Jet & Synchrotron Closure Analysis.
pub fn analyze_grb_afterglow(raw_req: &GrbAfterglowRequest) -> GrbAfterglowResult {
    let t0 = Instant::now();
    let req = raw_req.sanitized();
    let spec = req.preset.spec();

    let ek_iso = 10.0_f64.powf(req.log10_ek_iso_erg);
    let n_val = 10.0_f64.powf(req.log10_n0_or_astar);
    let eps_e = 10.0_f64.powf(req.log10_eps_e);
    let eps_b = 10.0_f64.powf(req.log10_eps_b);
    let d_l_mpc = grb_luminosity_distance_mpc(req.redshift);

    let fb = beaming_factor_fb(req.theta_j_deg, req.jet_structure);
    let log10_e_true_erg = (ek_iso * fb).log10();
    let t_dec_days = deceleration_time_days(ek_iso, n_val, req.medium_kind, req.gamma_0, req.redshift);
    let t_jet_days = jet_break_time_days(ek_iso, n_val, req.medium_kind, req.theta_j_deg, req.redshift);
    let t_nr_days = non_relativistic_time_days(ek_iso, n_val, req.medium_kind, req.redshift);
    let delta_alpha_jet_break = match req.medium_kind {
        MediumKind::Ism => 0.75,
        MediumKind::Wind => 0.50,
    };

    // 1. Multi-band light curves from 10^-2 to 10^3 days (80 log-spaced epochs)
    let n_time = 80usize;
    let lc_freqs = [
        NU_RADIO_3GHZ,
        NU_SUBMM_100GHZ,
        NU_OPTICAL_R,
        NU_XRAY_1KEV,
        NU_GEV_1GEV,
        NU_VHE_1TEV,
    ];
    let jet_grid = StructuredJetGrid::new(&req, d_l_mpc);
    let already_on_axis = req.theta_v_deg.to_radians().sin().abs() < 1.0e-12;
    let on_axis_grid = if already_on_axis {
        None
    } else {
        let mut on_axis_req = req.clone();
        on_axis_req.theta_v_deg = 0.0;
        Some(StructuredJetGrid::new(&on_axis_req, d_l_mpc))
    };
    let core_precomp = SynchrotronRingPrecomp::new(
        ek_iso,
        n_val,
        req.medium_kind,
        req.electron_p,
        eps_e,
        eps_b,
        req.gamma_0,
        req.redshift,
        d_l_mpc,
    );

    let mut syn_buf = Vec::with_capacity(lc_freqs.len());
    let mut ssc_buf = Vec::with_capacity(lc_freqs.len());
    let mut syn_on_buf = Vec::with_capacity(1);
    let mut ssc_on_buf = Vec::with_capacity(1);

    let mut light_curves = Vec::with_capacity(n_time);
    let mut t_peak_radio_days = 1.0_f64;
    let mut peak_radio_3ghz_mjy = 0.0_f64;
    let mut peak_xray_1kev_mjy = 0.0_f64;

    let d_ln_t_lc = (5.0 * std::f64::consts::LN_10) / ((n_time - 1) as f64);
    let ln_t_lc_0 = -2.0 * std::f64::consts::LN_10;
    for i in 0..n_time {
        let t_days = (ln_t_lc_0 + (i as f64) * d_ln_t_lc).exp();

        jet_grid.integrate_into(t_days, &lc_freqs, &mut syn_buf, &mut ssc_buf);
        let f_radio_on_axis_mjy = if let Some(ref oa_grid) = on_axis_grid {
            oa_grid.integrate_into(t_days, &[NU_RADIO_3GHZ], &mut syn_on_buf, &mut ssc_on_buf);
            syn_on_buf[0]
        } else {
            syn_buf[0]
        };
        let st_core = core_precomp.eval(t_days);

        let f_gev = syn_buf[4] + ssc_buf[4];
        let f_tev = syn_buf[5] + ssc_buf[5];

        if syn_buf[0] > peak_radio_3ghz_mjy {
            peak_radio_3ghz_mjy = syn_buf[0];
            t_peak_radio_days = t_days;
        }
        if syn_buf[3] > peak_xray_1kev_mjy {
            peak_xray_1kev_mjy = syn_buf[3];
        }

        light_curves.push(GrbLightCurvePoint {
            t_days,
            f_radio_3ghz_mjy: syn_buf[0],
            f_submm_100ghz_mjy: syn_buf[1],
            f_optical_r_mjy: syn_buf[2],
            f_xray_1kev_mjy: syn_buf[3],
            f_gev_1gev_mjy: f_gev,
            f_tev_1tev_mjy: f_tev,
            f_radio_on_axis_mjy,
            gamma_core: st_core.gamma,
            nu_a_hz: st_core.nu_a_hz,
            nu_m_hz: st_core.nu_m_hz,
            nu_c_hz: st_core.nu_c_hz,
            compton_y: st_core.compton_y,
        });
    }

    // Measure late-time radio slope around [1.8 * t_peak, 4.0 * t_peak] (or [100d, 600d])
    let t_s1 = (t_peak_radio_days * 1.6).clamp(1.0, 400.0);
    let t_s2 = (t_s1 * 2.5).min(950.0);
    jet_grid.integrate_into(t_s1, &[NU_RADIO_3GHZ], &mut syn_buf, &mut ssc_buf);
    let fs1_0 = syn_buf[0];
    jet_grid.integrate_into(t_s2, &[NU_RADIO_3GHZ], &mut syn_buf, &mut ssc_buf);
    let fs2_0 = syn_buf[0];
    let alpha_late_radio = -(fs2_0.max(1e-35).ln() - fs1_0.max(1e-35).ln()) / (t_s2 / t_s1).ln();

    // 2. Structured Jet Angular Profile (theta from 0 to max(5*theta_j, theta_v + 8 deg))
    let n_ang = 64usize;
    let th_plot_max_deg = (req.theta_j_deg * 5.0).max(req.theta_v_deg + 8.0).min(65.0);
    let th_c_rad = req.theta_j_deg.to_radians();
    let th_v_rad = req.theta_v_deg.to_radians();
    let mut jet_profile = Vec::with_capacity(n_ang);
    for i in 0..n_ang {
        let th_deg = (th_plot_max_deg * (i as f64)) / ((n_ang - 1) as f64);
        let th_rad = th_deg.to_radians();
        let (e_th, g0_th) = jet_angular_energy_and_gamma0(
            th_rad,
            th_c_rad,
            ek_iso,
            req.gamma_0,
            req.jet_structure,
        );
        let alpha_los = (th_v_rad - th_rad).abs();
        let g_sed = blastwave_gamma_at_time(
            e_th,
            n_val,
            req.medium_kind,
            g0_th,
            req.redshift,
            req.sed_epoch_days,
        );
        let b_sed = (1.0 - 1.0 / (g_sed * g_sed)).max(0.0).sqrt();
        let dop_sed = 1.0 / (g_sed * one_minus_beta_cos(g_sed, b_sed, alpha_los));

        let g_pk = blastwave_gamma_at_time(
            e_th,
            n_val,
            req.medium_kind,
            g0_th,
            req.redshift,
            t_peak_radio_days,
        );
        let b_pk = (1.0 - 1.0 / (g_pk * g_pk)).max(0.0).sqrt();
        let dop_pk = 1.0 / (g_pk * one_minus_beta_cos(g_pk, b_pk, alpha_los));

        jet_profile.push(JetAngularPoint {
            theta_deg: th_deg,
            e_iso_erg: e_th,
            e_norm: (e_th / ek_iso).clamp(0.0, 1.0),
            gamma_0_theta: g0_th,
            doppler_at_sed_epoch: dop_sed,
            doppler_at_peak: dop_pk,
        });
    }

    // 3. Broadband Synchrotron + SSC SED at sed_epoch_days across 10^9 to 10^27 Hz (160 log points)
    let st_sed = core_precomp.eval(req.sed_epoch_days);
    let n_sed = 160usize;

    // Use structured-jet normalization ratio at optical r-band to scale the full SED consistently
    // for off-axis observers while preserving the exact spectral breaks & SSC/Synchrotron ratio!
    jet_grid.integrate_into(
        req.sed_epoch_days,
        &[NU_OPTICAL_R, NU_XRAY_1KEV],
        &mut syn_buf,
        &mut ssc_buf,
    );
    let syn_sed_pre = SynchrotronPatchPrecomp::new(&st_sed, req.electron_p);
    let syn_opt_sph = syn_sed_pre.eval_fnu_mjy(NU_OPTICAL_R);
    let off_axis_sed_scale = (syn_buf[0] / syn_opt_sph.max(1.0e-35)).clamp(1.0e-9, 10.0);

    let ssc_sed_pre = SscPatchPrecomp::new_with_syn(&st_sed, &syn_sed_pre, req.electron_p, req.redshift);
    let ebl_z_fac = jet_grid.ebl_z_fac;
    let ln_nu_0 = 9.0 * std::f64::consts::LN_10;
    let d_ln_nu_sed = (18.0 * std::f64::consts::LN_10) / ((n_sed - 1) as f64);
    let mut sed = Vec::with_capacity(n_sed);
    for i in 0..n_sed {
        let nu = (ln_nu_0 + (i as f64) * d_ln_nu_sed).exp();
        let f_syn = (syn_sed_pre.eval_fnu_mjy(nu) * off_axis_sed_scale).max(1.0e-35);
        let (f_ssc_intr_raw, f_ssc_obs_raw, tau) = match ssc_sed_pre {
            Some(ref pre) => {
                let nu_clamped = nu.max(1.0e12);
                let intr = pre.intrinsic_fnu_mjy(nu_clamped);
                let tau = ebl_optical_depth_with_z_factor(nu_clamped, ebl_z_fac);
                let obs = if tau > 0.0 {
                    (intr * (-tau).exp()).max(1.0e-35)
                } else {
                    intr.max(1.0e-35)
                };
                (intr, obs, tau)
            }
            None => (1.0e-35, 1.0e-35, 0.0),
        };
        let f_ssc_intr = (f_ssc_intr_raw * off_axis_sed_scale).max(1.0e-35);
        let f_ssc_obs = (f_ssc_obs_raw * off_axis_sed_scale).max(1.0e-35);
        let f_tot = f_syn + f_ssc_obs;
        let nu_mjy = nu * MJY_TO_CGS;

        sed.push(GrbSedPoint {
            freq_hz: nu,
            f_nu_syn_mjy: f_syn,
            f_nu_ssc_mjy: f_ssc_obs,
            f_nu_total_mjy: f_tot,
            nu_fnu_syn_cgs: (nu_mjy * f_syn).max(1.0e-40),
            nu_fnu_ssc_intrinsic_cgs: (nu_mjy * f_ssc_intr).max(1.0e-40),
            nu_fnu_ssc_obs_cgs: (nu_mjy * f_ssc_obs).max(1.0e-40),
            nu_fnu_total_obs_cgs: (nu_mjy * f_tot).max(1.0e-40),
            ebl_tau: tau,
        });
    }

    // 4. Local temporal (alpha) and spectral (beta) indices at sed_epoch_days for X-ray & Optical
    let t_a = (req.sed_epoch_days * 0.92).max(1.0e-4);
    let t_b = req.sed_epoch_days * 1.08;
    let probe_freqs = [
        NU_OPTICAL_R * 0.9,
        NU_OPTICAL_R * 1.1,
        NU_XRAY_1KEV * 0.9,
        NU_XRAY_1KEV * 1.1,
    ];
    jet_grid.integrate_into(t_a, &probe_freqs, &mut syn_buf, &mut ssc_buf);
    let fa = [syn_buf[0], syn_buf[1], syn_buf[2], syn_buf[3]];
    jet_grid.integrate_into(t_b, &probe_freqs, &mut syn_buf, &mut ssc_buf);
    let fb_t = [syn_buf[0], syn_buf[1], syn_buf[2], syn_buf[3]];
    let d_ln_t = (t_b / t_a).ln();
    let d_ln_nu = (1.1_f64 / 0.9_f64).ln();

    let alpha_opt_sed = -((fb_t[0] + fb_t[1]).max(1e-35).ln() - (fa[0] + fa[1]).max(1e-35).ln()) / d_ln_t;
    let beta_opt_sed = -(fa[1].max(1e-35).ln() - fa[0].max(1e-35).ln()) / d_ln_nu;
    let alpha_xray_sed = -((fb_t[2] + fb_t[3]).max(1e-35).ln() - (fa[2] + fa[3]).max(1e-35).ln()) / d_ln_t;
    let beta_xray_sed = -(fa[3].max(1e-35).ln() - fa[2].max(1e-35).ln()) / d_ln_nu;

    static BENCHMARK_SCORECARD_CACHE: OnceLock<Vec<GrbBenchmarkRow>> = OnceLock::new();
    let benchmark_scorecard: Vec<GrbBenchmarkRow> = BENCHMARK_SCORECARD_CACHE
        .get_or_init(|| {
            GrbPreset::ALL
                .iter()
                .map(|&p| compute_benchmark_row(p))
                .collect()
        })
        .clone();

    GrbAfterglowResult {
        preset_id: spec.id,
        preset_name: spec.name,
        grb_class: spec.grb_class,
        medium_kind: req.medium_kind,
        medium_label: req.medium_kind.label().to_string(),
        density_k: req.medium_kind.density_k(),
        jet_structure: req.jet_structure,
        jet_structure_label: req.jet_structure.label().to_string(),
        log10_ek_iso_erg: req.log10_ek_iso_erg,
        log10_n0_or_astar: req.log10_n0_or_astar,
        electron_p: req.electron_p,
        eps_e,
        eps_b,
        theta_j_deg: req.theta_j_deg,
        theta_v_deg: req.theta_v_deg,
        gamma_0: req.gamma_0,
        redshift: req.redshift,
        d_l_mpc,
        sed_epoch_days: req.sed_epoch_days,
        beaming_factor_fb: fb,
        log10_e_true_erg,
        t_dec_days,
        t_jet_days,
        t_nr_days,
        t_peak_radio_days,
        peak_radio_3ghz_mjy,
        peak_xray_1kev_mjy,
        gamma_at_sed_epoch: st_sed.gamma,
        nu_a_at_sed_hz: st_sed.nu_a_hz,
        nu_m_at_sed_hz: st_sed.nu_m_hz,
        nu_c_at_sed_hz: st_sed.nu_c_hz,
        cooling_regime_at_sed: if st_sed.fast_cooling {
            "Fast Cooling (nu_c < nu_m)".to_string()
        } else {
            "Slow Cooling (nu_m < nu_c)".to_string()
        },
        compton_y_at_sed: st_sed.compton_y,
        delta_alpha_jet_break,
        alpha_xray_sed,
        beta_xray_sed,
        alpha_opt_sed,
        beta_opt_sed,
        alpha_late_radio,
        active_prompt_log10_eiso: spec.prompt_log10_eiso_erg,
        active_prompt_epi_kev: spec.prompt_epi_kev,
        light_curves,
        jet_profile,
        sed,
        observatories: builtin_observatories(),
        closure_table: build_closure_table(req.electron_p),
        closure_tracks: build_closure_tracks(),
        amati_catalog: builtin_amati_catalog(),
        gw170817_obs_points: builtin_gw170817_obs_points(),
        benchmark_scorecard,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

// ---------------------------------------------------------------------------
// Publication Exporters: RFC-4180 CSV, ApJ deluxetable* LaTeX, ADS BibTeX
// ---------------------------------------------------------------------------

pub fn format_grb_csv(res: &GrbAfterglowResult) -> String {
    let mut out = String::with_capacity(8192);
    out.push_str("# Cosmic Gas Studio - GRB Relativistic Structured-Jet Afterglow Light Curves\n");
    let _ = writeln!(
        out,
        "# Preset: {} | Medium: {} | Structure: {} | z={:.4} (dL={:.2} Mpc)",
        res.preset_name, res.medium_label, res.jet_structure_label, res.redshift, res.d_l_mpc
    );
    let _ = writeln!(
        out,
        "# log10(E_K,iso)={:.2} erg | log10(E_true)={:.2} erg | theta_j={:.2} deg | theta_v={:.2} deg | p={:.2} | t_jet={:.3} d",
        res.log10_ek_iso_erg, res.log10_e_true_erg, res.theta_j_deg, res.theta_v_deg, res.electron_p, res.t_jet_days
    );
    out.push_str(
        "t_days,f_radio_3ghz_mjy,f_submm_100ghz_mjy,f_optical_r_mjy,f_xray_1kev_mjy,f_gev_1gev_mjy,f_tev_1tev_mjy,gamma_core,nu_a_hz,nu_m_hz,nu_c_hz,compton_y\n",
    );
    for pt in &res.light_curves {
        let _ = writeln!(
            out,
            "{:.6e},{:.6e},{:.6e},{:.6e},{:.6e},{:.6e},{:.6e},{:.5},{:.6e},{:.6e},{:.6e},{:.5}",
            pt.t_days,
            pt.f_radio_3ghz_mjy,
            pt.f_submm_100ghz_mjy,
            pt.f_optical_r_mjy,
            pt.f_xray_1kev_mjy,
            pt.f_gev_1gev_mjy,
            pt.f_tev_1tev_mjy,
            pt.gamma_core,
            pt.nu_a_hz,
            pt.nu_m_hz,
            pt.nu_c_hz,
            pt.compton_y
        );
    }
    out
}

fn latex_escape(s: &str) -> String {
    s.replace('\\', "\\textbackslash{}")
        .replace('&', "\\&")
        .replace('%', "\\%")
        .replace('_', "\\_")
}

pub fn format_grb_apj_latex(res: &GrbAfterglowResult) -> String {
    let mut out = String::with_capacity(4096);
    out.push_str("\\begin{deluxetable*}{lcccccccccc}\n");
    out.push_str("\\tablecaption{Relativistic GRB Structured-Jet Afterglow Benchmarks & Energetics Budget\\label{tab:grb_afterglow}}\n");
    out.push_str("\\tablehead{\n");
    out.push_str("  \\colhead{GRB Target} & \\colhead{Class} & \\colhead{Medium} & \\colhead{$z$} & \\colhead{$d_L$} & ");
    out.push_str("\\colhead{$\\log_{10} E_{K,\\mathrm{iso}}$} & \\colhead{$\\log_{10} E_{\\mathrm{true}}$} & ");
    out.push_str("\\colhead{$\\theta_j / \\theta_v$} & \\colhead{$t_j$} & \\colhead{$t_{\\mathrm{peak,3\\,GHz}}$} & \\colhead{$Y_{\\mathrm{IC}}(1\\,\\mathrm{d})$} \\\\\n");
    out.push_str("  \\colhead{} & \\colhead{} & \\colhead{} & \\colhead{} & \\colhead{(Mpc)} & ");
    out.push_str("\\colhead{(erg)} & \\colhead{(erg)} & \\colhead{(deg)} & \\colhead{(d)} & \\colhead{(d)} & \\colhead{}\n");
    out.push_str("}\n\\startdata\n");
    for row in &res.benchmark_scorecard {
        let _ = writeln!(
            out,
            "{} & {} & {} & {:.4} & {:.1} & {:.2} & {:.2} & {:.1} / {:.1} & {:.2} & {:.2} & {:.2} \\\\",
            latex_escape(&row.name),
            latex_escape(&row.grb_class),
            latex_escape(&row.medium),
            row.redshift,
            row.d_l_mpc,
            row.log10_ek_iso_erg,
            row.log10_e_true_erg,
            row.theta_j_deg,
            row.theta_v_deg,
            row.t_jet_days,
            row.t_peak_radio_days,
            row.compton_y_1d
        );
    }
    out.push_str("\\enddata\n");
    let _ = writeln!(
        out,
        "\\tablecomments{{Active model: {} ($p={:.2}$, $\\epsilon_e={:.3}$, $\\epsilon_B={:.1e}$, $\\Gamma_0={:.0}$, $\\Delta\\alpha_{{\\mathrm{{jb}}}}={:.2}$). Computed via Blandford--McKee blastwave dynamics and concentric-ring EATS relativistic Doppler integration in Cosmic Gas Studio.}}",
        latex_escape(&res.preset_name),
        res.electron_p,
        res.eps_e,
        res.eps_b,
        res.gamma_0,
        res.delta_alpha_jet_break
    );
    out.push_str("\\end{deluxetable*}\n");
    out
}

pub fn format_grb_bibtex() -> String {
    grb_bibtex_refs()
        .into_iter()
        .map(|r| r.bibtex)
        .collect::<Vec<_>>()
        .join("\n\n")
}

// ---------------------------------------------------------------------------
// Unit Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_on_axis_ism_slow_cooling_closure_slope() {
        // On-axis wide jet in ISM slow-cooling regime (nu_m < nu_opt < nu_c) well before t_j
        let p = 2.30;
        let req = GrbAfterglowRequest {
            preset: GrbPreset::Grb221009aBoat,
            medium_kind: MediumKind::Ism,
            jet_structure: JetStructureKind::TopHat,
            log10_ek_iso_erg: 53.0,
            log10_n0_or_astar: 0.0,
            electron_p: p,
            log10_eps_e: -1.0,
            log10_eps_b: -3.0,
            theta_j_deg: 18.0, // wide jet -> t_j >> 1 day
            theta_v_deg: 0.0,
            gamma_0: 400.0,
            redshift: 0.5,
            sed_epoch_days: 0.3,
        };
        let d_l = grb_luminosity_distance_mpc(req.redshift);
        let t1 = 0.2;
        let t2 = 0.8;
        let (f1, _) = integrate_structured_jet_fluxes(&req, d_l, t1, &[NU_OPTICAL_R]);
        let (f2, _) = integrate_structured_jet_fluxes(&req, d_l, t2, &[NU_OPTICAL_R]);

        // Verify on-axis decays monotonically
        assert!(f2[0] < f1[0], "On-axis flux must decay monotonically");
        let alpha_meas = -(f2[0].ln() - f1[0].ln()) / (t2 / t1).ln();
        let alpha_expected = 0.75 * (p - 1.0); // 0.975
        let rel_err = (alpha_meas - alpha_expected).abs() / alpha_expected;
        assert!(
            rel_err < 0.15,
            "On-axis ISM slow-cooling alpha={alpha_meas:.3} differs from 3(p-1)/4={alpha_expected:.3} by {:.1}%",
            rel_err * 100.0
        );
    }

    #[test]
    fn test_off_axis_gw170817_rises_to_peak_then_decays_steeply() {
        let req = GrbAfterglowRequest::from_preset(GrbPreset::Grb170817aGw);
        let res = analyze_grb_afterglow(&req);

        assert!(
            res.t_peak_radio_days >= 80.0 && res.t_peak_radio_days <= 260.0,
            "GW170817 off-axis 3 GHz peak time t_peak = {:.1} d outside [80, 260] d",
            res.t_peak_radio_days
        );

        let f_early = res
            .light_curves
            .iter()
            .find(|pt| pt.t_days >= 15.0)
            .unwrap()
            .f_radio_3ghz_mjy;
        let f_late = res.light_curves.last().unwrap().f_radio_3ghz_mjy;
        assert!(
            res.peak_radio_3ghz_mjy > f_early * 2.0,
            "Off-axis GW170817 must rise substantially from 15 d ({f_early:.3e}) to peak ({:.3e})",
            res.peak_radio_3ghz_mjy
        );
        assert!(
            f_late < res.peak_radio_3ghz_mjy * 0.15,
            "Off-axis GW170817 must decay steeply after peak (peak={:.3e}, late={f_late:.3e})",
            res.peak_radio_3ghz_mjy
        );
        assert!(
            res.alpha_late_radio > 1.4,
            "Post-peak GW170817 decay slope alpha={:.2} should be steep (> 1.4)",
            res.alpha_late_radio
        );
    }

    #[test]
    fn test_ek_iso_scales_peak_flux_monotonically() {
        let mut prev_peak = 0.0_f64;
        for log_e in [50.0, 51.5, 53.0, 54.5] {
            let mut req = GrbAfterglowRequest::from_preset(GrbPreset::Grb221009aBoat);
            req.log10_ek_iso_erg = log_e;
            let res = analyze_grb_afterglow(&req);
            assert!(
                res.peak_radio_3ghz_mjy > prev_peak,
                "Peak radio flux must increase monotonically with E_K,iso (logE={log_e}: {} <= {prev_peak})",
                res.peak_radio_3ghz_mjy
            );
            prev_peak = res.peak_radio_3ghz_mjy;
        }
    }

    #[test]
    fn test_jet_break_steepens_late_time_slope() {
        let mut req = GrbAfterglowRequest::from_preset(GrbPreset::Grb221009aBoat);
        req.jet_structure = JetStructureKind::TopHat;
        req.theta_j_deg = 2.0;
        req.theta_v_deg = 0.0;
        let d_l = grb_luminosity_distance_mpc(req.redshift);
        let ek = 10.0_f64.powf(req.log10_ek_iso_erg);
        let n0 = 10.0_f64.powf(req.log10_n0_or_astar);
        let t_j = jet_break_time_days(ek, n0, req.medium_kind, req.theta_j_deg, req.redshift);

        let (f_pre1, _) = integrate_structured_jet_fluxes(&req, d_l, t_j * 0.10, &[NU_OPTICAL_R]);
        let (f_pre2, _) = integrate_structured_jet_fluxes(&req, d_l, t_j * 0.30, &[NU_OPTICAL_R]);
        let (f_post1, _) = integrate_structured_jet_fluxes(&req, d_l, t_j * 3.0, &[NU_OPTICAL_R]);
        let (f_post2, _) = integrate_structured_jet_fluxes(&req, d_l, t_j * 9.0, &[NU_OPTICAL_R]);

        let alpha_pre = -(f_pre2[0].ln() - f_pre1[0].ln()) / (3.0_f64).ln();
        let alpha_post = -(f_post2[0].ln() - f_post1[0].ln()) / (3.0_f64).ln();
        assert!(
            alpha_post > alpha_pre + 0.45,
            "Post-break slope ({alpha_post:.3}) must be significantly steeper than pre-break ({alpha_pre:.3}) around t_j={t_j:.3} d"
        );
    }

    #[test]
    fn test_wind_decays_steeper_than_ism_slow_cooling() {
        let ism_req = GrbAfterglowRequest {
            preset: GrbPreset::Grb130427a,
            medium_kind: MediumKind::Ism,
            jet_structure: JetStructureKind::TopHat,
            log10_ek_iso_erg: 53.5,
            log10_n0_or_astar: -1.0,
            electron_p: 2.25,
            log10_eps_e: -1.0,
            log10_eps_b: -3.0,
            theta_j_deg: 20.0,
            theta_v_deg: 0.0,
            gamma_0: 400.0,
            redshift: 0.34,
            sed_epoch_days: 0.5,
        };
        let mut wind_req = ism_req.clone();
        wind_req.medium_kind = MediumKind::Wind;
        wind_req.log10_n0_or_astar = -1.5;

        let d_l = grb_luminosity_distance_mpc(ism_req.redshift);
        let t1 = 0.25;
        let t2 = 1.0;

        let (i1, _) = integrate_structured_jet_fluxes(&ism_req, d_l, t1, &[NU_OPTICAL_R]);
        let (i2, _) = integrate_structured_jet_fluxes(&ism_req, d_l, t2, &[NU_OPTICAL_R]);
        let (w1, _) = integrate_structured_jet_fluxes(&wind_req, d_l, t1, &[NU_OPTICAL_R]);
        let (w2, _) = integrate_structured_jet_fluxes(&wind_req, d_l, t2, &[NU_OPTICAL_R]);

        let alpha_ism = -(i2[0].ln() - i1[0].ln()) / (t2 / t1).ln();
        let alpha_wind = -(w2[0].ln() - w1[0].ln()) / (t2 / t1).ln();
        assert!(
            alpha_wind > alpha_ism + 0.35,
            "Wind slow-cooling alpha ({alpha_wind:.3}) must be steeper than ISM ({alpha_ism:.3})"
        );
    }

    #[test]
    fn test_all_presets_and_exporters_finite_nan_free() {
        for preset in GrbPreset::ALL {
            let req = GrbAfterglowRequest::from_preset(preset);
            let res = analyze_grb_afterglow(&req);

            assert_eq!(res.light_curves.len(), 80);
            assert_eq!(res.jet_profile.len(), 64);
            assert_eq!(res.sed.len(), 160);
            assert_eq!(res.amati_catalog.len(), 14);
            assert_eq!(res.benchmark_scorecard.len(), 5);
            assert!(res.d_l_mpc.is_finite() && res.d_l_mpc > 0.0);
            assert!(res.t_jet_days.is_finite() && res.t_jet_days > 0.0);
            assert!(res.log10_e_true_erg < res.log10_ek_iso_erg);

            for pt in &res.light_curves {
                assert!(pt.f_radio_3ghz_mjy.is_finite() && pt.f_radio_3ghz_mjy > 0.0);
                assert!(pt.f_optical_r_mjy.is_finite() && pt.f_optical_r_mjy > 0.0);
                assert!(pt.f_xray_1kev_mjy.is_finite() && pt.f_xray_1kev_mjy > 0.0);
                assert!(pt.f_tev_1tev_mjy.is_finite() && pt.f_tev_1tev_mjy > 0.0);
                assert!(pt.gamma_core.is_finite() && pt.gamma_core >= 1.0);
            }
            for sp in &res.sed {
                assert!(sp.nu_fnu_total_obs_cgs.is_finite() && sp.nu_fnu_total_obs_cgs > 0.0);
            }

            let csv = format_grb_csv(&res);
            let latex = format_grb_apj_latex(&res);
            let bib = format_grb_bibtex();
            assert!(!csv.contains("NaN") && !csv.contains("inf"));
            assert!(!latex.contains("NaN") && latex.contains("\\begin{deluxetable*}"));
            assert!(bib.contains("@ARTICLE{Sari1998") && bib.contains("@ARTICLE{Mooley2018"));
        }
    }

    #[test]
    fn test_ssc_tev_component_active_for_boat_and_magic() {
        for preset in [GrbPreset::Grb221009aBoat, GrbPreset::Grb190114cTev] {
            let req = GrbAfterglowRequest::from_preset(preset);
            let res = analyze_grb_afterglow(&req);
            assert!(
                res.compton_y_at_sed > 0.5,
                "VHE TeV preset {:?} should have significant Compton Y (got {:.3})",
                preset,
                res.compton_y_at_sed
            );
            let max_ssc = res
                .sed
                .iter()
                .filter(|p| p.freq_hz >= 1.0e24)
                .map(|p| p.nu_fnu_ssc_obs_cgs)
                .fold(0.0_f64, f64::max);
            assert!(
                max_ssc > 1.0e-18,
                "VHE TeV preset {:?} should produce detectable GeV-TeV SSC hump (got {:.3e})",
                preset,
                max_ssc
            );
        }
    }

    #[test]
    fn test_wind_cooling_frequency_matches_granot_sari_2002_table2() {
        // Granot & Sari (2002, ApJ, 568, 820, Table 2) wind (k = 2) cooling break:
        // nu_c = 4.40 (3.45 - p) x 10^10 exp(0.45 p) (1 + z)^(-3/2) eps_B^(-3/2) A_*^(-2) E_52^(1/2) t_d^(1/2) Hz
        // Choose tiny eps_e so Compton Y << 1 and high gamma_0 so t_dec << t_days.
        let p = 2.2;
        let ek_iso = 1.0e52;
        let a_star = 1.0;
        let eps_e = 1.0e-7;
        let eps_b = 1.0;
        let gamma_0 = 1000.0;
        let z = 0.0;
        let d_l_mpc = 100.0;
        let t_days = 1.0;

        let st = compute_synchrotron_state(
            ek_iso,
            a_star,
            MediumKind::Wind,
            p,
            eps_e,
            eps_b,
            gamma_0,
            z,
            d_l_mpc,
            t_days,
        );

        let expected_gs02 = 4.40e10 * (3.45 - p) * (0.45 * p).exp(); // 1.4801e11 Hz
        let rel_err = (st.nu_c_hz - expected_gs02).abs() / expected_gs02;
        assert!(
            rel_err < 1.0e-3,
            "Wind nu_c = {:.4e} Hz does not match Granot & Sari (2002) Table 2 ({:.4e} Hz, rel_err = {:.3e})",
            st.nu_c_hz,
            expected_gs02,
            rel_err
        );

        // Verify exact parameter scaling: (1+z)^(-3/2) * eps_B^(-3/2) * A_*^(-2) * E_52^(1/2) * t_d^(1/2)
        let z2 = 1.0;
        let eps_b2 = 0.25;
        let a_star2 = 0.5;
        let ek2 = 4.0e52;
        let t2 = 4.0;
        let st2 = compute_synchrotron_state(
            ek2,
            a_star2,
            MediumKind::Wind,
            p,
            eps_e,
            eps_b2,
            gamma_0,
            z2,
            d_l_mpc,
            t2,
        );
        let expected_scaled = expected_gs02
            * (1.0 + z2).powf(-1.5)
            * eps_b2.powf(-1.5)
            * a_star2.powf(-2.0)
            * (ek2 / 1.0e52).sqrt()
            * t2.sqrt();
        let nu_c_no_ic_2 = st2.nu_c_hz * (1.0 + st2.compton_y).powi(2);
        let rel_err_scaled = (nu_c_no_ic_2 - expected_scaled).abs() / expected_scaled;
        assert!(
            rel_err_scaled < 1.0e-3,
            "Scaled wind nu_c = {:.4e} Hz does not match Granot & Sari (2002) Table 2 ({:.4e} Hz, rel_err = {:.3e})",
            nu_c_no_ic_2,
            expected_scaled,
            rel_err_scaled
        );
    }

    #[test]
    fn test_structured_jet_ssc_ebl_depends_strictly_on_observer_nu_obs() {
        // Off-axis structured jet at z = 0.4245 (GRB 190114C redshift) so off-axis patches have a_dop << 1.
        // EBL optical depth tau_EBL(nu_obs, z) must be evaluated strictly at observer-frame nu_obs,
        // independent of each ring's Doppler factor delta / delta_0 = a_dop.
        let mut req_off = GrbAfterglowRequest::from_preset(GrbPreset::Grb190114cTev);
        req_off.jet_structure = JetStructureKind::TopHat;
        req_off.theta_j_deg = 3.0;
        req_off.theta_v_deg = 8.0; // strictly off-axis relativistic core (alpha >= 5 deg) -> a_dop << 0.1 on all patches

        let mut req_on = req_off.clone();
        req_on.theta_v_deg = 0.0;

        let d_l = grb_luminosity_distance_mpc(req_off.redshift);
        let t_obs = 0.05; // early epoch with large Gamma -> strong Doppler shift on off-axis patches
        let freqs = [
            0.01 * TEV_TO_HZ, // 10 GeV: below 30 GeV EBL threshold -> tau_EBL(nu_obs) == 0
            0.10 * TEV_TO_HZ, // 100 GeV: moderate EBL
            0.30 * TEV_TO_HZ, // 300 GeV: tau ~ 0.9
            1.00 * TEV_TO_HZ, // 1 TeV: tau ~ 4.8
        ];

        // Helper computing the exact unattenuated intrinsic SSC angular integral
        // and the (buggy) patch-level attenuated integral for comparison.
        let compute_intrinsic_and_patch_ebl = |req: &GrbAfterglowRequest| -> (Vec<f64>, Vec<f64>) {
            let ek_core = 10.0_f64.powf(req.log10_ek_iso_erg);
            let n_val = 10.0_f64.powf(req.log10_n0_or_astar);
            let eps_e = 10.0_f64.powf(req.log10_eps_e);
            let eps_b = 10.0_f64.powf(req.log10_eps_b);
            let th_c = req.theta_j_deg.to_radians();
            let th_v = req.theta_v_deg.to_radians();
            let th_max = match req.jet_structure {
                JetStructureKind::TopHat => th_c,
                JetStructureKind::Gaussian => (4.2 * th_c).min(0.95),
                JetStructureKind::PowerLaw => (5.0 * th_c).min(1.05),
            };
            let n_theta = 18usize;
            let n_phi = 16usize;
            let d_phi = std::f64::consts::PI / (n_phi as f64);
            let th_edges: Vec<f64> = (0..=n_theta)
                .map(|i| th_max * ((i as f64) / (n_theta as f64)).powf(1.35))
                .collect();
            let t_j_core = jet_break_time_days(ek_core, n_val, req.medium_kind, req.theta_j_deg, req.redshift);
            let off_axis_ratio = th_v / th_c.max(1.0e-3);
            let extra_spread_exp = if off_axis_ratio > 1.25 {
                let t_spread = t_j_core * off_axis_ratio.powf(8.0 / 3.0) * 1.15;
                let r = t_obs / t_spread.max(1.0e-4);
                (1.0 + r.powi(5)).powf(-(0.92 * req.electron_p) / 5.0)
            } else {
                1.0
            };
            let sin_v = th_v.sin();

            let mut intr_sum = vec![0.0_f64; freqs.len()];
            let mut patch_atten_sum = vec![0.0_f64; freqs.len()];
            for i in 0..n_theta {
                let th0 = th_edges[i];
                let th1 = th_edges[i + 1];
                let th_mid = 0.5 * (th0 + th1);
                let d_cos_th = (th0.cos() - th1.cos()).max(0.0);
                if d_cos_th <= 0.0 {
                    continue;
                }
                let (e_th, g0_th) = jet_angular_energy_and_gamma0(th_mid, th_c, ek_core, req.gamma_0, req.jet_structure);
                if e_th <= 1.0e39 {
                    continue;
                }
                let g_on_ref = blastwave_gamma_at_time(e_th, n_val, req.medium_kind, g0_th, req.redshift, t_obs);
                let sin_t = th_mid.sin();
                for j in 0..n_phi {
                    let phi = ((j as f64) + 0.5) * d_phi;
                    let sin_half_dth = (0.5 * (th_mid - th_v)).sin();
                    let sin_half_phi = (0.5 * phi).sin();
                    let one_minus_cos = (2.0
                        * (sin_half_dth * sin_half_dth + sin_t * sin_v * sin_half_phi * sin_half_phi))
                        .clamp(0.0, 2.0);
                    let u_eats = 2.0 * g_on_ref * g_on_ref * one_minus_cos;
                    let x_eats = solve_eats_ratio(u_eats, req.medium_kind);
                    let t_on = (t_obs * x_eats).max(1.0e-6);
                    let st = compute_synchrotron_state(
                        e_th, n_val, req.medium_kind, req.electron_p, eps_e, eps_b, g0_th, req.redshift, d_l, t_on,
                    );
                    let g = st.gamma;
                    let beta = (1.0 - 1.0 / (g * g)).max(0.0).sqrt();
                    let one_minus_beta = 1.0 / (g * g * (1.0 + beta));
                    let denom = (one_minus_beta + beta * one_minus_cos).max(1.0e-30);
                    let a_dop = (one_minus_beta / denom).clamp(1.0e-6, 1.0);
                    let d_omega = 2.0 * d_cos_th * d_phi;
                    let omega_beam = if beta > 1.0e-3 {
                        let r_b = one_minus_beta / (1.0 + beta);
                        (std::f64::consts::PI * one_minus_beta / beta) * (1.0 - r_b * r_b)
                    } else {
                        4.0 * std::f64::consts::PI
                    };
                    let weight = (d_omega / omega_beam.max(1.0e-12)) * a_dop.powi(3) * extra_spread_exp;
                    for (k, &nu_obs) in freqs.iter().enumerate() {
                        let nu_on = nu_obs / a_dop;
                        let (intr, atten, _tau) = ssc_fnu_mjy(nu_on, &st, req.electron_p, req.redshift);
                        intr_sum[k] += weight * intr;
                        patch_atten_sum[k] += weight * atten;
                    }
                }
            }
            (intr_sum, patch_atten_sum)
        };

        let (_, ssc_off) = integrate_structured_jet_fluxes(&req_off, d_l, t_obs, &freqs);
        let (_, ssc_on) = integrate_structured_jet_fluxes(&req_on, d_l, t_obs, &freqs);
        let (intr_off, buggy_patch_off) = compute_intrinsic_and_patch_ebl(&req_off);
        let (intr_on, _) = compute_intrinsic_and_patch_ebl(&req_on);

        for (k, &nu_obs) in freqs.iter().enumerate() {
            let expected_atten = (-ebl_optical_depth(nu_obs, req_off.redshift)).exp();
            assert!(
                intr_off[k] > 1.0e-30 && intr_on[k] > 1.0e-30,
                "Intrinsic SSC flux at bin {k} must be well above floor (off={:.3e}, on={:.3e})",
                intr_off[k],
                intr_on[k]
            );
            let ratio_off = ssc_off[k] / intr_off[k];
            let ratio_on = ssc_on[k] / intr_on[k];
            assert!(
                (ratio_off - expected_atten).abs() <= 1.0e-12 * expected_atten.max(1.0e-30),
                "Off-axis SSC EBL attenuation at nu_obs={nu_obs:.3e} Hz: got {ratio_off:.12e}, expected exp(-tau_EBL(nu_obs, z))={expected_atten:.12e}"
            );
            assert!(
                (ratio_on - ratio_off).abs() <= 1.0e-12 * expected_atten.max(1.0e-30),
                "EBL attenuation must be identical for on-axis ({ratio_on:.12e}) and off-axis ({ratio_off:.12e}) viewing angles"
            );
        }

        // At 10 GeV (below 30 GeV threshold), true tau_EBL = 0 so off-axis SSC must have zero EBL attenuation,
        // whereas evaluating EBL at Doppler-shifted nu_on would have unphysically suppressed it.
        assert_eq!(ebl_optical_depth(freqs[0], req_off.redshift), 0.0);
        assert!(
            ssc_off[0] > buggy_patch_off[0] * 1.5,
            "At 10 GeV off-axis, observer-frame EBL ({:.3e}) must avoid the unphysical nu_on suppression ({:.3e})",
            ssc_off[0],
            buggy_patch_off[0]
        );
    }

    #[test]
    fn test_wind_eats_ratio_and_compton_y_cancellation_free() {
        // For u = 1e4, exact root y = 2 / (u + hypot(u, 2)) ~ 1e-4, so x = y^2 ~ 1e-8 (above 1e-10 clamp).
        // Naive 0.5 * (-u + sqrt(u^2 + 4)) loses ~8 digits here and collapses to 0 for u >= 1e8.
        let u = 1.0e4_f64;
        let x = solve_eats_ratio(u, MediumKind::Wind);
        // Verify exact residual: x + u * sqrt(x) - 1 == 0 to near machine precision
        let resid = (x + u * x.sqrt() - 1.0).abs();
        assert!(
            resid < 1.0e-14,
            "Wind EATS residual too large at u={u:e}: x={x:.16e}, resid={resid:.3e}"
        );

        // Huge u > 1.34e154 previously overflowed u * u to Inf and produced Inf - Inf = NaN
        for &u_huge in &[1.0e8_f64, 1.0e100, 1.0e200] {
            let x_huge = solve_eats_ratio(u_huge, MediumKind::Wind);
            assert!(
                x_huge.is_finite() && (x_huge - 1.0e-10).abs() <= 1.0e-18,
                "Wind EATS at u={u_huge:e} must clamp cleanly to 1e-10, got {x_huge}"
            );
        }

        // Low-Compton-Y regime (eps_e << eps_b): compute_synchrotron_state must stay finite and well-behaved
        let st = compute_synchrotron_state(
            1.0e52,
            1.0,
            MediumKind::Ism,
            2.3,
            1.0e-4,
            0.5,
            100.0,
            0.1,
            450.0,
            1.0,
        );
        assert!(st.nu_c_hz.is_finite() && st.nu_c_hz > 0.0);
        assert!(st.compton_y.is_finite() && st.compton_y >= 0.0);
    }

    #[test]
    fn ultrarelativistic_doppler_and_beaming_no_cancellation() {
        // At Gamma = 1000 and alpha = 0, exact 1 - beta = 1 / (Gamma^2 * (1 + beta))
        // so Doppler factor delta = 1 / (Gamma * (1 - beta)) = Gamma * (1 + beta) ~ 2000.
        let g = 1000.0_f64;
        let beta = (1.0 - 1.0 / (g * g)).sqrt();
        let ombc = one_minus_beta_cos(g, beta, 0.0);
        let delta = 1.0 / (g * ombc);
        let expected_delta = g * (1.0 + beta);
        assert!(
            (delta - expected_delta).abs() / expected_delta < 1.0e-14,
            "delta={delta} vs expected={expected_delta}"
        );

        // Small jet opening angle beaming factor f_b = 1 - cos(th) ~ th^2 / 2
        let th_deg = 0.1_f64; // ~1.745e-3 rad
        let th = th_deg.to_radians();
        let fb = beaming_factor_fb(th_deg, JetStructureKind::TopHat);
        let expected_fb = 0.5 * th * th * (1.0 - th * th / 12.0);
        assert!(
            (fb - expected_fb).abs() / expected_fb < 1.0e-10,
            "fb={fb:e} vs expected={expected_fb:e}"
        );
    }

    #[test]
    fn test_fast_cooling_self_absorption_nu_c_lt_nu_a_lt_nu_m() {
        let p = 2.2;
        let st = SynchrotronState {
            gamma: 20.0,
            nu_a_hz: 1.0e11,
            nu_m_hz: 1.0e14,
            nu_c_hz: 1.0e9,
            f_nu_max_mjy: 1.0,
            compton_y: 0.0,
            gamma_m: 1.0e4,
            gamma_c: 1.0e2,
            nu_syn_max_hz: 1.0e23,
            fast_cooling: true,
        };
        // At nu = 1e10 Hz (nu_c < nu < nu_a), Granot, Piran & Sari (2000) gives:
        // F_nu ~ (nu_a / nu_c)^(-1/2) * (nu / nu_a)^(5/2) = 0.1 * 0.1^2.5 = 3.162e-4
        let f_1e10 = synchrotron_fnu_mjy(1.0e10, &st, p);
        assert!(
            f_1e10 > 1.5e-4 && f_1e10 < 6.0e-4,
            "Fast-cooling SSA flux at nu=1e10 Hz should be ~3.16e-4 mJy, got {f_1e10:.4e}"
        );
        // Check nu^(5/2) slope inside (nu_c, nu_a)
        let f_5e9 = synchrotron_fnu_mjy(5.0e9, &st, p);
        let f_2e10 = synchrotron_fnu_mjy(2.0e10, &st, p);
        let slope_ssa = (f_2e10 / f_5e9).ln() / (2.0e10_f64 / 5.0e9_f64).ln();
        assert!(
            (slope_ssa - 2.5).abs() < 0.25,
            "Expected F_nu ~ nu^(5/2) for nu_c < nu < nu_a, got slope {slope_ssa:.3}"
        );
        // Check nu^2 slope below nu_c
        let f_1e7 = synchrotron_fnu_mjy(1.0e7, &st, p);
        let f_1e8 = synchrotron_fnu_mjy(1.0e8, &st, p);
        let slope_low = (f_1e8 / f_1e7).ln() / 10.0_f64.ln();
        assert!(
            (slope_low - 2.0).abs() < 0.1,
            "Expected F_nu ~ nu^2 for nu < nu_c, got slope {slope_low:.3}"
        );
        // Check optically thin nu^(-1/2) slope for nu_a < nu < nu_m
        let f_1e12 = synchrotron_fnu_mjy(1.0e12, &st, p);
        let f_1e13 = synchrotron_fnu_mjy(1.0e13, &st, p);
        let slope_thin = (f_1e13 / f_1e12).ln() / 10.0_f64.ln();
        assert!(
            (slope_thin + 0.5).abs() < 0.1,
            "Expected F_nu ~ nu^(-1/2) for nu_a < nu < nu_m, got slope {slope_thin:.3}"
        );
    }

    #[test]
    fn test_optically_thick_nu_a_granot_sari_2002_exponents() {
        // Choose slow-cooling parameters where nu_a_slow > nu_m (late time, dense ISM, small eps_e)
        let p = 2.2;
        let st_lo = compute_synchrotron_state(
            1.0e52,
            100.0,
            MediumKind::Ism,
            p,
            0.005,
            0.01,
            100.0,
            0.1,
            450.0,
            1.0,
        );
        let st_hi = compute_synchrotron_state(
            1.0e52,
            100.0,
            MediumKind::Ism,
            p,
            0.010,
            0.01,
            100.0,
            0.1,
            450.0,
            1.0,
        );
        assert!(
            !st_lo.fast_cooling && st_lo.nu_a_hz > st_lo.nu_m_hz,
            "Expected slow-cooling optically thick regime (nu_m < nu_a < nu_c): nu_m={:.3e}, nu_a={:.3e}, nu_c={:.3e}",
            st_lo.nu_m_hz,
            st_lo.nu_a_hz,
            st_lo.nu_c_hz
        );
        // In Granot & Sari (2002) Table 2, nu_a_thick ~ eps_e^(2*(p-1)/(p+4)):
        // For p = 2.2, exponent = 2*1.2/6.2 = +0.3871 (strictly positive; old buggy formula gave -0.419 < 0!)
        let expected_exp = 2.0 * (p - 1.0) / (p + 4.0);
        let measured_exp = (st_hi.nu_a_hz / st_lo.nu_a_hz).ln() / 2.0_f64.ln();
        assert!(
            (measured_exp - expected_exp).abs() < 0.02,
            "Expected nu_a_thick ~ eps_e^{expected_exp:.4}, got exponent {measured_exp:.4}"
        );
    }

    #[test]
    fn test_structured_jet_axisymmetric_and_ssc_precomp_parity() {
        // Verify axisymmetric on-axis (theta_v = 0, n_phi = 1) matches near-axis (theta_v = 1e-9 deg, n_phi = 16)
        let mut req_on = GrbAfterglowRequest::from_preset(GrbPreset::Grb221009aBoat);
        req_on.theta_v_deg = 0.0;
        let mut req_near = req_on.clone();
        req_near.theta_v_deg = 1.0e-8;
        let d_l = grb_luminosity_distance_mpc(req_on.redshift);
        let freqs = [NU_RADIO_3GHZ, NU_OPTICAL_R, NU_XRAY_1KEV, NU_GEV_1GEV, NU_VHE_1TEV];

        let (syn_on, ssc_on) = integrate_structured_jet_fluxes(&req_on, d_l, 0.5, &freqs);
        let (syn_near, ssc_near) = integrate_structured_jet_fluxes(&req_near, d_l, 0.5, &freqs);
        for k in 0..freqs.len() {
            let rel_syn = (syn_on[k] - syn_near[k]).abs() / syn_near[k].max(1.0e-35);
            let rel_ssc = (ssc_on[k] - ssc_near[k]).abs() / ssc_near[k].max(1.0e-35);
            assert!(rel_syn < 1.0e-9, "Axisymmetric syn mismatch at k={k}: {rel_syn:.3e}");
            assert!(rel_ssc < 1.0e-9, "Axisymmetric ssc mismatch at k={k}: {rel_ssc:.3e}");
        }

        // Verify SscPatchPrecomp matches ssc_fnu_mjy intrinsic flux identically
        let st = compute_synchrotron_state(
            1.0e54,
            1.0,
            MediumKind::Ism,
            2.3,
            0.1,
            1.0e-4,
            300.0,
            0.151,
            d_l,
            0.2,
        );
        let pre = SscPatchPrecomp::new(&st, 2.3, 0.151).expect("expected active SSC");
        for &nu in &[NU_GEV_1GEV, NU_VHE_1TEV] {
            let (intr_ref, _, _) = ssc_fnu_mjy(nu, &st, 2.3, 0.151);
            let intr_fast = pre.intrinsic_fnu_mjy(nu);
            let rel = (intr_fast - intr_ref).abs() / intr_ref.max(1.0e-35);
            assert!(rel < 1.0e-12, "SscPatchPrecomp mismatch at nu={nu:.2e}: {rel:.3e}");
        }
    }

    #[test]
    fn test_wave93d_grb_afterglow_golden_parity() {
        // 1. Verify hoisted SynchrotronRingPrecomp::gamma_at_time matches blastwave_gamma_at_time to <= 1e-12
        for medium in [MediumKind::Ism, MediumKind::Wind] {
            let pre = SynchrotronRingPrecomp::new(
                1.0e53, 0.5, medium, 2.3, 0.1, 1.0e-3, 300.0, 0.42, 2300.0,
            );
            for &t in &[1.0e-4, 0.05, 1.0, 25.0, 400.0] {
                let g_opt = pre.gamma_at_time(t);
                let g_ref = blastwave_gamma_at_time(1.0e53, 0.5, medium, 300.0, 0.42, t);
                let rel = (g_opt - g_ref).abs() / g_ref;
                assert!(rel < 1.0e-12, "BM gamma parity mismatch ({medium:?}, t={t}): {rel:.3e}");
            }
        }

        // 2. Verify SynchrotronPatchPrecomp across all 5 cooling/SSA regimes vs direct powf formulas
        let regimes = [
            // Slow cooling: nu_a < nu_m < nu_c
            SynchrotronState {
                gamma: 20.0, nu_a_hz: 1.0e9, nu_m_hz: 1.0e13, nu_c_hz: 1.0e17,
                f_nu_max_mjy: 5.0, compton_y: 0.2, gamma_m: 500.0, gamma_c: 5.0e4,
                nu_syn_max_hz: 1.0e23, fast_cooling: false,
            },
            // Slow cooling: nu_m < nu_a < nu_c
            SynchrotronState {
                gamma: 20.0, nu_a_hz: 1.0e12, nu_m_hz: 1.0e10, nu_c_hz: 1.0e17,
                f_nu_max_mjy: 5.0, compton_y: 0.2, gamma_m: 100.0, gamma_c: 5.0e4,
                nu_syn_max_hz: 1.0e23, fast_cooling: false,
            },
            // Fast cooling: nu_a <= nu_c < nu_m
            SynchrotronState {
                gamma: 80.0, nu_a_hz: 1.0e9, nu_m_hz: 1.0e16, nu_c_hz: 1.0e13,
                f_nu_max_mjy: 12.0, compton_y: 1.5, gamma_m: 5.0e3, gamma_c: 200.0,
                nu_syn_max_hz: 1.0e23, fast_cooling: true,
            },
            // Fast cooling: nu_c < nu_a <= nu_m
            SynchrotronState {
                gamma: 80.0, nu_a_hz: 1.0e13, nu_m_hz: 1.0e16, nu_c_hz: 1.0e11,
                f_nu_max_mjy: 12.0, compton_y: 1.5, gamma_m: 5.0e3, gamma_c: 50.0,
                nu_syn_max_hz: 1.0e23, fast_cooling: true,
            },
            // Fast cooling: nu_c < nu_m < nu_a
            SynchrotronState {
                gamma: 80.0, nu_a_hz: 1.0e15, nu_m_hz: 1.0e13, nu_c_hz: 1.0e11,
                f_nu_max_mjy: 12.0, compton_y: 1.5, gamma_m: 500.0, gamma_c: 50.0,
                nu_syn_max_hz: 1.0e23, fast_cooling: true,
            },
        ];
        let p = 2.35;
        let s = 1.85_f64;
        for st in &regimes {
            let pre = SynchrotronPatchPrecomp::new(st, p);
            for &nu in &[3.0e9, 1.0e12, 4.5e14, 2.4e17, 1.0e21] {
                let opt = pre.eval_fnu_mjy(nu);
                let shape_ref = if !st.fast_cooling {
                    if st.nu_a_hz <= st.nu_m_hz {
                        let x_a = nu / st.nu_a_hz;
                        let x_m = nu / st.nu_m_hz;
                        let x_c = nu / st.nu_c_hz;
                        let low = (x_a.powf(-2.0 * s) + x_a.powf(-s / 3.0)).powf(-1.0 / s);
                        let norm_a = (st.nu_a_hz / st.nu_m_hz).powf(1.0 / 3.0);
                        let mid_high = (1.0 + x_m.powf(s * (1.0 / 3.0 + 0.5 * (p - 1.0)))).powf(-1.0 / s);
                        let cool = (1.0 + x_c.powf(0.5 * s)).powf(-1.0 / s);
                        low * norm_a * mid_high * cool
                    } else {
                        let x_a = nu / st.nu_a_hz;
                        let x_c = nu / st.nu_c_hz;
                        let peak_at_a = (st.nu_a_hz / st.nu_m_hz).powf(-0.5 * (p - 1.0));
                        let ssa = (x_a.powf(-2.5 * s) + x_a.powf(0.5 * (p - 1.0) * s)).powf(-1.0 / s);
                        let cool = (1.0 + x_c.powf(0.5 * s)).powf(-1.0 / s);
                        peak_at_a * ssa * cool
                    }
                } else if st.nu_a_hz <= st.nu_c_hz {
                    let x_a = nu / st.nu_a_hz;
                    let x_c = nu / st.nu_c_hz;
                    let x_m = nu / st.nu_m_hz;
                    let norm_a = (st.nu_a_hz / st.nu_c_hz).powf(1.0 / 3.0);
                    let low = (x_a.powf(-2.0 * s) + x_a.powf(-s / 3.0)).powf(-1.0 / s) * norm_a;
                    let mid = (1.0 + x_c.powf(s * (1.0 / 3.0 + 0.5))).powf(-1.0 / s);
                    let high = (1.0 + x_m.powf(s * 0.5 * (p - 1.0))).powf(-1.0 / s);
                    low * mid * high
                } else if st.nu_a_hz <= st.nu_m_hz {
                    let x_a = nu / st.nu_a_hz;
                    let x_c = nu / st.nu_c_hz;
                    let x_m = nu / st.nu_m_hz;
                    let peak_at_a = (st.nu_a_hz / st.nu_c_hz).powf(-0.5);
                    let low_c = (1.0 + x_c.powf(-0.5 * s)).powf(1.0 / s);
                    let ssa = (x_a.powf(-2.5 * s) + x_a.powf(0.5 * s)).powf(-1.0 / s);
                    let high = (1.0 + x_m.powf(s * 0.5 * (p - 1.0))).powf(-1.0 / s);
                    peak_at_a * low_c * ssa * high
                } else {
                    let x_a = nu / st.nu_a_hz;
                    let x_c = nu / st.nu_c_hz;
                    let peak_at_a = (st.nu_m_hz / st.nu_c_hz).powf(-0.5)
                        * (st.nu_a_hz / st.nu_m_hz).powf(-0.5 * p);
                    let low_c = (1.0 + x_c.powf(-0.5 * s)).powf(1.0 / s);
                    let ssa = (x_a.powf(-2.5 * s) + x_a.powf(0.5 * p * s)).powf(-1.0 / s);
                    peak_at_a * low_c * ssa
                };
                let ref_val = (st.f_nu_max_mjy * shape_ref * (-nu / st.nu_syn_max_hz).exp()).max(1.0e-35);
                let rel = (opt - ref_val).abs() / ref_val;
                assert!(rel < 1.0e-12, "SynchrotronPatchPrecomp mismatch at nu={nu:.2e}: rel={rel:.3e}");
            }
        }

        // 3. Cached benchmark scorecard & allocation-free exporters
        let res = analyze_grb_afterglow(&GrbAfterglowRequest::from_preset(GrbPreset::Grb170817aGw));
        let fresh = compute_benchmark_row(GrbPreset::Grb170817aGw);
        let cached = res.benchmark_scorecard.iter().find(|r| r.preset_id == fresh.preset_id).unwrap();
        assert!((cached.peak_radio_mjy - fresh.peak_radio_mjy).abs() <= 1.0e-12 * fresh.peak_radio_mjy.max(1.0));
        let csv = format_grb_csv(&res);
        assert!(csv.contains("t_days,f_radio_3ghz_mjy"));
        let tex = format_grb_apj_latex(&res);
        assert!(tex.contains("\\begin{deluxetable*}") && tex.contains("\\end{deluxetable*}"));
    }

    #[test]
    fn test_batch60_grb_afterglow_golden_parity() {
        // 1. Verify Compton-Y fast path (fast cooling) & slow cooling parity
        for &(medium, t_days) in &[
            (MediumKind::Ism, 0.005),
            (MediumKind::Ism, 10.0),
            (MediumKind::Wind, 0.02),
            (MediumKind::Wind, 50.0),
        ] {
            let st = compute_synchrotron_state(1e53, 1.0, medium, 2.3, 0.1, 1e-3, 300.0, 0.42, 2380.0, t_days);
            let syn_pre = SynchrotronPatchPrecomp::new(&st, 2.3);
            let ssc_new = SscPatchPrecomp::new(&st, 2.3, 0.42);
            let ssc_shared = SscPatchPrecomp::new_with_syn(&st, &syn_pre, 2.3, 0.42);
            assert_eq!(ssc_new.is_some(), ssc_shared.is_some());
            if let (Some(a), Some(b)) = (ssc_new, ssc_shared) {
                for &nu in &[1e18, 1e22, 1e25, 1e27] {
                    let fa = a.intrinsic_fnu_mjy(nu);
                    let fb = b.intrinsic_fnu_mjy(nu);
                    let rel = (fa - fb).abs() / fa.max(1e-35);
                    assert!(rel <= 1e-12, "SSC shared syn_pre mismatch: rel={rel:.3e}");
                }
            }
        }

        // 2. Verify EBL hoisted z_factor matches standalone ebl_optical_depth
        for &z in &[0.0, 0.151, 0.4245, 1.8] {
            let zc = ebl_z_factor(z);
            for &nu in &[1e23, 1e25, 2.4e26, 2.4e27] {
                let a = ebl_optical_depth(nu, z);
                let b = ebl_optical_depth_with_z_factor(nu, zc);
                assert!((a - b).abs() <= 1e-14 * a.max(1.0));
            }
        }

        // 3. Verify on-axis fast path in analyze_grb_afterglow matches on-axis radio exactly
        let mut req_on = GrbAfterglowRequest::from_preset(GrbPreset::Grb221009aBoat);
        req_on.theta_v_deg = 0.0;
        let res_on = analyze_grb_afterglow(&req_on);
        assert_eq!(res_on.light_curves.len(), 80);
        assert_eq!(res_on.sed.len(), 160);
        for pt in &res_on.light_curves {
            let rel = (pt.f_radio_3ghz_mjy - pt.f_radio_on_axis_mjy).abs()
                / pt.f_radio_3ghz_mjy.max(1e-35);
            assert!(rel <= 1e-12, "on-axis radio mismatch: rel={rel:.3e}");
        }
    }

    #[test]
    fn test_wave106d_grb_afterglow_perf_parity() {
        // 1. Verify factored SynchrotronPatchPrecomp::eval_low_a / eval_cool / eval_low_c across 20 decades
        let s = 1.85_f64;
        for &x in &[1.0e-9, 1.0e-6, 1.0e-3, 0.5, 1.0, 2.5, 1.0e3, 1.0e6, 1.0e12] {
            let opt_low = SynchrotronPatchPrecomp::eval_low_a(x);
            let ref_low = (x.powf(-2.0 * s) + x.powf(-s / 3.0)).powf(-1.0 / s);
            let rel_low = (opt_low - ref_low).abs() / ref_low.max(1.0e-30);
            assert!(rel_low <= 1.0e-12, "eval_low_a mismatch at x={x:.2e}: rel={rel_low:.3e}");
        }
        for &x in &[1.0e-20, 1.0e-8, 0.25, 1.0, 10.0, 1.0e10, 1.0e20] {
            let opt_cool = SynchrotronPatchPrecomp::eval_cool(x);
            let ref_cool = (1.0 + x.powf(0.5 * s)).powf(-1.0 / s);
            let rel_cool = (opt_cool - ref_cool).abs() / ref_cool.max(1.0e-30);
            assert!(rel_cool <= 1.0e-12, "eval_cool mismatch at x={x:.2e}: rel={rel_cool:.3e}");
        }

        // 2. Verify hoisted EBL z-factor & SscPatchPrecomp::new_with_syn parity
        let st = compute_synchrotron_state(
            1.0e54, 1.0, MediumKind::Ism, 2.25, 0.1, 1.0e-3, 300.0, 0.4245, 2400.0, 0.05,
        );
        let syn_pre = SynchrotronPatchPrecomp::new(&st, 2.25);
        let ssc_a = SscPatchPrecomp::new(&st, 2.25, 0.4245).expect("SSC active");
        let ssc_b = SscPatchPrecomp::new_with_syn(&st, &syn_pre, 2.25, 0.4245).expect("SSC active");
        let zf = ebl_z_factor(0.4245);
        for &nu in &[1.0e20, 1.0e22, 1.0e25, 1.0e27] {
            let fa = ssc_a.intrinsic_fnu_mjy(nu);
            let fb = ssc_b.intrinsic_fnu_mjy(nu);
            assert!((fa - fb).abs() <= 1.0e-12 * fa.max(1.0e-35));
            let ta = ebl_optical_depth(nu, 0.4245);
            let tb = ebl_optical_depth_with_z_factor(nu, zf);
            assert!((ta - tb).abs() <= 1.0e-12 * ta.max(1.0));
        }

        // 3. Verify on-axis fast path produces identical on-axis and observer radio light curves
        let mut req_on = GrbAfterglowRequest::from_preset(GrbPreset::Grb221009aBoat);
        req_on.theta_v_deg = 0.0;
        let res_on = analyze_grb_afterglow(&req_on);
        assert_eq!(res_on.light_curves.len(), 80);
        for pt in &res_on.light_curves {
            assert!(
                (pt.f_radio_3ghz_mjy - pt.f_radio_on_axis_mjy).abs()
                    <= 1.0e-12 * pt.f_radio_3ghz_mjy.max(1.0e-35)
            );
        }
        assert_eq!(res_on.sed.len(), 160);
    }
}
