//! Wave 54B (Issue #221): Gravitational-Wave SMBH Binary Merger & Multi-Messenger
//! Host-Galaxy Studio (`LISA`, `NANOGrav 15-yr PTA`, `EPTA`, `PPTA`, `LIGO/Virgo/KAGRA O4`).
//!
//! 100% pure Rust, zero C dependencies (`Planck18` cosmology):
//! - Post-Newtonian circular/eccentric inspiral & PhenomA/IMR characteristic strain $h_c(f)$
//!   across $10^{-9}\text{--}10^{3}\ \mathrm{Hz}$ (Ajith et al. 2008; Robson, Cornish & Liu 2019).
//! - Exact Peters (1964) circular & eccentric gravitational-wave coalescence timescale
//!   $t_{\rm GW}(a_0, e_0)$ and chirp-driven orbital frequency evolution $f_{\rm GW}(t)$.
//! - Analytical sky-averaged sensitivity curves for LISA (Robson, Cornish & Liu 2019 including
//!   4-yr Galactic white-dwarf confusion foreground), NANOGrav 15-yr / EPTA / PPTA Pulsar Timing
//!   Arrays + Stochastic GW Background $h_c(f) = A_{\rm yr}(f/\mathrm{yr}^{-1})^{-2/3}$
//!   (Agazie et al. 2023), and LIGO/Virgo/KAGRA O4/A+ design curve.
//! - Multi-stage host-galaxy binary hardening (Dynamical Friction -> Stellar Loss-Cone ->
//!   Circumbinary Gas Disk -> GW Inspiral) diagnosing the Final Parsec Problem.
//! - Numerical-relativity gravitational-wave recoil kick velocity $v_{\rm kick}(q, a_1, a_2)$
//!   (Campanelli et al. 2007; Lousto et al. 2012) vs. host escape velocity $v_{\rm esc}$ and
//!   EM/CGM counterpart lightcurves & shock signatures.
//! - CSV, ApJ `deluxetable*` LaTeX, and ADS BibTeX exporters.

use serde::{Deserialize, Serialize};
use std::f64::consts::{FRAC_1_SQRT_2, PI};
use std::fmt::Write as _;
use std::sync::OnceLock;
use std::time::Instant;

// ============================================================================
// Physical & Cosmological Constants (SI & Planck 2018)
// ============================================================================

pub const G_SI: f64 = 6.67430e-11; // m^3 kg^-1 s^-2
pub const C_SI: f64 = 2.99792458e8; // m s^-1
pub const MSUN_KG: f64 = 1.98847e30; // kg
pub const T_SUN_S: f64 = G_SI * MSUN_KG / (C_SI * C_SI * C_SI); // 4.925490947e-6 s
pub const R_GRAV_SUN_M: f64 = G_SI * MSUN_KG / (C_SI * C_SI); // 1476.625 m
pub const PC_M: f64 = 3.085677581491367e16; // m
pub const KPC_M: f64 = 1.0e3 * PC_M; // m
pub const MPC_M: f64 = 1.0e6 * PC_M; // m
pub const YR_S: f64 = 365.25 * 86400.0; // 3.15576e7 s
pub const GYR_S: f64 = 1.0e9 * YR_S; // s
pub const F_YR_HZ: f64 = 1.0 / YR_S; // 3.16880878e-8 Hz

/// Canonical Planck 2018 flat Lambda-CDM parameters.
pub const PLANCK18_H0: f64 = crate::cosmology::PLANCK18_H0_KMS_MPC; // km s^-1 Mpc^-1
pub const PLANCK18_OMEGA_M: f64 = crate::cosmology::PLANCK18_OMEGA_M;
pub const PLANCK18_OMEGA_L: f64 = crate::cosmology::PLANCK18_OMEGA_L;
pub const UNIVERSE_AGE_GYR: f64 = 13.797;

/// NANOGrav 15-yr fiducial SGWB strain amplitude at f = 1 yr^-1 (Agazie et al. 2023).
pub const NANOGRAV15_A_YR: f64 = 2.4e-15;

// ============================================================================
// Presets & Request / Response Data Structures
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum GwSmbhPreset {
    #[default]
    LisaGolden,
    NanogravPta,
    JwstSeed,
    Tng50Merger,
    Gw150914,
}

impl GwSmbhPreset {
    pub fn id(self) -> &'static str {
        match self {
            Self::LisaGolden => "lisa_golden",
            Self::NanogravPta => "nanograv_pta",
            Self::JwstSeed => "jwst_seed",
            Self::Tng50Merger => "tng50_merger",
            Self::Gw150914 => "gw150914",
        }
    }

    pub fn from_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "lisa_golden" | "lisa" | "golden" => Some(Self::LisaGolden),
            "nanograv_pta" | "nanograv" | "pta" | "oj287" => Some(Self::NanogravPta),
            "jwst_seed" | "jwst" | "seed" | "high_z" => Some(Self::JwstSeed),
            "tng50_merger" | "tng50" | "tng" => Some(Self::Tng50Merger),
            "gw150914" | "ligo" | "lvk" | "bbh" => Some(Self::Gw150914),
            _ => None,
        }
    }

    pub fn all() -> [Self; 5] {
        [
            Self::LisaGolden,
            Self::NanogravPta,
            Self::JwstSeed,
            Self::Tng50Merger,
            Self::Gw150914,
        ]
    }

    pub fn spec(self) -> GwSmbhPresetSpec {
        match self {
            Self::LisaGolden => GwSmbhPresetSpec {
                id: self.id().to_string(),
                label: "LISA Golden Equal-Mass 10^6 M_sun at z = 1".to_string(),
                band_tag: "LISA mHz".to_string(),
                log10_m1_msun: 6.0,
                mass_ratio_q: 1.0,
                redshift: 1.0,
                eccentricity: 0.05,
                spin_a1: 0.70,
                spin_a2: 0.65,
                spin_tilt_deg: 22.0,
                host_sigma_kms: 95.0,
                host_log10_mstar: 9.8,
                host_f_gas: 0.22,
                description: "Benchmark equal-mass 10^6 M_sun SMBH merger at cosmic noon (z = 1) with high-SNR LISA inspiral, merger, and ringdown.".to_string(),
                citation: "Robson, Cornish & Liu (2019); Amaro-Seoane et al. (2017)".to_string(),
            },
            Self::NanogravPta => GwSmbhPresetSpec {
                id: self.id().to_string(),
                label: "NANOGrav PTA Supermassive 10^9 M_sun Binary (OJ 287-like)".to_string(),
                band_tag: "PTA nHz".to_string(),
                log10_m1_msun: 9.0,
                mass_ratio_q: 0.35,
                redshift: 0.306,
                eccentricity: 0.65,
                spin_a1: 0.55,
                spin_a2: 0.40,
                spin_tilt_deg: 48.0,
                host_sigma_kms: 275.0,
                host_log10_mstar: 11.45,
                host_f_gas: 0.035,
                description: "Eccentric nanohertz supermassive binary in a massive elliptical BCG, analogous to OJ 287 and the NANOGrav 15-yr SGWB progenitors.".to_string(),
                citation: "Agazie et al. (2023); Valtonen et al. (2016)".to_string(),
            },
            Self::JwstSeed => GwSmbhPresetSpec {
                id: self.id().to_string(),
                label: "High-z JWST Seed Merger (10^5 M_sun at z = 7)".to_string(),
                band_tag: "LISA High-z".to_string(),
                log10_m1_msun: 5.0,
                mass_ratio_q: 0.50,
                redshift: 7.0,
                eccentricity: 0.15,
                spin_a1: 0.85,
                spin_a2: 0.60,
                spin_tilt_deg: 35.0,
                host_sigma_kms: 62.0,
                host_log10_mstar: 8.6,
                host_f_gas: 0.48,
                description: "Heavy direct-collapse black hole seed binary during reionization (z = 7) in a gas-rich JWST proto-galaxy; vulnerable to recoil ejection.".to_string(),
                citation: "Pacucci et al. (2023); Natarajan et al. (2024)".to_string(),
            },
            Self::Tng50Merger => GwSmbhPresetSpec {
                id: self.id().to_string(),
                label: "TNG50-1 Major Merger Host Pair (2.5 x 10^7 M_sun)".to_string(),
                band_tag: "LISA + CGM".to_string(),
                log10_m1_msun: 7.4,
                mass_ratio_q: 0.60,
                redshift: 0.50,
                eccentricity: 0.20,
                spin_a1: 0.65,
                spin_a2: 0.50,
                spin_tilt_deg: 40.0,
                host_sigma_kms: 165.0,
                host_log10_mstar: 10.75,
                host_f_gas: 0.14,
                description: "Cosmological Milky Way / L* galaxy major merger from IllustrisTNG50-1 linking SubLink assembly history, CGM shocks, and LISA GW emission.".to_string(),
                citation: "Nelson et al. (2019); Kelley et al. (2017)".to_string(),
            },
            Self::Gw150914 => GwSmbhPresetSpec {
                id: self.id().to_string(),
                label: "GW150914 Stellar BBH Anchor (36 + 29 M_sun)".to_string(),
                band_tag: "LVK Hz".to_string(),
                log10_m1_msun: 1.5563025, // 36.0 Msun
                mass_ratio_q: 29.0 / 36.0,
                redshift: 0.09,
                eccentricity: 0.0,
                spin_a1: 0.32,
                spin_a2: 0.28,
                spin_tilt_deg: 18.0,
                host_sigma_kms: 110.0,
                host_log10_mstar: 10.1,
                host_f_gas: 0.12,
                description: "First direct gravitational-wave detection anchor (36 + 29 M_sun at D_L = 420 Mpc), spanning LISA multi-band early inspiral to LVK merger/ringdown.".to_string(),
                citation: "Abbott et al. (2016, PRL 116, 061102)".to_string(),
            },
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GwSmbhPresetSpec {
    pub id: String,
    pub label: String,
    pub band_tag: String,
    pub log10_m1_msun: f64,
    pub mass_ratio_q: f64,
    pub redshift: f64,
    pub eccentricity: f64,
    pub spin_a1: f64,
    pub spin_a2: f64,
    pub spin_tilt_deg: f64,
    pub host_sigma_kms: f64,
    pub host_log10_mstar: f64,
    pub host_f_gas: f64,
    pub description: String,
    pub citation: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GwSmbhAnalysisRequest {
    #[serde(default)]
    pub preset: GwSmbhPreset,
    pub log10_m1_msun: Option<f64>,
    pub mass_ratio_q: Option<f64>,
    pub redshift: Option<f64>,
    pub eccentricity: Option<f64>,
    pub spin_a1: Option<f64>,
    pub spin_a2: Option<f64>,
    pub spin_tilt_deg: Option<f64>,
    pub host_sigma_kms: Option<f64>,
    pub host_log10_mstar: Option<f64>,
    pub host_f_gas: Option<f64>,
    pub a0_pc: Option<f64>,
    #[serde(default = "default_sgwb_amp")]
    pub sgwb_a_yr: f64,
    #[serde(default = "default_n_freq")]
    pub n_freq: usize,
}

fn default_sgwb_amp() -> f64 {
    NANOGRAV15_A_YR
}

fn default_n_freq() -> usize {
    240
}

impl Default for GwSmbhAnalysisRequest {
    fn default() -> Self {
        Self {
            preset: GwSmbhPreset::LisaGolden,
            log10_m1_msun: None,
            mass_ratio_q: None,
            redshift: None,
            eccentricity: None,
            spin_a1: None,
            spin_a2: None,
            spin_tilt_deg: None,
            host_sigma_kms: None,
            host_log10_mstar: None,
            host_f_gas: None,
            a0_pc: None,
            sgwb_a_yr: NANOGRAV15_A_YR,
            n_freq: 240,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StrainSpectrumPoint {
    pub freq_hz: f64,
    pub h_c_binary: f64,
    pub h_n_lisa: Option<f64>,
    pub h_n_pta: Option<f64>,
    pub h_n_lvk: Option<f64>,
    pub h_c_sgwb: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HardeningTrackPoint {
    pub time_gyr: f64,
    pub separation_pc: f64,
    pub freq_gw_hz: f64,
    pub regime: String,
    pub t_df_gyr: f64,
    pub t_lc_gyr: f64,
    pub t_gas_gyr: f64,
    pub t_gw_gyr: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InspiralFreqPoint {
    pub time_to_merger_yr: f64,
    pub freq_gw_hz: f64,
    pub separation_rg: f64,
    pub h_c: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EmLightcurvePoint {
    pub time_yr: f64,
    pub log10_l_xray_erg_s: f64,
    pub log10_l_uv_erg_s: f64,
    pub log10_l_radio_erg_s: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HardeningSummary {
    pub r_infl_pc: f64,
    pub a_hard_pc: f64,
    pub a_gw_pc: f64,
    pub r_isco_pc: f64,
    pub t_df_gyr: f64,
    pub t_lc_gyr: f64,
    pub t_gas_gyr: f64,
    pub t_gw_at_agw_gyr: f64,
    pub t_gw_circular_ref_yr: f64,
    pub t_gw_eccentric_ref_yr: f64,
    pub eccentric_speedup_factor: f64,
    pub t_total_gyr: f64,
    pub merges_within_hubble: bool,
    pub final_parsec_status: String,
    pub bottleneck_regime: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecoilCounterpartSummary {
    pub v_mass_kms: f64,
    pub v_spin_plane_kms: f64,
    pub v_superkick_kms: f64,
    pub v_kick_kms: f64,
    pub v_kick_wet_aligned_kms: f64,
    pub v_kick_max_superkick_kms: f64,
    pub v_esc_kms: f64,
    pub kick_to_esc_ratio: f64,
    pub recoil_outcome: String,
    pub max_offset_kpc: f64,
    pub cgm_shock_mach: f64,
    pub eddington_lum_erg_s: f64,
    pub flare_peak_xray_erg_s: f64,
    pub flare_delay_days: f64,
    pub radio_afterglow_erg_s: f64,
    pub radiated_energy_frac: f64,
    pub final_spin_af: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GwSmbhAnalysisResult {
    pub preset_id: String,
    pub preset_label: String,
    pub m1_msun: f64,
    pub m2_msun: f64,
    pub m_tot_msun: f64,
    pub mass_ratio_q: f64,
    pub eta: f64,
    pub chirp_mass_msun: f64,
    pub chirp_mass_z_msun: f64,
    pub redshift: f64,
    pub luminosity_distance_mpc: f64,
    pub comoving_distance_mpc: f64,
    pub lookback_time_gyr: f64,
    pub eccentricity: f64,
    pub spin_a1: f64,
    pub spin_a2: f64,
    pub spin_tilt_deg: f64,
    pub host_sigma_kms: f64,
    pub host_log10_mstar: f64,
    pub host_f_gas: f64,
    pub f_isco_hz: f64,
    pub f_merg_hz: f64,
    pub f_ring_hz: f64,
    pub f_cut_hz: f64,
    pub f_lisa_4yr_start_hz: f64,
    pub peak_h_c: f64,
    pub snr_lisa: f64,
    pub snr_lvk: f64,
    pub pta_cw_strain_ratio: f64,
    pub pta_cw_freq_hz: f64,
    pub primary_detector: String,
    pub sgwb_a_yr: f64,
    pub hardening: HardeningSummary,
    pub recoil: RecoilCounterpartSummary,
    pub strain_curve: Vec<StrainSpectrumPoint>,
    pub hardening_track: Vec<HardeningTrackPoint>,
    pub inspiral_evolution: Vec<InspiralFreqPoint>,
    pub em_lightcurve: Vec<EmLightcurvePoint>,
    pub elapsed_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PtaSgwbBenchmarkPoint {
    pub survey: String,
    pub label: String,
    pub a_yr_1e15: f64,
    pub a_yr_err_lo_1e15: f64,
    pub a_yr_err_hi_1e15: f64,
    pub gamma_spectral: f64,
    pub bayes_evidence_sigma: f64,
    pub reference: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NanogravFreeSpectrumBin {
    pub freq_nhz: f64,
    pub h_c_median: f64,
    pub h_c_lo: f64,
    pub h_c_hi: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HorizonMapGrid {
    pub log10_mtot_grid: Vec<f64>,
    pub redshift_grid: Vec<f64>,
    /// Row-major (`iz * n_m + im`) LISA matched-filter SNR for equal-mass binaries.
    pub snr_grid: Vec<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GwBibtexRef {
    pub key: String,
    pub title: String,
    pub citation: String,
    pub bibtex: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GwBenchmarksBundle {
    pub presets: Vec<GwSmbhPresetSpec>,
    pub pta_sgwb_benchmarks: Vec<PtaSgwbBenchmarkPoint>,
    pub nanograv15_free_spectrum: Vec<NanogravFreeSpectrumBin>,
    pub lisa_horizon_map: HorizonMapGrid,
    pub references: Vec<GwBibtexRef>,
}

// ============================================================================
// Cosmology (Planck 2018 flat Lambda-CDM)
// ============================================================================

#[inline]
pub fn planck18_e_z(z: f64) -> f64 {
    let zp1 = (1.0 + z.max(0.0)).max(1.0);
    (PLANCK18_OMEGA_M * zp1 * zp1 * zp1 + PLANCK18_OMEGA_L).sqrt()
}

/// Comoving distance $D_C(z)$ in Mpc via 200-panel composite Simpson quadrature.
pub fn planck18_comoving_distance_mpc(z: f64) -> f64 {
    let z_clamped = z.max(1e-6);
    let n = 200usize;
    let dz = z_clamped / (n as f64);
    let mut sum_odd = 0.0_f64;
    let mut sum_even = 0.0_f64;
    let mut i = 1usize;
    while i < n - 1 {
        sum_odd += 1.0 / planck18_e_z((i as f64) * dz);
        sum_even += 1.0 / planck18_e_z(((i + 1) as f64) * dz);
        i += 2;
    }
    sum_odd += 1.0 / planck18_e_z(((n - 1) as f64) * dz);
    let sum = 1.0 / planck18_e_z(0.0)
        + 1.0 / planck18_e_z(z_clamped)
        + 4.0 * sum_odd
        + 2.0 * sum_even;
    let integral = sum * dz / 3.0;
    let c_kms = C_SI * 1e-3;
    (c_kms / PLANCK18_H0) * integral
}

/// Luminosity distance $D_L(z) = (1+z) D_C(z)$ in Mpc (delegated to `cosmology::PLANCK18`).
pub fn planck18_luminosity_distance_mpc(z: f64) -> f64 {
    crate::cosmology::planck18_luminosity_distance_mpc(z)
}

/// Lookback time $t_L(z)$ in Gyr under Planck18.
pub fn planck18_lookback_time_gyr(z: f64) -> f64 {
    let z_clamped = z.max(0.0);
    if z_clamped < 1e-7 {
        return 0.0;
    }
    let n = 200usize;
    let dz = z_clamped / (n as f64);
    let f = |zi: f64| 1.0 / ((1.0 + zi) * planck18_e_z(zi));
    let mut sum_odd = 0.0_f64;
    let mut sum_even = 0.0_f64;
    let mut i = 1usize;
    while i < n - 1 {
        sum_odd += f((i as f64) * dz);
        sum_even += f(((i + 1) as f64) * dz);
        i += 2;
    }
    sum_odd += f(((n - 1) as f64) * dz);
    let sum = f(0.0) + f(z_clamped) + 4.0 * sum_odd + 2.0 * sum_even;
    let integral = sum * dz / 3.0;
    let h0_s = PLANCK18_H0 * 1e3 / MPC_M;
    let t_h_gyr = 1.0 / (h0_s * GYR_S);
    t_h_gyr * integral
}

// ============================================================================
// Binary Masses, Peters (1964) Coalescence Timescale & PhenomA Strain
// ============================================================================

/// Source-frame chirp mass $\mathcal{M}_c = (M_1 M_2)^{3/5} / (M_1 + M_2)^{1/5}$ in $M_\odot$.
#[inline]
pub fn chirp_mass_msun(m1: f64, m2: f64) -> f64 {
    let m1 = m1.max(1e-6);
    let m2 = m2.max(1e-6);
    (m1 * m2).powf(0.6) / (m1 + m2).powf(0.2)
}

/// Symmetric mass ratio $\eta = M_1 M_2 / (M_1 + M_2)^2 \in (0, 0.25]$.
#[inline]
pub fn symmetric_mass_ratio(m1: f64, m2: f64) -> f64 {
    let m1 = m1.max(1e-6);
    let m2 = m2.max(1e-6);
    let mtot = m1 + m2;
    (m1 * m2) / (mtot * mtot)
}

/// Exact Peters (1964) circular gravitational-wave coalescence time in seconds:
/// $t_{\rm GW}(a_0, 0) = \frac{5}{256} \frac{c^5 a_0^4}{G^3 M_1 M_2 (M_1 + M_2)}$.
pub fn peters_coalescence_time_circular_s(m1_msun: f64, m2_msun: f64, a0_m: f64) -> f64 {
    let m1_kg = m1_msun.max(1e-6) * MSUN_KG;
    let m2_kg = m2_msun.max(1e-6) * MSUN_KG;
    let mtot_kg = m1_kg + m2_kg;
    let a = a0_m.max(1.0);
    let num = 5.0 * C_SI.powi(5) * a.powi(4);
    let den = 256.0 * G_SI.powi(3) * m1_kg * m2_kg * mtot_kg;
    num / den
}

/// Peters (1964, Phys. Rev. 136, B1224, Eq. 5.6) eccentricity enhancement factor
/// $F(e) = (1 + \frac{73}{24} e^2 + \frac{37}{96} e^4) / (1 - e^2)^{7/2}$
/// entering the instantaneous semi-major axis decay rate $\langle da/dt \rangle_{\rm GW} = -(\beta / a^3) F(e)$.
#[inline]
pub fn peters_eccentricity_enhancement(e: f64) -> f64 {
    let e = e.clamp(0.0, 0.995);
    let e2 = e * e;
    let one_m_e2 = 1.0 - e2;
    let om3 = one_m_e2 * one_m_e2 * one_m_e2;
    (1.0 + (73.0 / 24.0) * e2 + (37.0 / 96.0) * e2 * e2) / (om3 * one_m_e2.sqrt())
}

/// Instantaneous Peters (1964, Eq. 5.6) local GW hardening timescale in seconds:
/// $t_{\rm GW,local}(a, e) = a / |\langle da/dt \rangle_{\rm GW}| = 4 \, t_{\rm GW,circ}(a) / F(e)$.
#[inline]
pub fn peters_local_hardening_time_s(m1_msun: f64, m2_msun: f64, a_m: f64, e: f64) -> f64 {
    4.0 * peters_coalescence_time_circular_s(m1_msun, m2_msun, a_m)
        / peters_eccentricity_enhancement(e)
}

/// Peters (1964, Eq. 5.10) pure-GW eccentricity circularization derivative:
/// $(de / d\ln a)_{\rm GW} = \frac{19}{12} \frac{e (1 - e^2) (1 + \frac{121}{304} e^2)}{1 + \frac{73}{24} e^2 + \frac{37}{96} e^4}$.
#[inline]
pub fn peters_de_dlna(e: f64) -> f64 {
    let e = e.clamp(0.0, 0.995);
    if e <= 0.0 {
        return 0.0;
    }
    let e2 = e * e;
    let num = (19.0 / 12.0) * e * (1.0 - e2) * (1.0 + (121.0 / 304.0) * e2);
    let den = 1.0 + (73.0 / 24.0) * e2 + (37.0 / 96.0) * e2 * e2;
    num / den
}

/// Exact Peters (1964, Eq. 5.14) eccentric gravitational-wave coalescence time in seconds.
/// Reduces smoothly to `peters_coalescence_time_circular_s` when $e_0 = 0$.
pub fn peters_coalescence_time_s(m1_msun: f64, m2_msun: f64, a0_m: f64, e0: f64) -> f64 {
    let e = e0.clamp(0.0, 0.995);
    let t_circ = peters_coalescence_time_circular_s(m1_msun, m2_msun, a0_m);
    if e < 1e-6 {
        return t_circ;
    }
    // Use dimensionless ratio t_GW(a0, e0) / t_GW(a0, 0) = (48/19) * [c0/a0]^4 * I(e0)
    // since beta = a0^4 / (4 t_circ) => (12/19) c0^4 / beta = (48/19) (c0/a0)^4 t_circ.
    let k = 121.0 / 304.0;
    let one_m_e2 = 1.0 - e * e;
    let c0_over_a0 = one_m_e2 * e.powf(-12.0 / 19.0) * (1.0 + k * e * e).powf(-870.0 / 2299.0);
    let factor = (48.0 / 19.0) * c0_over_a0.powi(4);

    // Composite Simpson integration on [0, e] with 200 sub-intervals.
    // Integrand behaves as x^(29/19) near 0 (smooth C^1).
    let n = 200usize;
    let h = e / (n as f64);
    let integrand = |x: f64| -> f64 {
        if x <= 0.0 {
            return 0.0;
        }
        let x2 = x * x;
        let omx2 = 1.0 - x2;
        x.powf(29.0 / 19.0) * (1.0 + k * x2).powf(1181.0 / 2299.0) / (omx2 * omx2.sqrt())
    };
    let mut sum_odd = 0.0_f64;
    let mut sum_even = 0.0_f64;
    let mut i = 1usize;
    while i < n - 1 {
        sum_odd += integrand((i as f64) * h);
        sum_even += integrand(((i + 1) as f64) * h);
        i += 2;
    }
    sum_odd += integrand(((n - 1) as f64) * h);
    let sum = integrand(0.0) + integrand(e) + 4.0 * sum_odd + 2.0 * sum_even;
    let integral = sum * h / 3.0;
    t_circ * factor * integral
}

/// Circular GW frequency $f_{\rm GW}(\tau)$ in Hz at time $\tau = t_c - t$ (seconds) before merger.
pub fn circular_gw_freq_hz(chirp_mass_z_msun: f64, tau_s: f64) -> f64 {
    let mc_s = chirp_mass_z_msun.max(1e-6) * T_SUN_S;
    let tau = tau_s.max(1e-3);
    (1.0 / PI) * (5.0 / (256.0 * tau)).powf(0.375) * mc_s.powf(-0.625)
}

/// PhenomA (Ajith et al. 2008; Robson, Cornish & Liu 2019) characteristic transition frequencies
/// `(f_isco, f_merg, f_ring, sigma, f_cut)` in observer-frame Hz.
pub fn phenoma_frequencies_hz(m_tot_z_msun: f64, eta: f64, a_eff: f64) -> (f64, f64, f64, f64, f64) {
    let m_s = m_tot_z_msun.max(1e-6) * T_SUN_S;
    let inv_pi_m_s = 1.0 / (PI * m_s);
    let eta = eta.clamp(1e-5, 0.25);
    let eta2 = eta * eta;
    let a_clamped = a_eff.clamp(-0.99, 0.99);

    let f_isco = inv_pi_m_s / (6.0 * 6.0_f64.sqrt());

    // Ajith et al. (2008) Table I PhenomA polynomials for pi * M * f_k
    let pm_f0 = 2.9740e-1 * eta2 + 4.4810e-2 * eta + 9.5560e-2;
    let pm_f1 = 5.9411e-1 * eta2 + 8.9794e-2 * eta + 1.9111e-1;
    let pm_sig = 5.0801e-1 * eta2 + 7.7515e-2 * eta + 2.2369e-2;
    let pm_f3 = 8.4845e-1 * eta2 + 1.2848e-1 * eta + 2.7299e-1;

    // Physical Kerr spin frequency shift for aligned/anti-aligned effective spin
    let spin_shift = (1.0 + 0.28 * a_clamped).clamp(0.75, 1.35);

    let f_merg = (pm_f0 * inv_pi_m_s) * (1.0 + 0.10 * a_clamped);
    let f_ring = (pm_f1 * inv_pi_m_s) * spin_shift;
    let sigma = (pm_sig * inv_pi_m_s) * spin_shift.sqrt();
    let f_cut = (pm_f3 * inv_pi_m_s) * spin_shift;

    (f_isco, f_merg, f_ring, sigma, f_cut)
}

/// Precomputed binary-invariant PhenomA waveform parameters for fast multi-frequency evaluation.
struct PhenomACache {
    f0: f64,
    f1: f64,
    f3: f64,
    inv_f0: f64,
    inv_f1: f64,
    quarter_sigma2: f64,
    hc_at_f0: f64,
    hc_at_f1: f64,
    e0: f64,
}

impl PhenomACache {
    fn new(
        chirp_mass_z_msun: f64,
        m_tot_z_msun: f64,
        eta: f64,
        d_l_mpc: f64,
        eccentricity: f64,
        a_eff: f64,
    ) -> Self {
        let (_, f0, f1, sigma, f3) = phenoma_frequencies_hz(m_tot_z_msun, eta, a_eff);
        let mc_s = chirp_mass_z_msun.max(1e-6) * T_SUN_S;
        let dl_s = (d_l_mpc.max(1e-4) * MPC_M) / C_SI;

        let hc_at_f0 = (2.0_f64 / 3.0).sqrt()
            * PI.powf(-2.0 / 3.0)
            * mc_s.powf(5.0 / 6.0)
            / dl_s
            / f0.cbrt().sqrt();
        let inv_f0 = 1.0 / f0;
        let hc_at_f1 = hc_at_f0 * (f1 * inv_f0).cbrt();

        Self {
            f0,
            f1,
            f3,
            inv_f0,
            inv_f1: 1.0 / f1,
            quarter_sigma2: 0.25 * sigma * sigma,
            hc_at_f0,
            hc_at_f1,
            e0: eccentricity.clamp(0.0, 0.95),
        }
    }

    #[inline]
    fn eval(&self, freq_hz: f64) -> f64 {
        if freq_hz <= 0.0 || !freq_hz.is_finite() || freq_hz >= self.f3 {
            return 0.0;
        }
        if freq_hz < self.f0 {
            let ratio = freq_hz * self.inv_f0;
            let hc_circ = self.hc_at_f0 / ratio.cbrt().sqrt();
            if self.e0 > 1e-4 {
                let decay = ratio.sqrt();
                let e_eff = self.e0 * (1.0 - decay).max(0.0);
                let ecc_mod = (1.0 - e_eff * e_eff).max(0.08).powf(0.22);
                hc_circ * ecc_mod
            } else {
                hc_circ
            }
        } else if freq_hz < self.f1 {
            self.hc_at_f0 * (freq_hz * self.inv_f0).cbrt()
        } else {
            let df = freq_hz - self.f1;
            let lor_ratio = self.quarter_sigma2 / (df * df + self.quarter_sigma2);
            self.hc_at_f1 * (freq_hz * self.inv_f1) * lor_ratio
        }
    }
}

/// Sky- and inclination-averaged PhenomA inspiral-merger-ringdown characteristic strain $h_c(f) = 2 f |\tilde{h}(f)|$.
///
/// In the inspiral regime ($f < f_{\rm merg}$), reduces to the exact quadrupole formula:
/// $$h_c(f) = \sqrt{\frac{2}{3}} \pi^{-2/3} \frac{c}{D_L} \left(\frac{G \mathcal{M}_{c,z}}{c^3}\right)^{5/6} f^{-1/6}$$
/// with mild eccentric harmonic redistribution $(1 - e^2)^{1/4}$ at low frequencies.
pub fn phenoma_characteristic_strain(
    freq_hz: f64,
    chirp_mass_z_msun: f64,
    m_tot_z_msun: f64,
    eta: f64,
    d_l_mpc: f64,
    eccentricity: f64,
    a_eff: f64,
) -> f64 {
    if freq_hz <= 0.0 || !freq_hz.is_finite() {
        return 0.0;
    }
    PhenomACache::new(chirp_mass_z_msun, m_tot_z_msun, eta, d_l_mpc, eccentricity, a_eff)
        .eval(freq_hz)
}

// ============================================================================
// Detector Sensitivity Curves (LISA, NANOGrav 15-yr PTA, LVK O4)
// ============================================================================

/// LISA sky-averaged noise PSD $S_n^{\rm LISA}(f)$ in $\mathrm{Hz}^{-1}$
/// from Robson, Cornish & Liu (2019, CQG 36, 105011), including the 4-yr Galactic
/// white-dwarf binary confusion foreground $S_c(f)$.
pub fn lisa_sn_hz_inv(freq_hz: f64) -> f64 {
    let f = freq_hz;
    if !(1e-6..=10.0).contains(&f) {
        return f64::INFINITY;
    }
    const L_M: f64 = 2.5e9;
    const F_STAR: f64 = 19.09e-3;
    const INV_F_STAR: f64 = 1.0 / F_STAR;
    const P_OMS_0: f64 = 1.5e-11 * 1.5e-11;
    const P_ACC_0: f64 = 3.0e-15 * 3.0e-15;
    const S_INST_PRE: f64 = 10.0 / (3.0 * L_M * L_M);
    const INV_8E_3: f64 = 1.0 / 8.0e-3;

    let inv_f = 1.0 / f;
    let r_oms = 2.0e-3 * inv_f;
    let r_oms2 = r_oms * r_oms;
    let p_oms = P_OMS_0 * (1.0 + r_oms2 * r_oms2);
    let r_acc1 = 0.4e-3 * inv_f;
    let r_acc2 = f * INV_8E_3;
    let r_acc2_sq = r_acc2 * r_acc2;
    let p_acc = P_ACC_0 * (1.0 + r_acc1 * r_acc1) * (1.0 + r_acc2_sq * r_acc2_sq);

    let f_ratio = f * INV_F_STAR;
    let two_pi_f = 2.0 * PI * f;
    let two_pi_f2 = two_pi_f * two_pi_f;
    let cos_fr = f_ratio.cos();
    let s_inst = S_INST_PRE
        * (p_oms + 2.0 * (1.0 + cos_fr * cos_fr) * p_acc / (two_pi_f2 * two_pi_f2))
        * (1.0 + 0.6 * f_ratio * f_ratio);

    // 4-year Galactic confusion foreground (Robson, Cornish & Liu 2019 Table 1)
    let s_gal = if (1e-5..=1.5e-2).contains(&f) {
        let a = 9.0e-45;
        let alpha = 0.138;
        let beta = -221.0;
        let kappa = 521.0;
        let gamma = 1680.0;
        let f_k = 0.00113;
        let exponent = (-f.powf(alpha) + beta * f * (kappa * f).sin()).clamp(-60.0, 20.0);
        let f_m73 = 1.0 / (f * f * f.cbrt());
        let term = a * f_m73 * exponent.exp() * (1.0 + (gamma * (f_k - f)).tanh());
        term.max(0.0)
    } else {
        0.0
    };

    s_inst + s_gal
}

/// LISA characteristic noise strain $h_n^{\rm LISA}(f) = \sqrt{f S_n^{\rm LISA}(f)}$.
pub fn lisa_hn(freq_hz: f64) -> f64 {
    let sn = lisa_sn_hz_inv(freq_hz);
    if sn.is_finite() {
        (freq_hz * sn).sqrt()
    } else {
        f64::INFINITY
    }
}

/// NANOGrav 15-yr Pulsar Timing Array continuous-wave characteristic sensitivity $h_n^{\rm PTA}(f)$
/// over $1.5 \times 10^{-9}\text{--}5 \times 10^{-7}\ \mathrm{Hz}$ (Agazie et al. 2023b; Moore+15).
pub fn pta_hn(freq_hz: f64) -> f64 {
    let f = freq_hz;
    if !(1.5e-9..=5.0e-7).contains(&f) {
        return f64::INFINITY;
    }
    const F_OPT: f64 = 8.0e-9; // ~8 nHz sweet spot for 15-yr baseline
    const INV_F_OPT: f64 = 1.0 / F_OPT;
    const H_MIN: f64 = 6.5e-15; // NANOGrav 15-yr 95% CW strain sensitivity floor
    const INV_YR_WIDTH: f64 = 1.0 / (0.045 * F_YR_HZ);
    let ln_r = (f * INV_F_OPT).ln();
    let low_wall = (-2.2 * ln_r).exp();
    let high_wall = (1.05 * ln_r).exp();
    // Annual Earth-orbit ephemeris / parallax sensitivity loss spike at f = 1 yr^-1
    let dx_yr = (f - F_YR_HZ) * INV_YR_WIDTH;
    let yr_spike = 1.0 + 14.0 * (-0.5 * dx_yr * dx_yr).exp();
    H_MIN * (0.45 * low_wall + 0.55 * high_wall).sqrt() * yr_spike
}

/// NANOGrav 15-yr / PTA Stochastic Gravitational-Wave Background characteristic strain:
/// $h_c^{\rm SGWB}(f) = A_{\rm yr} (f / \mathrm{yr}^{-1})^{-2/3}$.
#[inline]
pub fn sgwb_hc(freq_hz: f64, a_yr: f64) -> f64 {
    if freq_hz <= 0.0 {
        return 0.0;
    }
    const INV_F_YR_HZ: f64 = 1.0 / F_YR_HZ;
    let c = (freq_hz * INV_F_YR_HZ).cbrt();
    a_yr / (c * c)
}

/// LIGO/Virgo/KAGRA (LVK O4 / A+ design) raw one-sided detector strain noise PSD
/// $S_h^{\rm LVK}(f)$ in $\mathrm{Hz}^{-1}$ over $8\text{--}2500\ \mathrm{Hz}$
/// (Ajith 2011 Eq. 4.7; Abbott et al. 2020 O4).
///
/// Note: For sky- and inclination-averaged matched-filter SNR with an L-shaped
/// interferometer ($\langle F_+^2 \rangle = \langle F_\times^2 \rangle = 1/5$),
/// use the sky-averaged effective PSD $S_n^{\rm eff}(f) = 5\,S_h^{\rm LVK}(f)$.
pub fn lvk_sn_hz_inv(freq_hz: f64) -> f64 {
    let f = freq_hz;
    if !(8.0..=2500.0).contains(&f) {
        return f64::INFINITY;
    }
    let f0 = 215.0;
    let x = f / f0;
    let x2 = x * x;
    let x4 = x2 * x2;
    let s0 = 1.0e-49;
    let base = x.powf(-4.14) - 5.0 / x2 + 111.0 * (1.0 - x2 + 0.5 * x4) / (1.0 + 0.5 * x2);
    let seismic = (11.5 / f).powi(14);
    s0 * (base.max(1.0) + seismic)
}

/// LVK raw one-sided detector characteristic noise strain
/// $h_n^{\rm LVK,raw}(f) = \sqrt{f S_h^{\rm LVK}(f)}$.
///
/// For sky- and inclination-averaged sensitivity with an L-shaped interferometer,
/// multiply by $\sqrt{5}$: $h_n^{\rm LVK,eff}(f) = \sqrt{5\,f S_h^{\rm LVK}(f)}$.
pub fn lvk_hn(freq_hz: f64) -> f64 {
    let sn = lvk_sn_hz_inv(freq_hz);
    if sn.is_finite() {
        (freq_hz * sn).sqrt()
    } else {
        f64::INFINITY
    }
}

fn matched_filter_snr_cached<F>(
    f_min: f64,
    f_max: f64,
    n_pts: usize,
    phenom: &PhenomACache,
    sn_fn: F,
) -> f64
where
    F: Fn(f64) -> f64,
{
    let hi = f_max.min(phenom.f3 * 1.02);
    if hi <= f_min || n_pts < 8 {
        return 0.0;
    }
    let ln_lo = f_min.ln();
    let ln_hi = hi.ln();
    let dln = (ln_hi - ln_lo) / ((n_pts - 1) as f64);
    let f_step = dln.exp();

    let mut rho2 = 0.0;
    let mut prev_val = 0.0;
    let mut f = f_min;
    for i in 0..n_pts {
        let f_eval = if i + 1 == n_pts { hi } else { f };
        let sn = sn_fn(f_eval);
        let val = if sn.is_finite() && sn > 0.0 {
            let hc = phenom.eval(f_eval);
            (hc * hc) / (f_eval * sn)
        } else {
            0.0
        };
        if i > 0 {
            rho2 += 0.5 * (prev_val + val) * dln;
        }
        prev_val = val;
        f *= f_step;
    }
    rho2.max(0.0).sqrt()
}

/// Exact matched-filter SNR integral:
/// $$\rho^2 = \int_{f_{\rm min}}^{f_{\rm max}} \frac{h_c(f)^2}{f^2 S_n(f)}\,df = \int_{\ln f_{\rm min}}^{\ln f_{\rm max}} \left(\frac{h_c(f)}{h_n(f)}\right)^2 d(\ln f)$$
/// (equivalently $4 \int |\tilde{h}(f)|^2 / S_n(f)\,df$ since $h_c(f) = 2 f |\tilde{h}(f)|$).
#[allow(clippy::too_many_arguments)]
pub fn matched_filter_snr<F>(
    f_min: f64,
    f_max: f64,
    n_pts: usize,
    chirp_mass_z_msun: f64,
    m_tot_z_msun: f64,
    eta: f64,
    d_l_mpc: f64,
    eccentricity: f64,
    a_eff: f64,
    sn_fn: F,
) -> f64
where
    F: Fn(f64) -> f64,
{
    let phenom = PhenomACache::new(
        chirp_mass_z_msun,
        m_tot_z_msun,
        eta,
        d_l_mpc,
        eccentricity,
        a_eff,
    );
    matched_filter_snr_cached(f_min, f_max, n_pts, &phenom, sn_fn)
}

// ============================================================================
// Host-Galaxy Multi-Stage Hardening (DF -> Loss-Cone -> Gas Disk -> GW)
// ============================================================================

/// Infer host velocity dispersion $\sigma_\star$ [km/s] from Kormendy & Ho (2013) $M_{\rm BH}\text{--}\sigma_\star$
/// if not explicitly specified.
pub fn kormendy_ho_sigma_kms(m1_msun: f64) -> f64 {
    let ratio = (m1_msun.max(1e3) / 3.09e8).powf(1.0 / 4.38);
    (200.0 * ratio).clamp(40.0, 380.0)
}

pub fn compute_hardening_evolution(
    m1_msun: f64,
    m2_msun: f64,
    eccentricity: f64,
    host_sigma_kms: f64,
    host_f_gas: f64,
    a0_ref_pc: Option<f64>,
) -> (HardeningSummary, Vec<HardeningTrackPoint>) {
    let m1 = m1_msun.max(1.0);
    let m2 = m2_msun.max(0.1);
    let mtot = m1 + m2;
    let eta = symmetric_mass_ratio(m1, m2);
    let sigma_ms = host_sigma_kms.clamp(25.0, 500.0) * 1e3;
    let f_gas = host_f_gas.clamp(1e-4, 0.8);

    // Gravitational radius, ISCO, influence radius, hard-binary separation
    let r_g_m = G_SI * (mtot * MSUN_KG) / (C_SI * C_SI);
    let r_isco_m = 6.0 * r_g_m;
    let r_infl_m = G_SI * (mtot * MSUN_KG) / (sigma_ms * sigma_ms);
    let a_hard_m = (G_SI * (m2 * MSUN_KG) / (4.0 * sigma_ms * sigma_ms)).max(20.0 * r_isco_m);

    // Local hardening timescale functions t_local(a) = a / |da/dt| in seconds at separation a [m].
    // Integrating dt = t_eff(a) d(ln a) requires local timescales a / |da/dt|, NOT total
    // coalescence/inspiral times int_0^a da'/|da'/dt|.
    //
    // 1. Dynamical friction (Chandrasekhar 1943, ApJ 97, 255; Binney & Tremaine 2008, Eq. 8.12):
    //    For a singular isothermal sphere, the total inspiral time from radius a to 0 is
    //    t_DF,tot(a) = 1.17 * a^2 * sigma / (G * M2 * lnLambda) \propto a^2, so the local
    //    hardening timescale is a / |da/dt|_DF = 2 * t_DF,tot(a).
    let ln_lambda = 5.0;
    let t_df_coeff = 2.0 * 1.17 * sigma_ms / (G_SI * (m2 * MSUN_KG) * ln_lambda);
    let t_df_fn = |a_m: f64| -> f64 {
        let base = t_df_coeff * a_m * a_m;
        // DF ceases to be coherent inside r_infl; smoothly ramp up inside a_hard
        if a_m < a_hard_m {
            let r = a_hard_m / a_m;
            base * r * r * r
        } else {
            base
        }
    };

    // 2. Stellar loss-cone hardening (Quinlan 1996; Sesana & Khan 2015):
    //    t_LC(a) = a / |da/dt|_LC = sigma / (G * rho_infl * H * a)
    //    with rho_infl ~ M_tot / (2 pi r_infl^3) * refill_efficiency
    let rho_infl = (mtot * MSUN_KG) / (2.0 * PI * r_infl_m.powi(3));
    let h_quinlan = 15.0;
    // Triaxiality & modest gas perturbation partially refill loss cone; very dry massive ellipticals stall!
    let refill_eff = if mtot > 3e8 && f_gas < 0.02 {
        0.04
    } else if f_gas < 0.02 {
        0.12
    } else {
        0.35
    };
    let t_lc_coeff = sigma_ms / (G_SI * rho_infl * refill_eff * h_quinlan);
    let inv_r_infl = 1.0 / r_infl_m;
    let t_lc_fn = |a_m: f64| -> f64 {
        let core_t = t_lc_coeff / a_m.max(r_isco_m);
        if a_m > r_infl_m {
            let r = a_m * inv_r_infl;
            core_t * r * r
        } else {
            core_t
        }
    };

    // 3. Circumbinary gas disk viscous migration (Type-II, Haiman, Kocsis & Menou 2009):
    //    Operates efficiently for a <= r_infl when gas fraction f_gas is significant.
    let t_salp_s = 4.5e7 * YR_S;
    let t_gas_base_s = (t_salp_s * (0.25 / eta.max(1e-3)).sqrt() / (f_gas.powf(1.25) * 4.5))
        .clamp(3.0e6 * YR_S, 4.0e11 * YR_S);
    let three_r_infl = 3.0 * r_infl_m;
    let inv_three_r_infl = 1.0 / three_r_infl;
    let inv_a_hard_clamped = 1.0 / a_hard_m.max(r_isco_m);
    let t_gas_fn = |a_m: f64| -> f64 {
        if a_m > three_r_infl {
            let r = a_m * inv_three_r_infl;
            t_gas_base_s * r * r.sqrt()
        } else {
            // Weak radial scaling inside circumbinary cavity (~ a^0.2)
            t_gas_base_s * (a_m * inv_a_hard_clamped).clamp(0.05, 4.0).powf(0.2)
        }
    };

    // 4. GW inspiral instantaneous local hardening timescale: Peters (1964, Phys. Rev. 136, B1224, Eq. 5.6).
    //    <da/dt>_GW = -(beta / a^3) * F(e), so the local hardening timescale is
    //    t_GW,local(a, e) = a / |da/dt|_GW = 4 * t_GW,circ(a) / F(e).
    //    Eccentricity circularizes along the track via Peters (1964, Eq. 5.10) as GW emission acts.
    let e0 = eccentricity.clamp(0.0, 0.995);
    let m1_kg = m1.max(1e-6) * MSUN_KG;
    let m2_kg = m2.max(1e-6) * MSUN_KG;
    let t_gw_circ_4coeff =
        4.0 * 5.0 * C_SI.powi(5) / (256.0 * G_SI.powi(3) * m1_kg * m2_kg * (m1_kg + m2_kg));
    let t_gw_fn = |a_m: f64, e: f64| -> f64 {
        let a = a_m.max(1.0);
        let a2 = a * a;
        t_gw_circ_4coeff * (a2 * a2) / peters_eccentricity_enhancement(e)
    };

    // Determine GW-domination separation a_GW where instantaneous local GW hardening rate equals
    // the combined environmental hardening rate: t_GW,local(a_GW, e0) == (1/t_LC + 1/t_gas)^{-1}.
    // Log-bisection between 2*r_isco and r_infl.
    let mut lo = (2.0 * r_isco_m).ln();
    let mut hi = (r_infl_m.max(10.0 * r_isco_m)).ln();
    for _ in 0..48 {
        let mid = 0.5 * (lo + hi);
        let a_mid = mid.exp();
        let t_env = 1.0 / (1.0 / t_lc_fn(a_mid) + 1.0 / t_gas_fn(a_mid));
        if t_gw_fn(a_mid, e0) < t_env {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    let a_gw_m = (0.5 * (lo + hi)).exp();

    // Reference separation for Peters circular vs eccentric comparison (defaults to a_GW)
    let ref_is_agw = a0_ref_pc
        .filter(|v| v.is_finite() && *v > 0.0)
        .is_none();
    let a_ref_m = a0_ref_pc
        .filter(|v| v.is_finite() && *v > 0.0)
        .map(|pc| pc * PC_M)
        .unwrap_or(a_gw_m);
    let t_gw_circ_ref_s = peters_coalescence_time_circular_s(m1, m2, a_ref_m);
    let t_gw_ecc_ref_s = peters_coalescence_time_s(m1, m2, a_ref_m, e0);
    let ecc_speedup = (t_gw_circ_ref_s / t_gw_ecc_ref_s.max(1e-12)).max(1.0);

    // Integrate coupled separation a(t) and eccentricity e(a) from a_start down to r_isco in 120
    // log-spaced output points using 4th-order Runge-Kutta substeps in u = -ln(a):
    //   dt/du = t_eff(a, e)
    //   de/du = -(t_eff(a, e) / t_GW,local(a, e)) * (de / d ln a)_GW(e)
    // In the environmental regime (t_eff << t_GW), eccentricity remains ~e0; in the GW-dominated
    // regime (t_eff -> t_GW), (a, e) follows Peters (1964, Eq. 5.11) and recovers Eq. 5.14.
    let a_start_m = (30.0 * r_infl_m).clamp(10.0 * PC_M, 2.0 * KPC_M);
    let a_end_m = r_isco_m.max(1.0);
    let n_steps = 120usize;
    let ln_a_start = a_start_m.ln();
    let ln_a_end = a_end_m.ln();
    let dln_a = (ln_a_start - ln_a_end) / ((n_steps - 1) as f64);

    // Precompute e-independent environmental rates and circular GW timescale at a given separation a_m.
    // Sharing these across k2/k3 (same midpoint a) and k4->next k1 eliminates ~60% of exp/powf/div work.
    #[derive(Clone, Copy)]
    struct EnvRatesAtA {
        t_df: f64,
        t_lc: f64,
        t_gas: f64,
        rate_env: f64,
        max_env_rate: f64,
        env_regime: &'static str,
        inv_t_gw_circ: f64,
    }

    let env_at_a = |a_m: f64| -> EnvRatesAtA {
        let t_df = t_df_fn(a_m);
        let t_lc = t_lc_fn(a_m);
        let t_gas = t_gas_fn(a_m);
        let rate_df = 1.0 / t_df;
        let rate_lc = 1.0 / t_lc;
        let rate_gas = 1.0 / t_gas;
        let rate_env = rate_df + rate_lc + rate_gas;
        let max_env_rate = rate_df.max(rate_lc).max(rate_gas);
        let env_regime = if rate_gas >= rate_df && rate_gas >= rate_lc {
            "Gas Disk"
        } else if rate_lc >= rate_df {
            "Stellar Loss-Cone"
        } else {
            "Dynamical Friction"
        };
        let a = a_m.max(1.0);
        let a2 = a * a;
        let inv_t_gw_circ = 1.0 / (t_gw_circ_4coeff * (a2 * a2));
        EnvRatesAtA {
            t_df,
            t_lc,
            t_gas,
            rate_env,
            max_env_rate,
            env_regime,
            inv_t_gw_circ,
        }
    };

    let derivs_with_env = |env: EnvRatesAtA, e: f64| -> (f64, f64, &'static str) {
        let e_clamped = e.clamp(0.0, 0.995);
        let rate_gw = env.inv_t_gw_circ * peters_eccentricity_enhancement(e_clamped);
        let t_eff = 1.0 / (env.rate_env + rate_gw);
        let de_du = if e_clamped > 0.0 {
            -(t_eff * rate_gw) * peters_de_dlna(e_clamped)
        } else {
            0.0
        };
        let regime = if rate_gw >= env.max_env_rate {
            "GW Inspiral"
        } else {
            env.env_regime
        };
        (t_eff, de_du, regime)
    };

    let mut track = Vec::with_capacity(n_steps);
    let mut t_cum_s = 0.0;
    let mut t_df_acc = 0.0;
    let mut t_lc_acc = 0.0;
    let mut t_gas_acc = 0.0;
    let mut t_gw_acc = 0.0;
    let mut e_curr = e0;
    const RK4_SUBSTEPS: usize = 8;
    let h = dln_a / (RK4_SUBSTEPS as f64);
    let half_step_ratio = (-0.5 * h).exp();
    let full_step_ratio = (-h).exp();
    let h_over_6 = h / 6.0;
    let half_h = 0.5 * h;
    let gm_tot_m3_s2 = G_SI * (mtot * MSUN_KG);
    let inv_pi = 1.0 / PI;
    let inv_gyr_s = 1.0 / GYR_S;
    let inv_pc_m = 1.0 / PC_M;

    let mut a_curr = a_start_m;
    let mut env_curr = env_at_a(a_curr);

    for i in 0..n_steps {
        if i > 0 {
            for _ in 0..RK4_SUBSTEPS {
                let a_mid = a_curr * half_step_ratio;
                let a_next = a_curr * full_step_ratio;
                let env_mid = env_at_a(a_mid);
                let env_next = env_at_a(a_next);

                let (k1_t, k1_e, _) = derivs_with_env(env_curr, e_curr);
                let (k2_t, k2_e, regime_mid) =
                    derivs_with_env(env_mid, (e_curr + half_h * k1_e).clamp(0.0, 0.995));
                let (k3_t, k3_e, _) =
                    derivs_with_env(env_mid, (e_curr + half_h * k2_e).clamp(0.0, 0.995));
                let (k4_t, k4_e, _) =
                    derivs_with_env(env_next, (e_curr + h * k3_e).clamp(0.0, 0.995));

                let dt_sub = h_over_6 * (k1_t + 2.0 * k2_t + 2.0 * k3_t + k4_t);
                e_curr = (e_curr + h_over_6 * (k1_e + 2.0 * k2_e + 2.0 * k3_e + k4_e))
                    .clamp(0.0, 0.995);
                a_curr = a_next;
                env_curr = env_next;

                t_cum_s += dt_sub;
                match regime_mid {
                    "Dynamical Friction" => t_df_acc += dt_sub,
                    "Stellar Loss-Cone" => t_lc_acc += dt_sub,
                    "Gas Disk" => t_gas_acc += dt_sub,
                    _ => t_gw_acc += dt_sub,
                }
            }
        }

        let rate_gw = env_curr.inv_t_gw_circ * peters_eccentricity_enhancement(e_curr);
        let t_gw = 1.0 / rate_gw;
        let regime = if rate_gw >= env_curr.max_env_rate {
            "GW Inspiral"
        } else {
            env_curr.env_regime
        };

        // Keplerian GW frequency f_GW = 2 * f_orb = (1/pi) * sqrt(G M / a^3)
        let f_gw = inv_pi * (gm_tot_m3_s2 / (a_curr * a_curr * a_curr)).sqrt();

        track.push(HardeningTrackPoint {
            time_gyr: t_cum_s * inv_gyr_s,
            separation_pc: a_curr * inv_pc_m,
            freq_gw_hz: f_gw,
            regime: regime.to_string(),
            t_df_gyr: (env_curr.t_df * inv_gyr_s).min(1e6),
            t_lc_gyr: (env_curr.t_lc * inv_gyr_s).min(1e6),
            t_gas_gyr: (env_curr.t_gas * inv_gyr_s).min(1e6),
            t_gw_gyr: (t_gw * inv_gyr_s).min(1e6),
        });
    }

    let t_total_gyr = t_cum_s / GYR_S;
    let merges_within_hubble = t_total_gyr < UNIVERSE_AGE_GYR;

    let (bottleneck_regime, _) = [
        ("Dynamical Friction", t_df_acc),
        ("Stellar Loss-Cone", t_lc_acc),
        ("Circumbinary Gas Disk", t_gas_acc),
        ("GW Inspiral", t_gw_acc),
    ]
    .into_iter()
    .max_by(|a, b| a.1.total_cmp(&b.1))
    .unwrap_or(("Stellar Loss-Cone", t_lc_acc));

    let final_parsec_status = if merges_within_hubble {
        if t_total_gyr < 1.0 {
            "Rapid Coalescence (< 1 Gyr)".to_string()
        } else {
            "Merges Within Hubble Time".to_string()
        }
    } else {
        "Stalled (Final Parsec Problem)".to_string()
    };

    let summary = HardeningSummary {
        r_infl_pc: r_infl_m / PC_M,
        a_hard_pc: a_hard_m / PC_M,
        a_gw_pc: a_gw_m / PC_M,
        r_isco_pc: r_isco_m / PC_M,
        t_df_gyr: t_df_acc / GYR_S,
        t_lc_gyr: t_lc_acc / GYR_S,
        t_gas_gyr: t_gas_acc / GYR_S,
        t_gw_at_agw_gyr: if ref_is_agw {
            t_gw_ecc_ref_s * inv_gyr_s
        } else {
            peters_coalescence_time_s(m1, m2, a_gw_m, e0) * inv_gyr_s
        },
        t_gw_circular_ref_yr: t_gw_circ_ref_s / YR_S,
        t_gw_eccentric_ref_yr: t_gw_ecc_ref_s / YR_S,
        eccentric_speedup_factor: ecc_speedup,
        t_total_gyr,
        merges_within_hubble,
        final_parsec_status,
        bottleneck_regime: bottleneck_regime.to_string(),
    };

    (summary, track)
}

// ============================================================================
// GW Recoil Kick Velocity & EM / CGM Counterpart Model
// ============================================================================

/// Numerical-relativity GW recoil kick velocity (Campanelli et al. 2007; Lousto et al. 2012)
/// and host-galaxy escape / EM / CGM shock counterpart diagnostics.
pub fn compute_recoil_and_counterpart(
    m1_msun: f64,
    m2_msun: f64,
    spin_a1: f64,
    spin_a2: f64,
    spin_tilt_deg: f64,
    host_sigma_kms: f64,
    host_f_gas: f64,
) -> (RecoilCounterpartSummary, Vec<EmLightcurvePoint>) {
    let m1 = m1_msun.max(1.0);
    let m2 = m2_msun.max(0.1);
    let mtot = m1 + m2;
    let q = (m2 / m1).clamp(1e-4, 1.0);
    let eta = symmetric_mass_ratio(m1, m2);
    let eta2 = eta * eta;

    let a1 = spin_a1.clamp(0.0, 0.998);
    let a2 = spin_a2.clamp(0.0, 0.998);
    let theta = spin_tilt_deg.clamp(0.0, 180.0).to_radians();

    // Decompose spins into orbital-aligned (parallel) and orbital-plane (perp) components
    // Assume secondary tilt is slightly opposite azimuth for realistic superkick sampling
    let a1_par = a1 * theta.cos();
    let a2_par = a2 * (theta * 0.85).cos();
    let a1_perp = a1 * theta.sin();
    let a2_perp = -a2 * (theta * 0.85).sin();

    // Campanelli et al. (2007, PRL 98, 231102) / Lousto et al. (2012, PRD 85, 084015)
    // empirical NR recoil coefficients [km/s].
    // Convention note: Campanelli+07 defined q = M1/M2 <= 1 (M2 primary), writing
    // (a2 - q * a1) / (1 + q). Here M1 is primary and M2 is secondary (q = M2/M1 <= 1),
    // matching a_eff = (a1_par + q * a2_par) / (1 + q), so the spin-difference vector
    // Delta / M = (M1 * a1 - M2 * a2) / (M1 + M2) = (a1 - q * a2) / (1 + q) weights
    // the primary spin a1 by 1 and the secondary spin a2 by q.
    const A_KICK: f64 = 1.2e4;
    const B_KICK: f64 = -0.93;
    const H_KICK: f64 = 6.9e3;
    const K_SUPER: f64 = 6.0e4;
    let xi_rad = 145.0_f64.to_radians();

    let v_m = A_KICK * eta2 * (1.0 - 4.0 * eta).max(0.0).sqrt() * (1.0 + B_KICK * eta);
    let v_perp = (H_KICK * eta2 / (1.0 + q)) * (a1_par - q * a2_par);
    // RMS phase factor cos(Theta) = 1/sqrt(2) for representative superkick
    let v_par = (K_SUPER * eta2 / (1.0 + q)) * (a1_perp - q * a2_perp).abs() * FRAC_1_SQRT_2;

    let v_plane_sq = (v_m * v_m + v_perp * v_perp + 2.0 * v_m * v_perp * xi_rad.cos()).max(0.0);
    let v_kick = (v_plane_sq + v_par * v_par).sqrt();

    // Wet-disk aligned (tilt ~ 10 deg) and maximum superkick (tilt = 90 deg, cos Theta = 1)
    let v_perp_wet = (H_KICK * eta2 / (1.0 + q)) * (a1 * 0.985 - q * a2 * 0.985);
    let v_par_wet = (K_SUPER * eta2 / (1.0 + q)) * (a1 * 0.174 + q * a2 * 0.174) * 0.5;
    let v_kick_wet = ((v_m * v_m + v_perp_wet * v_perp_wet + 2.0 * v_m * v_perp_wet * xi_rad.cos())
        .max(0.0)
        + v_par_wet * v_par_wet)
        .sqrt();
    let v_par_max = (K_SUPER * eta2 / (1.0 + q)) * (a1 + q * a2);
    let v_kick_max = (v_m * v_m + v_par_max * v_par_max).sqrt();

    // Host escape velocity from bulge + NFW halo potential: v_esc ~ 3.8 * sigma_*
    let v_esc = (3.8 * host_sigma_kms.clamp(25.0, 500.0)).max(80.0);
    let ratio = v_kick / v_esc;

    let recoil_outcome = if ratio >= 1.0 {
        "Ejected Recoiling AGN (Escapes Host into CGM)".to_string()
    } else if ratio >= 0.40 {
        "Displaced Oscillating AGN (kpc Offset & Core Scouring)".to_string()
    } else {
        "Retained Nuclear Remnant (Prompt Circumbinary Flare)".to_string()
    };

    // Maximum displacement radius in isothermal+NFW core potential
    let max_offset_kpc = if ratio >= 1.0 {
        50.0 + 120.0 * (ratio - 1.0).min(2.5)
    } else {
        let r_core_kpc = 0.25 * (host_sigma_kms / 150.0).powf(1.4);
        r_core_kpc * (ratio / (1.0 - 0.92 * ratio).max(0.08)).powf(1.6)
    };

    // CGM virial sound speed c_s ~ 1.15 * sigma_* (T_vir ~ mu m_p sigma^2 / k_B)
    let cs_cgm_kms = (1.15 * host_sigma_kms).max(40.0);
    let cgm_shock_mach = v_kick / cs_cgm_kms;

    // Radiated GW energy fraction & final Kerr spin (Barausse & Rezzolla 2009 / Hofmann+16 fit)
    let a_eff = (a1_par + q * a2_par) / (1.0 + q);
    let e_rad_frac = (0.048 * (4.0 * eta).powf(1.6) * (1.0 + 0.65 * a_eff)).clamp(0.001, 0.11);
    let final_spin_af = (3.464 * eta - 3.5171 * eta2 + 2.5763 * eta * eta2
        + a_eff * (1.0 - 2.0 * eta))
    .clamp(0.0, 0.998);

    // EM Counterpart energetics (Milosavljevic & Phinney 2005; Schnittman & Krolik 2008)
    let l_edd = crate::cosmology::L_EDD_PER_MSUN_EXACT_CGS * mtot; // erg/s
    let gas_boost = (host_f_gas.clamp(1e-4, 0.8) / 0.15).powf(0.65).clamp(0.05, 2.5);
    let flare_peak_xray = (0.12 * l_edd * gas_boost * (1.0 + 0.35 * (v_kick / 500.0).min(3.0)))
        .clamp(1e36, 5.0 * l_edd);
    let flare_delay_days = (7.0 * (mtot / 1e6).powf(1.22) / gas_boost.sqrt()).clamp(0.05, 3650.0);
    let radio_afterglow = (2.5e-4 * flare_peak_xray * (1.0 + 0.8 * final_spin_af * final_spin_af))
        .clamp(1e33, 1e45);

    // Synthetic post-merger multi-band EM counterpart lightcurve over t in [0.01, 100] * t_delay
    let t_delay_yr = (flare_delay_days / 365.25).max(1e-4);
    let mut lightcurve = Vec::with_capacity(64);
    let ln10 = std::f64::consts::LN_10;
    let ln_065 = 0.65_f64.ln();
    let ln_42 = 4.2_f64.ln();
    let inv_42 = 1.0 / 4.2;
    let uv_scale = 1.6 * flare_peak_xray;
    for i in 0..64 {
        let frac = (i as f64) / 63.0;
        let ln_u = (-1.4 + 3.2 * frac) * ln10;
        let u = ln_u.exp();
        let t_yr = t_delay_yr * u;

        // X-ray prompt cavity refill + recoil shock rise/decay
        let u3 = u * u * u;
        let x_env = ((1.8 * ln_u).exp() / (1.0 + u3)).max(1e-4);
        let l_xray = (flare_peak_xray * (0.04 + 1.85 * x_env)).max(1e34);

        // UV / optical thermal disk + recoil-bound broad-line afterglow (slower decay)
        let uv_env = ((1.2 * ln_u).exp() / (1.0 + (2.1 * (ln_u + ln_065)).exp())).max(1e-4);
        let l_uv = (uv_scale * (0.06 + 1.35 * uv_env)).max(1e34);

        // Radio jet / CGM bow-shock synchrotron afterglow peaks ~4x later
        let ur = u * inv_42;
        let ln_ur = ln_u - ln_42;
        let r_env = ((ur * ur.sqrt()) / (1.0 + (2.4 * ln_ur).exp())).max(1e-4);
        let l_radio = (radio_afterglow * (0.05 + 2.1 * r_env)).max(1e32);

        lightcurve.push(EmLightcurvePoint {
            time_yr: t_yr,
            log10_l_xray_erg_s: l_xray.log10(),
            log10_l_uv_erg_s: l_uv.log10(),
            log10_l_radio_erg_s: l_radio.log10(),
        });
    }

    let summary = RecoilCounterpartSummary {
        v_mass_kms: v_m,
        v_spin_plane_kms: v_perp.abs(),
        v_superkick_kms: v_par,
        v_kick_kms: v_kick,
        v_kick_wet_aligned_kms: v_kick_wet,
        v_kick_max_superkick_kms: v_kick_max,
        v_esc_kms: v_esc,
        kick_to_esc_ratio: ratio,
        recoil_outcome,
        max_offset_kpc,
        cgm_shock_mach,
        eddington_lum_erg_s: l_edd,
        flare_peak_xray_erg_s: flare_peak_xray,
        flare_delay_days,
        radio_afterglow_erg_s: radio_afterglow,
        radiated_energy_frac: e_rad_frac,
        final_spin_af,
    };

    (summary, lightcurve)
}

// ============================================================================
// Main Analysis Pipeline
// ============================================================================

pub fn analyze_gw_smbh_binary(req: &GwSmbhAnalysisRequest) -> GwSmbhAnalysisResult {
    let t0 = Instant::now();
    let spec = req.preset.spec();

    let log10_m1 = req
        .log10_m1_msun
        .filter(|v| v.is_finite())
        .unwrap_or(spec.log10_m1_msun)
        .clamp(0.8, 10.5);
    let q = req
        .mass_ratio_q
        .filter(|v| v.is_finite())
        .unwrap_or(spec.mass_ratio_q)
        .clamp(0.01, 1.0);
    let redshift = req
        .redshift
        .filter(|v| v.is_finite())
        .unwrap_or(spec.redshift)
        .clamp(0.002, 15.0);
    let eccentricity = req
        .eccentricity
        .filter(|v| v.is_finite())
        .unwrap_or(spec.eccentricity)
        .clamp(0.0, 0.92);
    let spin_a1 = req
        .spin_a1
        .filter(|v| v.is_finite())
        .unwrap_or(spec.spin_a1)
        .clamp(0.0, 0.998);
    let spin_a2 = req
        .spin_a2
        .filter(|v| v.is_finite())
        .unwrap_or(spec.spin_a2)
        .clamp(0.0, 0.998);
    let spin_tilt_deg = req
        .spin_tilt_deg
        .filter(|v| v.is_finite())
        .unwrap_or(spec.spin_tilt_deg)
        .clamp(0.0, 180.0);

    let m1 = 10.0_f64.powf(log10_m1);
    let m2 = m1 * q;
    let m_tot = m1 + m2;
    let eta = symmetric_mass_ratio(m1, m2);
    let mc = chirp_mass_msun(m1, m2);
    let mc_z = (1.0 + redshift) * mc;
    let m_tot_z = (1.0 + redshift) * m_tot;

    let d_c_mpc = planck18_comoving_distance_mpc(redshift);
    let d_l_mpc = planck18_luminosity_distance_mpc(redshift);
    let lookback_gyr = planck18_lookback_time_gyr(redshift);

    let host_sigma = req
        .host_sigma_kms
        .filter(|v| v.is_finite())
        .unwrap_or_else(|| {
            if req.log10_m1_msun.is_some() {
                kormendy_ho_sigma_kms(m1)
            } else {
                spec.host_sigma_kms
            }
        })
        .clamp(30.0, 450.0);
    let host_log10_mstar = req
        .host_log10_mstar
        .filter(|v| v.is_finite())
        .unwrap_or(spec.host_log10_mstar)
        .clamp(7.0, 12.2);
    let host_f_gas = req
        .host_f_gas
        .filter(|v| v.is_finite())
        .unwrap_or(spec.host_f_gas)
        .clamp(0.001, 0.70);
    let sgwb_a_yr = req.sgwb_a_yr.clamp(1e-16, 2e-14);

    let theta = spin_tilt_deg.to_radians();
    let a_eff = (spin_a1 * theta.cos() + q * spin_a2 * (0.85 * theta).cos()) / (1.0 + q);
    let (f_isco, f_merg, f_ring, _, f_cut) = phenoma_frequencies_hz(m_tot_z, eta, a_eff);

    // Frequency 4 years prior to merger in observer frame
    let f_lisa_4yr_start = circular_gw_freq_hz(mc_z, 4.0 * YR_S).min(f_isco * 0.98);

    // Multi-decade strain spectrum (10^-9 Hz to 2.5e3 Hz)
    let phenom = PhenomACache::new(mc_z, m_tot_z, eta, d_l_mpc, eccentricity, a_eff);
    let sqrt_5 = 5.0_f64.sqrt();
    let n_freq = req.n_freq.clamp(80, 480);
    let log_f_min = -9.0_f64;
    let log_f_max = 3.4_f64;
    let dlf = (log_f_max - log_f_min) / ((n_freq - 1) as f64);
    let f_step = (dlf * std::f64::consts::LN_10).exp();
    let mut strain_curve = Vec::with_capacity(n_freq);
    let mut peak_h_c = 0.0_f64;

    let mut f = 1.0e-9_f64;
    for _ in 0..n_freq {
        let hc_bin = phenom.eval(f);
        if hc_bin > peak_h_c {
            peak_h_c = hc_bin;
        }
        let hn_lisa = {
            let v = lisa_hn(f);
            if v.is_finite() { Some(v) } else { None }
        };
        let hn_pta = {
            let v = pta_hn(f);
            if v.is_finite() { Some(v) } else { None }
        };
        let hn_lvk = {
            // Sky- and inclination-averaged LVK characteristic noise strain
            // sqrt(5 * f * S_h^LVK(f)), consistent with sky-averaged `lisa_hn(f)` and `snr_lvk`.
            let v = lvk_hn(f);
            if v.is_finite() {
                Some(sqrt_5 * v)
            } else {
                None
            }
        };
        let hc_sgwb = if (1.5e-9..=4.0e-7).contains(&f) {
            Some(sgwb_hc(f, sgwb_a_yr))
        } else {
            None
        };

        strain_curve.push(StrainSpectrumPoint {
            freq_hz: f,
            h_c_binary: hc_bin,
            h_n_lisa: hn_lisa,
            h_n_pta: hn_pta,
            h_n_lvk: hn_lvk,
            h_c_sgwb: hc_sgwb,
        });
        f *= f_step;
    }

    // Matched-filter SNR for LISA (4-yr observation window up to 1 Hz) and LVK (8 - 2500 Hz)
    let f_lisa_lo = f_lisa_4yr_start.clamp(1.0e-5, 0.5);
    let snr_lisa = matched_filter_snr_cached(f_lisa_lo, 1.0, 360, &phenom, lisa_sn_hz_inv);
    // Sky- and inclination-averaged single-detector LVK SNR:
    // L-shaped interferometer antenna-pattern average <F_+^2> = <F_x^2> = 1/5 => S_n^eff = 5 * S_h.
    let snr_lvk = matched_filter_snr_cached(8.0, 2500.0, 360, &phenom, |f| 5.0 * lvk_sn_hz_inv(f));

    // PTA continuous-wave strain ratio (best strain ratio in [2 nHz, 200 nHz])
    let mut best_pta_ratio = 0.0_f64;
    let mut best_pta_freq = 8.0e-9_f64;
    let mut f_pta = 10.0_f64.powf(-8.75);
    let f_pta_step = (2.1 * std::f64::consts::LN_10 / 79.0).exp();
    for _ in 0..80 {
        if f_pta >= f_isco {
            break;
        }
        let hc = phenom.eval(f_pta);
        let hn = pta_hn(f_pta);
        if hn.is_finite() && hn > 0.0 {
            let ratio = hc / hn;
            if ratio > best_pta_ratio {
                best_pta_ratio = ratio;
                best_pta_freq = f_pta;
            }
        }
        f_pta *= f_pta_step;
    }

    let primary_detector = if snr_lvk >= snr_lisa && snr_lvk >= 8.0 {
        "LIGO/Virgo/KAGRA (LVK O4)".to_string()
    } else if snr_lisa >= 8.0 {
        "LISA Space Interferometer".to_string()
    } else if best_pta_ratio >= 0.25 {
        "NANOGrav 15-yr / IPTA".to_string()
    } else if m_tot > 3e8 {
        "PTA Nanohertz Regime".to_string()
    } else {
        "Sub-Threshold / Next-Gen".to_string()
    };

    // Inspiral frequency evolution f_GW(tau) over final 10^4 yr to 10^-4 yr
    let mut inspiral_evolution = Vec::with_capacity(64);
    let gm_tot = G_SI * (m_tot * MSUN_KG);
    let r_g_m = gm_tot / (C_SI * C_SI);
    let inv_r_g_m = 1.0 / r_g_m;
    let pi_one_plus_z = PI * (1.0 + redshift);
    let tau_yr_step = (-8.0 * std::f64::consts::LN_10 / 63.0).exp();
    let f_gw_step = tau_yr_step.powf(-0.375);
    let mut tau_yr = 1.0e4_f64;
    let mut f_circ = circular_gw_freq_hz(mc_z, tau_yr * YR_S);
    for _ in 0..64 {
        let f = f_circ.min(f_ring);
        let pi_f_src = pi_one_plus_z * f;
        let a_m = (gm_tot / (pi_f_src * pi_f_src)).cbrt();
        let hc = phenom.eval(f);
        inspiral_evolution.push(InspiralFreqPoint {
            time_to_merger_yr: tau_yr,
            freq_gw_hz: f,
            separation_rg: (a_m * inv_r_g_m).max(2.0),
            h_c: hc,
        });
        tau_yr *= tau_yr_step;
        f_circ *= f_gw_step;
    }

    let (hardening, hardening_track) =
        compute_hardening_evolution(m1, m2, eccentricity, host_sigma, host_f_gas, req.a0_pc);

    let (recoil, em_lightcurve) = compute_recoil_and_counterpart(
        m1,
        m2,
        spin_a1,
        spin_a2,
        spin_tilt_deg,
        host_sigma,
        host_f_gas,
    );

    GwSmbhAnalysisResult {
        preset_id: req.preset.id().to_string(),
        preset_label: spec.label,
        m1_msun: m1,
        m2_msun: m2,
        m_tot_msun: m_tot,
        mass_ratio_q: q,
        eta,
        chirp_mass_msun: mc,
        chirp_mass_z_msun: mc_z,
        redshift,
        luminosity_distance_mpc: d_l_mpc,
        comoving_distance_mpc: d_c_mpc,
        lookback_time_gyr: lookback_gyr,
        eccentricity,
        spin_a1,
        spin_a2,
        spin_tilt_deg,
        host_sigma_kms: host_sigma,
        host_log10_mstar,
        host_f_gas,
        f_isco_hz: f_isco,
        f_merg_hz: f_merg,
        f_ring_hz: f_ring,
        f_cut_hz: f_cut,
        f_lisa_4yr_start_hz: f_lisa_4yr_start,
        peak_h_c,
        snr_lisa,
        snr_lvk,
        pta_cw_strain_ratio: best_pta_ratio,
        pta_cw_freq_hz: best_pta_freq,
        primary_detector,
        sgwb_a_yr,
        hardening,
        recoil,
        strain_curve,
        hardening_track,
        inspiral_evolution,
        em_lightcurve,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

// ============================================================================
// Benchmarks Bundle (NANOGrav 15-yr / EPTA / PPTA / CPTA + LISA Horizon Map)
// ============================================================================

pub fn get_gw_smbh_benchmarks() -> GwBenchmarksBundle {
    let presets = GwSmbhPreset::all().into_iter().map(|p| p.spec()).collect();

    let pta_sgwb_benchmarks = vec![
        PtaSgwbBenchmarkPoint {
            survey: "NANOGrav 15-yr".to_string(),
            label: "NANOGrav 15-yr (67 MSPs)".to_string(),
            a_yr_1e15: 2.40,
            a_yr_err_lo_1e15: 0.60,
            a_yr_err_hi_1e15: 0.70,
            gamma_spectral: 4.333,
            bayes_evidence_sigma: 4.0,
            reference: "Agazie et al. (2023, ApJL 951, L8)".to_string(),
        },
        PtaSgwbBenchmarkPoint {
            survey: "EPTA DR2new".to_string(),
            label: "EPTA DR2new + InPTA (25 MSPs)".to_string(),
            a_yr_1e15: 2.50,
            a_yr_err_lo_1e15: 0.70,
            a_yr_err_hi_1e15: 0.70,
            gamma_spectral: 4.333,
            bayes_evidence_sigma: 3.5,
            reference: "Antoniadis et al. (2023, A&A 678, A50)".to_string(),
        },
        PtaSgwbBenchmarkPoint {
            survey: "PPTA DR3".to_string(),
            label: "Parkes PTA DR3 (30 MSPs)".to_string(),
            a_yr_1e15: 2.04,
            a_yr_err_lo_1e15: 0.22,
            a_yr_err_hi_1e15: 0.25,
            gamma_spectral: 4.333,
            bayes_evidence_sigma: 2.0,
            reference: "Reardon et al. (2023, ApJL 951, L6)".to_string(),
        },
        PtaSgwbBenchmarkPoint {
            survey: "CPTA DR1".to_string(),
            label: "FAST Chinese PTA DR1 (57 MSPs)".to_string(),
            a_yr_1e15: 2.40,
            a_yr_err_lo_1e15: 0.80,
            a_yr_err_hi_1e15: 0.90,
            gamma_spectral: 4.333,
            bayes_evidence_sigma: 4.6,
            reference: "Xu et al. (2023, RAA 23, 075024)".to_string(),
        },
    ];

    // Digitized representative NANOGrav 15-yr HD-correlated free-spectrum bins (f_k = k / 16.03 yr)
    let raw_bins: [(f64, f64, f64, f64); 10] = [
        (1.98, 1.48e-14, 0.92e-14, 2.35e-14),
        (3.95, 1.15e-14, 0.78e-14, 1.72e-14),
        (5.93, 0.72e-14, 0.44e-14, 1.12e-14),
        (7.91, 0.68e-14, 0.42e-14, 1.05e-14),
        (9.89, 0.61e-14, 0.36e-14, 0.95e-14),
        (11.86, 0.48e-14, 0.24e-14, 0.79e-14),
        (13.84, 0.43e-14, 0.21e-14, 0.74e-14),
        (15.82, 0.56e-14, 0.30e-14, 0.91e-14),
        (17.79, 0.39e-14, 0.17e-14, 0.69e-14),
        (19.77, 0.34e-14, 0.14e-14, 0.63e-14),
    ];
    let nanograv15_free_spectrum = raw_bins
        .into_iter()
        .map(|(freq_nhz, h_c_median, h_c_lo, h_c_hi)| NanogravFreeSpectrumBin {
            freq_nhz,
            h_c_median,
            h_c_lo,
            h_c_hi,
        })
        .collect();

    // LISA Mass-Redshift Horizon Map (equal-mass q = 1, 24 mass bins x 16 redshift bins),
    // cached via OnceLock since the grid is completely deterministic and input-independent.
    static HORIZON_MAP: OnceLock<HorizonMapGrid> = OnceLock::new();
    let lisa_horizon_map = HORIZON_MAP
        .get_or_init(|| {
            let n_m = 24usize;
            let n_z = 16usize;
            let log10_mtot_grid: Vec<f64> = (0..n_m)
                .map(|i| 3.5 + 5.5 * (i as f64) / ((n_m - 1) as f64))
                .collect();
            let redshift_grid: Vec<f64> = (0..n_z)
                .map(|j| 10.0_f64.powf(-1.2 + 2.4 * (j as f64) / ((n_z - 1) as f64)))
                .collect();
            let mut snr_grid = Vec::with_capacity(n_m * n_z);
            for &z in &redshift_grid {
                let dl = planck18_luminosity_distance_mpc(z);
                for &lm in &log10_mtot_grid {
                    let mtot = 10.0_f64.powf(lm);
                    let m1 = 0.5 * mtot;
                    let mc_z = (1.0 + z) * chirp_mass_msun(m1, m1);
                    let mtot_z = (1.0 + z) * mtot;
                    let f_start = circular_gw_freq_hz(mc_z, 4.0 * YR_S).clamp(1.0e-5, 0.5);
                    let snr = matched_filter_snr(
                        f_start,
                        1.0,
                        96,
                        mc_z,
                        mtot_z,
                        0.25,
                        dl,
                        0.0,
                        0.0,
                        lisa_sn_hz_inv,
                    );
                    snr_grid.push(snr);
                }
            }
            HorizonMapGrid {
                log10_mtot_grid,
                redshift_grid,
                snr_grid,
            }
        })
        .clone();

    GwBenchmarksBundle {
        presets,
        pta_sgwb_benchmarks,
        nanograv15_free_spectrum,
        lisa_horizon_map,
        references: gw_smbh_bibtex_refs(),
    }
}

pub fn gw_smbh_bibtex_refs() -> Vec<GwBibtexRef> {
    vec![
        GwBibtexRef {
            key: "Peters1964".to_string(),
            title: "Gravitational Radiation and the Motion of Two Point Masses".to_string(),
            citation: "Peters (1964, Phys. Rev. 136, B1224)".to_string(),
            bibtex: "@article{Peters1964,\n  author = {{Peters}, P.~C.},\n  title = \"{Gravitational Radiation and the Motion of Two Point Masses}\",\n  journal = {Physical Review},\n  year = 1964,\n  volume = {136},\n  pages = {1224-1232},\n  doi = {10.1103/PhysRev.136.B1224}\n}".to_string(),
        },
        GwBibtexRef {
            key: "Robson2019".to_string(),
            title: "The construction and use of LISA sensitivity curves".to_string(),
            citation: "Robson, Cornish & Liu (2019, CQG 36, 105011)".to_string(),
            bibtex: "@article{Robson2019,\n  author = {{Robson}, Travis and {Cornish}, Neil J. and {Liu}, Chang},\n  title = \"{The construction and use of LISA sensitivity curves}\",\n  journal = {Classical and Quantum Gravity},\n  year = 2019,\n  volume = {36},\n  number = {10},\n  eid = {105011},\n  doi = {10.1088/1361-6382/ab1101}\n}".to_string(),
        },
        GwBibtexRef {
            key: "Agazie2023".to_string(),
            title: "The NANOGrav 15 yr Data Set: Evidence for a Gravitational-wave Background".to_string(),
            citation: "Agazie et al. (2023, ApJL 951, L8)".to_string(),
            bibtex: "@article{Agazie2023,\n  author = {{Agazie}, Gabriella and others},\n  title = \"{The NANOGrav 15 yr Data Set: Evidence for a Gravitational-wave Background}\",\n  journal = {\\apjl},\n  year = 2023,\n  volume = {951},\n  number = {1},\n  eid = {L8},\n  doi = {10.3847/2041-8213/acdac6}\n}".to_string(),
        },
        GwBibtexRef {
            key: "Antoniadis2023".to_string(),
            title: "The second data release from the European Pulsar Timing Array".to_string(),
            citation: "Antoniadis et al. (2023, A&A 678, A50)".to_string(),
            bibtex: "@article{Antoniadis2023,\n  author = {{Antoniadis}, J. and others},\n  title = \"{The second data release from the European Pulsar Timing Array}\",\n  journal = {\\aap},\n  year = 2023,\n  volume = {678},\n  eid = {A50},\n  doi = {10.1051/0004-6361/202346844}\n}".to_string(),
        },
        GwBibtexRef {
            key: "Ajith2008".to_string(),
            title: "Template bank for gravitational waveforms from coalescing binary black holes".to_string(),
            citation: "Ajith et al. (2008, PRD 77, 104017)".to_string(),
            bibtex: "@article{Ajith2008,\n  author = {{Ajith}, P. and others},\n  title = \"{Template bank for gravitational waveforms from coalescing binary black holes}\",\n  journal = {\\prd},\n  year = 2008,\n  volume = {77},\n  number = {10},\n  eid = {104017},\n  doi = {10.1103/PhysRevD.77.104017}\n}".to_string(),
        },
        GwBibtexRef {
            key: "Campanelli2007".to_string(),
            title: "Maximum Gravitational Recoil".to_string(),
            citation: "Campanelli et al. (2007, PRL 98, 231102)".to_string(),
            bibtex: "@article{Campanelli2007,\n  author = {{Campanelli}, Manuela and {Lousto}, Carlos O. and {Zlochower}, Yosef and {Merritt}, David},\n  title = \"{Maximum Gravitational Recoil}\",\n  journal = {\\prl},\n  year = 2007,\n  volume = {98},\n  number = {23},\n  eid = {231102},\n  doi = {10.1103/PhysRevLett.98.231102}\n}".to_string(),
        },
        GwBibtexRef {
            key: "Lousto2012".to_string(),
            title: "Statistical studies of spinning black-hole binaries".to_string(),
            citation: "Lousto et al. (2012, PRD 85, 084015)".to_string(),
            bibtex: "@article{Lousto2012,\n  author = {{Lousto}, Carlos O. and {Zlochower}, Yosef and {Dotti}, Massimo and {Volonteri}, Marta},\n  title = \"{Gravitational recoil from accretion-aligned black-hole binaries}\",\n  journal = {\\prd},\n  year = 2012,\n  volume = {85},\n  number = {8},\n  eid = {084015},\n  doi = {10.1103/PhysRevD.85.084015}\n}".to_string(),
        },
    ]
}

// ============================================================================
// Exporters (CSV, ApJ LaTeX deluxetable*, ADS BibTeX)
// ============================================================================

pub fn format_gw_smbh_csv(res: &GwSmbhAnalysisResult) -> String {
    let mut out = String::with_capacity(4096 + res.strain_curve.len() * 64);
    out.push_str("# Cosmic Gas Studio - Wave 54B GW SMBH Binary & Multi-Messenger Summary\n");
    let _ = writeln!(out, "# Preset: {} ({})", res.preset_label, res.preset_id);
    let _ = writeln!(
        out,
        "# M1={:.4e} Msun, M2={:.4e} Msun, q={:.4}, Mc={:.4e} Msun, z={:.4}, DL={:.2} Mpc",
        res.m1_msun,
        res.m2_msun,
        res.mass_ratio_q,
        res.chirp_mass_msun,
        res.redshift,
        res.luminosity_distance_mpc
    );
    let _ = writeln!(
        out,
        "# SNR_LISA={:.2}, SNR_LVK={:.2}, PTA_CW_ratio={:.4}, v_kick={:.1} km/s, v_esc={:.1} km/s, t_hard_tot={:.3} Gyr",
        res.snr_lisa,
        res.snr_lvk,
        res.pta_cw_strain_ratio,
        res.recoil.v_kick_kms,
        res.recoil.v_esc_kms,
        res.hardening.t_total_gyr
    );
    out.push_str("freq_hz,h_c_binary,h_n_lisa,h_n_pta,h_n_lvk,h_c_sgwb\n");
    for pt in &res.strain_curve {
        let _ = write!(out, "{:.6e},{:.6e},", pt.freq_hz, pt.h_c_binary);
        if let Some(x) = pt.h_n_lisa {
            let _ = write!(out, "{x:.6e}");
        }
        out.push(',');
        if let Some(x) = pt.h_n_pta {
            let _ = write!(out, "{x:.6e}");
        }
        out.push(',');
        if let Some(x) = pt.h_n_lvk {
            let _ = write!(out, "{x:.6e}");
        }
        out.push(',');
        if let Some(x) = pt.h_c_sgwb {
            let _ = write!(out, "{x:.6e}");
        }
        out.push('\n');
    }
    out
}

pub fn format_gw_smbh_apj_latex(res: &GwSmbhAnalysisResult) -> String {
    format!(
        "\\begin{{deluxetable*}}{{lrr}}\n\
         \\tablecaption{{Gravitational-Wave SMBH Binary Merger \\& Host-Galaxy Counterpart Summary ({label})}}\n\
         \\tablehead{{\\colhead{{Parameter}} & \\colhead{{Value}} & \\colhead{{Units / Notes}}}}\n\
         \\startdata\n\
         Primary BH Mass $M_1$ & ${m1:.3e}$ & $M_\\odot$ \\\\\n\
         Secondary BH Mass $M_2$ ($q = {q:.3}$) & ${m2:.3e}$ & $M_\\odot$ \\\\\n\
         Chirp Mass $\\mathcal{{M}}_c$ (Source / Redshifted) & ${mc:.3e}$ / ${mcz:.3e}$ & $M_\\odot$ \\\\\n\
         Redshift $z$ / Luminosity Distance $D_L$ & ${z:.3}$ / ${dl:.1}$ & Planck18 Mpc \\\\\n\
         ISCO / Merger / Ringdown Frequencies & ${fisco:.3e}$ / ${fmerg:.3e}$ / ${fring:.3e}$ & Hz (obs) \\\\\n\
         LISA 4-yr Matched-Filter SNR $\\rho_{{\\rm LISA}}$ & ${snrlisa:.1}$ & Robson+19 \\\\\n\
         LVK O4 Matched-Filter SNR $\\rho_{{\\rm LVK}}$ & ${snrlvk:.1}$ & 8--2500 Hz \\\\\n\
         PTA CW Strain Ratio $h_c / h_n^{{\\rm PTA}}$ & ${ptarat:.3}$ & NANOGrav 15-yr \\\\\n\
         Hardening Timescales ($t_{{\\rm DF}}, t_{{\\rm LC}}, t_{{\\rm gas}}, t_{{\\rm tot}}$) & ${tdf:.2}$ / ${tlc:.2}$ / ${tgas:.2}$ / ${ttot:.2}$ & Gyr ({fps}) \\\\\n\
         GW Recoil Kick $v_{{\\rm kick}}$ / Host $v_{{\\rm esc}}$ & ${vk:.1}$ / ${vesc:.1}$ & $\\mathrm{{km\\,s^{{-1}}}}$ \\\\\n\
         Peak X-Ray Flare $L_{{\\rm X,peak}}$ / Delay & ${lx:.2e}$ / ${tdel:.1}$ & $\\mathrm{{erg\\,s^{{-1}}}}$ / days \\\\\n\
         \\enddata\n\
         \\tablecomments{{Generated by Cosmic Gas Studio Wave 54B (Planck18 cosmology, PhenomA IMR strain, Peters 1964 eccentric coalescence, Campanelli+07/Lousto+12 NR recoil).}}\n\
         \\end{{deluxetable*}}\n",
        label = res.preset_label.replace('&', "\\&"),
        m1 = res.m1_msun,
        q = res.mass_ratio_q,
        m2 = res.m2_msun,
        mc = res.chirp_mass_msun,
        mcz = res.chirp_mass_z_msun,
        z = res.redshift,
        dl = res.luminosity_distance_mpc,
        fisco = res.f_isco_hz,
        fmerg = res.f_merg_hz,
        fring = res.f_ring_hz,
        snrlisa = res.snr_lisa,
        snrlvk = res.snr_lvk,
        ptarat = res.pta_cw_strain_ratio,
        tdf = res.hardening.t_df_gyr,
        tlc = res.hardening.t_lc_gyr,
        tgas = res.hardening.t_gas_gyr,
        ttot = res.hardening.t_total_gyr,
        fps = res.hardening.final_parsec_status,
        vk = res.recoil.v_kick_kms,
        vesc = res.recoil.v_esc_kms,
        lx = res.recoil.flare_peak_xray_erg_s,
        tdel = res.recoil.flare_delay_days,
    )
}

pub fn format_gw_smbh_bibtex() -> String {
    gw_smbh_bibtex_refs()
        .into_iter()
        .map(|r| r.bibtex)
        .collect::<Vec<_>>()
        .join("\n\n")
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_peters_1964_chirp_mass_and_circular_coalescence_exact() {
        let m1 = 1.0e6_f64;
        let m2 = 0.5e6_f64;
        let mc = chirp_mass_msun(m1, m2);
        let mc_expected = (m1 * m2).powf(0.6) / (m1 + m2).powf(0.2);
        assert!(
            ((mc - mc_expected) / mc_expected).abs() < 1e-12,
            "Chirp mass mismatch: got {mc}, expected {mc_expected}"
        );

        let a0_m = 1.0e-3 * PC_M; // 1 milliparsec
        let t_gw = peters_coalescence_time_circular_s(m1, m2, a0_m);
        let m1_kg = m1 * MSUN_KG;
        let m2_kg = m2 * MSUN_KG;
        let t_exact = (5.0 / 256.0) * C_SI.powi(5) * a0_m.powi(4)
            / (G_SI.powi(3) * m1_kg * m2_kg * (m1_kg + m2_kg));
        let rel_err = ((t_gw - t_exact) / t_exact).abs();
        assert!(
            rel_err < 1e-12,
            "Peters (1964) circular t_GW relative error too large: {rel_err}"
        );

        // Eccentric solver at e = 0 matches circular to < 1e-6
        let t_e0 = peters_coalescence_time_s(m1, m2, a0_m, 0.0);
        assert!(((t_e0 - t_exact) / t_exact).abs() < 1e-6);

        // Eccentric binary at e = 0.7: exact Peters (1964) Eq. 5.14 ratio t_GW(0.7) / t_circ = 0.09449
        let t_e07 = peters_coalescence_time_s(m1, m2, a0_m, 0.7);
        let ratio_e07 = t_e07 / t_exact;
        assert!(
            (ratio_e07 - 0.094_49).abs() < 5.0e-4,
            "Peters (1964) exact t_GW(e=0.7)/t_circ expected 0.09449, got {ratio_e07:.6}"
        );

        // Published anchor 1: Hulse-Taylor binary pulsar PSR B1913+16
        // (Weisberg & Huang 2016: m1=1.4398, m2=1.3886 Msun, a0=1.9501e9 m, e0=0.6171334 -> t_GW = 301.2 Myr)
        let t_ht_s = peters_coalescence_time_s(1.4398, 1.3886, 1.9501e9, 0.6171334);
        let t_ht_myr = t_ht_s / (1.0e6 * 365.25 * 86_400.0);
        assert!(
            (t_ht_myr - 301.2).abs() < 2.0,
            "Hulse-Taylor PSR B1913+16 t_GW expected 301.2 Myr, got {t_ht_myr:.3} Myr"
        );

        // Published anchor 2: GW150914 source-frame chirp mass (Abbott+16 PRL 116, 061102:
        // m1 = 36 Msun, m2 = 29 Msun -> M_c = 28.10 Msun)
        let mc_gw150914 = chirp_mass_msun(36.0, 29.0);
        assert!(
            (mc_gw150914 - 28.10).abs() < 0.01,
            "GW150914 source-frame chirp mass expected 28.10 Msun, got {mc_gw150914:.4}"
        );

        // Peters scaling t_GW proportional to a0^4
        let t_2a = peters_coalescence_time_circular_s(m1, m2, 2.0 * a0_m);
        assert!(((t_2a / t_gw) - 16.0).abs() < 1e-9);
    }

    #[test]
    fn test_lisa_golden_binary_high_snr_at_z1() {
        let req = GwSmbhAnalysisRequest {
            preset: GwSmbhPreset::LisaGolden,
            log10_m1_msun: Some(6.0),
            mass_ratio_q: Some(1.0),
            redshift: Some(1.0),
            eccentricity: Some(0.0),
            ..Default::default()
        };
        let res = analyze_gw_smbh_binary(&req);
        assert!(
            res.snr_lisa > 100.0,
            "Expected LISA SNR > 100 for 10^6+10^6 Msun at z=1, got {}",
            res.snr_lisa
        );
        assert!(res.luminosity_distance_mpc > 6000.0 && res.luminosity_distance_mpc < 7500.0);
        assert!(res.f_isco_hz > 5e-4 && res.f_isco_hz < 2e-3);
        assert!(res.f_ring_hz > res.f_merg_hz && res.f_cut_hz > res.f_ring_hz);
    }

    #[test]
    fn test_sgwb_monotonic_f_minus_two_thirds_and_gw150914_lvk() {
        let f1 = 3.0e-9;
        let f2 = 3.0e-8;
        let h1 = sgwb_hc(f1, NANOGRAV15_A_YR);
        let h2 = sgwb_hc(f2, NANOGRAV15_A_YR);
        assert!(h1 > h2, "SGWB must decrease monotonically with frequency");
        let expected_ratio = (f1 / f2).powf(-2.0 / 3.0);
        assert!(((h1 / h2) - expected_ratio).abs() / expected_ratio < 1e-12);
        assert!((sgwb_hc(F_YR_HZ, NANOGRAV15_A_YR) - NANOGRAV15_A_YR).abs() < 1e-26);

        // GW150914 anchor should have strong LVK O4 SNR
        let res_lvk = analyze_gw_smbh_binary(&GwSmbhAnalysisRequest {
            preset: GwSmbhPreset::Gw150914,
            ..Default::default()
        });
        assert!(
            res_lvk.snr_lvk > 15.0,
            "Expected GW150914 LVK O4 SNR > 15, got {}",
            res_lvk.snr_lvk
        );
    }

    #[test]
    fn test_all_presets_and_exporters_finite() {
        for preset in GwSmbhPreset::all() {
            let res = analyze_gw_smbh_binary(&GwSmbhAnalysisRequest {
                preset,
                ..Default::default()
            });
            assert!(res.snr_lisa.is_finite());
            assert!(res.snr_lvk.is_finite());
            assert!(res.recoil.v_kick_kms.is_finite() && res.recoil.v_kick_kms >= 0.0);
            assert!(!res.strain_curve.is_empty());
            assert!(!res.hardening_track.is_empty());
            assert!(!res.em_lightcurve.is_empty());

            let csv = format_gw_smbh_csv(&res);
            assert!(csv.contains("freq_hz,h_c_binary"));
            let tex = format_gw_smbh_apj_latex(&res);
            assert!(tex.contains("\\begin{deluxetable*}"));
        }
        let bib = format_gw_smbh_bibtex();
        assert!(bib.contains("@article{Peters1964"));
        assert!(bib.contains("@article{Robson2019"));
        assert!(bib.contains("@article{Agazie2023"));
    }

    #[test]
    fn test_recoil_kick_primary_spin_weighting_and_test_particle_limit() {
        // Issue #466: With q = M2 / M1 <= 1 (M1 primary, M2 secondary), Campanelli et al. (2007)
        // and Lousto et al. (2012) require Delta/M = (a1 - q * a2) / (1 + q) so the primary BH
        // spin a1 dominates for unequal-mass binaries.
        let m1 = 1.0e7_f64;
        let q = 0.1_f64;
        let m2 = m1 * q;
        let tilt_deg = 60.0_f64;

        let (prim, _) = compute_recoil_and_counterpart(m1, m2, 0.9, 0.0, tilt_deg, 200.0, 0.05);
        let (sec, _) = compute_recoil_and_counterpart(m1, m2, 0.0, 0.9, tilt_deg, 200.0, 0.05);

        // Spinning primary must produce a much larger recoil than spinning secondary at q = 0.1
        assert!(
            prim.v_kick_kms > 3.0 * sec.v_kick_kms,
            "At q=0.1, spinning primary ({:.2} km/s) must greatly exceed spinning secondary ({:.2} km/s)",
            prim.v_kick_kms,
            sec.v_kick_kms
        );
        assert!(
            prim.v_superkick_kms > 10.0 * sec.v_superkick_kms,
            "At q=0.1, primary superkick ({:.2} km/s) must be >10x secondary ({:.2} km/s)",
            prim.v_superkick_kms,
            sec.v_superkick_kms
        );
        assert!(
            prim.v_kick_max_superkick_kms > 3.0 * sec.v_kick_max_superkick_kms,
            "Max superkick must be primary-dominated at q=0.1: prim={:.2}, sec={:.2}",
            prim.v_kick_max_superkick_kms,
            sec.v_kick_max_superkick_kms
        );

        // Verify exact analytical Campanelli+07 values at q = 0.1, tilt = 60 deg
        let eta = q / ((1.0 + q) * (1.0 + q));
        let eta2 = eta * eta;
        let expected_v_par_prim =
            (6.0e4 * eta2 / (1.0 + q)) * (0.9 * tilt_deg.to_radians().sin()) * FRAC_1_SQRT_2;
        assert!(
            ((prim.v_superkick_kms - expected_v_par_prim) / expected_v_par_prim).abs() < 1e-12,
            "Primary superkick mismatch: got {}, expected {}",
            prim.v_superkick_kms,
            expected_v_par_prim
        );
        assert!(
            (prim.v_kick_kms - 210.72).abs() < 0.1,
            "Expected primary v_kick ~ 210.72 km/s, got {:.3}",
            prim.v_kick_kms
        );
        assert!(
            (sec.v_kick_kms - 66.51).abs() < 0.1,
            "Expected secondary v_kick ~ 66.51 km/s, got {:.3}",
            sec.v_kick_kms
        );

        // Test-particle limit q -> 0:
        // Primary spin kick scales as eta^2 / (1 + q) ~ q^2,
        // while secondary spin kick scales as q * eta^2 / (1 + q) ~ q^3.
        let q_a = 1.0e-3_f64;
        let q_b = 1.0e-4_f64;
        let (prim_a, _) = compute_recoil_and_counterpart(m1, m1 * q_a, 0.9, 0.0, 90.0, 200.0, 0.05);
        let (prim_b, _) = compute_recoil_and_counterpart(m1, m1 * q_b, 0.9, 0.0, 90.0, 200.0, 0.05);
        let (sec_a, _) = compute_recoil_and_counterpart(m1, m1 * q_a, 0.0, 0.9, 90.0, 200.0, 0.05);
        let (sec_b, _) = compute_recoil_and_counterpart(m1, m1 * q_b, 0.0, 0.9, 90.0, 200.0, 0.05);

        let prim_ratio = prim_a.v_superkick_kms / prim_b.v_superkick_kms;
        let sec_ratio = sec_a.v_superkick_kms / sec_b.v_superkick_kms;
        assert!(
            ((prim_ratio - 100.0) / 100.0).abs() < 0.01,
            "Primary spin kick must scale as q^2 in q->0 limit: ratio={prim_ratio:.4} (expected ~100)"
        );
        assert!(
            ((sec_ratio - 1000.0) / 1000.0).abs() < 0.01,
            "Secondary spin kick must scale as q^3 in q->0 limit: ratio={sec_ratio:.4} (expected ~1000)"
        );

        // Equal-mass symmetry: at q = 1, max superkick is invariant under swapping (a1, a2)
        let (eq_1, _) = compute_recoil_and_counterpart(m1, m1, 0.9, 0.2, 60.0, 200.0, 0.05);
        let (eq_2, _) = compute_recoil_and_counterpart(m1, m1, 0.2, 0.9, 60.0, 200.0, 0.05);
        assert!(
            (eq_1.v_kick_max_superkick_kms - eq_2.v_kick_max_superkick_kms).abs() < 1e-10,
            "Equal-mass max superkick must be symmetric under swapping spins"
        );
    }

    /// Invert the strictly monotone Peters enhancement factor $F(e)$ on $[0, 0.995]$ by bisection.
    fn invert_peters_enhancement(f_target: f64) -> f64 {
        if f_target <= 1.0 {
            return 0.0;
        }
        let mut lo = 0.0_f64;
        let mut hi = 0.995_f64;
        for _ in 0..80 {
            let mid = 0.5 * (lo + hi);
            if peters_eccentricity_enhancement(mid) < f_target {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        0.5 * (lo + hi)
    }

    #[test]
    fn test_hardening_integrator_matches_peters_gw_and_chandrasekhar_df() {
        // Issue #467 & #513: Hardening integrator must integrate instantaneous local timescales
        // a / |da/dt|_i (Peters 1964 Eq. 5.6 + Eq. 5.10 eccentricity evolution; 2 * t_DF for
        // Chandrasekhar 1943 SIS) so that pure GW-dominated inspiral recovers exact Peters
        // t_GW(a0, e(a0)) and pure DF recovers t_DF(a0).

        // 1. Pure GW-dominated hardening (circular e = 0.0 and eccentric e = 0.6)
        let m1 = 1.0e7_f64;
        let m2 = 5.0e6_f64;
        let sigma_kms = 200.0_f64;
        let f_gas = 0.01_f64;

        for &ecc in &[0.0_f64, 0.6_f64] {
            let (summary, track) =
                compute_hardening_evolution(m1, m2, ecc, sigma_kms, f_gas, None);
            let last = track.last().expect("non-empty hardening track");

            // Select an initial separation a0 deep in the GW-dominated regime
            // (where environmental rates are < 0.1% of the GW hardening rate)
            let gw_pt = track
                .iter()
                .find(|pt| {
                    let t_env_min = pt.t_df_gyr.min(pt.t_lc_gyr).min(pt.t_gas_gyr);
                    pt.regime == "GW Inspiral"
                        && pt.t_gw_gyr < 1.0e-3 * t_env_min
                        && pt.separation_pc > 10.0 * summary.r_isco_pc
                })
                .expect("expected GW-dominated track points well outside r_ISCO");

            let a0_m = gw_pt.separation_pc * PC_M;
            let a_end_m = last.separation_pc * PC_M;
            let dt_integrated_s = (last.time_gyr - gw_pt.time_gyr) * GYR_S;

            // Recover local evolved eccentricity at gw_pt and last from t_GW,local = 4 * t_circ / F(e)
            let f_a0 = 4.0 * peters_coalescence_time_circular_s(m1, m2, a0_m)
                / (gw_pt.t_gw_gyr * GYR_S);
            let f_end = 4.0 * peters_coalescence_time_circular_s(m1, m2, a_end_m)
                / (last.t_gw_gyr * GYR_S);
            let e_a0 = if ecc == 0.0 {
                0.0
            } else {
                let e_loc = invert_peters_enhancement(f_a0);
                assert!(
                    e_loc > 0.0 && e_loc < ecc,
                    "Expected GW circularization at gw_pt for e0={ecc}: got e_loc={e_loc}"
                );
                e_loc
            };
            let e_end = if ecc == 0.0 {
                0.0
            } else {
                invert_peters_enhancement(f_end)
            };

            let t_peters_a0_s = peters_coalescence_time_s(m1, m2, a0_m, e_a0);
            let t_peters_exact_s =
                t_peters_a0_s - peters_coalescence_time_s(m1, m2, a_end_m, e_end);

            let rel_err_exact = ((dt_integrated_s - t_peters_exact_s) / t_peters_exact_s).abs();
            let rel_err_a0 = ((dt_integrated_s - t_peters_a0_s) / t_peters_a0_s).abs();
            assert!(
                rel_err_exact < 0.02 && rel_err_a0 < 0.02,
                "Pure GW hardening (e0={ecc}, e_a0={e_a0:.4}) diverged from Peters (1964): \
                 dt_int={dt_integrated_s:.4e} s, t_peters={t_peters_a0_s:.4e} s, \
                 rel_err_exact={rel_err_exact:.4e}, rel_err_a0={rel_err_a0:.4e}"
            );
        }

        // 2. Pure DF-dominated hardening (Chandrasekhar 1943 / Binney & Tremaine 2008 SIS):
        //    For a dry massive equal-mass binary (M1 = M2 = 5e8 Msun, f_gas = 1e-4),
        //    dynamical friction dominates (>99.5% of total hardening rate) across the
        //    zone between a_hard and ~0.35 * r_infl where t_DF ~ a^2 << t_LC ~ 1/a.
        let m1_df = 5.0e8_f64;
        let m2_df = 5.0e8_f64;
        let sigma_df_kms = 200.0_f64;
        let f_gas_df = 1.0e-4_f64;
        let (summary_df, track_df) =
            compute_hardening_evolution(m1_df, m2_df, 0.0, sigma_df_kms, f_gas_df, None);

        let is_pure_df = |pt: &HardeningTrackPoint| {
            let t_other_min = pt.t_lc_gyr.min(pt.t_gas_gyr).min(pt.t_gw_gyr);
            pt.regime == "Dynamical Friction"
                && pt.separation_pc >= summary_df.a_hard_pc
                && pt.t_df_gyr < 5.0e-3 * t_other_min
        };
        let df_start_idx = track_df
            .iter()
            .position(is_pure_df)
            .expect("expected DF-dominated start point");
        let df_end_idx = track_df
            .iter()
            .rposition(is_pure_df)
            .expect("expected DF-dominated end point");
        assert!(
            df_end_idx > df_start_idx + 2,
            "DF-dominated segment should span multiple track steps: start={df_start_idx}, end={df_end_idx}"
        );
        assert!(
            track_df[df_start_idx..=df_end_idx].iter().all(is_pure_df),
            "Every point in DF test segment must be DF-dominated"
        );

        let df_start = &track_df[df_start_idx];
        let df_end = &track_df[df_end_idx];

        let sigma_ms = sigma_df_kms * 1e3;
        let ln_lambda = 5.0_f64;
        let t_df_analytic =
            |a_m: f64| 1.17 * a_m * a_m * sigma_ms / (G_SI * (m2_df * MSUN_KG) * ln_lambda);

        let a0_df_m = df_start.separation_pc * PC_M;
        let a1_df_m = df_end.separation_pc * PC_M;
        let dt_df_integrated_s = (df_end.time_gyr - df_start.time_gyr) * GYR_S;
        let dt_df_exact_s = t_df_analytic(a0_df_m) - t_df_analytic(a1_df_m);
        let rel_err_df = ((dt_df_integrated_s - dt_df_exact_s) / dt_df_exact_s).abs();
        assert!(
            rel_err_df < 0.02,
            "Pure DF hardening diverged from Chandrasekhar (1943) SIS: dt_int={dt_df_integrated_s:.4e} s, \
             dt_exact={dt_df_exact_s:.4e} s, rel_err={rel_err_df:.4e}"
        );
    }

    #[test]
    fn test_peters_instantaneous_decay_rate_and_high_eccentricity_binary() {
        // Issue #513: Verify instantaneous Peters (1964, Eq. 5.6) local decay rate and coupled
        // eccentricity evolution (Eq. 5.10) for high-eccentricity binaries (e = 0.6, 0.9).
        let m1 = 1.0e8_f64;
        let m2 = 5.0e7_f64;
        let a_ref_m = 1.0e-2 * PC_M;

        // 1. Instantaneous local timescale vs erroneous 4 * t_coal(a, e) at fixed e
        let f_06 = peters_eccentricity_enhancement(0.6);
        let f_09 = peters_eccentricity_enhancement(0.9);
        let f_06_expected = (1.0 + (73.0 / 24.0) * 0.36 + (37.0 / 96.0) * 0.36 * 0.36)
            / (1.0 - 0.36_f64).powf(3.5);
        let f_09_expected = (1.0 + (73.0 / 24.0) * 0.81 + (37.0 / 96.0) * 0.81 * 0.81)
            / (1.0 - 0.81_f64).powf(3.5);
        assert!((peters_eccentricity_enhancement(0.0) - 1.0).abs() < 1e-12);
        assert!(
            ((f_06 - f_06_expected) / f_06_expected).abs() < 1e-12,
            "Unexpected F(0.6)={f_06}, expected {f_06_expected}"
        );
        assert!(
            ((f_09 - f_09_expected) / f_09_expected).abs() < 1e-12,
            "Unexpected F(0.9)={f_09}, expected {f_09_expected}"
        );

        let ratio_06 = (4.0 * peters_coalescence_time_s(m1, m2, a_ref_m, 0.6))
            / peters_local_hardening_time_s(m1, m2, a_ref_m, 0.6);
        let ratio_09 = (4.0 * peters_coalescence_time_s(m1, m2, a_ref_m, 0.9))
            / peters_local_hardening_time_s(m1, m2, a_ref_m, 0.9);
        assert!(
            (ratio_06 - 2.1).abs() < 0.15,
            "At e=0.6, 4*t_coal / t_local should be ~2.1, got {ratio_06:.3}"
        );
        assert!(
            (ratio_09 - 4.2).abs() < 0.25,
            "At e=0.9, 4*t_coal / t_local should be ~4.2, got {ratio_09:.3}"
        );

        // 2. High-eccentricity (e0 = 0.9) hardening evolution
        let sigma_kms = 200.0_f64;
        let f_gas = 0.01_f64;
        let e0 = 0.9_f64;
        let (summary_circ, _) =
            compute_hardening_evolution(m1, m2, 0.0, sigma_kms, f_gas, None);
        let (summary_ecc, track_ecc) =
            compute_hardening_evolution(m1, m2, e0, sigma_kms, f_gas, None);

        // High eccentricity shifts a_GW significantly outward compared to circular
        assert!(
            summary_ecc.a_gw_pc > 3.0 * summary_circ.a_gw_pc,
            "Expected e=0.9 a_GW ({:.4e} pc) >> circular a_GW ({:.4e} pc)",
            summary_ecc.a_gw_pc,
            summary_circ.a_gw_pc
        );

        // Just outside a_GW (environmental regime where e ~ e0 and t_gw_gyr is unclamped),
        // track t_gw_gyr must match the instantaneous Peters local timescale, NOT 4 * t_coal.
        let pre_gw_pt = track_ecc
            .iter()
            .find(|pt| {
                let t_env_min = pt.t_df_gyr.min(pt.t_lc_gyr).min(pt.t_gas_gyr);
                pt.regime != "GW Inspiral"
                    && pt.t_gw_gyr < 1.0e5
                    && pt.t_gw_gyr > 20.0 * t_env_min
            })
            .expect("expected pre-GW track point with unclamped t_gw_gyr");
        let a_pre_m = pre_gw_pt.separation_pc * PC_M;
        let t_gw_inst_gyr = peters_local_hardening_time_s(m1, m2, a_pre_m, e0) / GYR_S;
        let t_gw_bogus_gyr = 4.0 * peters_coalescence_time_s(m1, m2, a_pre_m, e0) / GYR_S;
        let rel_err_inst = ((pre_gw_pt.t_gw_gyr - t_gw_inst_gyr) / t_gw_inst_gyr).abs();
        assert!(
            rel_err_inst < 0.05,
            "Pre-GW track t_gw_gyr ({:.4e}) must match instantaneous Peters timescale ({:.4e}), \
             not 4*t_coal ({:.4e}); rel_err={:.4e}",
            pre_gw_pt.t_gw_gyr,
            t_gw_inst_gyr,
            t_gw_bogus_gyr,
            rel_err_inst
        );
        assert!(
            pre_gw_pt.t_gw_gyr < 0.4 * t_gw_bogus_gyr,
            "Pre-GW track t_gw_gyr ({:.4e}) must be far shorter than 4*t_coal ({:.4e}) at e=0.9",
            pre_gw_pt.t_gw_gyr,
            t_gw_bogus_gyr
        );

        // Deep inside the GW-dominated regime, eccentricity circularizes monotonically and
        // the integrated time to r_ISCO recovers exact Peters (1964, Eq. 5.14) coalescence time.
        let gw_points: Vec<&HardeningTrackPoint> = track_ecc
            .iter()
            .filter(|pt| {
                let t_env_min = pt.t_df_gyr.min(pt.t_lc_gyr).min(pt.t_gas_gyr);
                pt.regime == "GW Inspiral"
                    && pt.t_gw_gyr < 1.0e-3 * t_env_min
                    && pt.separation_pc > 10.0 * summary_ecc.r_isco_pc
            })
            .collect();
        assert!(
            gw_points.len() >= 3,
            "Expected multiple GW-dominated track points for e=0.9"
        );

        let mut prev_e = e0;
        for pt in &gw_points {
            let a_m = pt.separation_pc * PC_M;
            let f_loc = 4.0 * peters_coalescence_time_circular_s(m1, m2, a_m)
                / (pt.t_gw_gyr * GYR_S);
            let e_loc = invert_peters_enhancement(f_loc);
            assert!(
                e_loc < prev_e,
                "Eccentricity must decrease monotonically during GW inspiral: prev={prev_e:.5}, curr={e_loc:.5}"
            );
            prev_e = e_loc;
        }

        let first_gw = gw_points[0];
        let last = track_ecc.last().expect("non-empty hardening track");
        let a0_m = first_gw.separation_pc * PC_M;
        let a_end_m = last.separation_pc * PC_M;
        let e_a0 = invert_peters_enhancement(
            4.0 * peters_coalescence_time_circular_s(m1, m2, a0_m) / (first_gw.t_gw_gyr * GYR_S),
        );
        let e_end = invert_peters_enhancement(
            4.0 * peters_coalescence_time_circular_s(m1, m2, a_end_m) / (last.t_gw_gyr * GYR_S),
        );
        let dt_int_s = (last.time_gyr - first_gw.time_gyr) * GYR_S;
        let t_peters_exact_s = peters_coalescence_time_s(m1, m2, a0_m, e_a0)
            - peters_coalescence_time_s(m1, m2, a_end_m, e_end);
        let rel_err = ((dt_int_s - t_peters_exact_s) / t_peters_exact_s).abs();
        assert!(
            rel_err < 0.02,
            "High-eccentricity (e0=0.9, e_a0={e_a0:.4}) GW track diverged from Peters (1964): \
             dt_int={dt_int_s:.4e} s, t_peters={t_peters_exact_s:.4e} s, rel_err={rel_err:.4e}"
        );
    }

    #[test]
    fn lvk_matched_filter_snr_includes_sky_averaging_factor_of_5() {
        let req = GwSmbhAnalysisRequest {
            preset: GwSmbhPreset::Gw150914,
            ..Default::default()
        };
        let res = analyze_gw_smbh_binary(&req);
        let m_tot_z = res.m_tot_msun * (1.0 + res.redshift);
        let theta = res.spin_tilt_deg.to_radians();
        let a_eff = (res.spin_a1 * theta.cos() + res.mass_ratio_q * res.spin_a2 * (0.85 * theta).cos())
            / (1.0 + res.mass_ratio_q);
        let raw_snr = matched_filter_snr(
            8.0,
            2500.0,
            360,
            res.chirp_mass_z_msun,
            m_tot_z,
            res.eta,
            res.luminosity_distance_mpc,
            res.eccentricity,
            a_eff,
            lvk_sn_hz_inv,
        );
        let expected_sky_avg_snr = raw_snr / 5.0_f64.sqrt();
        let rel = (res.snr_lvk - expected_sky_avg_snr).abs() / expected_sky_avg_snr.max(1e-12);
        assert!(
            res.snr_lvk > 0.0 && rel < 1e-6,
            "GW150914 LVK SNR ({:.4}) must match sky-averaged raw_snr/sqrt(5) ({:.4}), rel={rel:.3e}",
            res.snr_lvk,
            expected_sky_avg_snr
        );

        let mut checked_lvk_pts = 0usize;
        for pt in &res.strain_curve {
            if let Some(hn) = pt.h_n_lvk {
                let expected_hn = 5.0_f64.sqrt() * lvk_hn(pt.freq_hz);
                let rel_hn = (hn - expected_hn).abs() / expected_hn.max(1e-30);
                assert!(
                    rel_hn < 1e-12,
                    "strain_curve.h_n_lvk at f={:.3} Hz ({hn:.4e}) must equal sky-averaged sqrt(5)*lvk_hn ({expected_hn:.4e})",
                    pt.freq_hz
                );
                checked_lvk_pts += 1;
            }
        }
        assert!(
            checked_lvk_pts > 10,
            "Expected >10 finite LVK strain_curve points, got {checked_lvk_pts}"
        );
    }

    #[test]
    fn test_batch28_gw_smbh_golden_parity() {
        // 1. Verify Peters enhancement & LVK PSD parity against powf reference <= 1e-12
        for &e in &[0.0_f64, 0.1, 0.5, 0.85, 0.99] {
            let e2 = e * e;
            let ref_f = (1.0 + (73.0 / 24.0) * e2 + (37.0 / 96.0) * e2 * e2) / (1.0 - e2).powf(3.5);
            let opt_f = peters_eccentricity_enhancement(e);
            assert!((opt_f - ref_f).abs() / ref_f < 1e-12, "peters_eccentricity_enhancement drift at e={e}");
        }
        for &f in &[10.0_f64, 45.0, 150.0, 500.0, 1800.0] {
            let x = f / 215.0;
            let x2 = x * x;
            let x4 = x2 * x2;
            let base = x.powf(-4.14) - 5.0 * x.powf(-2.0) + 111.0 * (1.0 - x2 + 0.5 * x4) / (1.0 + 0.5 * x2);
            let ref_sn = 1.0e-49 * (base.max(1.0) + (11.5 / f).powf(14.0));
            let opt_sn = lvk_sn_hz_inv(f);
            assert!((opt_sn - ref_sn).abs() / ref_sn < 1e-12, "lvk_sn_hz_inv drift at f={f}");
        }

        // 2. Verify PhenomACache matches direct powf PhenomA across inspiral, merger, ringdown, cutoff & eccentric
        let (mc_z, m_tot_z, eta, d_l_mpc, ecc, a_eff) = (1.2e6, 3.0e6, 0.22, 6500.0, 0.45, 0.65);
        let cache = PhenomACache::new(mc_z, m_tot_z, eta, d_l_mpc, ecc, a_eff);
        let (_, f0, f1, sigma, f3) = phenoma_frequencies_hz(m_tot_z, eta, a_eff);
        let mc_s = mc_z * T_SUN_S;
        let dl_s = (d_l_mpc * MPC_M) / C_SI;
        let hc_at_f0_ref = (2.0_f64 / 3.0).sqrt()
            * PI.powf(-2.0 / 3.0)
            * mc_s.powf(5.0 / 6.0)
            / dl_s
            * f0.powf(-1.0 / 6.0);

        for &frac in &[0.05, 0.4, 0.99, 1.2, 1.8, 2.5] {
            let f = f0 * frac;
            let opt = cache.eval(f);
            let ref_val = if f >= f3 {
                0.0
            } else if f < f0 {
                let hc_circ = hc_at_f0_ref * (f / f0).powf(-1.0 / 6.0);
                let decay = (f / f0).powf(0.5);
                let e_eff = ecc * (1.0 - decay).max(0.0);
                hc_circ * (1.0 - e_eff * e_eff).max(0.08).powf(0.22)
            } else if f < f1 {
                hc_at_f0_ref * (f / f0).powf(1.0 / 3.0)
            } else {
                let hc_f1 = hc_at_f0_ref * (f1 / f0).powf(1.0 / 3.0);
                let lor = (0.25 * sigma * sigma) / ((f - f1).powi(2) + 0.25 * sigma * sigma);
                hc_f1 * (f / f1) * lor
            };
            let rel = (opt - ref_val).abs() / ref_val.abs().max(1e-30);
            assert!(rel < 1e-12, "PhenomACache drift at frac={frac}: rel={rel}");
        }
        assert_eq!(cache.eval(0.0), 0.0);
        assert_eq!(cache.eval(f64::NAN), 0.0);
        assert_eq!(cache.eval(f3 * 1.1), 0.0);
    }

    #[test]
    fn test_batch60_gw_smbh_golden_parity() {
        // 1. LISA, PTA, SGWB direct-powf parity
        for &f in &[2e-5, 3e-4, 3e-3, 2e-2, 0.5] {
            let opt = lisa_sn_hz_inv(f);
            let p_oms = (1.5e-11_f64).powi(2) * (1.0 + (2.0e-3 / f).powi(4));
            let p_acc = (3.0e-15_f64).powi(2)
                * (1.0 + (0.4e-3 / f).powi(2))
                * (1.0 + (f / 8.0e-3).powi(4));
            let f_ratio = f / 19.09e-3;
            let s_inst = (10.0 / (3.0 * 2.5e9_f64 * 2.5e9))
                * (p_oms + 2.0 * (1.0 + f_ratio.cos().powi(2)) * p_acc / (2.0 * PI * f).powi(4))
                * (1.0 + 0.6 * f_ratio * f_ratio);
            let s_gal = if (1e-5..=1.5e-2).contains(&f) {
                let exponent = (-f.powf(0.138) - 221.0 * f * (521.0 * f).sin()).clamp(-60.0, 20.0);
                (9.0e-45 * f.powf(-7.0 / 3.0) * exponent.exp() * (1.0 + (1680.0 * (0.00113 - f)).tanh()))
                    .max(0.0)
            } else {
                0.0
            };
            let ref_sn = s_inst + s_gal;
            assert!((opt - ref_sn).abs() / ref_sn <= 1e-12, "lisa_sn_hz_inv drift at f={f}");
        }
        for &f in &[3e-9, 8e-9, 3.17e-8, 1.5e-7] {
            let opt_pta = pta_hn(f);
            let dx = (f - F_YR_HZ) / (0.045 * F_YR_HZ);
            let ref_pta = 6.5e-15
                * (0.45 * (8.0e-9 / f).powf(2.2) + 0.55 * (f / 8.0e-9).powf(1.05)).sqrt()
                * (1.0 + 14.0 * (-0.5 * dx * dx).exp());
            assert!((opt_pta - ref_pta).abs() / ref_pta <= 1e-12, "pta_hn drift at f={f}");

            let opt_sgwb = sgwb_hc(f, 2.4e-15);
            let ref_sgwb = 2.4e-15 * (f / F_YR_HZ).powf(-2.0 / 3.0);
            assert!((opt_sgwb - ref_sgwb).abs() / ref_sgwb <= 1e-12, "sgwb_hc drift at f={f}");
        }

        // 2. End-to-end analyze_gw_smbh_binary luminosity distance & hardening consistency
        let req = GwSmbhAnalysisRequest::default();
        let res = analyze_gw_smbh_binary(&req);
        let dl_ref = planck18_luminosity_distance_mpc(res.redshift);
        assert!((res.luminosity_distance_mpc - dl_ref).abs() / dl_ref <= 1e-12);
        assert!(res.snr_lisa > 10.0 && res.hardening.t_total_gyr > 0.0);
        let agw_ref_gyr = peters_coalescence_time_s(
            res.m1_msun,
            res.m2_msun,
            res.hardening.a_gw_pc * PC_M,
            res.eccentricity,
        ) / GYR_S;
        assert!(
            (res.hardening.t_gw_at_agw_gyr - agw_ref_gyr).abs() / agw_ref_gyr.max(1e-30) <= 1e-12
        );
    }

    #[test]
    fn wave106b_gw_smbh_rk4_snr_horizon_and_lightcurve_golden_parity() {
        // 1. Branch-free Simpson comoving distance & lookback time match direct Simpson reference
        for &z in &[0.09_f64, 0.5, 1.0, 3.0, 7.0] {
            let dc = planck18_comoving_distance_mpc(z);
            let n = 200usize;
            let dz = z / (n as f64);
            let mut sum = 1.0 / planck18_e_z(0.0) + 1.0 / planck18_e_z(z);
            for i in 1..n {
                let w = if i % 2 == 0 { 2.0 } else { 4.0 };
                sum += w / planck18_e_z((i as f64) * dz);
            }
            let dc_ref = (C_SI * 1e-3 / PLANCK18_H0) * sum * dz / 3.0;
            let rel = (dc - dc_ref).abs() / dc_ref;
            assert!(rel <= 1e-12, "D_C parity z={z}: rel={rel:.3e}");
        }

        // 2. Multiplicative matched-filter SNR matches direct exp(ln_lo + i*dln) reference
        let res = analyze_gw_smbh_binary(&GwSmbhAnalysisRequest::default());
        let phenom = PhenomACache::new(
            res.chirp_mass_z_msun,
            (1.0 + res.redshift) * res.m_tot_msun,
            res.eta,
            res.luminosity_distance_mpc,
            res.eccentricity,
            (res.spin_a1 * res.spin_tilt_deg.to_radians().cos()
                + res.mass_ratio_q * res.spin_a2 * (0.85 * res.spin_tilt_deg.to_radians()).cos())
                / (1.0 + res.mass_ratio_q),
        );
        let f_lo = res.f_lisa_4yr_start_hz.clamp(1.0e-5, 0.5);
        let hi = 1.0_f64.min(phenom.f3 * 1.02);
        let dln = (hi.ln() - f_lo.ln()) / 359.0;
        let mut rho2_ref = 0.0_f64;
        let mut prev = 0.0_f64;
        for i in 0..360 {
            let f = (f_lo.ln() + (i as f64) * dln).exp();
            let sn = lisa_sn_hz_inv(f);
            let val = if sn.is_finite() && sn > 0.0 {
                let hc = phenom.eval(f);
                (hc * hc) / (f * sn)
            } else {
                0.0
            };
            if i > 0 {
                rho2_ref += 0.5 * (prev + val) * dln;
            }
            prev = val;
        }
        let snr_ref = rho2_ref.max(0.0).sqrt();
        let rel_snr = (res.snr_lisa - snr_ref).abs() / snr_ref.max(1e-30);
        assert!(rel_snr <= 1e-12, "LISA SNR parity: rel={rel_snr:.3e}");

        // 3. EM lightcurve shared-ln_u matches powf reference & cached horizon map is deterministic
        let (recoil, lc) = compute_recoil_and_counterpart(1e6, 0.6e6, 0.7, 0.5, 35.0, 120.0, 0.2);
        assert_eq!(lc.len(), 64);
        let t_delay_yr = (recoil.flare_delay_days / 365.25).max(1e-4);
        let u_mid = 10.0_f64.powf(-1.4 + 3.2 * (32.0 / 63.0));
        assert!(
            ((lc[32].time_yr - t_delay_yr * u_mid) / (t_delay_yr * u_mid)).abs() <= 1e-12,
            "EM lightcurve time_yr parity mismatch"
        );
        let x_env = (u_mid.powf(1.8) / (1.0 + u_mid.powf(3.0))).max(1e-4);
        let lx_ref = (recoil.flare_peak_xray_erg_s * (0.04 + 1.85 * x_env))
            .max(1e34)
            .log10();
        assert!(
            (lc[32].log10_l_xray_erg_s - lx_ref).abs() <= 1e-12,
            "EM lightcurve parity mismatch"
        );
        let b1 = get_gw_smbh_benchmarks();
        let b2 = get_gw_smbh_benchmarks();
        assert_eq!(b1.lisa_horizon_map.snr_grid, b2.lisa_horizon_map.snr_grid);
        let csv = format_gw_smbh_csv(&res);
        assert!(csv.contains("freq_hz,h_c_binary,h_n_lisa,h_n_pta,h_n_lvk,h_c_sgwb\n"));
    }
}
