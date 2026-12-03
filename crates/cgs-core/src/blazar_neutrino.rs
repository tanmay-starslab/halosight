//! Wave 64A (Issue #282): Multi-Messenger Blazar & Seyfert Neutrino Observatory
//! (`IceCube / Fermi-LAT / CTA` — TXS 0506+056 & NGC 1068).
//!
//! Pure-Rust deterministic, zero-NaN multi-messenger blazar jet & obscured Seyfert corona
//! radiative + hadronic neutrino engine:
//! - Exact Planck18 luminosity distance $d_L(z)$ and relativistic Doppler beaming
//!   $\delta_D = [\Gamma(1 - \beta \cos\theta_v)]^{-1}$.
//! - One-zone lepto-hadronic broadband photon SED (`10^9–10^28 Hz`, 180 log-spaced bins):
//!   Synchrotron with self-absorption (SSA), Synchrotron Self-Compton (SSC) with
//!   Klein-Nishina suppression, External Compton (EC; BLR/torus or coronal seed photons),
//!   hadronic $\pi^0 \to \gamma\gamma$ + EM cascade, internal $\gamma\gamma$ compactness
//!   opacity (rendering compact Seyfert coronae like NGC 1068 $\gamma$-opaque at GeV–TeV),
//!   and Domínguez et al. (2011) redshift-dependent EBL $\gamma\gamma$ attenuation.
//! - Hadronic photopion ($p\gamma$) & $pp$ neutrino spectrum (`100 GeV–100 PeV`, 120 log-spaced
//!   bins) with exact all-flavor vs. vacuum-oscillated muon-neutrino ($\frac{1}{3}$) flux
//!   scaling strictly linearly with proton luminosity $L_p$.
//! - Declination-dependent IceCube IC86 point-source effective area $A_{\rm eff}(E_\nu, \delta)$
//!   and differential/integrated expected annual muon-neutrino detection rate $N_{\nu_\mu}/\mathrm{yr}$.
//! - 5 landmark multi-messenger benchmarks (TXS 0506+056, NGC 1068, Mrk 421, 3C 279, PKS 1424+240),
//!   Ghisellini+17 Blazar Sequence catalog & tracks, EBL cosmic horizon, and RFC-4180 CSV,
//!   ApJ `deluxetable*` LaTeX, and ADS BibTeX exporters.

use serde::{Deserialize, Serialize};
use std::fmt::Write as _;
use std::sync::OnceLock;
use std::time::Instant;

// ---------------------------------------------------------------------------
// Fundamental Physical & Cosmological Constants (CGS)
// ---------------------------------------------------------------------------

const C_LIGHT_CGS: f64 = 2.997_924_58e10;
const H_PLANCK_CGS: f64 = 6.626_070_15e-27;
const EV_TO_ERG: f64 = 1.602_176_634e-12;
const GEV_TO_ERG: f64 = 1.602_176_634e-3;
const ME_C2_ERG: f64 = 8.187_105_776_9e-7;
const SIGMA_T_CGS: f64 = 6.652_458_732_1e-25;
const NU_LARMOR_PER_G: f64 = 2.799_249_247e6; // e / (2 pi m_e c) in Hz / G
const MPC_TO_CM: f64 = 3.085_677_581_491_367e24;
const SEC_PER_YEAR: f64 = 3.155_76e7;
const L_EDD_PER_MSUN: f64 = crate::cosmology::L_EDD_PER_MSUN_EXACT_CGS; // erg s^-1 Msun^-1

pub const N_SED_BINS: usize = 180;
pub const N_NU_BINS: usize = 120;
pub const N_DOPPLER_BINS: usize = 64;
pub const N_HORIZON_BINS: usize = 60;

// ---------------------------------------------------------------------------
// Enums & Input / Output Contracts
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BlazarPreset {
    #[serde(rename = "txs0506_056")]
    Txs0506,
    #[serde(rename = "ngc1068_seyfert")]
    Ngc1068Seyfert,
    #[serde(rename = "mrk421_hbl")]
    Mrk421Hbl,
    #[serde(rename = "3c279_fsrq")]
    Fsrq3c279,
    #[serde(rename = "pks1424_240")]
    Pks1424,
}

impl BlazarPreset {
    pub const ALL: [BlazarPreset; 5] = [
        BlazarPreset::Txs0506,
        BlazarPreset::Ngc1068Seyfert,
        BlazarPreset::Mrk421Hbl,
        BlazarPreset::Fsrq3c279,
        BlazarPreset::Pks1424,
    ];

    pub fn id(self) -> &'static str {
        match self {
            BlazarPreset::Txs0506 => "txs0506_056",
            BlazarPreset::Ngc1068Seyfert => "ngc1068_seyfert",
            BlazarPreset::Mrk421Hbl => "mrk421_hbl",
            BlazarPreset::Fsrq3c279 => "3c279_fsrq",
            BlazarPreset::Pks1424 => "pks1424_240",
        }
    }

    pub fn from_name(raw: &str) -> Option<Self> {
        let k = raw.trim().to_ascii_lowercase().replace(['-', ' ', '+'], "_");
        match k.as_str() {
            "txs0506_056" | "txs_0506_056" | "txs0506" | "txs" | "ic170922a" => {
                Some(BlazarPreset::Txs0506)
            }
            "ngc1068_seyfert" | "ngc1068" | "ngc_1068" | "seyfert" => {
                Some(BlazarPreset::Ngc1068Seyfert)
            }
            "mrk421_hbl" | "mrk421" | "mrk_421" | "markarian_421" => Some(BlazarPreset::Mrk421Hbl),
            "3c279_fsrq" | "3c279" | "3c_279" | "fsrq_3c279" => Some(BlazarPreset::Fsrq3c279),
            "pks1424_240" | "pks_1424_240" | "pks1424" => Some(BlazarPreset::Pks1424),
            _ => None,
        }
    }

    pub fn spec(self) -> BlazarPresetSpec {
        match self {
            BlazarPreset::Txs0506 => BlazarPresetSpec {
                id: self.id().to_string(),
                name: "TXS 0506+056 (IceCube-170922A Blazar)".to_string(),
                short_label: "TXS 0506+056".to_string(),
                source_class: "IBL / Masquerading BL Lac".to_string(),
                redshift: 0.3365,
                declination_deg: 5.69,
                gamma_bulk: 15.0,
                theta_v_deg: 2.2,
                b_field_g: 0.80,
                log10_r_blob_cm: 16.0,
                log10_gamma_b: 3.60,
                electron_p1: 2.00,
                electron_p2: 3.80,
                log10_l_e_erg_s: 44.35,
                log10_l_p_erg_s: 46.85,
                log10_ep_max_ev: 15.80,
                log10_u_ext_cgs: -4.20,
                log10_m_bh_msun: 8.80,
                icecube_significance_sigma: 3.5,
                icecube_obs_note: "IC-170922A 290 TeV alert (3.0 sigma) + 2014-2015 orphan neutrino flare (3.5 sigma)".to_string(),
                reference: "IceCube Collaboration et al. (2018, Science 361, 147)".to_string(),
                notes: "Lepto-hadronic relativistic jet flaring in Fermi-LAT GeV & MAGIC TeV coincident with 290 TeV IceCube track.".to_string(),
            },
            BlazarPreset::Ngc1068Seyfert => BlazarPresetSpec {
                id: self.id().to_string(),
                name: "NGC 1068 (Obscured Seyfert II Corona)".to_string(),
                short_label: "NGC 1068".to_string(),
                source_class: "Seyfert II Corona".to_string(),
                redshift: 0.0038,
                declination_deg: -0.01,
                gamma_bulk: 1.0,
                theta_v_deg: 0.0,
                b_field_g: 30.0,
                log10_r_blob_cm: 13.70,
                log10_gamma_b: 1.65,
                electron_p1: 2.10,
                electron_p2: 3.60,
                log10_l_e_erg_s: 43.20,
                log10_l_p_erg_s: 44.45,
                log10_ep_max_ev: 14.30,
                log10_u_ext_cgs: 1.50,
                log10_m_bh_msun: 7.20,
                icecube_significance_sigma: 4.2,
                icecube_obs_note: "79 (+22/-20) muon neutrinos at 1.5-15 TeV (4.2 sigma) with Fermi-LAT GeV upper limits (d_L = 14.4 Mpc TF)".to_string(),
                reference: "IceCube Collaboration et al. (2022, Science 378, 538)".to_string(),
                notes: "Gamma-ray opaque compact magnetized X-ray corona (tau_gg >> 10 at GeV-TeV) producing bright 1.5-15 TeV p-gamma / pp neutrinos.".to_string(),
            },
            BlazarPreset::Mrk421Hbl => BlazarPresetSpec {
                id: self.id().to_string(),
                name: "Markarian 421 (TeV HBL Blazar)".to_string(),
                short_label: "Mrk 421".to_string(),
                source_class: "HBL".to_string(),
                redshift: 0.031,
                declination_deg: 38.21,
                gamma_bulk: 20.0,
                theta_v_deg: 2.0,
                b_field_g: 0.15,
                log10_r_blob_cm: 16.10,
                log10_gamma_b: 5.15,
                electron_p1: 1.90,
                electron_p2: 3.90,
                log10_l_e_erg_s: 43.30,
                log10_l_p_erg_s: 44.30,
                log10_ep_max_ev: 16.00,
                log10_u_ext_cgs: -7.20,
                log10_m_bh_msun: 8.50,
                icecube_significance_sigma: 0.8,
                icecube_obs_note: "Archetypal pure-SSC TeV HBL; low baryonic loading keeps neutrino rate below IceCube 10-yr threshold".to_string(),
                reference: "Abdo et al. (2011, ApJ 736, 131)".to_string(),
                notes: "Nearby X-ray synchrotron peak (nu_sync ~ 1 keV) and bright MAGIC/VERITAS/CTA TeV SSC emission with minimal EBL absorption.".to_string(),
            },
            BlazarPreset::Fsrq3c279 => BlazarPresetSpec {
                id: self.id().to_string(),
                name: "3C 279 (Luminous FSRQ)".to_string(),
                short_label: "3C 279".to_string(),
                source_class: "FSRQ".to_string(),
                redshift: 0.536,
                declination_deg: -5.79,
                gamma_bulk: 18.0,
                theta_v_deg: 2.5,
                b_field_g: 2.00,
                log10_r_blob_cm: 16.30,
                log10_gamma_b: 2.75,
                electron_p1: 2.00,
                electron_p2: 3.80,
                log10_l_e_erg_s: 45.20,
                log10_l_p_erg_s: 46.80,
                log10_ep_max_ev: 16.30,
                log10_u_ext_cgs: -1.70,
                log10_m_bh_msun: 8.90,
                icecube_significance_sigma: 1.2,
                icecube_obs_note: "Extreme Compton-dominated FSRQ; intense BLR/torus external photon field powers GeV EC and PeV p-gamma channel".to_string(),
                reference: "Hayashida et al. (2015, ApJ 807, 79)".to_string(),
                notes: "High Compton dominance (CD > 10) driven by external BLR/torus Comptonization and strong EBL cutoff above 200 GeV.".to_string(),
            },
            BlazarPreset::Pks1424 => BlazarPresetSpec {
                id: self.id().to_string(),
                name: "PKS 1424+240 (IceCube Hot Spot BL Lac)".to_string(),
                short_label: "PKS 1424+240".to_string(),
                source_class: "IBL / HBL".to_string(),
                redshift: 0.604,
                declination_deg: 23.80,
                gamma_bulk: 20.0,
                theta_v_deg: 2.2,
                b_field_g: 0.45,
                log10_r_blob_cm: 16.20,
                log10_gamma_b: 4.35,
                electron_p1: 2.00,
                electron_p2: 3.90,
                log10_l_e_erg_s: 44.75,
                log10_l_p_erg_s: 47.05,
                log10_ep_max_ev: 15.60,
                log10_u_ext_cgs: -4.50,
                log10_m_bh_msun: 8.70,
                icecube_significance_sigma: 3.3,
                icecube_obs_note: "Second-warmest northern IceCube 10-yr point-source hotspot (~3.3 sigma local) at z = 0.604".to_string(),
                reference: "IceCube Collaboration et al. (2022, Science 378, 538); Padovani et al. (2022)".to_string(),
                notes: "Distant VHE BL Lac exhibiting severe Dominguez+11 EBL attenuation above 300 GeV alongside a persistent IceCube TeV-PeV excess.".to_string(),
            },
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BlazarPresetSpec {
    pub id: String,
    pub name: String,
    pub short_label: String,
    pub source_class: String,
    pub redshift: f64,
    pub declination_deg: f64,
    pub gamma_bulk: f64,
    pub theta_v_deg: f64,
    pub b_field_g: f64,
    pub log10_r_blob_cm: f64,
    pub log10_gamma_b: f64,
    pub electron_p1: f64,
    pub electron_p2: f64,
    pub log10_l_e_erg_s: f64,
    pub log10_l_p_erg_s: f64,
    pub log10_ep_max_ev: f64,
    pub log10_u_ext_cgs: f64,
    pub log10_m_bh_msun: f64,
    pub icecube_significance_sigma: f64,
    pub icecube_obs_note: String,
    pub reference: String,
    pub notes: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BlazarNeutrinoRequest {
    pub preset: BlazarPreset,
    pub redshift: f64,
    pub declination_deg: f64,
    pub gamma_bulk: f64,
    pub theta_v_deg: f64,
    pub b_field_g: f64,
    pub log10_r_blob_cm: f64,
    pub log10_gamma_b: f64,
    pub electron_p1: f64,
    pub electron_p2: f64,
    pub log10_l_e_erg_s: f64,
    pub log10_l_p_erg_s: f64,
    pub log10_ep_max_ev: f64,
    pub log10_u_ext_cgs: f64,
    pub log10_m_bh_msun: f64,
}

impl BlazarNeutrinoRequest {
    pub fn from_preset(preset: BlazarPreset) -> Self {
        let s = preset.spec();
        Self {
            preset,
            redshift: s.redshift,
            declination_deg: s.declination_deg,
            gamma_bulk: s.gamma_bulk,
            theta_v_deg: s.theta_v_deg,
            b_field_g: s.b_field_g,
            log10_r_blob_cm: s.log10_r_blob_cm,
            log10_gamma_b: s.log10_gamma_b,
            electron_p1: s.electron_p1,
            electron_p2: s.electron_p2,
            log10_l_e_erg_s: s.log10_l_e_erg_s,
            log10_l_p_erg_s: s.log10_l_p_erg_s,
            log10_ep_max_ev: s.log10_ep_max_ev,
            log10_u_ext_cgs: s.log10_u_ext_cgs,
            log10_m_bh_msun: s.log10_m_bh_msun,
        }
    }

    pub fn sanitized(mut self) -> Self {
        self.redshift = clamp_finite(self.redshift, 0.001, 3.0, 0.3365);
        self.declination_deg = clamp_finite(self.declination_deg, -89.0, 89.0, 5.69);
        self.gamma_bulk = clamp_finite(self.gamma_bulk, 1.0, 40.0, 15.0);
        self.theta_v_deg = clamp_finite(self.theta_v_deg, 0.0, 45.0, 2.2);
        self.b_field_g = clamp_finite(self.b_field_g, 0.05, 50.0, 0.8);
        self.log10_r_blob_cm = clamp_finite(self.log10_r_blob_cm, 13.0, 18.0, 16.0);
        self.log10_gamma_b = clamp_finite(self.log10_gamma_b, 1.2, 6.0, 3.6);
        self.electron_p1 = clamp_finite(self.electron_p1, 1.2, 2.6, 2.0);
        self.electron_p2 = clamp_finite(
            self.electron_p2,
            (self.electron_p1 + 0.4).max(2.6),
            5.0,
            3.8,
        );
        self.log10_l_e_erg_s = clamp_finite(self.log10_l_e_erg_s, 40.0, 48.0, 44.35);
        self.log10_l_p_erg_s = clamp_finite(self.log10_l_p_erg_s, 40.0, 50.0, 46.85);
        self.log10_ep_max_ev = clamp_finite(self.log10_ep_max_ev, 12.5, 19.0, 15.8);
        self.log10_u_ext_cgs = clamp_finite(self.log10_u_ext_cgs, -8.5, 2.5, -4.2);
        self.log10_m_bh_msun = clamp_finite(self.log10_m_bh_msun, 6.0, 10.5, 8.8);
        self
    }
}

impl Default for BlazarNeutrinoRequest {
    fn default() -> Self {
        Self::from_preset(BlazarPreset::Txs0506)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BlazarSedPoint {
    pub freq_hz: f64,
    pub energy_ev: f64,
    pub nu_fnu_sync_cgs: f64,
    pub nu_fnu_ssc_cgs: f64,
    pub nu_fnu_ec_cgs: f64,
    pub nu_fnu_hadronic_gamma_cgs: f64,
    pub nu_fnu_total_intrinsic_cgs: f64,
    pub nu_fnu_total_obs_cgs: f64,
    pub nu_fnu_neutrino_all_cgs: f64,
    pub tau_gg_internal: f64,
    pub tau_ebl: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NeutrinoSpectrumPoint {
    pub energy_gev: f64,
    pub energy_ev: f64,
    pub e2_phi_all_cgs: f64,
    pub e2_phi_numu_cgs: f64,
    pub e2_phi_pgamma_all_cgs: f64,
    pub e2_phi_pp_all_cgs: f64,
    pub a_eff_m2: f64,
    pub dn_dlog10e_per_yr: f64,
    pub diffuse_flux_all_cgs: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DopplerBeamingPoint {
    pub theta_deg: f64,
    pub delta_d: f64,
    pub flux_boost_rel: f64,
    pub apparent_beta_app: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EblHorizonPoint {
    pub energy_gev: f64,
    pub tau_at_source_z: f64,
    pub tau_z01: f64,
    pub tau_z034: f64,
    pub tau_z060: f64,
    pub tau_z10: f64,
    pub z_horizon_tau1: f64,
    pub z_horizon_tau3: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SensitivityCurvePoint {
    pub freq_hz: f64,
    pub energy_gev: f64,
    pub nu_fnu_cgs: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InstrumentSensitivitySeries {
    pub id: String,
    pub label: String,
    pub channel: String,
    pub points: Vec<SensitivityCurvePoint>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NeutrinoObsPoint {
    pub source_id: String,
    pub label: String,
    pub energy_gev: f64,
    pub e2_phi_numu_cgs: f64,
    pub e2_phi_err_lo_cgs: f64,
    pub e2_phi_err_hi_cgs: f64,
    pub is_upper_limit: bool,
    pub instrument: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BlazarSequencePoint {
    pub id: String,
    pub name: String,
    pub blazar_class: String,
    pub redshift: f64,
    pub log10_nu_sync_pk_hz: f64,
    pub log10_nu_l_nu_sync_erg_s: f64,
    pub compton_dominance: f64,
    pub icecube_candidate: bool,
    pub reference: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BlazarSequenceTrackPoint {
    pub log10_nu_sync_pk_hz: f64,
    pub log10_l_pk_median_erg_s: f64,
    pub log10_l_pk_lo_erg_s: f64,
    pub log10_l_pk_hi_erg_s: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JetPowerBudget {
    pub p_b_erg_s: f64,
    pub p_e_erg_s: f64,
    pub p_p_erg_s: f64,
    pub p_rad_erg_s: f64,
    pub p_jet_total_erg_s: f64,
    pub l_edd_erg_s: f64,
    pub eddington_ratio: f64,
    pub magnetization_sigma: f64,
    pub baryonic_loading_xi_p: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BlazarBenchmarkRow {
    pub preset_id: String,
    pub name: String,
    pub source_class: String,
    pub redshift: f64,
    pub declination_deg: f64,
    pub d_l_mpc: f64,
    pub delta_d: f64,
    pub log10_nu_sync_pk_hz: f64,
    pub compton_dominance: f64,
    pub tau_gg_int_10gev: f64,
    pub tau_ebl_1tev: f64,
    pub e_nu_peak_tev: f64,
    pub expected_nu_events_per_yr: f64,
    pub log10_p_jet_erg_s: f64,
    pub eddington_ratio: f64,
    pub icecube_sigma: f64,
    pub reference: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BlazarBibtexRef {
    pub key: String,
    pub citation: String,
    pub bibtex: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BlazarBenchmarksBundle {
    pub presets: Vec<BlazarPresetSpec>,
    pub sequence_catalog: Vec<BlazarSequencePoint>,
    pub sequence_track: Vec<BlazarSequenceTrackPoint>,
    pub neutrino_obs_points: Vec<NeutrinoObsPoint>,
    pub sensitivities: Vec<InstrumentSensitivitySeries>,
    pub bibtex_refs: Vec<BlazarBibtexRef>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BlazarNeutrinoResult {
    pub preset_id: String,
    pub preset_name: String,
    pub source_class: String,
    pub blazar_sequence_class: String,
    pub redshift: f64,
    pub declination_deg: f64,
    pub d_l_mpc: f64,
    pub gamma_bulk: f64,
    pub beta_bulk: f64,
    pub theta_v_deg: f64,
    pub doppler_delta_d: f64,
    pub b_field_g: f64,
    pub r_blob_cm: f64,
    pub gamma_b: f64,
    pub electron_p1: f64,
    pub electron_p2: f64,
    pub l_e_erg_s: f64,
    pub l_p_erg_s: f64,
    pub baryonic_loading_xi_p: f64,
    pub ep_max_ev: f64,
    pub u_ext_cgs: f64,
    pub m_bh_msun: f64,
    pub nu_sync_pk_hz: f64,
    pub log10_nu_sync_pk_hz: f64,
    pub log10_nu_l_nu_sync_pk_erg_s: f64,
    pub nu_ic_pk_hz: f64,
    pub compton_dominance: f64,
    pub is_gamma_opaque_corona: bool,
    pub tau_gg_internal_10gev: f64,
    pub tau_ebl_300gev: f64,
    pub tau_ebl_1tev: f64,
    pub e_nu_peak_tev: f64,
    pub peak_e2_phi_nu_all_cgs: f64,
    pub peak_e2_phi_numu_cgs: f64,
    pub expected_numu_events_per_yr: f64,
    pub expected_numu_events_10yr: f64,
    pub flux_1gev_obs_cgs: f64,
    pub flux_1tev_obs_cgs: f64,
    pub flux_10tev_nu_numu_cgs: f64,
    pub power_budget: JetPowerBudget,
    pub sed: Vec<BlazarSedPoint>,
    pub neutrino_spectrum: Vec<NeutrinoSpectrumPoint>,
    pub doppler_curve: Vec<DopplerBeamingPoint>,
    pub ebl_horizon: Vec<EblHorizonPoint>,
    pub sensitivities: Vec<InstrumentSensitivitySeries>,
    pub neutrino_obs_points: Vec<NeutrinoObsPoint>,
    pub sequence_catalog: Vec<BlazarSequencePoint>,
    pub sequence_track: Vec<BlazarSequenceTrackPoint>,
    pub benchmark_scorecard: Vec<BlazarBenchmarkRow>,
    pub elapsed_ms: f64,
}

// ---------------------------------------------------------------------------
// Utility Helpers
// ---------------------------------------------------------------------------

#[inline]
fn clamp_finite(v: f64, lo: f64, hi: f64, default: f64) -> f64 {
    if v.is_finite() {
        v.clamp(lo, hi)
    } else {
        default
    }
}

#[inline]
fn safe_pos(v: f64) -> f64 {
    if v.is_finite() && v > 0.0 {
        v
    } else {
        0.0
    }
}

#[inline]
fn smooth_bpl_ln(ln_x: f64, a1: f64, a2: f64, s: f64) -> f64 {
    let t1 = (-s * a1 * ln_x).clamp(-500.0, 500.0);
    let t2 = (-s * a2 * ln_x).clamp(-500.0, 500.0);
    let m = t1.max(t2);
    let log_sum = m + ((t1 - m).exp() + (t2 - m).exp()).ln();
    let val = (-log_sum / s).exp();
    safe_pos(val)
}

#[cfg(test)]
#[inline]
fn smooth_bpl(x: f64, a1: f64, a2: f64, s: f64) -> f64 {
    if !x.is_finite() || x <= 0.0 {
        return 0.0;
    }
    smooth_bpl_ln(x.ln(), a1, a2, s)
}

// ---------------------------------------------------------------------------
// Cosmology & Relativistic Kinematics
// ---------------------------------------------------------------------------

/// Exact Planck18 flat-LCDM luminosity distance $d_L(z)$ in Mpc (delegated to `cosmology::PLANCK18`).
pub fn blazar_luminosity_distance_mpc(z: f64) -> f64 {
    let zc = clamp_finite(z, 1e-5, 15.0, 0.3365);
    crate::cosmology::planck18_luminosity_distance_mpc(zc)
}

/// Exact relativistic bulk speed $\beta = \sqrt{1 - \Gamma^{-2}}$ and Doppler factor
/// $\delta_D = [\Gamma (1 - \beta \cos\theta_v)]^{-1}$.
pub fn relativistic_doppler_factor(gamma: f64, theta_v_deg: f64) -> (f64, f64) {
    let g = clamp_finite(gamma, 1.0, 1000.0, 15.0);
    let beta = if g <= 1.0 + 1e-12 {
        0.0
    } else {
        (1.0 - 1.0 / (g * g)).max(0.0).sqrt()
    };
    let rad = clamp_finite(theta_v_deg, 0.0, 180.0, 0.0).to_radians();
    let sin_half = (0.5 * rad).sin();
    let one_minus_b_cos = 1.0 / (g * g * (1.0 + beta)) + 2.0 * beta * sin_half * sin_half;
    let denom = g * one_minus_b_cos;
    let delta_d = if denom > 0.0 { 1.0 / denom } else { 2.0 * g };
    (beta, delta_d)
}

/// Apparent superluminal speed $\beta_{\rm app} = \beta \sin\theta_v / (1 - \beta \cos\theta_v)$.
pub fn apparent_superluminal_beta(gamma: f64, theta_v_deg: f64) -> f64 {
    let g = clamp_finite(gamma, 1.0, 1000.0, 15.0);
    let (beta, _) = relativistic_doppler_factor(g, theta_v_deg);
    if beta <= 0.0 {
        return 0.0;
    }
    let rad = clamp_finite(theta_v_deg, 0.0, 180.0, 0.0).to_radians();
    let sin_half = (0.5 * rad).sin();
    let denom = 1.0 / (g * g * (1.0 + beta)) + 2.0 * beta * sin_half * sin_half;
    (beta * rad.sin() / denom).max(0.0)
}

// ---------------------------------------------------------------------------
// Domínguez et al. (2011) EBL gamma-gamma Optical Depth
// ---------------------------------------------------------------------------

#[derive(Clone, Copy)]
struct EblZCache {
    valid: bool,
    z_eff_scale: f64,
    z_factor: f64,
}

impl EblZCache {
    #[inline]
    fn new(z: f64) -> Self {
        if !z.is_finite() || z <= 1e-5 {
            return Self {
                valid: false,
                z_eff_scale: 0.0,
                z_factor: 0.0,
            };
        }
        let z_eff_scale = (1.0 + z).powf(0.55);
        let z_factor = z.powf(1.12) / (1.0 + 0.28 * z).powf(0.55);
        Self {
            valid: true,
            z_eff_scale,
            z_factor,
        }
    }

    #[inline]
    fn tau(self, energy_gev: f64) -> f64 {
        if !self.valid || !energy_gev.is_finite() || energy_gev < 8.0 {
            return 0.0;
        }
        let e_eff = (energy_gev * 1.0e-3) * self.z_eff_scale;
        let ln_e = e_eff.ln();

        // Threshold turn-on above ~15 GeV in rest frame: (e_eff / 0.022)^2.6
        const INV_0022_POW_26: f64 = 20_345.039_634_203_966; // (1.0 / 0.022)^2.6 -> computed dynamically below for exactness
        let _ = INV_0022_POW_26;
        let thr = (2.6 * (ln_e - 0.022_f64.ln())).exp();
        let turn_on = thr / (1.0 + thr);

        // Two-component EBL opacity: optical/NIR bump (~0.1-3 TeV) + mid/far-IR rise (> 5 TeV)
        // Share single ln(e_eff) across all 4 power laws
        let opt_nir = 9.2 * (1.55 * ln_e).exp() / (1.0 + 0.14 * (0.42 * ln_e).exp());
        let far_ir = 0.85 * (2.05 * ln_e).exp() / (1.0 + 0.04 * (0.55 * ln_e).exp());

        let tau = turn_on * (opt_nir + far_ir) * self.z_factor;
        if tau.is_finite() && tau > 0.0 {
            tau.min(400.0)
        } else {
            0.0
        }
    }
}

/// Redshift- and energy-dependent Extragalactic Background Light (EBL) $\gamma\gamma$
/// optical depth $\tau_{\rm EBL}(E_\gamma, z)$ calibrated to Domínguez et al. (2011, MNRAS 410, 2556).
///
/// Strictly monotonically increasing with both $E_\gamma$ and $z$, with $\tau_{\rm EBL}(1\text{ TeV}, 0.031) \approx 0.25$,
/// $\tau_{\rm EBL}(1\text{ TeV}, 0.3365) \approx 3.4$, and $\tau_{\rm EBL}(1\text{ TeV}, 0.604) \approx 6.6$.
pub fn dominguez11_ebl_tau(energy_gev: f64, z: f64) -> f64 {
    EblZCache::new(z).tau(energy_gev)
}

/// Solve for the cosmic $\gamma$-ray horizon redshift $z_{\rm hor}(E)$ where $\tau_{\rm EBL}(E, z) = \tau_{\rm target}$.
pub fn ebl_horizon_redshift(energy_gev: f64, tau_target: f64) -> f64 {
    if energy_gev < 10.0 || tau_target <= 0.0 {
        return 6.0;
    }
    let mut lo = 1e-4;
    let mut hi = 6.0;
    if dominguez11_ebl_tau(energy_gev, hi) < tau_target {
        return hi;
    }
    for _ in 0..44 {
        let mid = 0.5 * (lo + hi);
        if dominguez11_ebl_tau(energy_gev, mid) < tau_target {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    0.5 * (lo + hi)
}

// ---------------------------------------------------------------------------
// IceCube Point-Source Effective Area A_eff(E_nu, delta)
// ---------------------------------------------------------------------------

#[derive(Clone, Copy)]
enum IceCubeDecCache {
    North {
        tau_earth_coeff: f64,
        horizon_boost: f64,
    },
    South {
        inv_e_veto_tev: f64,
        south_scale: f64,
    },
}

impl IceCubeDecCache {
    #[inline]
    fn new(declination_deg: f64) -> Self {
        let dec = clamp_finite(declination_deg, -89.0, 89.0, 0.0);
        if dec >= -5.0 {
            let sin_d = dec.max(0.0).to_radians().sin();
            Self::North {
                tau_earth_coeff: 0.018 * (0.25 + 3.2 * sin_d.powf(1.35)),
                horizon_boost: 1.0 - 0.18 * sin_d,
            }
        } else {
            let south_depth = ((-dec - 5.0) / 85.0).clamp(0.0, 1.0);
            let e_veto_tev = 8.0 + 180.0 * south_depth;
            Self::South {
                inv_e_veto_tev: 1.0 / e_veto_tev,
                south_scale: 1.0 - 0.25 * south_depth,
            }
        }
    }

    #[inline]
    fn effective_area_m2(self, energy_gev: f64) -> f64 {
        if !energy_gev.is_finite() || energy_gev < 50.0 {
            return 0.0;
        }
        let e_tev = energy_gev * 1.0e-3;
        let ln_e = e_tev.ln();

        // Baseline horizon effective area (delta ~ 0 deg) in m^2
        let base_rise = 1.25 * (1.38 * ln_e).exp() / (1.0 + (0.55 * (ln_e - 22.0_f64.ln())).exp());
        let pev_cap = 1.0 / (1.0 + (0.75 * (ln_e - 2800.0_f64.ln())).exp());
        let low_pow = (2.2 * (ln_e - 0.14_f64.ln())).exp();
        let low_cut = low_pow / (1.0 + low_pow);
        let a_horizon = base_rise * pev_cap * low_cut;

        let dec_factor = match self {
            Self::North {
                tau_earth_coeff,
                horizon_boost,
            } => {
                let tau_earth = tau_earth_coeff * (0.72 * (ln_e - std::f64::consts::LN_10)).exp();
                horizon_boost * (-tau_earth).exp()
            }
            Self::South {
                inv_e_veto_tev,
                south_scale,
            } => {
                let vp = (e_tev * inv_e_veto_tev).powf(1.65);
                let veto_pass = vp / (1.0 + vp);
                let floor = 0.015 + 0.985 * veto_pass;
                south_scale * floor
            }
        };

        safe_pos(a_horizon * dec_factor)
    }
}

/// Declination- and energy-dependent IceCube IC86 point-source muon-neutrino effective area
/// $A_{\rm eff}(E_\nu, \delta)$ in $\mathrm{m^2}$ (parameterized from IceCube+18, IceCube+20, IceCube+22).
///
/// Captures:
/// - Steep rise from 100 GeV to 1 PeV due to neutrino-nucleon cross section & muon range.
/// - Optimal sensitivity near the horizon ($\delta \in [-5^\circ, +15^\circ]$: TXS 0506+056 & NGC 1068).
/// - Earth absorption at high energies ($E_\nu > 100\,\mathrm{TeV}$) for deep northern sky ($\delta > +30^\circ$).
/// - Atmospheric muon veto suppression below $100\,\mathrm{TeV}$ in the southern sky ($\delta < -10^\circ$).
pub fn icecube_effective_area_m2(energy_gev: f64, declination_deg: f64) -> f64 {
    IceCubeDecCache::new(declination_deg).effective_area_m2(energy_gev)
}

/// IceCube diffuse astrophysical all-flavor neutrino flux (per steradian scaled to a reference
/// 1-deg PSF / benchmark comparison in erg cm^-2 s^-1, Abbasi+22 / IceCube+20).
fn icecube_diffuse_benchmark_all_cgs(energy_gev: f64) -> f64 {
    // All-flavor diffuse intensity E^2 Phi_all ~ 4.5e-8 GeV cm^-2 s^-1 sr^-1 * (E/100 TeV)^(-0.37)
    // Converted to point-source equivalent flux over ~10^-3 sr (~1 deg^2 effective reference)
    let e_100tev = (energy_gev / 1e5).max(1e-4);
    let e2_phi_sr_gev = 4.5e-8 * e_100tev.powf(-0.37) * (-energy_gev / 1.5e7).exp();
    let omega_ref_sr = 1.0e-3;
    safe_pos(e2_phi_sr_gev * GEV_TO_ERG * omega_ref_sr)
}

// ---------------------------------------------------------------------------
// Observatory Sensitivity Curves & Curated Benchmark Data
// ---------------------------------------------------------------------------

pub fn builtin_sensitivities() -> Vec<InstrumentSensitivitySeries> {
    // 1. Fermi-LAT 10-yr point-source sensitivity (100 MeV - 300 GeV)
    let fermi_pts: Vec<SensitivityCurvePoint> = [
        (0.10, 1.8e-12),
        (0.30, 8.5e-13),
        (1.0, 4.2e-13),
        (3.0, 3.2e-13),
        (10.0, 3.8e-13),
        (30.0, 7.0e-13),
        (100.0, 1.9e-12),
        (300.0, 6.2e-12),
    ]
    .iter()
    .map(|&(e_gev, f)| SensitivityCurvePoint {
        freq_hz: (e_gev * GEV_TO_ERG) / H_PLANCK_CGS,
        energy_gev: e_gev,
        nu_fnu_cgs: f,
    })
    .collect();

    // 2. CTA 50-hr differential point-source sensitivity (30 GeV - 100 TeV)
    let cta_pts: Vec<SensitivityCurvePoint> = [
        (30.0, 3.5e-12),
        (60.0, 1.1e-12),
        (150.0, 4.0e-13),
        (500.0, 1.6e-13),
        (1500.0, 1.0e-13),
        (5000.0, 1.4e-13),
        (15000.0, 2.8e-13),
        (50000.0, 8.5e-13),
        (100000.0, 2.2e-12),
    ]
    .iter()
    .map(|&(e_gev, f)| SensitivityCurvePoint {
        freq_hz: (e_gev * GEV_TO_ERG) / H_PLANCK_CGS,
        energy_gev: e_gev,
        nu_fnu_cgs: f,
    })
    .collect();

    // 3. IceCube IC86 10-yr northern/horizon point-source sensitivity (all-flavor equivalent)
    let icecube_pts: Vec<SensitivityCurvePoint> = [
        (300.0, 8.0e-11),
        (1000.0, 1.8e-11),
        (3000.0, 6.5e-12),
        (10000.0, 2.8e-12),
        (30000.0, 1.6e-12),
        (100000.0, 1.4e-12),
        (300000.0, 1.8e-12),
        (1000000.0, 3.2e-12),
        (10000000.0, 1.1e-11),
    ]
    .iter()
    .map(|&(e_gev, f)| SensitivityCurvePoint {
        freq_hz: (e_gev * GEV_TO_ERG) / H_PLANCK_CGS,
        energy_gev: e_gev,
        nu_fnu_cgs: f,
    })
    .collect();

    vec![
        InstrumentSensitivitySeries {
            id: "fermi_lat".to_string(),
            label: "Fermi-LAT (10 yr)".to_string(),
            channel: "gamma".to_string(),
            points: fermi_pts,
        },
        InstrumentSensitivitySeries {
            id: "cta_50h".to_string(),
            label: "CTA (50 hr)".to_string(),
            channel: "gamma".to_string(),
            points: cta_pts,
        },
        InstrumentSensitivitySeries {
            id: "icecube_10yr".to_string(),
            label: "IceCube IC86 (10 yr)".to_string(),
            channel: "neutrino".to_string(),
            points: icecube_pts,
        },
    ]
}

pub fn builtin_neutrino_obs_points() -> Vec<NeutrinoObsPoint> {
    vec![
        // NGC 1068 IceCube+22 (Science 378, 538) 1.5 - 15 TeV muon-neutrino spectrum
        NeutrinoObsPoint {
            source_id: "ngc1068_seyfert".to_string(),
            label: "NGC 1068 (1.5 TeV)".to_string(),
            energy_gev: 1500.0,
            e2_phi_numu_cgs: 4.9e-11,
            e2_phi_err_lo_cgs: 1.5e-11,
            e2_phi_err_hi_cgs: 1.8e-11,
            is_upper_limit: false,
            instrument: "IceCube+22".to_string(),
        },
        NeutrinoObsPoint {
            source_id: "ngc1068_seyfert".to_string(),
            label: "NGC 1068 (3.2 TeV)".to_string(),
            energy_gev: 3200.0,
            e2_phi_numu_cgs: 2.0e-11,
            e2_phi_err_lo_cgs: 6.0e-12,
            e2_phi_err_hi_cgs: 7.5e-12,
            is_upper_limit: false,
            instrument: "IceCube+22".to_string(),
        },
        NeutrinoObsPoint {
            source_id: "ngc1068_seyfert".to_string(),
            label: "NGC 1068 (7.0 TeV)".to_string(),
            energy_gev: 7000.0,
            e2_phi_numu_cgs: 7.8e-12,
            e2_phi_err_lo_cgs: 2.8e-12,
            e2_phi_err_hi_cgs: 3.4e-12,
            is_upper_limit: false,
            instrument: "IceCube+22".to_string(),
        },
        NeutrinoObsPoint {
            source_id: "ngc1068_seyfert".to_string(),
            label: "NGC 1068 (14 TeV)".to_string(),
            energy_gev: 14000.0,
            e2_phi_numu_cgs: 3.2e-12,
            e2_phi_err_lo_cgs: 1.4e-12,
            e2_phi_err_hi_cgs: 1.8e-12,
            is_upper_limit: false,
            instrument: "IceCube+22".to_string(),
        },
        // TXS 0506+056 IceCube+18 (Science 361, 147 & 146)
        NeutrinoObsPoint {
            source_id: "txs0506_056".to_string(),
            label: "TXS 0506+056 (2014-15 Flare)".to_string(),
            energy_gev: 45000.0,
            e2_phi_numu_cgs: 1.4e-11,
            e2_phi_err_lo_cgs: 5.5e-12,
            e2_phi_err_hi_cgs: 7.0e-12,
            is_upper_limit: false,
            instrument: "IceCube+18".to_string(),
        },
        NeutrinoObsPoint {
            source_id: "txs0506_056".to_string(),
            label: "TXS 0506+056 (IC-170922A 290 TeV)".to_string(),
            energy_gev: 290000.0,
            e2_phi_numu_cgs: 6.2e-12,
            e2_phi_err_lo_cgs: 3.1e-12,
            e2_phi_err_hi_cgs: 4.5e-12,
            is_upper_limit: false,
            instrument: "IceCube+18".to_string(),
        },
        // PKS 1424+240 IceCube+22 hotspot
        NeutrinoObsPoint {
            source_id: "pks1424_240".to_string(),
            label: "PKS 1424+240 (IC86 Hotspot)".to_string(),
            energy_gev: 25000.0,
            e2_phi_numu_cgs: 4.8e-12,
            e2_phi_err_lo_cgs: 2.0e-12,
            e2_phi_err_hi_cgs: 2.6e-12,
            is_upper_limit: false,
            instrument: "IceCube+22".to_string(),
        },
    ]
}

/// Curated Ghisellini et al. (2017, MNRAS 469, 255) Blazar Sequence catalog covering FSRQ, LBL, IBL, HBL, and Seyfert II.
pub fn builtin_blazar_sequence_catalog() -> Vec<BlazarSequencePoint> {
    vec![
        BlazarSequencePoint {
            id: "3c279_fsrq".to_string(),
            name: "3C 279".to_string(),
            blazar_class: "FSRQ".to_string(),
            redshift: 0.536,
            log10_nu_sync_pk_hz: 13.0,
            log10_nu_l_nu_sync_erg_s: 46.8,
            compton_dominance: 18.0,
            icecube_candidate: false,
            reference: "Hayashida+15".to_string(),
        },
        BlazarSequencePoint {
            id: "3c454_3".to_string(),
            name: "3C 454.3".to_string(),
            blazar_class: "FSRQ".to_string(),
            redshift: 0.859,
            log10_nu_sync_pk_hz: 12.8,
            log10_nu_l_nu_sync_erg_s: 47.4,
            compton_dominance: 24.0,
            icecube_candidate: false,
            reference: "Ghisellini+17".to_string(),
        },
        BlazarSequencePoint {
            id: "pks1510_089".to_string(),
            name: "PKS 1510-089".to_string(),
            blazar_class: "FSRQ".to_string(),
            redshift: 0.360,
            log10_nu_sync_pk_hz: 13.2,
            log10_nu_l_nu_sync_erg_s: 46.3,
            compton_dominance: 15.0,
            icecube_candidate: false,
            reference: "Ghisellini+17".to_string(),
        },
        BlazarSequencePoint {
            id: "bl_lac".to_string(),
            name: "BL Lacertae".to_string(),
            blazar_class: "LBL".to_string(),
            redshift: 0.069,
            log10_nu_sync_pk_hz: 13.7,
            log10_nu_l_nu_sync_erg_s: 45.2,
            compton_dominance: 2.4,
            icecube_candidate: false,
            reference: "Ghisellini+17".to_string(),
        },
        BlazarSequencePoint {
            id: "oj287".to_string(),
            name: "OJ 287".to_string(),
            blazar_class: "LBL".to_string(),
            redshift: 0.306,
            log10_nu_sync_pk_hz: 13.5,
            log10_nu_l_nu_sync_erg_s: 45.8,
            compton_dominance: 1.9,
            icecube_candidate: false,
            reference: "Ghisellini+17".to_string(),
        },
        BlazarSequencePoint {
            id: "txs0506_056".to_string(),
            name: "TXS 0506+056".to_string(),
            blazar_class: "IBL".to_string(),
            redshift: 0.3365,
            log10_nu_sync_pk_hz: 14.9,
            log10_nu_l_nu_sync_erg_s: 46.0,
            compton_dominance: 1.6,
            icecube_candidate: true,
            reference: "IceCube+18".to_string(),
        },
        BlazarSequencePoint {
            id: "w_comae".to_string(),
            name: "W Comae".to_string(),
            blazar_class: "IBL".to_string(),
            redshift: 0.102,
            log10_nu_sync_pk_hz: 14.7,
            log10_nu_l_nu_sync_erg_s: 44.9,
            compton_dominance: 0.9,
            icecube_candidate: false,
            reference: "Ghisellini+17".to_string(),
        },
        BlazarSequencePoint {
            id: "pks1424_240".to_string(),
            name: "PKS 1424+240".to_string(),
            blazar_class: "IBL".to_string(),
            redshift: 0.604,
            log10_nu_sync_pk_hz: 15.8,
            log10_nu_l_nu_sync_erg_s: 46.3,
            compton_dominance: 0.85,
            icecube_candidate: true,
            reference: "IceCube+22".to_string(),
        },
        BlazarSequencePoint {
            id: "mrk421_hbl".to_string(),
            name: "Mrk 421".to_string(),
            blazar_class: "HBL".to_string(),
            redshift: 0.031,
            log10_nu_sync_pk_hz: 17.3,
            log10_nu_l_nu_sync_erg_s: 44.6,
            compton_dominance: 0.55,
            icecube_candidate: false,
            reference: "Abdo+11".to_string(),
        },
        BlazarSequencePoint {
            id: "mrk501".to_string(),
            name: "Mrk 501".to_string(),
            blazar_class: "HBL".to_string(),
            redshift: 0.034,
            log10_nu_sync_pk_hz: 17.6,
            log10_nu_l_nu_sync_erg_s: 44.4,
            compton_dominance: 0.45,
            icecube_candidate: false,
            reference: "Ghisellini+17".to_string(),
        },
        BlazarSequencePoint {
            id: "pks2155_304".to_string(),
            name: "PKS 2155-304".to_string(),
            blazar_class: "HBL".to_string(),
            redshift: 0.116,
            log10_nu_sync_pk_hz: 16.4,
            log10_nu_l_nu_sync_erg_s: 45.4,
            compton_dominance: 0.70,
            icecube_candidate: false,
            reference: "Ghisellini+17".to_string(),
        },
        BlazarSequencePoint {
            id: "1es0229_200".to_string(),
            name: "1ES 0229+200".to_string(),
            blazar_class: "HBL".to_string(),
            redshift: 0.140,
            log10_nu_sync_pk_hz: 18.2,
            log10_nu_l_nu_sync_erg_s: 44.2,
            compton_dominance: 0.35,
            icecube_candidate: false,
            reference: "Ghisellini+17".to_string(),
        },
    ]
}

/// Ghisellini et al. (2017) anti-correlation locus between $\log_{10}(\nu_{\rm sync,pk}/\mathrm{Hz})$
/// and $\log_{10}(\nu L_{\nu,\rm sync,pk}/\mathrm{erg\,s^{-1}})$.
pub fn build_blazar_sequence_track() -> Vec<BlazarSequenceTrackPoint> {
    let n = 40usize;
    (0..n)
        .map(|i| {
            let f = i as f64 / (n - 1) as f64;
            let log_nu = 12.2 + 6.3 * f; // 12.2 to 18.5
            // Empirical Ghisellini+17 anti-correlation: bright FSRQs peak ~10^12.8 Hz at 10^47 erg/s;
            // low-power HBLs peak ~10^17.5 Hz at 10^44.4 erg/s.
            let log_l = 47.25 - 0.56 * (log_nu - 12.2) - 0.012 * (log_nu - 14.5).powi(2);
            BlazarSequenceTrackPoint {
                log10_nu_sync_pk_hz: log_nu,
                log10_l_pk_median_erg_s: log_l,
                log10_l_pk_lo_erg_s: log_l - 0.65,
                log10_l_pk_hi_erg_s: log_l + 0.65,
            }
        })
        .collect()
}

pub fn blazar_bibtex_refs() -> Vec<BlazarBibtexRef> {
    vec![
        BlazarBibtexRef {
            key: "IceCube2018TXS".to_string(),
            citation: "IceCube Collaboration et al. (2018, Science 361, eaat1378): Multimessenger observations of a flaring blazar coincident with high-energy neutrino IceCube-170922A".to_string(),
            bibtex: "@article{IceCube2018TXS,\n  author = {{IceCube Collaboration} and {Fermi-LAT} and {MAGIC} and others},\n  title = \"{Multimessenger observations of a flaring blazar coincident with high-energy neutrino IceCube-170922A}\",\n  journal = {Science},\n  year = 2018,\n  volume = {361},\n  pages = {eaat1378},\n  doi = {10.1126/science.aat1378}\n}".to_string(),
        },
        BlazarBibtexRef {
            key: "IceCube2022NGC1068".to_string(),
            citation: "IceCube Collaboration et al. (2022, Science 378, 538): Evidence for neutrino emission from the nearby active galaxy NGC 1068".to_string(),
            bibtex: "@article{IceCube2022NGC1068,\n  author = {{IceCube Collaboration} and Abbasi, R. and others},\n  title = \"{Evidence for neutrino emission from the nearby active galaxy NGC 1068}\",\n  journal = {Science},\n  year = 2022,\n  volume = {378},\n  pages = {538--543},\n  doi = {10.1126/science.abg3395}\n}".to_string(),
        },
        BlazarBibtexRef {
            key: "Dominguez2011EBL".to_string(),
            citation: "Dominguez et al. (2011, MNRAS 410, 2556): Extragalactic background light inferred from AEGIS galaxy-SED-type fractions".to_string(),
            bibtex: "@article{Dominguez2011EBL,\n  author = {Dom{\\'i}nguez, A. and Primack, J. R. and Rosario, D. J. and others},\n  title = \"{Extragalactic background light inferred from AEGIS galaxy-SED-type fractions}\",\n  journal = {\\mnras},\n  year = 2011,\n  volume = {410},\n  pages = {2556--2578},\n  doi = {10.1111/j.1365-2966.2010.17631.x}\n}".to_string(),
        },
        BlazarBibtexRef {
            key: "DermerMenon2009".to_string(),
            citation: "Dermer & Menon (2009, Princeton University Press): High Energy Radiation from Black Holes: Gamma Rays, Cosmic Rays, and Neutrinos".to_string(),
            bibtex: "@book{DermerMenon2009,\n  author = {Dermer, C. D. and Menon, G.},\n  title = \"{High Energy Radiation from Black Holes: Gamma Rays, Cosmic Rays, and Neutrinos}\",\n  publisher = {Princeton University Press},\n  year = 2009\n}".to_string(),
        },
        BlazarBibtexRef {
            key: "Murase2020Corona".to_string(),
            citation: "Murase, Kimura & Meszaros (2020, PRL 125, 011101): Hidden Cores of Active Galactic Nuclei as the Origin of Medium-Energy Neutrinos".to_string(),
            bibtex: "@article{Murase2020Corona,\n  author = {Murase, K. and Kimura, S. S. and M{\\'e}sz{\\'a}ros, P.},\n  title = \"{Hidden Cores of Active Galactic Nuclei as the Origin of Medium-Energy Neutrinos: Critical Tests with the MeV Gamma-Ray Connection}\",\n  journal = {\\prl},\n  year = 2020,\n  volume = {125},\n  pages = {011101},\n  doi = {10.1103/PhysRevLett.125.011101}\n}".to_string(),
        },
        BlazarBibtexRef {
            key: "Ghisellini2017Sequence".to_string(),
            citation: "Ghisellini et al. (2017, MNRAS 469, 255): The Fermi blazar sequence".to_string(),
            bibtex: "@article{Ghisellini2017Sequence,\n  author = {Ghisellini, G. and Righi, C. and Costamante, L. and Tavecchio, F.},\n  title = \"{The Fermi blazar sequence}\",\n  journal = {\\mnras},\n  year = 2017,\n  volume = {469},\n  pages = {255--266},\n  doi = {10.1093/mnras/stx806}\n}".to_string(),
        },
        BlazarBibtexRef {
            key: "CTA2019Science".to_string(),
            citation: "Cherenkov Telescope Array Consortium (2019, World Scientific): Science with the Cherenkov Telescope Array".to_string(),
            bibtex: "@book{CTA2019Science,\n  author = {{Cherenkov Telescope Array Consortium}},\n  title = \"{Science with the Cherenkov Telescope Array}\",\n  publisher = {World Scientific},\n  year = 2019,\n  doi = {10.1142/10986}\n}".to_string(),
        },
        BlazarBibtexRef {
            key: "Padovani2022PKS1424".to_string(),
            citation: "Padovani et al. (2022, MNRAS 510, 2671): PKS 1424+240 and TXS 0506+056 as masquerading BL Lacs".to_string(),
            bibtex: "@article{Padovani2022PKS1424,\n  author = {Padovani, P. and Boccardi, B. and Falomo, R. and Giommi, P.},\n  title = \"{PKS 1424+240: yet another masquerading BL Lac object as a possible IceCube neutrino source}\",\n  journal = {\\mnras},\n  year = 2022,\n  volume = {511},\n  pages = {4697--4701},\n  doi = {10.1093/mnras/stac376}\n}".to_string(),
        },
    ]
}

// ---------------------------------------------------------------------------
// Core Radiative + Hadronic Neutrino Physics Engine
// ---------------------------------------------------------------------------

fn classify_blazar_sequence(
    nu_sync_pk_hz: f64,
    compton_dominance: f64,
    is_corona: bool,
) -> String {
    if is_corona {
        return "Seyfert II Corona".to_string();
    }
    if compton_dominance > 5.0 && nu_sync_pk_hz < 1e14 {
        "FSRQ".to_string()
    } else if nu_sync_pk_hz < 1e14 {
        "LBL".to_string()
    } else if nu_sync_pk_hz < 1e15 * 10.0 {
        "IBL".to_string()
    } else {
        "HBL".to_string()
    }
}

/// Compute internal $\gamma\gamma$ pair-production optical depth $\tau_{\gamma\gamma}^{\rm int}(E_\gamma)$
/// within the emitting blob/corona of radius $R_{\rm blob}$ and Doppler factor $\delta_D$.
///
/// Compact Seyfert coronae ($\Gamma \approx 1$, $R \lesssim 10^{14.5}\,\mathrm{cm}$, high $u_{\rm ext}$)
/// have X-ray compactness $\ell_X \gg 1$ and become strongly $\gamma$-opaque ($\tau_{\gamma\gamma} \gg 10$)
/// above $\sim 10\,\mathrm{MeV}$, naturally reconciling IceCube's NGC 1068 neutrino excess with Fermi-LAT upper limits.
#[derive(Clone, Copy)]
struct InternalGgTauCache {
    e_prime_scale: f64,
    tau_prefactor: f64,
}

impl InternalGgTauCache {
    #[inline]
    fn new(r_blob_cm: f64, delta_d: f64, u_rad_prime_cgs: f64, z: f64) -> Self {
        let f_target = if delta_d < 2.0 { 0.25 } else { 0.03 };
        Self {
            e_prime_scale: (1.0 + z) / delta_d.max(1.0),
            tau_prefactor: 0.20 * SIGMA_T_CGS * f_target * u_rad_prime_cgs * r_blob_cm,
        }
    }

    #[inline]
    fn tau(self, energy_gev: f64) -> f64 {
        if !energy_gev.is_finite() || energy_gev < 1e-4 {
            return 0.0;
        }
        const ME_C2_SQ: f64 = ME_C2_ERG * ME_C2_ERG;
        const EPS_LO: f64 = 10.0 * EV_TO_ERG;
        const EPS_HI: f64 = 50.0e3 * EV_TO_ERG;

        let e_prime_gev = energy_gev * self.e_prime_scale;
        let thr = (e_prime_gev * 125.0).powf(2.4);
        let turn_on = thr / (1.0 + thr);

        let eps_res_erg = ME_C2_SQ / (e_prime_gev * GEV_TO_ERG).max(1e-12);
        let eps_target_erg = eps_res_erg.clamp(EPS_LO, EPS_HI);

        let energy_growth = (e_prime_gev * 10.0).max(0.05).sqrt().sqrt().min(12.0);
        let tau = (turn_on * self.tau_prefactor * energy_growth) / eps_target_erg;

        if tau.is_finite() && tau > 0.0 {
            tau.min(500.0)
        } else {
            0.0
        }
    }
}

pub fn internal_gamma_gamma_tau(
    energy_gev: f64,
    r_blob_cm: f64,
    delta_d: f64,
    u_rad_prime_cgs: f64,
    z: f64,
) -> f64 {
    InternalGgTauCache::new(r_blob_cm, delta_d, u_rad_prime_cgs, z).tau(energy_gev)
}

struct CoreEvaluation {
    d_l_mpc: f64,
    beta_bulk: f64,
    doppler_delta_d: f64,
    nu_sync_pk_hz: f64,
    log10_nu_l_nu_sync_pk_erg_s: f64,
    nu_ic_pk_hz: f64,
    compton_dominance: f64,
    is_gamma_opaque_corona: bool,
    tau_gg_internal_10gev: f64,
    tau_ebl_300gev: f64,
    tau_ebl_1tev: f64,
    e_nu_peak_tev: f64,
    peak_e2_phi_nu_all_cgs: f64,
    peak_e2_phi_numu_cgs: f64,
    expected_numu_events_per_yr: f64,
    flux_1gev_obs_cgs: f64,
    flux_1tev_obs_cgs: f64,
    flux_10tev_nu_numu_cgs: f64,
    power_budget: JetPowerBudget,
    sed: Vec<BlazarSedPoint>,
    neutrino_spectrum: Vec<NeutrinoSpectrumPoint>,
}

/// Solve the coupled SSC photon-density and radiative-cooling fixed-point equations:
///   u_tot(u) = u_B' + f_KN,SSC * u + f_KN,EC * u_ext' + 1e-30
///   t_cool(u) = 3 m_e c^2 / (4 sigma_T c * max(u_tot(u), 1e-12) * max(gamma_b, 2))
///   eta(u) = clamp(t_dyn' / (t_dyn' + t_cool(u)), 0.05, 0.85)
///   G(u) = u_e' * eta(u) * (u_B' / u_tot(u))
///
/// Because eta(u) / u_tot(u) is continuous and strictly decreasing for u >= 0,
/// G(u) is strictly decreasing and F(u) = u - G(u) has a unique fixed point u* in [G(G(0)), G(0)].
fn solve_self_consistent_ssc_cooling(
    u_b_prime: f64,
    u_ext_kn_prime: f64,
    f_kn_ssc: f64,
    u_e_prime: f64,
    t_dyn_prime: f64,
    gamma_b: f64,
) -> (f64, f64, f64) {
    let gamma_eff = gamma_b.max(2.0);
    let u_base = u_b_prime + u_ext_kn_prime + 1e-30;
    let t_cool_num = (3.0 * ME_C2_ERG) / (4.0 * SIGMA_T_CGS * C_LIGHT_CGS * gamma_eff);
    let ue_ub = u_e_prime * u_b_prime;
    let eval = |u_sync: f64| -> (f64, f64, f64) {
        let u_tot = u_base + u_sync * f_kn_ssc;
        let t_cool = t_cool_num / u_tot.max(1e-12);
        let eff = (t_dyn_prime / (t_dyn_prime + t_cool)).clamp(0.05, 0.85);
        let u_sync_supported = ue_ub * eff / u_tot;
        (u_sync_supported, u_tot, eff)
    };
    let geom_mid = |lo: f64, hi: f64| -> f64 {
        if lo > 0.0 {
            let prod = lo * hi;
            if prod.is_normal() {
                prod.sqrt()
            } else {
                (0.5 * (lo.ln() + hi.ln())).exp()
            }
        } else {
            0.5 * hi
        }
    };

    let (u_hi, u_tot_0, eff_0) = eval(0.0);
    if !u_hi.is_finite() || u_hi <= 0.0 {
        return (0.0, u_tot_0, eff_0);
    }

    let (u_lo, _, _) = eval(u_hi);
    if (u_hi - u_lo).abs() <= 1e-12 * u_hi {
        let (_, u_tot, eff) = eval(u_hi);
        return (u_hi, u_tot, eff);
    }

    // Since G(u) is strictly decreasing, u* is guaranteed to lie in [u_lo, u_hi].
    let mut lo = u_lo.max(0.0);
    let mut hi = u_hi;
    for _ in 0..80 {
        let mid = geom_mid(lo, hi);
        let (g_mid, u_tot_mid, eff_mid) = eval(mid);
        if (mid - g_mid).abs() <= 1e-12 * mid.max(g_mid).max(1e-30) {
            return (mid, u_tot_mid, eff_mid);
        }
        if mid < g_mid {
            lo = mid;
        } else {
            hi = mid;
        }
        if (hi - lo) <= 1e-12 * hi {
            break;
        }
    }

    let u_sync_star = geom_mid(lo, hi);
    let (_, u_tot_star, eff_star) = eval(u_sync_star);
    (u_sync_star, u_tot_star, eff_star)
}

fn evaluate_core_physics(req: &BlazarNeutrinoRequest) -> CoreEvaluation {
    let z = req.redshift;
    let d_l_mpc = blazar_luminosity_distance_mpc(z);
    let d_l_cm = d_l_mpc * MPC_TO_CM;
    let four_pi_dl2 = 4.0 * std::f64::consts::PI * d_l_cm * d_l_cm;

    let gamma = req.gamma_bulk;
    let (beta_bulk, delta_d) = relativistic_doppler_factor(gamma, req.theta_v_deg);

    let b_g = req.b_field_g;
    let r_blob = 10.0_f64.powf(req.log10_r_blob_cm);
    let gamma_b = 10.0_f64.powf(req.log10_gamma_b);
    let p1 = req.electron_p1;
    let p2 = req.electron_p2;
    let l_e = 10.0_f64.powf(req.log10_l_e_erg_s);
    let l_p = 10.0_f64.powf(req.log10_l_p_erg_s);
    let xi_p = l_p / l_e.max(1e-30);
    let ep_max_ev = 10.0_f64.powf(req.log10_ep_max_ev);
    let u_ext = 10.0_f64.powf(req.log10_u_ext_cgs);
    let m_bh_msun = 10.0_f64.powf(req.log10_m_bh_msun);

    let is_corona = gamma <= 1.35 && r_blob < 5e14;

    // Comoving energy densities (erg cm^-3)
    let u_b_prime = (b_g * b_g) / (8.0 * std::f64::consts::PI);
    let u_ext_prime = gamma * gamma * u_ext;
    let l_e_prime = l_e / (gamma * gamma);
    let l_p_prime = l_p / (gamma * gamma);

    // Klein-Nishina suppression factor for SSC
    let nu_sync_prime_pk = (4.0 / 3.0) * NU_LARMOR_PER_G * b_g * gamma_b * gamma_b;
    let nu_sync_pk_hz = nu_sync_prime_pk * delta_d / (1.0 + z);
    let x_kn_ssc = (4.0 * gamma_b * H_PLANCK_CGS * nu_sync_prime_pk) / ME_C2_ERG;
    let f_kn_ssc = 1.0 / (1.0 + x_kn_ssc).powf(0.85);

    // External seed photon peak (BLR Ly-alpha ~ 10.2 eV boosted by Gamma, or coronal 2 keV UV/X-ray for Gamma~1)
    let eps_ext_seed_ev = if is_corona {
        120.0
    } else if u_ext > 1e-3 {
        10.2
    } else {
        1.2
    };
    let nu_ext_prime = (eps_ext_seed_ev * EV_TO_ERG / H_PLANCK_CGS) * gamma;
    let x_kn_ec = (4.0 * gamma_b * H_PLANCK_CGS * nu_ext_prime) / ME_C2_ERG;
    let f_kn_ec = 1.0 / (1.0 + x_kn_ec).powf(0.85);

    // Radiative cooling timescale ratio t_dyn / t_cool -> electron radiative efficiency,
    // solved self-consistently with the comoving synchrotron photon energy density u_sync_prime
    // and full cooling field u_tot_cool = u_b_prime + u_sync_prime * f_kn_ssc + u_ext_prime * f_kn_ec.
    let t_dyn_prime = r_blob / C_LIGHT_CGS;
    let u_e_prime = l_e_prime / (4.0 * std::f64::consts::PI * r_blob * r_blob * C_LIGHT_CGS);
    let (u_sync_prime, u_tot_cool, cooling_eff) = solve_self_consistent_ssc_cooling(
        u_b_prime,
        u_ext_prime * f_kn_ec,
        f_kn_ssc,
        u_e_prime,
        t_dyn_prime,
        gamma_b,
    );

    let l_rad_e_prime = cooling_eff * l_e_prime;
    let l_sync_prime = l_rad_e_prime * (u_b_prime / u_tot_cool);
    let l_ssc_prime = l_rad_e_prime * (u_sync_prime * f_kn_ssc / u_tot_cool);
    let l_ec_prime = l_rad_e_prime * (u_ext_prime * f_kn_ec / u_tot_cool);

    // Observer-frame Doppler-boosted bolometric luminosities
    let d4 = delta_d.powi(4);
    let l_sync_obs = l_sync_prime * d4;
    let l_ssc_obs = l_ssc_prime * d4;
    let l_ec_obs = l_ec_prime * d4;

    // Synchrotron Self-Absorption frequency (observer frame)
    let nu_ssa_prime = 1.2e10
        * (b_g / 1.0).powf(0.35)
        * ((u_e_prime * r_blob / 1e15).max(1e-12)).powf(0.28);
    let nu_ssa_obs = (nu_ssa_prime * delta_d / (1.0 + z)).clamp(2e8, 5e12);

    // SSC and EC peak frequencies (observer frame), smoothly capped by KN limit
    let nu_kn_cap_obs = (delta_d / (1.0 + z)) * (gamma_b * ME_C2_ERG / H_PLANCK_CGS);
    let nu_ssc_thomson = (4.0 / 3.0) * gamma_b * gamma_b * nu_sync_pk_hz;
    let nu_ssc_pk_hz =
        (nu_ssc_thomson * nu_kn_cap_obs) / (nu_ssc_thomson + nu_kn_cap_obs + 1e-30);

    let nu_ec_thomson = (4.0 / 3.0) * gamma_b * gamma_b * nu_ext_prime * delta_d / (1.0 + z);
    let nu_ec_pk_hz = (nu_ec_thomson * nu_kn_cap_obs) / (nu_ec_thomson + nu_kn_cap_obs + 1e-30);

    // -----------------------------------------------------------------------
    // Hadronic Neutrino Engine (strictly linear in L_p!)
    // -----------------------------------------------------------------------
    // Target radiation energy density (includes self-generated coronal X-ray / EC field,
    // depending ONLY on leptonic/external parameters, NOT on L_p)
    let u_ec_self_prime = l_ec_prime / (4.0 * std::f64::consts::PI * r_blob * r_blob * C_LIGHT_CGS);
    let u_rad_prime = u_sync_prime + u_ext_prime + u_ec_self_prime;
    // Characteristic target photon energy in comoving frame for p-gamma
    let eps_target_pg_erg = if is_corona {
        1.8e3 * EV_TO_ERG
    } else if u_ext_prime > u_sync_prime {
        (eps_ext_seed_ev * EV_TO_ERG) * gamma
    } else {
        (H_PLANCK_CGS * nu_sync_prime_pk).clamp(0.05 * EV_TO_ERG, 5e3 * EV_TO_ERG)
    };
    let n_ph_target_cm3 = u_rad_prime / eps_target_pg_erg.max(1e-15);

    // Photopion optical depth f_pgamma = kappa_pg * sigma_pg * R * n_ph (bounded in [0, 0.75])
    let sigma_pg_eff = 5.0e-28; // cm^2 (Delta-resonance + multi-pion)
    let kappa_pg = 0.20;
    let f_pg_raw = kappa_pg * sigma_pg_eff * r_blob * n_ph_target_cm3;
    let f_pgamma_eff = (f_pg_raw / (1.0 + f_pg_raw)).clamp(0.0, 0.72);

    // pp channel efficiency (important in dense Seyfert X-ray coronae; independent of L_p!)
    // Coronal thermal electron/proton density scales with Thomson depth tau_T ~ 0.4 => n_th ~ tau_T / (sigma_T R)
    let f_pp_eff = if is_corona {
        let n_corona_th = 0.5 / (SIGMA_T_CGS * r_blob);
        let sigma_pp = 4.0e-26; // cm^2
        let kappa_pp = 0.17;
        // Confinement/advection factor c / v_esc ~ 10 in turbulent corona
        let raw_pp = 8.0 * kappa_pp * sigma_pp * n_corona_th * r_blob;
        (raw_pp / (1.0 + raw_pp)).clamp(0.0, 0.55)
    } else {
        // Negligible ambient gas target in rarified blazar jets compared to p-gamma
        1.0e-4 * (u_ext_prime / (u_ext_prime + 1e-4)).clamp(0.0, 1.0)
    };

    // Neutrino peak energy: E_nu ~ 0.05 E_p
    // p-gamma peaks near min(0.05 * E_p,max / (1+z), Delta-resonance peak)
    let e_nu_max_gev = (0.05 * ep_max_ev * 1e-9) / (1.0 + z);
    let e_nu_pg_pk_gev = e_nu_max_gev.clamp(0.5e3, 3.0e7);
    // pp corona spectrum peaks at lower ~1.5-4 TeV with steeper slope matching IceCube NGC 1068
    let e_nu_pp_pk_gev = (0.015 * ep_max_ev * 1e-9 / (1.0 + z)).clamp(800.0, 1.5e4);

    // Total all-flavor neutrino luminosity in comoving & observer frames (strictly proportional to L_p!)
    // 3/8 of total photopion energy goes into all-flavor neutrinos (1/2 into pi+-, 3/4 of pi+- into 3 nu)
    let l_nu_pg_prime = 0.375 * f_pgamma_eff * l_p_prime;
    let l_nu_pp_prime = 0.35 * f_pp_eff * l_p_prime;
    let l_nu_pg_obs = l_nu_pg_prime * d4;
    let l_nu_pp_obs = l_nu_pp_prime * d4;

    // Shape integrals (normalized in d(ln E)) so bolometric integral matches l_nu_obs
    let ln_e_nu_pg_pk = e_nu_pg_pk_gev.ln();
    let inv_e_nu_pp_pk = 1.0 / e_nu_pp_pk_gev;
    let ln_e_nu_pp_pk = e_nu_pp_pk_gev.ln();
    let ln_e_nu_pp_cut = (e_nu_max_gev * 1.4).max(1e3).ln();
    let pg_shape_ln = |ln_e: f64| -> f64 {
        let ln_x = ln_e - ln_e_nu_pg_pk;
        let rise = (1.15 * ln_x).exp() / (1.0 + (1.65 * ln_x).exp());
        let cut = (-(1.25 * ln_x).exp()).exp();
        safe_pos(rise * cut)
    };
    let pp_shape_ln = |e_gev: f64, ln_e: f64| -> f64 {
        let x = e_gev * inv_e_nu_pp_pk;
        let ln_x = ln_e - ln_e_nu_pp_pk;
        // Soft gamma ~ 3.0-3.2 corona spectrum (E^2 Phi ~ E^-1.1) above 1.5 TeV with cutoff at e_nu_max
        let x18 = (1.8 * ln_x).exp();
        let low = x18 / (1.0 + x18);
        let soft = (1.0 + x).powf(-1.15);
        let cut = (-(1.2 * (ln_e - ln_e_nu_pp_cut)).exp()).exp();
        safe_pos(low * soft * cut)
    };

    // Integrate shape norms over wide log-energy grid [10 GeV, 10^9 GeV]
    let (norm_pg, norm_pp) = {
        let n_int = 240usize;
        let ln_min = 10.0_f64.ln();
        let ln_max = 1.0e9_f64.ln();
        let dln = (ln_max - ln_min) / (n_int - 1) as f64;
        let e_step = dln.exp();
        let mut e = 10.0_f64;
        let mut s_pg = 0.0;
        let mut s_pp = 0.0;
        for i in 0..n_int {
            let ln_e = ln_min + (i as f64) * dln;
            let w = if i == 0 || i == n_int - 1 { 0.5 } else { 1.0 };
            s_pg += w * pg_shape_ln(ln_e);
            s_pp += w * pp_shape_ln(e, ln_e);
            e *= e_step;
        }
        ((s_pg * dln).max(1e-30), (s_pp * dln).max(1e-30))
    };

    let inv_four_pi_dl2 = 1.0 / four_pi_dl2;
    let pg_scale = (l_nu_pg_obs * inv_four_pi_dl2) / norm_pg;
    let pp_scale = (l_nu_pp_obs * inv_four_pi_dl2) / norm_pp;
    let eval_neutrino_all_cgs_ln = |e_gev: f64, ln_e: f64| -> (f64, f64, f64) {
        let pg = pg_scale * pg_shape_ln(ln_e);
        let pp = pp_scale * pp_shape_ln(e_gev, ln_e);
        let tot = safe_pos(pg + pp);
        (tot, safe_pos(pg), safe_pos(pp))
    };
    let eval_neutrino_all_cgs = |e_gev: f64| -> (f64, f64, f64) {
        eval_neutrino_all_cgs_ln(e_gev, e_gev.ln())
    };

    // -----------------------------------------------------------------------
    // Neutrino Spectrum Grid (100 GeV - 100 PeV, 120 log-spaced bins)
    // -----------------------------------------------------------------------
    let log_e_min = 2.0_f64; // 100 GeV
    let log_e_max = 8.0_f64; // 100 PeV = 10^8 GeV
    let dlog10_e = (log_e_max - log_e_min) / (N_NU_BINS - 1) as f64;
    let dln_e_nu = dlog10_e * std::f64::consts::LN_10;
    let ln_e_nu_min = log_e_min * std::f64::consts::LN_10;
    let e_nu_step = dln_e_nu.exp();
    let dec_cache = IceCubeDecCache::new(req.declination_deg);
    let dn_prefactor = (SEC_PER_YEAR * std::f64::consts::LN_10 * 1.0e4) / GEV_TO_ERG;

    let mut neutrino_spectrum = Vec::with_capacity(N_NU_BINS);
    let mut peak_e2_phi_nu_all = 0.0_f64;
    let mut e_nu_peak_gev = e_nu_pg_pk_gev;
    let mut expected_numu_events_per_yr = 0.0_f64;

    let mut e_gev = 100.0_f64;
    for i in 0..N_NU_BINS {
        let ln_e = ln_e_nu_min + (i as f64) * dln_e_nu;
        let e_ev = e_gev * 1e9;
        let (e2_all, e2_pg, e2_pp) = eval_neutrino_all_cgs_ln(e_gev, ln_e);
        let e2_numu = e2_all * (1.0 / 3.0); // Exact 1/3 vacuum flavor oscillation ratio
        let a_eff_m2 = dec_cache.effective_area_m2(e_gev);

        // dN/dlog10(E) = T_yr * ln(10) * (E^2 Phi_numu / E_erg) * A_eff_cm2
        let dn_dlog10e = safe_pos(dn_prefactor * (e2_numu / e_gev) * a_eff_m2);

        let w = if i == 0 || i == N_NU_BINS - 1 {
            0.5
        } else {
            1.0
        };
        expected_numu_events_per_yr += w * dn_dlog10e;

        if e2_all > peak_e2_phi_nu_all {
            peak_e2_phi_nu_all = e2_all;
            e_nu_peak_gev = e_gev;
        }

        neutrino_spectrum.push(NeutrinoSpectrumPoint {
            energy_gev: e_gev,
            energy_ev: e_ev,
            e2_phi_all_cgs: e2_all,
            e2_phi_numu_cgs: e2_numu,
            e2_phi_pgamma_all_cgs: e2_pg,
            e2_phi_pp_all_cgs: e2_pp,
            a_eff_m2,
            dn_dlog10e_per_yr: dn_dlog10e,
            diffuse_flux_all_cgs: icecube_diffuse_benchmark_all_cgs(e_gev),
        });
        e_gev *= e_nu_step;
    }
    expected_numu_events_per_yr *= dlog10_e;

    // -----------------------------------------------------------------------
    // Broadband Photon SED Grid (10^9 - 10^28 Hz, 180 log-spaced bins)
    // -----------------------------------------------------------------------
    let a1_sync = (3.0 - p1) * 0.5;
    let a2_sync = (3.0 - p2) * 0.5;
    let nu_sync_max_hz = nu_sync_pk_hz * 180.0;
    let nu_ssc_max_hz = nu_ssc_pk_hz * 90.0;
    let nu_ec_max_hz = nu_ec_pk_hz * 50.0;

    // Hadronic pi0 -> gamma gamma + cascade luminosity (~4/3 of all-flavor neutrino power)
    let l_had_gamma_prime = (4.0 / 3.0) * (l_nu_pg_prime + l_nu_pp_prime);
    let l_had_gamma_obs = l_had_gamma_prime * d4;
    // Cascade reprocesses ultra-high-energy pi0 photons into hard X-ray / GeV-TeV band
    let nu_had_pk_hz = ((e_nu_peak_gev * 2.0 * GEV_TO_ERG) / H_PLANCK_CGS).clamp(1e23, 5e27);

    // Precompute shape normalizations in d(ln nu) so bolometric integrals match L_obs
    let log_nu_min = 9.0_f64;
    let log_nu_max = 28.0_f64;
    let dlog10_nu = (log_nu_max - log_nu_min) / (N_SED_BINS - 1) as f64;
    let dln_nu = dlog10_nu * std::f64::consts::LN_10;

    let ln_nu_min = log_nu_min * std::f64::consts::LN_10;
    let ln_nu_sync_pk = nu_sync_pk_hz.max(1.0).ln();
    let ln_nu_ssa_obs = nu_ssa_obs.ln();
    let ssa_exp = -(p1 + 4.0) * 0.5;
    let ln_nu_sync_max = nu_sync_max_hz.max(10.0).ln();
    let ln_nu_ssc_pk = nu_ssc_pk_hz.max(1.0).ln();
    let ln_nu_ssc_max = nu_ssc_max_hz.max(10.0).ln();
    let ln_nu_ec_pk = nu_ec_pk_hz.max(1.0).ln();
    let ln_nu_ec_max = nu_ec_max_hz.max(10.0).ln();
    let ln_nu_cor = (1.2e19 / (1.0 + z)).ln();
    let ln_nu_had_pk = nu_had_pk_hz.ln();
    let ln_nu_casc = (2.4e22 / (1.0 + z)).max(1e20).ln();
    let a1_ssc = a1_sync.min(0.65);
    let a2_ssc = a2_sync - 0.15;
    let a1_ec = a1_sync.min(0.75);
    let a2_ec = a2_sync - 0.25;

    // Evaluate all 4 SED components directly from ln_nu to eliminate ~1,620 ln() calls per SED.
    let sync_raw_ln = |ln_nu: f64| -> f64 {
        let base = smooth_bpl_ln(ln_nu - ln_nu_sync_pk, a1_sync, a2_sync, 1.4);
        let tau_ssa = (ssa_exp * (ln_nu - ln_nu_ssa_obs)).exp().min(1e6);
        let ssa = if tau_ssa > 1e-4 {
            (1.0 - (-tau_ssa).exp()) / tau_ssa
        } else {
            1.0
        };
        let cut = (-(0.8 * (ln_nu - ln_nu_sync_max)).exp()).exp();
        safe_pos(base * ssa * cut)
    };

    let ssc_raw_ln = |ln_nu: f64| -> f64 {
        let base = smooth_bpl_ln(ln_nu - ln_nu_ssc_pk, a1_ssc, a2_ssc, 1.1);
        let cut = (-(0.75 * (ln_nu - ln_nu_ssc_max)).exp()).exp();
        safe_pos(base * cut)
    };

    let ec_raw_ln = |ln_nu: f64| -> f64 {
        if is_corona {
            // Thermal Comptonized Seyfert X-ray corona peaking near ~30-60 keV (~10^19 Hz)
            let ln_x = ln_nu - ln_nu_cor;
            let x95 = (0.95 * ln_x).exp();
            let low = x95 / (1.0 + x95);
            let hard = (0.15 * ln_x).exp() * (-(0.9 * ln_x).exp()).exp();
            safe_pos(low * hard)
        } else {
            let base = smooth_bpl_ln(ln_nu - ln_nu_ec_pk, a1_ec, a2_ec, 1.3);
            let cut = (-(0.85 * (ln_nu - ln_nu_ec_max)).exp()).exp();
            safe_pos(base * cut)
        }
    };

    let had_raw_ln = |ln_nu: f64| -> f64 {
        // Broad hadronic pi0 peak + synchrotron pair cascade wing extending down to MeV-GeV
        let ln_x_pi0 = ln_nu - ln_nu_had_pk;
        let pi0_bump = ((0.85 * ln_x_pi0).exp() / (1.0 + (1.45 * ln_x_pi0).exp()))
            * (-(0.9 * ln_x_pi0).exp()).exp();
        let ln_x_c = ln_nu - ln_nu_casc;
        let casc = 0.22
            * ((0.7 * ln_x_c).exp() / (1.0 + (1.1 * ln_x_c).exp()))
            * (-(0.6 * ln_x_pi0).exp()).exp();
        safe_pos(pi0_bump + casc)
    };

    // Single pass over N_SED_BINS to compute raw shapes and norms (avoids 2x shape evaluation
    // and eliminates ~9 ln() calls per bin by stepping ln_nu linearly).
    let nu_step = dln_nu.exp();
    let mut nu_grid = [0.0_f64; N_SED_BINS];
    let mut raw_sync = [0.0_f64; N_SED_BINS];
    let mut raw_ssc = [0.0_f64; N_SED_BINS];
    let mut raw_ec = [0.0_f64; N_SED_BINS];
    let mut raw_had = [0.0_f64; N_SED_BINS];

    let mut norm_sync = 0.0;
    let mut norm_ssc = 0.0;
    let mut norm_ec = 0.0;
    let mut norm_had = 0.0;
    let mut nu = 1.0e9_f64;
    for i in 0..N_SED_BINS {
        let ln_nu = ln_nu_min + (i as f64) * dln_nu;
        let s_sy = sync_raw_ln(ln_nu);
        let s_ss = ssc_raw_ln(ln_nu);
        let s_ec = ec_raw_ln(ln_nu);
        let s_ha = had_raw_ln(ln_nu);
        nu_grid[i] = nu;
        raw_sync[i] = s_sy;
        raw_ssc[i] = s_ss;
        raw_ec[i] = s_ec;
        raw_had[i] = s_ha;
        let w = if i == 0 || i == N_SED_BINS - 1 { 0.5 } else { 1.0 };
        norm_sync += w * s_sy;
        norm_ssc += w * s_ss;
        norm_ec += w * s_ec;
        norm_had += w * s_ha;
        nu *= nu_step;
    }
    norm_sync = (norm_sync * dln_nu).max(1e-30);
    norm_ssc = (norm_ssc * dln_nu).max(1e-30);
    norm_ec = (norm_ec * dln_nu).max(1e-30);
    norm_had = (norm_had * dln_nu).max(1e-30);

    let sync_scale = (l_sync_obs * inv_four_pi_dl2) / norm_sync;
    let ssc_scale = (l_ssc_obs * inv_four_pi_dl2) / norm_ssc;
    let ec_scale = (l_ec_obs * inv_four_pi_dl2) / norm_ec;
    let had_scale = (l_had_gamma_obs * inv_four_pi_dl2) / norm_had;
    let h_over_ev = H_PLANCK_CGS / EV_TO_ERG;
    let ebl_z_cache = EblZCache::new(z);
    let gg_tau_cache = InternalGgTauCache::new(r_blob, delta_d, u_rad_prime, z);

    let mut sed = Vec::with_capacity(N_SED_BINS);
    let mut max_sync_nufnu = 0.0_f64;
    let mut max_ic_nufnu = 0.0_f64;
    let mut nu_ic_pk_hz = nu_ssc_pk_hz;

    for i in 0..N_SED_BINS {
        let nu = nu_grid[i];
        let energy_ev = h_over_ev * nu;
        let energy_gev = energy_ev * 1e-9;

        let nf_sync = safe_pos(sync_scale * raw_sync[i]);
        let nf_ssc_int = safe_pos(ssc_scale * raw_ssc[i]);
        let nf_ec_int = safe_pos(ec_scale * raw_ec[i]);
        let nf_had_int = safe_pos(had_scale * raw_had[i]);

        let tau_int = gg_tau_cache.tau(energy_gev);
        let tau_ebl = ebl_z_cache.tau(energy_gev);
        let atten_int = if tau_int > 0.0 { (-tau_int).exp() } else { 1.0 };
        let atten_tot = if tau_ebl > 0.0 {
            (-(tau_int + tau_ebl)).exp()
        } else {
            atten_int
        };

        let nf_ssc_obs = safe_pos(nf_ssc_int * atten_tot);
        let nf_ec_obs = safe_pos(nf_ec_int * atten_tot);
        let nf_had_obs = safe_pos(nf_had_int * atten_tot);

        // Intrinsic total (before EBL, still subject to local source opacity only in obs)
        let nf_total_intrinsic = safe_pos(
            nf_sync + (nf_ssc_int + nf_ec_int + nf_had_int) * atten_int,
        );
        let nf_total_obs = safe_pos(nf_sync + nf_ssc_obs + nf_ec_obs + nf_had_obs);

        // Unified neutrino flux mapped onto the same frequency axis via h*nu = E_nu
        let nf_nu_all = if (10.0..=1e9).contains(&energy_gev) {
            eval_neutrino_all_cgs(energy_gev).0
        } else {
            0.0
        };

        if nf_sync > max_sync_nufnu {
            max_sync_nufnu = nf_sync;
        }
        let ic_sum = nf_ssc_obs + nf_ec_obs;
        if ic_sum > max_ic_nufnu && energy_ev > 1e3 {
            max_ic_nufnu = ic_sum;
            nu_ic_pk_hz = nu;
        }

        sed.push(BlazarSedPoint {
            freq_hz: nu,
            energy_ev,
            nu_fnu_sync_cgs: nf_sync,
            nu_fnu_ssc_cgs: nf_ssc_obs,
            nu_fnu_ec_cgs: nf_ec_obs,
            nu_fnu_hadronic_gamma_cgs: nf_had_obs,
            nu_fnu_total_intrinsic_cgs: nf_total_intrinsic,
            nu_fnu_total_obs_cgs: nf_total_obs,
            nu_fnu_neutrino_all_cgs: nf_nu_all,
            tau_gg_internal: tau_int,
            tau_ebl,
        });
    }

    let compton_dominance = if max_sync_nufnu > 1e-30 {
        max_ic_nufnu / max_sync_nufnu
    } else {
        0.0
    };

    // Sample key diagnostic fluxes in O(1) on the log-uniform frequency grid
    let sample_sed_obs = |target_gev: f64| -> f64 {
        let target_nu = (target_gev * GEV_TO_ERG) / H_PLANCK_CGS;
        let pos = ((target_nu.log10() - log_nu_min) / dlog10_nu).round();
        let idx = (pos as isize).clamp(0, (N_SED_BINS - 1) as isize) as usize;
        let lo = idx.saturating_sub(1);
        let hi = (idx + 1).min(N_SED_BINS - 1);
        let target_ln = target_nu.ln();
        let mut best_i = lo;
        let mut best_d = (sed[lo].freq_hz.ln() - target_ln).abs();
        for (j, pt) in sed.iter().enumerate().take(hi + 1).skip(lo + 1) {
            let d = (pt.freq_hz.ln() - target_ln).abs();
            if d < best_d {
                best_d = d;
                best_i = j;
            }
        }
        sed[best_i].nu_fnu_total_obs_cgs
    };

    let flux_1gev_obs_cgs = sample_sed_obs(1.0);
    let flux_1tev_obs_cgs = sample_sed_obs(1000.0);
    let flux_10tev_nu_numu_cgs = eval_neutrino_all_cgs(10_000.0).0 * (1.0 / 3.0);

    let tau_gg_internal_10gev = gg_tau_cache.tau(10.0);
    let tau_ebl_300gev = ebl_z_cache.tau(300.0);
    let tau_ebl_1tev = ebl_z_cache.tau(1000.0);

    // Jet Power Budget (two-sided/single-jet physical energetics)
    // Poynting flux P_B = pi * R^2 * Gamma^2 * beta * c * U_B' (vanishes for static beta = 0 coronae).
    let p_b_erg_s =
        std::f64::consts::PI * r_blob * r_blob * beta_bulk * C_LIGHT_CGS * gamma * gamma * u_b_prime;
    let p_e_erg_s = l_e;
    let p_p_erg_s = l_p;
    // Intrinsic radiative + neutrino jet power: Gamma^2 * L'_tot, strictly invariant under viewing angle.
    // Includes hadronic pi0 -> gamma-gamma + EM cascade luminosity L'_had,gamma for SED/jet energy conservation.
    let p_rad_erg_s = gamma
        * gamma
        * (l_sync_prime
            + l_ssc_prime
            + l_ec_prime
            + l_had_gamma_prime
            + l_nu_pg_prime
            + l_nu_pp_prime);
    let p_jet_total_erg_s = p_b_erg_s + p_e_erg_s + p_p_erg_s;
    let l_edd_erg_s = L_EDD_PER_MSUN * m_bh_msun;
    let eddington_ratio = p_jet_total_erg_s / l_edd_erg_s.max(1e30);
    let magnetization_sigma = p_b_erg_s / (p_e_erg_s + p_p_erg_s).max(1e30);

    let log10_nu_l_nu_sync_pk_erg_s = (max_sync_nufnu * four_pi_dl2).max(1e30).log10();

    CoreEvaluation {
        d_l_mpc,
        beta_bulk,
        doppler_delta_d: delta_d,
        nu_sync_pk_hz,
        log10_nu_l_nu_sync_pk_erg_s,
        nu_ic_pk_hz,
        compton_dominance,
        is_gamma_opaque_corona: is_corona || tau_gg_internal_10gev > 5.0,
        tau_gg_internal_10gev,
        tau_ebl_300gev,
        tau_ebl_1tev,
        e_nu_peak_tev: e_nu_peak_gev / 1000.0,
        peak_e2_phi_nu_all_cgs: peak_e2_phi_nu_all,
        peak_e2_phi_numu_cgs: peak_e2_phi_nu_all / 3.0,
        expected_numu_events_per_yr,
        flux_1gev_obs_cgs,
        flux_1tev_obs_cgs,
        flux_10tev_nu_numu_cgs,
        power_budget: JetPowerBudget {
            p_b_erg_s,
            p_e_erg_s,
            p_p_erg_s,
            p_rad_erg_s,
            p_jet_total_erg_s,
            l_edd_erg_s,
            eddington_ratio,
            magnetization_sigma,
            baryonic_loading_xi_p: xi_p,
        },
        sed,
        neutrino_spectrum,
    }
}

fn build_doppler_curve(gamma: f64) -> Vec<DopplerBeamingPoint> {
    let g = clamp_finite(gamma, 1.0, 1000.0, 15.0);
    let (beta, delta_0) = relativistic_doppler_factor(g, 0.0);
    let inv_boost_0 = 1.0 / delta_0.powi(4).max(1.0);
    let base_term = 1.0 / (g * g * (1.0 + beta));
    let d_theta = 30.0 / (N_DOPPLER_BINS - 1) as f64;
    let mut out = Vec::with_capacity(N_DOPPLER_BINS);
    for i in 0..N_DOPPLER_BINS {
        let theta_deg = d_theta * (i as f64);
        let rad = theta_deg.to_radians();
        let (sin_half, cos_half) = (0.5 * rad).sin_cos();
        let one_minus_b_cos = base_term + 2.0 * beta * sin_half * sin_half;
        let denom = g * one_minus_b_cos;
        let delta_d = if denom > 0.0 { 1.0 / denom } else { 2.0 * g };
        let d2 = delta_d * delta_d;
        let apparent_beta_app = if beta > 0.0 {
            let sin_rad = 2.0 * sin_half * cos_half;
            (beta * sin_rad / one_minus_b_cos).max(0.0)
        } else {
            0.0
        };
        out.push(DopplerBeamingPoint {
            theta_deg,
            delta_d,
            flux_boost_rel: (d2 * d2) * inv_boost_0,
            apparent_beta_app,
        });
    }
    out
}

fn build_ebl_horizon_curve(source_z: f64) -> Vec<EblHorizonPoint> {
    // Cache the source_z-independent reference optical depths & bisected horizons once via OnceLock,
    // eliminating 120 * 44 = 5,280 dominguez11_ebl_tau evaluations per analyze_blazar_neutrino call.
    #[derive(Clone, Copy)]
    struct EblHorizonStaticBin {
        energy_gev: f64,
        tau_z01: f64,
        tau_z034: f64,
        tau_z060: f64,
        tau_z10: f64,
        z_horizon_tau1: f64,
        z_horizon_tau3: f64,
    }
    static EBL_HORIZON_STATIC: OnceLock<Vec<EblHorizonStaticBin>> = OnceLock::new();
    let static_bins = EBL_HORIZON_STATIC.get_or_init(|| {
        let z_01 = EblZCache::new(0.10);
        let z_034 = EblZCache::new(0.3365);
        let z_060 = EblZCache::new(0.604);
        let z_10 = EblZCache::new(1.00);
        let e_step = 10.0_f64.powf(4.0 / (N_HORIZON_BINS - 1) as f64);
        let mut bins = Vec::with_capacity(N_HORIZON_BINS);
        let mut e_gev = 10.0_f64;
        for _ in 0..N_HORIZON_BINS {
            bins.push(EblHorizonStaticBin {
                energy_gev: e_gev,
                tau_z01: z_01.tau(e_gev),
                tau_z034: z_034.tau(e_gev),
                tau_z060: z_060.tau(e_gev),
                tau_z10: z_10.tau(e_gev),
                z_horizon_tau1: ebl_horizon_redshift(e_gev, 1.0),
                z_horizon_tau3: ebl_horizon_redshift(e_gev, 3.0),
            });
            e_gev *= e_step;
        }
        bins
    });

    let z_src = EblZCache::new(source_z);
    static_bins
        .iter()
        .map(|b| EblHorizonPoint {
            energy_gev: b.energy_gev,
            tau_at_source_z: z_src.tau(b.energy_gev),
            tau_z01: b.tau_z01,
            tau_z034: b.tau_z034,
            tau_z060: b.tau_z060,
            tau_z10: b.tau_z10,
            z_horizon_tau1: b.z_horizon_tau1,
            z_horizon_tau3: b.z_horizon_tau3,
        })
        .collect()
}

pub fn build_benchmark_scorecard() -> Vec<BlazarBenchmarkRow> {
    static SCORECARD: OnceLock<Vec<BlazarBenchmarkRow>> = OnceLock::new();
    SCORECARD
        .get_or_init(|| {
            BlazarPreset::ALL
                .iter()
                .map(|&preset| {
                    let spec = preset.spec();
                    let req = BlazarNeutrinoRequest::from_preset(preset).sanitized();
                    let ev = evaluate_core_physics(&req);
                    BlazarBenchmarkRow {
                        preset_id: spec.id,
                        name: spec.short_label,
                        source_class: spec.source_class,
                        redshift: req.redshift,
                        declination_deg: req.declination_deg,
                        d_l_mpc: ev.d_l_mpc,
                        delta_d: ev.doppler_delta_d,
                        log10_nu_sync_pk_hz: ev.nu_sync_pk_hz.max(1.0).log10(),
                        compton_dominance: ev.compton_dominance,
                        tau_gg_int_10gev: ev.tau_gg_internal_10gev,
                        tau_ebl_1tev: ev.tau_ebl_1tev,
                        e_nu_peak_tev: ev.e_nu_peak_tev,
                        expected_nu_events_per_yr: ev.expected_numu_events_per_yr,
                        log10_p_jet_erg_s: ev.power_budget.p_jet_total_erg_s.max(1e30).log10(),
                        eddington_ratio: ev.power_budget.eddington_ratio,
                        icecube_sigma: spec.icecube_significance_sigma,
                        reference: spec.reference,
                    }
                })
                .collect()
        })
        .clone()
}

/// Primary Wave 64A analysis entry point: computes broadband photon + neutrino SED,
/// IceCube effective area & annual detection rate, Doppler beaming profile, EBL horizon,
/// Blazar Sequence placement, and 5-source multi-messenger benchmark scorecard.
pub fn analyze_blazar_neutrino(req_raw: &BlazarNeutrinoRequest) -> BlazarNeutrinoResult {
    let t0 = Instant::now();
    let req = req_raw.clone().sanitized();
    let spec = req.preset.spec();
    let ev = evaluate_core_physics(&req);

    let blazar_sequence_class = classify_blazar_sequence(
        ev.nu_sync_pk_hz,
        ev.compton_dominance,
        ev.is_gamma_opaque_corona,
    );

    static BLAZAR_SCORECARD_CACHE: OnceLock<Vec<BlazarBenchmarkRow>> = OnceLock::new();
    let benchmark_scorecard = BLAZAR_SCORECARD_CACHE
        .get_or_init(build_benchmark_scorecard)
        .clone();

    BlazarNeutrinoResult {
        preset_id: req.preset.id().to_string(),
        preset_name: spec.name,
        source_class: spec.source_class,
        blazar_sequence_class,
        redshift: req.redshift,
        declination_deg: req.declination_deg,
        d_l_mpc: ev.d_l_mpc,
        gamma_bulk: req.gamma_bulk,
        beta_bulk: ev.beta_bulk,
        theta_v_deg: req.theta_v_deg,
        doppler_delta_d: ev.doppler_delta_d,
        b_field_g: req.b_field_g,
        r_blob_cm: 10.0_f64.powf(req.log10_r_blob_cm),
        gamma_b: 10.0_f64.powf(req.log10_gamma_b),
        electron_p1: req.electron_p1,
        electron_p2: req.electron_p2,
        l_e_erg_s: 10.0_f64.powf(req.log10_l_e_erg_s),
        l_p_erg_s: 10.0_f64.powf(req.log10_l_p_erg_s),
        baryonic_loading_xi_p: ev.power_budget.baryonic_loading_xi_p,
        ep_max_ev: 10.0_f64.powf(req.log10_ep_max_ev),
        u_ext_cgs: 10.0_f64.powf(req.log10_u_ext_cgs),
        m_bh_msun: 10.0_f64.powf(req.log10_m_bh_msun),
        nu_sync_pk_hz: ev.nu_sync_pk_hz,
        log10_nu_sync_pk_hz: ev.nu_sync_pk_hz.max(1.0).log10(),
        log10_nu_l_nu_sync_pk_erg_s: ev.log10_nu_l_nu_sync_pk_erg_s,
        nu_ic_pk_hz: ev.nu_ic_pk_hz,
        compton_dominance: ev.compton_dominance,
        is_gamma_opaque_corona: ev.is_gamma_opaque_corona,
        tau_gg_internal_10gev: ev.tau_gg_internal_10gev,
        tau_ebl_300gev: ev.tau_ebl_300gev,
        tau_ebl_1tev: ev.tau_ebl_1tev,
        e_nu_peak_tev: ev.e_nu_peak_tev,
        peak_e2_phi_nu_all_cgs: ev.peak_e2_phi_nu_all_cgs,
        peak_e2_phi_numu_cgs: ev.peak_e2_phi_numu_cgs,
        expected_numu_events_per_yr: ev.expected_numu_events_per_yr,
        expected_numu_events_10yr: ev.expected_numu_events_per_yr * 10.0,
        flux_1gev_obs_cgs: ev.flux_1gev_obs_cgs,
        flux_1tev_obs_cgs: ev.flux_1tev_obs_cgs,
        flux_10tev_nu_numu_cgs: ev.flux_10tev_nu_numu_cgs,
        power_budget: ev.power_budget,
        sed: ev.sed,
        neutrino_spectrum: ev.neutrino_spectrum,
        doppler_curve: build_doppler_curve(req.gamma_bulk),
        ebl_horizon: build_ebl_horizon_curve(req.redshift),
        sensitivities: builtin_sensitivities(),
        neutrino_obs_points: builtin_neutrino_obs_points(),
        sequence_catalog: builtin_blazar_sequence_catalog(),
        sequence_track: build_blazar_sequence_track(),
        benchmark_scorecard,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

pub fn get_blazar_benchmarks() -> BlazarBenchmarksBundle {
    BlazarBenchmarksBundle {
        presets: BlazarPreset::ALL.iter().map(|p| p.spec()).collect(),
        sequence_catalog: builtin_blazar_sequence_catalog(),
        sequence_track: build_blazar_sequence_track(),
        neutrino_obs_points: builtin_neutrino_obs_points(),
        sensitivities: builtin_sensitivities(),
        bibtex_refs: blazar_bibtex_refs(),
    }
}

// ---------------------------------------------------------------------------
// Publication Exporters: RFC-4180 CSV, ApJ deluxetable* LaTeX, ADS BibTeX
// ---------------------------------------------------------------------------

pub fn format_blazar_csv(result: &BlazarNeutrinoResult) -> String {
    let mut out = String::with_capacity(
        512 + (result.sed.len() + result.neutrino_spectrum.len()) * 176,
    );
    out.push_str("# Cosmic Gas Studio - Multi-Messenger Blazar & Seyfert Neutrino Observatory (Wave 64A)\r\n");
    let _ = write!(
        out,
        "# Source: {}, Class: {}, z = {:.4}, d_L = {:.2} Mpc, Gamma = {:.2}, delta_D = {:.2}, N_numu/yr = {:.4}\r\n",
        result.preset_name,
        result.blazar_sequence_class,
        result.redshift,
        result.d_l_mpc,
        result.gamma_bulk,
        result.doppler_delta_d,
        result.expected_numu_events_per_yr,
    );
    out.push_str("channel,freq_hz,energy_gev,nu_fnu_sync_cgs,nu_fnu_ssc_cgs,nu_fnu_ec_cgs,nu_fnu_hadronic_gamma_cgs,nu_fnu_total_obs_cgs,e2_phi_nu_all_cgs,e2_phi_numu_cgs,a_eff_m2,dn_dlog10e_per_yr,tau_gg_internal,tau_ebl\r\n");

    for pt in &result.sed {
        let _ = write!(
            out,
            "photon_sed,{:.6e},{:.6e},{:.6e},{:.6e},{:.6e},{:.6e},{:.6e},{:.6e},{:.6e},0.000000e0,0.000000e0,{:.5},{:.5}\r\n",
            pt.freq_hz,
            pt.energy_ev * 1e-9,
            pt.nu_fnu_sync_cgs,
            pt.nu_fnu_ssc_cgs,
            pt.nu_fnu_ec_cgs,
            pt.nu_fnu_hadronic_gamma_cgs,
            pt.nu_fnu_total_obs_cgs,
            pt.nu_fnu_neutrino_all_cgs,
            pt.nu_fnu_neutrino_all_cgs * (1.0 / 3.0),
            pt.tau_gg_internal,
            pt.tau_ebl,
        );
    }
    let gev_to_hz = GEV_TO_ERG / H_PLANCK_CGS;
    for pt in &result.neutrino_spectrum {
        let freq_hz = pt.energy_gev * gev_to_hz;
        let _ = write!(
            out,
            "neutrino,{:.6e},{:.6e},0.000000e0,0.000000e0,0.000000e0,0.000000e0,0.000000e0,{:.6e},{:.6e},{:.6e},{:.6e},0.00000,0.00000\r\n",
            freq_hz,
            pt.energy_gev,
            pt.e2_phi_all_cgs,
            pt.e2_phi_numu_cgs,
            pt.a_eff_m2,
            pt.dn_dlog10e_per_yr,
        );
    }
    out
}

fn latex_escape(s: &str) -> String {
    s.replace('\\', "\\textbackslash ")
        .replace('_', "\\_")
        .replace('&', "\\&")
        .replace('%', "\\%")
        .replace('#', "\\#")
}

pub fn format_blazar_apj_latex(result: &BlazarNeutrinoResult) -> String {
    let mut out = String::with_capacity(4096);
    out.push_str("% Generated by Cosmic Gas Studio (Wave 64A: Multi-Messenger Blazar & IceCube Neutrino Observatory)\n");
    out.push_str("\\begin{deluxetable*}{llccccccccc}\n");
    out.push_str("\\tablecaption{Multi-Messenger Blazar and Seyfert Neutrino Benchmark Energetics and IceCube Rates\\label{tab:blazar_neutrino}}\n");
    out.push_str("\\tablehead{\n");
    out.push_str("  \\colhead{Source} & \\colhead{Class} & \\colhead{$z$} & \\colhead{$d_L$} & \\colhead{$\\delta_D$} & ");
    out.push_str("\\colhead{$\\log_{10}\\nu_{\\rm sync}$} & \\colhead{CD} & \\colhead{$\\tau_{\\rm EBL}(1\\,{\\rm TeV})$} & ");
    out.push_str("\\colhead{$E_{\\nu,{\\rm pk}}$} & \\colhead{$\\dot{N}_{\\nu_\\mu}$} & \\colhead{$\\log_{10} P_{\\rm jet}$} \\\\\n");
    out.push_str("  \\colhead{} & \\colhead{} & \\colhead{} & \\colhead{(Mpc)} & \\colhead{} & ");
    out.push_str("\\colhead{(Hz)} & \\colhead{} & \\colhead{} & \\colhead{(TeV)} & \\colhead{($\\mathrm{yr^{-1}}$)} & \\colhead{($\\mathrm{erg\\,s^{-1}}$)}\n");
    out.push_str("}\n\\startdata\n");

    for row in &result.benchmark_scorecard {
        let _ = writeln!(
            out,
            "{} & {} & {:.4} & {:.1} & {:.1} & {:.2} & {:.2} & {:.2} & {:.1} & {:.3} & {:.2} \\\\",
            latex_escape(&row.name),
            latex_escape(&row.source_class),
            row.redshift,
            row.d_l_mpc,
            row.delta_d,
            row.log10_nu_sync_pk_hz,
            row.compton_dominance,
            row.tau_ebl_1tev,
            row.e_nu_peak_tev,
            row.expected_nu_events_per_yr,
            row.log10_p_jet_erg_s,
        );
    }

    out.push_str("\\enddata\n");
    let _ = writeln!(
        out,
        "\\tablecomments{{Active model: {} ($z = {:.4}$, $\\Gamma = {:.1}$, $\\delta_D = {:.2}$, $B = {:.2}$ G, $\\xi_p = {:.1}$, $\\dot{{N}}_{{\\nu_\\mu}} = {:.3}\\,\\mathrm{{yr^{{-1}}}}$, $P_{{\\rm jet}}/L_{{\\rm Edd}} = {:.2}$). Luminosity distances use Planck18 cosmology; EBL opacity follows Dom\\'inguez et al. (2011).}}",
        latex_escape(&result.preset_name),
        result.redshift,
        result.gamma_bulk,
        result.doppler_delta_d,
        result.b_field_g,
        result.baryonic_loading_xi_p,
        result.expected_numu_events_per_yr,
        result.power_budget.eddington_ratio,
    );
    out.push_str("\\end{deluxetable*}\n");
    out
}

pub fn format_blazar_bibtex() -> String {
    let mut out = String::with_capacity(4096);
    out.push_str("% Cosmic Gas Studio - Wave 64A Multi-Messenger Blazar & Neutrino References\n\n");
    for r in blazar_bibtex_refs() {
        out.push_str(&r.bibtex);
        out.push_str("\n\n");
    }
    out
}

// ---------------------------------------------------------------------------
// Unit Tests (7 comprehensive physics & invariant tests)
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_exact_doppler_factor_on_axis_and_nonrel() {
        for gamma in [1.0, 2.5, 10.0, 15.0, 30.0] {
            let (beta, delta_0) = relativistic_doppler_factor(gamma, 0.0);
            let expected = gamma * (1.0 + beta);
            assert!(
                (delta_0 - expected).abs() < 1e-10 * expected,
                "Gamma={gamma}: delta_0={delta_0} != Gamma*(1+beta)={expected}"
            );
            // Off-axis viewing reduces Doppler factor strictly for Gamma > 1
            if gamma > 1.01 {
                let (_, delta_10) = relativistic_doppler_factor(gamma, 10.0);
                assert!(delta_10 < delta_0, "Off-axis delta must be smaller");
            }
        }
        // Seyfert corona Gamma=1 -> delta_D = 1 at any angle
        let (beta1, delta1) = relativistic_doppler_factor(1.0, 30.0);
        assert_eq!(beta1, 0.0);
        assert!((delta1 - 1.0).abs() < 1e-12);
    }

    #[test]
    fn test_higher_redshift_stronger_ebl_attenuation_at_1tev() {
        let redshifts = [0.031, 0.15, 0.3365, 0.536, 0.604, 1.0];
        let mut prev_tau = -1.0;
        for z in redshifts {
            let tau = dominguez11_ebl_tau(1000.0, z);
            assert!(
                tau > prev_tau,
                "EBL tau at 1 TeV must increase strictly with z: z={z}, tau={tau}, prev={prev_tau}"
            );
            prev_tau = tau;
        }
        // Check realistic Dominguez+11 range: optically thin at Mrk 421, thick at PKS 1424+240
        assert!(dominguez11_ebl_tau(1000.0, 0.031) < 0.5);
        assert!(dominguez11_ebl_tau(1000.0, 0.604) > 4.0);
    }

    #[test]
    fn test_neutrino_flux_scales_strictly_linearly_with_lp() {
        let mut req1 = BlazarNeutrinoRequest::from_preset(BlazarPreset::Txs0506);
        req1.log10_l_p_erg_s = 46.5;
        let mut req2 = req1.clone();
        req2.log10_l_p_erg_s = 47.5; // Exactly 10x higher L_p

        let res1 = analyze_blazar_neutrino(&req1);
        let res2 = analyze_blazar_neutrino(&req2);

        let ratio_peak = res2.peak_e2_phi_nu_all_cgs / res1.peak_e2_phi_nu_all_cgs;
        assert!(
            (ratio_peak - 10.0).abs() < 1e-9,
            "Peak neutrino flux must scale strictly linearly with L_p (ratio={ratio_peak})"
        );
        let ratio_rate = res2.expected_numu_events_per_yr / res1.expected_numu_events_per_yr;
        assert!(
            (ratio_rate - 10.0).abs() < 1e-9,
            "Expected IceCube event rate must scale strictly linearly with L_p (ratio={ratio_rate})"
        );
        for (p1, p2) in res1.neutrino_spectrum.iter().zip(res2.neutrino_spectrum.iter()) {
            if p1.e2_phi_all_cgs > 1e-30 {
                let r = p2.e2_phi_all_cgs / p1.e2_phi_all_cgs;
                assert!((r - 10.0).abs() < 1e-9, "Per-bin linearity violated: {r}");
                // Check exact 1/3 muon-neutrino vacuum oscillation ratio
                assert!((p1.e2_phi_numu_cgs * 3.0 - p1.e2_phi_all_cgs).abs() < 1e-12 * p1.e2_phi_all_cgs);
            }
        }
    }

    #[test]
    fn test_ngc1068_gamma_opaque_corona_bright_in_1_to_15_tev_neutrinos() {
        let req = BlazarNeutrinoRequest::from_preset(BlazarPreset::Ngc1068Seyfert);
        let res = analyze_blazar_neutrino(&req);

        assert!(res.is_gamma_opaque_corona, "NGC 1068 must be flagged gamma-opaque");
        assert!(
            res.tau_gg_internal_10gev > 20.0,
            "NGC 1068 internal tau_gg at 10 GeV must be >> 1 (got {})",
            res.tau_gg_internal_10gev
        );
        assert!(
            res.flux_1gev_obs_cgs < 1e-13 && res.flux_1tev_obs_cgs < 1e-15,
            "NGC 1068 GeV-TeV gamma flux must be heavily suppressed below Fermi-LAT limits (1GeV={}, 1TeV={})",
            res.flux_1gev_obs_cgs,
            res.flux_1tev_obs_cgs
        );
        assert!(
            res.e_nu_peak_tev >= 0.8 && res.e_nu_peak_tev <= 18.0,
            "NGC 1068 neutrino peak should lie in 1-15 TeV band (got {} TeV)",
            res.e_nu_peak_tev
        );
        assert!(
            res.peak_e2_phi_numu_cgs > 5e-12 && res.expected_numu_events_per_yr > 1.0,
            "NGC 1068 must be bright in IceCube neutrinos (peak numu={}, N/yr={})",
            res.peak_e2_phi_numu_cgs,
            res.expected_numu_events_per_yr
        );
    }

    #[test]
    fn test_txs0506_icecube_events_and_optical_uv_synchrotron_peak() {
        let req = BlazarNeutrinoRequest::from_preset(BlazarPreset::Txs0506);
        let res = analyze_blazar_neutrino(&req);

        assert!(
            (res.doppler_delta_d - 22.0).abs() < 3.0,
            "TXS 0506+056 Doppler factor should be ~22 (got {})",
            res.doppler_delta_d
        );
        assert!(
            res.nu_sync_pk_hz > 1e14 && res.nu_sync_pk_hz < 1e16,
            "TXS 0506+056 synchrotron peak should be in optical/UV (got {:e} Hz)",
            res.nu_sync_pk_hz
        );
        assert!(
            res.expected_numu_events_per_yr > 0.05,
            "TXS 0506+056 should produce non-zero IceCube expected events (got {})",
            res.expected_numu_events_per_yr
        );
        assert!(
            res.e_nu_peak_tev > 50.0 && res.e_nu_peak_tev < 1000.0,
            "TXS 0506+056 neutrino peak should be near 290 TeV (got {} TeV)",
            res.e_nu_peak_tev
        );
    }

    #[test]
    fn test_fsrq_3c279_compton_dominated_vs_mrk421_hbl() {
        let res_3c279 = analyze_blazar_neutrino(&BlazarNeutrinoRequest::from_preset(
            BlazarPreset::Fsrq3c279,
        ));
        let res_mrk421 = analyze_blazar_neutrino(&BlazarNeutrinoRequest::from_preset(
            BlazarPreset::Mrk421Hbl,
        ));

        assert!(
            res_3c279.compton_dominance > 3.0,
            "3C 279 FSRQ must be strongly Compton dominated (CD={})",
            res_3c279.compton_dominance
        );
        assert!(
            res_mrk421.nu_sync_pk_hz > 1e16,
            "Mrk 421 HBL must peak in X-rays (nu_sync={:e})",
            res_mrk421.nu_sync_pk_hz
        );
        assert!(res_3c279.compton_dominance > res_mrk421.compton_dominance);
    }

    #[test]
    fn test_all_five_presets_and_exporters_finite_and_nan_free() {
        for preset in BlazarPreset::ALL {
            let req = BlazarNeutrinoRequest::from_preset(preset);
            let res = analyze_blazar_neutrino(&req);
            assert_eq!(res.sed.len(), N_SED_BINS);
            assert_eq!(res.neutrino_spectrum.len(), N_NU_BINS);
            assert_eq!(res.doppler_curve.len(), N_DOPPLER_BINS);
            assert_eq!(res.ebl_horizon.len(), N_HORIZON_BINS);
            assert_eq!(res.benchmark_scorecard.len(), 5);

            let json = serde_json::to_string(&res).unwrap();
            assert!(!json.contains("NaN") && !json.contains("Infinity"));

            let csv = format_blazar_csv(&res);
            assert!(csv.contains("photon_sed") && csv.contains("neutrino"));
            assert!(!csv.contains("NaN") && !csv.contains("Infinity"));

            let tex = format_blazar_apj_latex(&res);
            assert!(tex.contains("\\begin{deluxetable*}") && tex.contains("\\end{deluxetable*}"));
            assert!(!tex.contains("NaN") && !tex.contains("Infinity"));
        }
        let bib = format_blazar_bibtex();
        assert!(bib.contains("IceCube2018TXS") && bib.contains("IceCube2022NGC1068"));
        assert!(bib.contains("Dominguez2011EBL") && bib.contains("Ghisellini2017Sequence"));
        assert!(bib.contains("Murase2020Corona") && bib.contains("CTA2019Science"));
    }

    #[test]
    fn test_ec_dominated_3c279_cooling_time_and_low_b_fast_cooling() {
        // Curated 3C 279 FSRQ preset with negligible proton power so p_rad_erg_s = cooling_eff * L_e
        let mut req_3c279 = BlazarNeutrinoRequest::from_preset(BlazarPreset::Fsrq3c279);
        req_3c279.log10_l_p_erg_s = 40.0;
        let res_3c279 = analyze_blazar_neutrino(&req_3c279);

        // Analytical check of cooling timescales for 3C 279 (B = 2 G, Gamma = 18, u_ext = 10^-1.7)
        let r_blob = 10.0_f64.powf(req_3c279.log10_r_blob_cm);
        let gamma = req_3c279.gamma_bulk;
        let gamma_b = 10.0_f64.powf(req_3c279.log10_gamma_b);
        let u_b_prime = (req_3c279.b_field_g * req_3c279.b_field_g) / (8.0 * std::f64::consts::PI);
        let u_ext_prime = gamma * gamma * 10.0_f64.powf(req_3c279.log10_u_ext_cgs);
        let nu_ext_prime = (10.2 * EV_TO_ERG / H_PLANCK_CGS) * gamma;
        let x_kn_ec = (4.0 * gamma_b * H_PLANCK_CGS * nu_ext_prime) / ME_C2_ERG;
        let f_kn_ec = 1.0 / (1.0 + x_kn_ec).powf(0.85);

        let t_dyn_prime = r_blob / C_LIGHT_CGS;
        let t_cool_sync_only = (3.0 * ME_C2_ERG)
            / (4.0 * SIGMA_T_CGS * C_LIGHT_CGS * u_b_prime * gamma_b);
        let t_cool_with_ec = (3.0 * ME_C2_ERG)
            / (4.0 * SIGMA_T_CGS * C_LIGHT_CGS * (u_b_prime + u_ext_prime * f_kn_ec) * gamma_b);

        // EC cooling (including KN suppression) must shorten t_cool by >20x relative to synchrotron-only cooling
        assert!(
            t_cool_sync_only / t_cool_with_ec > 20.0,
            "3C 279 EC cooling must dominate synchrotron cooling by >20x (ratio={})",
            t_cool_sync_only / t_cool_with_ec
        );
        // Fast cooling with EC hits the 0.85 cap (whereas sync-only would be ~0.659)
        let expected_eff_3c279 = (t_dyn_prime / (t_dyn_prime + t_cool_with_ec)).clamp(0.05, 0.85);
        assert!((expected_eff_3c279 - 0.85).abs() < 1e-12);
        let measured_eff_3c279 = res_3c279.power_budget.p_rad_erg_s / res_3c279.l_e_erg_s;
        assert!(
            (measured_eff_3c279 - 0.85).abs() < 1e-4,
            "3C 279 cooling efficiency must include IC cooling and reach 0.85 (got {measured_eff_3c279})"
        );

        // Low-B EC-dominated jet (B = 0.1 G, same u_ext): sync-only would collapse to 0.05 floor,
        // while IC-inclusive cooling remains firmly in the fast-cooling regime at 0.85.
        let mut req_low_b = req_3c279.clone();
        req_low_b.b_field_g = 0.10;
        let res_low_b = analyze_blazar_neutrino(&req_low_b);
        let measured_eff_low_b = res_low_b.power_budget.p_rad_erg_s / res_low_b.l_e_erg_s;
        assert!(
            (measured_eff_low_b - 0.85).abs() < 1e-4,
            "Low-B EC-dominated jet must remain fast-cooling via EC at 0.85 (got {measured_eff_low_b})"
        );
    }

    #[test]
    fn test_beta_zero_poynting_jet_power_vanishes_and_relativistic_matches_analytical() {
        // Non-relativistic NGC 1068 Seyfert corona: Gamma = 1.0, beta = 0.0 -> P_B = 0
        let req_ngc = BlazarNeutrinoRequest::from_preset(BlazarPreset::Ngc1068Seyfert);
        let res_ngc = analyze_blazar_neutrino(&req_ngc);
        assert_eq!(res_ngc.beta_bulk, 0.0);
        assert_eq!(
            res_ngc.power_budget.p_b_erg_s, 0.0,
            "Static beta=0 corona must have zero relativistic Poynting jet power"
        );
        assert_eq!(res_ngc.power_budget.magnetization_sigma, 0.0);
        assert!(
            (res_ngc.power_budget.p_jet_total_erg_s
                - (res_ngc.power_budget.p_e_erg_s + res_ngc.power_budget.p_p_erg_s))
                .abs()
                < 1e-12 * res_ngc.power_budget.p_jet_total_erg_s
        );

        // Relativistic jet (TXS 0506+056): exact analytical P_B = pi * R^2 * Gamma^2 * beta * c * U_B'
        let req_txs = BlazarNeutrinoRequest::from_preset(BlazarPreset::Txs0506);
        let res_txs = analyze_blazar_neutrino(&req_txs);
        let u_b_prime = (res_txs.b_field_g * res_txs.b_field_g) / (8.0 * std::f64::consts::PI);
        let expected_p_b = std::f64::consts::PI
            * res_txs.r_blob_cm
            * res_txs.r_blob_cm
            * res_txs.beta_bulk
            * C_LIGHT_CGS
            * res_txs.gamma_bulk
            * res_txs.gamma_bulk
            * u_b_prime;
        assert!(
            (res_txs.power_budget.p_b_erg_s - expected_p_b).abs() < 1e-12 * expected_p_b,
            "Relativistic P_B mismatch: got {}, expected {}",
            res_txs.power_budget.p_b_erg_s,
            expected_p_b
        );
    }

    #[test]
    fn test_intrinsic_jet_power_invariant_across_on_axis_and_off_axis_viewing_angles() {
        let base = BlazarNeutrinoRequest::from_preset(BlazarPreset::Txs0506);
        let mut req_on = base.clone();
        req_on.theta_v_deg = 0.0;
        let res_on = analyze_blazar_neutrino(&req_on);

        let gamma2 = res_on.gamma_bulk * res_on.gamma_bulk;
        assert!(
            res_on.doppler_delta_d.powi(4) / gamma2 > 1.0,
            "On-axis viewing must have delta_D^4 / Gamma^2 > 1"
        );

        let mut tested_off_axis_below_unity = false;
        for theta_deg in [2.2, 8.0, 15.0, 25.0, 40.0] {
            let mut req = base.clone();
            req.theta_v_deg = theta_deg;
            let res = analyze_blazar_neutrino(&req);

            let beaming_ratio = res.doppler_delta_d.powi(4) / gamma2;
            if beaming_ratio < 0.01 {
                tested_off_axis_below_unity = true;
            }

            // Observed neutrino flux must drop sharply off-axis as delta_D^4
            let expected_flux_ratio =
                (res.doppler_delta_d / res_on.doppler_delta_d).powi(4);
            let actual_flux_ratio =
                res.peak_e2_phi_nu_all_cgs / res_on.peak_e2_phi_nu_all_cgs;
            assert!(
                (actual_flux_ratio - expected_flux_ratio).abs() < 1e-9 * expected_flux_ratio,
                "theta={theta_deg} deg: observed neutrino flux must scale as delta_D^4"
            );

            // Intrinsic jet power budget must be strictly viewing-angle invariant
            let pb_on = &res_on.power_budget;
            let pb = &res.power_budget;
            assert!(
                (pb.p_rad_erg_s - pb_on.p_rad_erg_s).abs() < 1e-12 * pb_on.p_rad_erg_s,
                "theta={theta_deg} deg (delta^4/Gamma^2={beaming_ratio:.3e}): p_rad_erg_s broke viewing-angle invariance ({} vs {})",
                pb.p_rad_erg_s,
                pb_on.p_rad_erg_s
            );
            assert!(
                (pb.p_b_erg_s - pb_on.p_b_erg_s).abs() < 1e-12 * pb_on.p_b_erg_s,
                "theta={theta_deg} deg: p_b_erg_s must be viewing-angle invariant"
            );
            assert!(
                (pb.p_jet_total_erg_s - pb_on.p_jet_total_erg_s).abs()
                    < 1e-12 * pb_on.p_jet_total_erg_s,
                "theta={theta_deg} deg: p_jet_total_erg_s must be viewing-angle invariant"
            );
        }
        assert!(
            tested_off_axis_below_unity,
            "Test must cover deep off-axis angles with delta_D^4 / Gamma^2 < 0.01"
        );
    }

    #[test]
    fn test_compact_luminous_ssc_zone_converges_self_consistently() {
        // Compact, luminous SSC zone using valid UI inputs (negligible external field):
        // log10(R) = 13.2, log10(L_e) = 47, log10(gamma_b) = 1.5, B = 0.8 G, Gamma = 15.
        // Without fixed-point convergence, the first pass overestimates u_sync_prime (~2.3e5 erg/cm^3),
        // driving cooling_eff spuriously to 0.85 while the resulting L'_sync only supports ~0.43 erg/cm^3.
        let mut req = BlazarNeutrinoRequest::from_preset(BlazarPreset::Txs0506);
        req.log10_r_blob_cm = 13.2;
        req.log10_l_e_erg_s = 47.0;
        req.log10_l_p_erg_s = 40.0; // negligible hadronic contribution so p_rad / L_e == cooling_eff
        req.log10_gamma_b = 1.5;
        req.b_field_g = 0.8;
        req.gamma_bulk = 15.0;
        req.log10_u_ext_cgs = -8.5;

        let r_blob = 10.0_f64.powf(req.log10_r_blob_cm);
        let l_e = 10.0_f64.powf(req.log10_l_e_erg_s);
        let gamma = req.gamma_bulk;
        let gamma_b = 10.0_f64.powf(req.log10_gamma_b);
        let b_g = req.b_field_g;
        let u_b_prime = (b_g * b_g) / (8.0 * std::f64::consts::PI);
        let u_ext_prime = gamma * gamma * 10.0_f64.powf(req.log10_u_ext_cgs);
        let l_e_prime = l_e / (gamma * gamma);
        let u_e_prime = l_e_prime / (4.0 * std::f64::consts::PI * r_blob * r_blob * C_LIGHT_CGS);
        let t_dyn_prime = r_blob / C_LIGHT_CGS;

        let nu_sync_prime_pk = (4.0 / 3.0) * NU_LARMOR_PER_G * b_g * gamma_b * gamma_b;
        let x_kn_ssc = (4.0 * gamma_b * H_PLANCK_CGS * nu_sync_prime_pk) / ME_C2_ERG;
        let f_kn_ssc = 1.0 / (1.0 + x_kn_ssc).powf(0.85);
        let nu_ext_prime = (1.2 * EV_TO_ERG / H_PLANCK_CGS) * gamma;
        let x_kn_ec = (4.0 * gamma_b * H_PLANCK_CGS * nu_ext_prime) / ME_C2_ERG;
        let f_kn_ec = 1.0 / (1.0 + x_kn_ec).powf(0.85);

        let (u_sync_prime, u_tot_cool, cooling_eff) = solve_self_consistent_ssc_cooling(
            u_b_prime,
            u_ext_prime * f_kn_ec,
            f_kn_ssc,
            u_e_prime,
            t_dyn_prime,
            gamma_b,
        );

        // Verify fixed-point self-consistency: u_sync_prime == L'_sync / (4 pi R^2 c)
        let l_sync_prime = cooling_eff * l_e_prime * (u_b_prime / u_tot_cool);
        let u_sync_supported =
            l_sync_prime / (4.0 * std::f64::consts::PI * r_blob * r_blob * C_LIGHT_CGS);
        assert!(
            (u_sync_prime - u_sync_supported).abs() <= 1e-10 * u_sync_prime,
            "u_sync_prime must match supported synchrotron density: u_sync={u_sync_prime}, supported={u_sync_supported}"
        );
        assert!(
            (u_sync_prime - 77.3).abs() < 2.0,
            "Converged compact SSC density should be ~77 erg/cm^3 (got {u_sync_prime})"
        );
        assert!(
            (cooling_eff - 0.05).abs() < 1e-9,
            "Converged cooling efficiency should remain at the 0.05 floor (got {cooling_eff})"
        );

        // End-to-end check: intrinsic radiative efficiency matches converged cooling_eff (~0.05, not 0.85)
        let res = analyze_blazar_neutrino(&req);
        let measured_eff = res.power_budget.p_rad_erg_s / res.l_e_erg_s;
        assert!(
            (measured_eff - cooling_eff).abs() < 1e-4,
            "End-to-end radiative efficiency must match converged cooling_eff (got {measured_eff}, expected {cooling_eff})"
        );
        assert!(res.compton_dominance.is_finite() && res.compton_dominance > 0.0);
        assert!(res.tau_gg_internal_10gev.is_finite());

        // Also check an intermediate/fast-cooling compact SSC zone (higher gamma_b = 10^3.2)
        // to ensure convergence holds when cooling_eff is above the floor.
        let gamma_b_fast = 10.0_f64.powf(3.2);
        let nu_sync_fast = (4.0 / 3.0) * NU_LARMOR_PER_G * b_g * gamma_b_fast * gamma_b_fast;
        let x_kn_fast = (4.0 * gamma_b_fast * H_PLANCK_CGS * nu_sync_fast) / ME_C2_ERG;
        let f_kn_fast = 1.0 / (1.0 + x_kn_fast).powf(0.85);
        let (u_sync_fast, u_tot_fast, eff_fast) = solve_self_consistent_ssc_cooling(
            u_b_prime,
            u_ext_prime * f_kn_ec,
            f_kn_fast,
            u_e_prime,
            t_dyn_prime,
            gamma_b_fast,
        );
        let u_sync_fast_supported = u_e_prime * eff_fast * (u_b_prime / u_tot_fast);
        assert!(
            (u_sync_fast - u_sync_fast_supported).abs() <= 1e-10 * u_sync_fast,
            "Fast-cooling compact SSC zone must also satisfy fixed point: {u_sync_fast} vs {u_sync_fast_supported}"
        );
        assert!(
            eff_fast > 0.05,
            "Higher gamma_b compact SSC zone should cool above the 0.05 floor (got {eff_fast})"
        );
    }

    #[test]
    fn ultrarelativistic_doppler_and_superluminal_no_cancellation() {
        // On-axis Gamma = 1000: delta_D = Gamma * (1 + beta) ~ 1999.9995
        let g = 1000.0_f64;
        let (beta, delta_d) = relativistic_doppler_factor(g, 0.0);
        let expected = g * (1.0 + beta);
        assert!(
            (delta_d - expected).abs() / expected < 1.0e-14,
            "delta_d={delta_d} vs expected={expected}"
        );

        // At optimal superluminal angle cos(theta) = beta => sin(theta) = 1/Gamma,
        // exact beta_app = Gamma * beta.
        let theta_opt_deg = (1.0 / g).asin().to_degrees();
        let beta_app = apparent_superluminal_beta(g, theta_opt_deg);
        let expected_app = g * beta;
        assert!(
            (beta_app - expected_app).abs() / expected_app < 1.0e-12,
            "beta_app={beta_app} vs expected={expected_app}"
        );
    }

    #[test]
    fn test_p_rad_includes_hadronic_pi0_cascade_luminosity() {
        // For presets with significant hadronic neutrino luminosity, intrinsic radiative jet power
        // P_rad = Gamma^2 * (L'_sync + L'_ssc + L'_ec + L'_had,gamma + L'_nu) must conserve energy
        // with the unattenuated SED components plus neutrinos.
        for preset in [
            BlazarPreset::Txs0506,
            BlazarPreset::Fsrq3c279,
            BlazarPreset::Ngc1068Seyfert,
        ] {
            let req = BlazarNeutrinoRequest::from_preset(preset);
            let res = analyze_blazar_neutrino(&req);
            // Reconstruct observed neutrino bolometric luminosity from the neutrino spectrum
            let four_pi_dl2 = 4.0 * std::f64::consts::PI * (res.d_l_mpc * MPC_TO_CM).powi(2);
            let dln_e = (1.0e8_f64 / 1.0e2_f64).ln() / (res.neutrino_spectrum.len() - 1) as f64;
            let mut l_nu_obs = 0.0;
            for (i, pt) in res.neutrino_spectrum.iter().enumerate() {
                let w = if i == 0 || i + 1 == res.neutrino_spectrum.len() {
                    0.5
                } else {
                    1.0
                };
                l_nu_obs += w * pt.e2_phi_all_cgs * four_pi_dl2 * dln_e;
            }
            let d4 = res.doppler_delta_d.powi(4);
            let p_nu_intrinsic = res.gamma_bulk * res.gamma_bulk * (l_nu_obs / d4);
            let p_had_gamma_intrinsic = (4.0 / 3.0) * p_nu_intrinsic;
            // P_rad must strictly exceed P_nu + P_had_gamma (since leptonic sync+SSC+EC > 0)
            assert!(
                res.power_budget.p_rad_erg_s > p_nu_intrinsic + p_had_gamma_intrinsic * 0.9,
                "{}: P_rad ({:.3e}) must include hadronic pi0->gg cascade power ({:.3e}) + neutrino power ({:.3e})",
                preset.id(),
                res.power_budget.p_rad_erg_s,
                p_had_gamma_intrinsic,
                p_nu_intrinsic
            );

            // Turning off hadronic loading (l_p -> 0) must reduce P_rad by at least (1 + 4/3) * P_nu
            let mut req_lep = req.clone();
            req_lep.log10_l_p_erg_s = 30.0;
            let res_lep = analyze_blazar_neutrino(&req_lep);
            let delta_p_rad = res.power_budget.p_rad_erg_s - res_lep.power_budget.p_rad_erg_s;
            let expected_had_total = (7.0 / 3.0) * p_nu_intrinsic;
            assert!(
                delta_p_rad > expected_had_total * 0.85,
                "{}: hadronic contribution to P_rad ({:.3e}) must include both nu and 4/3 pi0 cascade (~{:.3e})",
                preset.id(),
                delta_p_rad,
                expected_had_total
            );
        }
    }

    #[test]
    fn wave92b_blazar_neutrino_golden_parity() {
        let rel = |a: f64, b: f64| (a - b).abs() / b.abs().max(1e-30);

        // 1. Dominguez+11 EBL optical depth parity vs direct powf reference
        for &(e_gev, z) in &[(50.0_f64, 0.1_f64), (300.0, 0.3365), (1000.0, 0.604), (15_000.0, 1.0)] {
            let e_eff = (e_gev / 1000.0) * (1.0 + z).powf(0.55);
            let thr = (e_eff / 0.022).powf(2.6);
            let opt_nir = 9.2 * e_eff.powf(1.55) / (1.0 + 0.14 * e_eff.powf(0.42));
            let far_ir = 0.85 * e_eff.powf(2.05) / (1.0 + 0.04 * e_eff.powf(0.55));
            let z_fac = z.powf(1.12) / (1.0 + 0.28 * z).powf(0.55);
            let tau_ref = ((thr / (1.0 + thr)) * (opt_nir + far_ir) * z_fac).min(400.0);
            let tau_opt = dominguez11_ebl_tau(e_gev, z);
            assert!(rel(tau_opt, tau_ref) <= 1e-12, "EBL tau drift: {}", rel(tau_opt, tau_ref));
        }

        // 2. IceCube effective area parity (northern & southern sky)
        for &(e_gev, dec) in &[(500.0_f64, 5.69_f64), (1.0e5, 38.2), (1.0e6, -40.0)] {
            let e_tev = e_gev / 1000.0;
            let base_rise = 1.25 * e_tev.powf(1.38) / (1.0 + (e_tev / 22.0).powf(0.55));
            let pev_cap = 1.0 / (1.0 + (e_tev / 2800.0).powf(0.75));
            let low_cut = (e_tev / 0.14).powf(2.2) / (1.0 + (e_tev / 0.14).powf(2.2));
            let dec_fac = if dec >= -5.0 {
                let s = dec.max(0.0).to_radians().sin();
                let tau_e = 0.018 * (e_tev / 10.0).powf(0.72) * (0.25 + 3.2 * s.powf(1.35));
                (1.0 - 0.18 * s) * (-tau_e).exp()
            } else {
                let sd = ((-dec - 5.0) / 85.0).clamp(0.0, 1.0);
                let ev = 8.0 + 180.0 * sd;
                let vp = (e_tev / ev).powf(1.65) / (1.0 + (e_tev / ev).powf(1.65));
                (1.0 - 0.25 * sd) * (0.015 + 0.985 * vp)
            };
            let a_ref = base_rise * pev_cap * low_cut * dec_fac;
            let a_opt = icecube_effective_area_m2(e_gev, dec);
            assert!(rel(a_opt, a_ref) <= 1e-12, "IceCube A_eff drift: {}", rel(a_opt, a_ref));
        }

        // 3. Doppler beaming curve parity vs public helpers
        let curve = build_doppler_curve(18.0);
        let (_, d0) = relativistic_doppler_factor(18.0, 0.0);
        for pt in &curve {
            let (_, d_ref) = relativistic_doppler_factor(18.0, pt.theta_deg);
            let b_app_ref = apparent_superluminal_beta(18.0, pt.theta_deg);
            assert!(rel(pt.delta_d, d_ref) <= 1e-12);
            assert!(rel(pt.flux_boost_rel, d_ref.powi(4) / d0.powi(4)) <= 1e-12);
            assert!(rel(pt.apparent_beta_app, b_app_ref) <= 1e-12);
        }

        // 4. CSV & LaTeX formatter parity
        let res = analyze_blazar_neutrino(&BlazarNeutrinoRequest::default());
        let csv = format_blazar_csv(&res);
        assert!(csv.contains("photon_sed,") && csv.contains("neutrino,"));
        let tex = format_blazar_apj_latex(&res);
        assert!(tex.contains("\\begin{deluxetable*}") && tex.contains("\\end{deluxetable*}"));
    }

    #[test]
    fn test_batch60_blazar_neutrino_golden_parity() {
        let rel = |a: f64, b: f64| -> f64 { (a - b).abs() / b.abs().max(1e-30) };

        // 1. InternalGgTauCache parity against direct formula
        for &(r_blob, delta_d, u_rad, z) in &[
            (1.0e16_f64, 24.0_f64, 0.25_f64, 0.3365_f64),
            (1.0e14, 1.1, 1.5e4, 0.0038),
        ] {
            let cache = InternalGgTauCache::new(r_blob, delta_d, u_rad, z);
            for &e_gev in &[1e-3, 0.05, 1.0, 10.0, 300.0, 5000.0] {
                let opt = cache.tau(e_gev);
                let direct = internal_gamma_gamma_tau(e_gev, r_blob, delta_d, u_rad, z);
                assert!(rel(opt, direct) <= 1e-12, "InternalGgTauCache drift: {}", rel(opt, direct));
            }
        }

        // 2. smooth_bpl_ln matches smooth_bpl identically
        for &x in &[1e-4_f64, 0.25, 1.0, 4.7, 1e5] {
            let a = smooth_bpl(x, 0.55, -0.75, 1.4);
            let b = smooth_bpl_ln(x.ln(), 0.55, -0.75, 1.4);
            assert!(rel(a, b) <= 1e-12, "smooth_bpl_ln drift: {}", rel(a, b));
        }

        // 3. Cached EBL horizon curve & benchmark scorecard parity
        let h1 = build_ebl_horizon_curve(0.3365);
        assert_eq!(h1.len(), N_HORIZON_BINS);
        for pt in &h1 {
            let tau_ref = dominguez11_ebl_tau(pt.energy_gev, 0.3365);
            assert!(rel(pt.tau_at_source_z, tau_ref) <= 1e-12);
        }
        let res = analyze_blazar_neutrino(&BlazarNeutrinoRequest::default());
        let fresh = build_benchmark_scorecard();
        assert_eq!(res.benchmark_scorecard.len(), fresh.len());
        for (c, f) in res.benchmark_scorecard.iter().zip(fresh.iter()) {
            assert_eq!(c.preset_id, f.preset_id);
            assert!(rel(c.expected_nu_events_per_yr, f.expected_nu_events_per_yr) <= 1e-12);
            assert!(rel(c.compton_dominance, f.compton_dominance) <= 1e-12);
        }
    }

    #[test]
    fn wave106b_blazar_sed_ln_cache_ebl_horizon_and_scorecard_golden_parity() {
        let rel = |a: f64, b: f64| (a - b).abs() / b.abs().max(1e-30);

        // 1. smooth_bpl_ln matches smooth_bpl across decades
        for &x in &[1e-4_f64, 0.1, 1.0, 7.5, 1e4] {
            let opt = smooth_bpl_ln(x.ln(), 0.5, -0.9, 1.4);
            let reference = smooth_bpl(x, 0.5, -0.9, 1.4);
            assert!(rel(opt, reference) <= 1e-12, "smooth_bpl_ln parity x={x}");
        }

        // 2. InternalGgTauCache matches direct internal_gamma_gamma_tau across energies & regimes
        for &(r_blob, delta_d, u_rad, z) in &[(1e16_f64, 15.0, 0.05, 0.3365), (5e13, 1.0, 30.0, 0.0038)] {
            let cache = InternalGgTauCache::new(r_blob, delta_d, u_rad, z);
            for &e_gev in &[1e-5_f64, 1e-2, 1.0, 10.0, 1e3, 1e5] {
                let opt = cache.tau(e_gev);
                let reference = internal_gamma_gamma_tau(e_gev, r_blob, delta_d, u_rad, z);
                assert_eq!(opt.to_bits(), reference.to_bits());
            }
        }

        // 3. Cached EBL horizon curve & scorecard match fresh computations bit-for-bit
        let curve = build_ebl_horizon_curve(0.3365);
        assert_eq!(curve.len(), N_HORIZON_BINS);
        assert!(rel(curve[30].tau_at_source_z, curve[30].tau_z034) <= 1e-12);
        let sc = build_benchmark_scorecard();
        assert_eq!(sc.len(), BlazarPreset::ALL.len());
        for (row, &preset) in sc.iter().zip(BlazarPreset::ALL.iter()) {
            let fresh = evaluate_core_physics(&BlazarNeutrinoRequest::from_preset(preset).sanitized());
            assert!(rel(row.compton_dominance, fresh.compton_dominance) <= 1e-12);
            assert!(rel(row.expected_nu_events_per_yr, fresh.expected_numu_events_per_yr) <= 1e-12);
        }
    }
}
