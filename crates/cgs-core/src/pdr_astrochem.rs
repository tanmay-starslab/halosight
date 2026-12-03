//! Wave 64B (Issue #283): Astrochemistry, Non-LTE LVG CO SLED & PDR/XDR Line-Ratio Studio
//! (`ALMA / Herschel / JWST` — Orion Bar / M82 / Arp 220).
//!
//! Pure-Rust, deterministic, zero-NaN astrophysical engine implementing:
//! 1. **Depth-Dependent PDR/XDR Chemical & Thermal Stratification** ($A_V \in [0.01, 20.0]$ mag,
//!    80 log-spaced slabs):
//!    - Draine & Bertoldi (1996) $\mathrm{H_2}$ self-shielding + dust extinction governing the
//!      $\mathrm{H \to H_2}$ photodissociation front.
//!    - $\mathrm{C^+ \to C^0 \to CO}$ carbon stratification with Visser, van Dishoeck & Black
//!      (2009) CO self-/$\mathrm{H_2}$-cross-shielding and CR/X-ray $\mathrm{He^+}$ destruction,
//!      explicitly resolving the **CO-dark molecular gas ($\mathrm{H_2}$) zone**.
//!    - Oxygen balance ($\mathrm{O^0 \to OH/H_2O/O_2}$) and electron fraction $x_e(A_V)$.
//!    - Bakes & Tielens (1994) photoelectric grain heating, $\mathrm{H_2}$ pumping, cosmic-ray,
//!      and Maloney/Meijerink X-ray Coulomb heating balanced against `[C II] 158 μm`,
//!      `[O I] 63/145 μm`, `[C I] 609/370 μm`, CO rotational, gas-grain, and high-$T$ cooling
//!      solved via bracketed bisection for $T_{\rm gas}(A_V)$ vs. Hollenbach+91 $T_{\rm dust}(A_V)$.
//!    - Metallicity- and radiation-dependent CO-to-$\mathrm{H_2}$ conversion factor $\alpha_{\rm CO}$
//!      (Bolatto, Wolfire & Leroy 2013; Wolfire, Hollenbach & McKee 2010).
//! 2. **Non-LTE Escape-Probability LVG Molecular Excitation Solver (`RADEX`-style, van der Tak+07)**:
//!    - Exact statistical equilibrium over CO rotational levels $J = 0 \dots 10$ ($B_0 = 57.636$ GHz,
//!      $\nu_{J,J-1} \approx 115.271\,J$ GHz, electric-dipole Einstein $A_{J,J-1}$ coefficients)
//!      with LVG escape probability $\beta(\tau) = (1 - e^{-\tau})/\tau$ and CMB background $T_{\rm CMB}(z)$.
//!    - Full CO SLED ($J=1\text{–}0$ through $10\text{–}9$) in both $I_{\rm CO}$ ($\mathrm{W\,m^{-2}\,sr^{-1}}$)
//!      and $T_R$ (K), plus critical-density diagnostics `HCN(1-0)/CO(1-0)`, `HCO+(1-0)/HCN(1-0)`,
//!      `[C II] 158 μm / FIR`, and `[O I] 63 μm / [C II] 158 μm`.
//! 3. **5 Curated ALMA / Herschel / JWST Benchmarks** (`orion_bar_pdr`, `milky_way_gmc`,
//!    `m82_starburst`, `arp220_ulirg`, `low_z_dwarf_lmc`) and RFC-4180 CSV, ApJ `deluxetable*`
//!    LaTeX, and ADS BibTeX exporters.

use serde::{Deserialize, Serialize};
use std::f64::consts::PI;
use std::sync::OnceLock;
use std::time::Instant;

/// Number of depth slabs spanning $A_V \in [0.01, 20.0]$ mag.
pub const PDR_N_SLABS: usize = 80;
/// Minimum visual extinction (mag).
pub const PDR_AV_MIN: f64 = 0.01;
/// Maximum visual extinction (mag).
pub const PDR_AV_MAX: f64 = 20.0;
/// Number of CO rotational levels solved ($J = 0, 1, \dots, 10$).
pub const CO_N_LEVELS: usize = 11;
/// Number of CO rotational transitions ($J = 1\text{–}0 \dots 10\text{–}9$).
pub const CO_N_TRANSITIONS: usize = 10;
/// $^{12}\mathrm{C}^{16}\mathrm{O}$ rotational constant $B_0$ in GHz.
pub const CO_B0_GHZ: f64 = 57.635_968;
/// $^{12}\mathrm{C}^{16}\mathrm{O}$ centrifugal distortion constant $D_0$ in GHz.
pub const CO_D0_GHZ: f64 = 1.835_05e-4;
/// $^{12}\mathrm{C}^{16}\mathrm{O}$ permanent electric dipole moment in Debye.
pub const CO_DIPOLE_DEBYE: f64 = 0.1098;
/// Canonical Milky Way GMC CO-to-$\mathrm{H_2}$ conversion factor $\alpha_{\rm CO,MW}$
/// in $M_\odot\,(\mathrm{K\,km\,s^{-1}\,pc^2})^{-1}$ (Bolatto, Wolfire & Leroy 2013).
pub const ALPHA_CO_MW_FIDUCIAL: f64 = 4.3;
/// Present-day CMB monopole temperature (K).
pub const T_CMB_Z0_K: f64 = 2.7255;

// Fundamental physical constants (CGS)
const H_PLANCK_CGS: f64 = 6.626_070_15e-27;
const K_BOLTZ_CGS: f64 = 1.380_649e-16;
const C_LIGHT_CGS: f64 = 2.997_924_58e10;
const EV_TO_ERG: f64 = 1.602_176_634e-12;
const NH_PER_AV_SOLAR: f64 = 1.87e21;
const HABING_FUV_CGS: f64 = 1.6e-3;
const SOLAR_CARBON_ABUND: f64 = 1.4e-4;
const SOLAR_OXYGEN_ABUND: f64 = 3.2e-4;
const SOLAR_SULFUR_ABUND: f64 = 1.4e-5;

/// Curated ALMA / Herschel / JWST astrochemical benchmark environments.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum PdrPreset {
    #[default]
    OrionBarPdr,
    MilkyWayGmc,
    M82Starburst,
    Arp220Ulirg,
    LowZDwarfLmc,
}

impl PdrPreset {
    pub const ALL: [PdrPreset; 5] = [
        PdrPreset::OrionBarPdr,
        PdrPreset::MilkyWayGmc,
        PdrPreset::M82Starburst,
        PdrPreset::Arp220Ulirg,
        PdrPreset::LowZDwarfLmc,
    ];

    pub fn id(self) -> &'static str {
        match self {
            PdrPreset::OrionBarPdr => "orion_bar_pdr",
            PdrPreset::MilkyWayGmc => "milky_way_gmc",
            PdrPreset::M82Starburst => "m82_starburst",
            PdrPreset::Arp220Ulirg => "arp220_ulirg",
            PdrPreset::LowZDwarfLmc => "low_z_dwarf_lmc",
        }
    }

    pub fn from_name(raw: &str) -> Option<Self> {
        let key = raw.trim().to_ascii_lowercase();
        match key.as_str() {
            "orion_bar_pdr" | "orion_bar" | "orion" => Some(PdrPreset::OrionBarPdr),
            "milky_way_gmc" | "mw_gmc" | "gmc" | "milky_way" => Some(PdrPreset::MilkyWayGmc),
            "m82_starburst" | "m82" | "starburst" => Some(PdrPreset::M82Starburst),
            "arp220_ulirg" | "arp220" | "ulirg" | "xdr" => Some(PdrPreset::Arp220Ulirg),
            "low_z_dwarf_lmc" | "low_z_dwarf" | "lmc" | "smc" | "dwarf" => {
                Some(PdrPreset::LowZDwarfLmc)
            }
            _ => None,
        }
    }

    pub fn spec(self) -> PdrPresetSpec {
        match self {
            PdrPreset::OrionBarPdr => PdrPresetSpec {
                id: self.id().to_string(),
                name: "Orion Bar PDR (JWST ERS / Herschel)".to_string(),
                short_label: "Orion Bar PDR".to_string(),
                regime: "Dense FUV PDR".to_string(),
                log10_nh_cm3: 4.7,
                log10_g0: 4.5,
                metallicity_zsun: 1.0,
                log10_zeta_cr_s_inv: -16.5,
                xray_flux_cgs: 0.0,
                delta_v_kms: 2.5,
                redshift: 0.0,
                observatories: "JWST NIRCam/MIRI, Herschel PACS/SPIRE, ALMA".to_string(),
                reference: "Peeters et al. (2024, A&A 685, A74); Habart et al. (2024)".to_string(),
                notes: "Archetypal edge-on photodissociation front illuminated by Trapezium O6V star theta1 Ori C; sharp H/H2 and C+/C0/CO stratification.".to_string(),
            },
            PdrPreset::MilkyWayGmc => PdrPresetSpec {
                id: self.id().to_string(),
                name: "Milky Way Quiescent GMC".to_string(),
                short_label: "Milky Way GMC".to_string(),
                regime: "Quiescent Cold GMC".to_string(),
                log10_nh_cm3: 2.8,
                log10_g0: 0.7,
                metallicity_zsun: 1.0,
                log10_zeta_cr_s_inv: -16.5,
                xray_flux_cgs: 0.0,
                delta_v_kms: 3.0,
                redshift: 0.0,
                observatories: "FCRAO, Herschel, Planck, ALMA".to_string(),
                reference: "Bolatto, Wolfire & Leroy (2013, ARA&A 51, 207); Fixsen et al. (1999)".to_string(),
                notes: "Canonical Galactic giant molecular cloud with cold CO SLED peaking at J = 2-3 and standard alpha-CO ~ 4.3 Msun (K km s^-1 pc^2)^-1.".to_string(),
            },
            PdrPreset::M82Starburst => PdrPresetSpec {
                id: self.id().to_string(),
                name: "M82 Nuclear Starburst".to_string(),
                short_label: "M82 Starburst".to_string(),
                regime: "CR-Heated Starburst PDR".to_string(),
                log10_nh_cm3: 4.0,
                log10_g0: 3.5,
                metallicity_zsun: 1.2,
                log10_zeta_cr_s_inv: -14.5,
                xray_flux_cgs: 0.5,
                delta_v_kms: 12.0,
                redshift: 0.0007,
                observatories: "Herschel SPIRE FTS, ALMA, NOEMA".to_string(),
                reference: "Kamenetzky et al. (2012, ApJ 753, 70); Panuzzo et al. (2010)".to_string(),
                notes: "Elevated cosmic-ray ionization rate (10^-14.5 s^-1) warms molecular cores and drives warm CO SLED peaking at J = 5-6.".to_string(),
            },
            PdrPreset::Arp220Ulirg => PdrPresetSpec {
                id: self.id().to_string(),
                name: "Arp 220 ULIRG / XDR Core".to_string(),
                short_label: "Arp 220 ULIRG / XDR".to_string(),
                regime: "Compact XDR / ULIRG".to_string(),
                log10_nh_cm3: 5.2,
                log10_g0: 4.8,
                metallicity_zsun: 1.5,
                log10_zeta_cr_s_inv: -14.0,
                xray_flux_cgs: 25.0,
                delta_v_kms: 25.0,
                redshift: 0.0181,
                observatories: "Herschel SPIRE/PACS, ALMA Band 3-9".to_string(),
                reference: "Rangwala et al. (2011, ApJ 743, 94); Meijerink & Spaans (2005)".to_string(),
                notes: "Intense hard X-ray flux penetrates past Av > 10 mag, sustaining warm dense gas, extreme high-J CO SLED (Jpeak >= 7), deep [C II]/FIR deficit, and high HCN/CO.".to_string(),
            },
            PdrPreset::LowZDwarfLmc => PdrPresetSpec {
                id: self.id().to_string(),
                name: "Low-Metallicity Dwarf (LMC/SMC-like)".to_string(),
                short_label: "Low-Z Dwarf (0.2 Zsun)".to_string(),
                regime: "CO-Dark Low-Z PDR".to_string(),
                log10_nh_cm3: 3.0,
                log10_g0: 2.0,
                metallicity_zsun: 0.2,
                log10_zeta_cr_s_inv: -16.0,
                xray_flux_cgs: 0.0,
                delta_v_kms: 3.5,
                redshift: 0.0,
                observatories: "Herschel DGS, SOFIA GREAT, ALMA".to_string(),
                reference: "Madden et al. (2020, A&A 643, A141); Wolfire et al. (2010)".to_string(),
                notes: "Reduced dust shielding pushes CO deep into the cloud while H2 self-shields early, creating > 50% CO-dark H2, alpha-CO > 15, and luminous [C II]/CO.".to_string(),
            },
        }
    }
}

/// Curated benchmark preset metadata.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdrPresetSpec {
    pub id: String,
    pub name: String,
    pub short_label: String,
    pub regime: String,
    pub log10_nh_cm3: f64,
    pub log10_g0: f64,
    pub metallicity_zsun: f64,
    pub log10_zeta_cr_s_inv: f64,
    pub xray_flux_cgs: f64,
    pub delta_v_kms: f64,
    pub redshift: f64,
    pub observatories: String,
    pub reference: String,
    pub notes: String,
}

/// Input parameters for a PDR/XDR astrochemistry & non-LTE LVG CO SLED calculation.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdrAstrochemRequest {
    pub preset: PdrPreset,
    pub log10_nh_cm3: f64,
    pub log10_g0: f64,
    pub metallicity_zsun: f64,
    pub log10_zeta_cr_s_inv: f64,
    pub xray_flux_cgs: f64,
    pub delta_v_kms: f64,
    pub redshift: f64,
}

impl Default for PdrAstrochemRequest {
    fn default() -> Self {
        Self::from_preset(PdrPreset::OrionBarPdr)
    }
}

impl PdrAstrochemRequest {
    pub fn from_preset(preset: PdrPreset) -> Self {
        let s = preset.spec();
        Self {
            preset,
            log10_nh_cm3: s.log10_nh_cm3,
            log10_g0: s.log10_g0,
            metallicity_zsun: s.metallicity_zsun,
            log10_zeta_cr_s_inv: s.log10_zeta_cr_s_inv,
            xray_flux_cgs: s.xray_flux_cgs,
            delta_v_kms: s.delta_v_kms,
            redshift: s.redshift,
        }
    }

    pub fn sanitized(self) -> Self {
        let clamp = |v: f64, lo: f64, hi: f64, fallback: f64| -> f64 {
            if v.is_finite() {
                v.clamp(lo, hi)
            } else {
                fallback
            }
        };
        let def = Self::from_preset(self.preset);
        Self {
            preset: self.preset,
            log10_nh_cm3: clamp(self.log10_nh_cm3, 1.0, 7.0, def.log10_nh_cm3),
            log10_g0: clamp(self.log10_g0, 0.0, 6.0, def.log10_g0),
            metallicity_zsun: clamp(self.metallicity_zsun, 0.05, 3.0, def.metallicity_zsun),
            log10_zeta_cr_s_inv: clamp(
                self.log10_zeta_cr_s_inv,
                -17.5,
                -13.0,
                def.log10_zeta_cr_s_inv,
            ),
            xray_flux_cgs: clamp(self.xray_flux_cgs, 0.0, 100.0, def.xray_flux_cgs),
            delta_v_kms: clamp(self.delta_v_kms, 0.5, 50.0, def.delta_v_kms),
            redshift: clamp(self.redshift, 0.0, 7.0, def.redshift),
        }
    }
}

/// Depth-stratified PDR/XDR slab sample at visual extinction $A_V$.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdrDepthSlab {
    pub av_mag: f64,
    pub nh_col_cm2: f64,
    pub nh2_col_cm2: f64,
    pub nco_col_cm2: f64,
    /// Atomic H fraction $x(\mathrm{H\,I}) = n(\mathrm{H^0})/n_{\rm H}$.
    pub x_hi: f64,
    /// Molecular H2 mass fraction $2 n(\mathrm{H_2}) / n_{\rm H} \in [0, 1]$.
    pub f_h2: f64,
    /// Fraction of gas-phase carbon in $\mathrm{C^+}$ ($n(\mathrm{C^+}) / n_{\rm C,tot}$).
    pub f_cplus: f64,
    /// Fraction of gas-phase carbon in neutral $\mathrm{C^0}$.
    pub f_c0: f64,
    /// Fraction of gas-phase carbon locked in $\mathrm{CO}$.
    pub f_co: f64,
    /// Fraction of gas-phase oxygen in atomic $\mathrm{O^0}$.
    pub f_o0: f64,
    /// Fraction of gas-phase oxygen in $\mathrm{OH / H_2O / O_2}$.
    pub f_h2o_oh: f64,
    /// Electron fraction $x_e = n_e / n_{\rm H}$.
    pub x_e: f64,
    /// True inside the CO-dark molecular gas layer ($f_{\rm H_2} \ge 0.5$ and $f_{\rm CO} < 0.5$).
    pub is_co_dark: bool,
    /// Equilibrium gas kinetic temperature $T_{\rm gas}$ (K).
    pub t_gas_k: f64,
    /// Equilibrium dust grain temperature $T_{\rm dust}$ (K).
    pub t_dust_k: f64,
    /// Photoelectric heating rate $\Gamma_{\rm PE}$ ($\mathrm{erg\,cm^{-3}\,s^{-1}}$).
    pub gamma_pe_cgs: f64,
    /// Cosmic-ray heating rate $\Gamma_{\rm CR}$ ($\mathrm{erg\,cm^{-3}\,s^{-1}}$).
    pub gamma_cr_cgs: f64,
    /// X-ray Coulomb heating rate $\Gamma_X$ ($\mathrm{erg\,cm^{-3}\,s^{-1}}$).
    pub gamma_xray_cgs: f64,
    /// Total gas cooling rate $\Lambda_{\rm tot}$ ($\mathrm{erg\,cm^{-3}\,s^{-1}}$).
    pub lambda_tot_cgs: f64,
    /// `[C II] 158 μm` volume cooling rate ($\mathrm{erg\,cm^{-3}\,s^{-1}}$).
    pub cool_cii_cgs: f64,
    /// `[O I] 63 + 145 μm` volume cooling rate ($\mathrm{erg\,cm^{-3}\,s^{-1}}$).
    pub cool_oi_cgs: f64,
    /// `[C I] 609 + 370 μm` volume cooling rate ($\mathrm{erg\,cm^{-3}\,s^{-1}}$).
    pub cool_ci_cgs: f64,
    /// CO rotational line volume cooling rate ($\mathrm{erg\,cm^{-3}\,s^{-1}}$).
    pub cool_co_cgs: f64,
}

/// Non-LTE LVG rotational transition point in the CO SLED ($J = 1\text{–}0 \dots 10\text{–}9$).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CoSledTransition {
    pub j_upper: u8,
    pub label: String,
    pub freq_ghz: f64,
    pub e_upper_k: f64,
    pub einstein_a_s_inv: f64,
    pub tau: f64,
    pub beta_esc: f64,
    pub t_ex_k: f64,
    pub t_r_k: f64,
    pub intensity_w_m2_sr: f64,
    pub flux_norm_to_10: f64,
    pub flux_norm_to_peak: f64,
}

/// Reference normalized CO SLED template for overlay comparison.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CoSledTemplate {
    pub id: String,
    pub label: String,
    pub j_peak: u8,
    pub norm_flux_to_peak: Vec<f64>,
    pub norm_flux_to_10: Vec<f64>,
}

/// Empirical galaxy / PDR observation point for ALMA / Herschel diagnostic planes.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdrObsBenchmarkPoint {
    pub name: String,
    pub category: String,
    pub log10_g0_over_n: f64,
    pub log10_cii_over_fir: f64,
    pub oi63_over_cii158: f64,
    pub hcn_over_co: f64,
    pub hcop_over_hcn: f64,
    pub alpha_co: f64,
    pub reference: String,
}

/// 5-environment benchmark scorecard row computed by the live Rust engine.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdrBenchmarkRow {
    pub preset_id: String,
    pub name: String,
    pub regime: String,
    pub log10_nh_cm3: f64,
    pub log10_g0: f64,
    pub metallicity_zsun: f64,
    pub xray_flux_cgs: f64,
    pub av_h2_mag: f64,
    pub av_co_mag: f64,
    pub co_dark_h2_fraction: f64,
    pub alpha_co: f64,
    pub co_j_peak: u8,
    pub t_gas_surface_k: f64,
    pub t_gas_av10_k: f64,
    pub log10_cii_over_fir: f64,
    pub oi63_over_cii158: f64,
    pub hcn_over_co: f64,
    pub hcop_over_hcn: f64,
    pub reference: String,
}

/// ADS BibTeX citation record.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdrBibtexRef {
    pub key: String,
    pub citation: String,
    pub bibtex: String,
}

/// Benchmarks bundle served by `GET /api/pdr/benchmarks`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdrBenchmarksBundle {
    pub presets: Vec<PdrPresetSpec>,
    pub obs_benchmarks: Vec<PdrObsBenchmarkPoint>,
    pub sled_templates: Vec<CoSledTemplate>,
    pub bibtex_refs: Vec<PdrBibtexRef>,
}

/// Full output payload of `analyze_pdr_astrochem`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdrAstrochemResult {
    pub preset_id: String,
    pub preset_name: String,
    pub regime_classification: String,
    pub log10_nh_cm3: f64,
    pub log10_g0: f64,
    pub metallicity_zsun: f64,
    pub log10_zeta_cr_s_inv: f64,
    pub xray_flux_cgs: f64,
    pub delta_v_kms: f64,
    pub redshift: f64,
    pub t_cmb_k: f64,
    pub log10_g0_over_n: f64,
    /// Visual extinction where $f_{\rm H_2} = 0.5$ (mag).
    pub av_h2_transition_mag: f64,
    /// Visual extinction where $f_{\rm CO} = 0.5$ (mag).
    pub av_co_transition_mag: f64,
    /// Width of CO-dark molecular layer $\Delta A_V = \max(0, A_V(\mathrm{CO}) - A_V(\mathrm{H_2}))$.
    pub av_co_dark_width_mag: f64,
    /// Fraction of molecular $\mathrm{H_2}$ mass residing in the CO-dark layer $\in [0, 1]$.
    pub co_dark_h2_fraction: f64,
    /// CO-to-$\mathrm{H_2}$ conversion factor $\alpha_{\rm CO}$ in $M_\odot\,(\mathrm{K\,km\,s^{-1}\,pc^2})^{-1}$.
    pub alpha_co: f64,
    /// Equivalent $X_{\rm CO} = N(\mathrm{H_2}) / W_{\rm CO}$ in $10^{20}\text{ cm}^{-2}\,(\mathrm{K\,km\,s^{-1}})^{-1}$.
    pub x_co_1e20: f64,
    /// Gas kinetic temperature at surface slab ($A_V = 0.01$ mag, K).
    pub t_gas_surface_k: f64,
    /// Gas kinetic temperature at $A_V = 10$ mag (K).
    pub t_gas_av10_k: f64,
    /// Dust temperature at surface slab (K).
    pub t_dust_surface_k: f64,
    /// Characteristic CO-weighted molecular kinetic temperature used in LVG (K).
    pub t_mol_lvg_k: f64,
    /// Characteristic $\mathrm{H_2}$ collider density in the CO-emitting zone ($\mathrm{cm^{-3}}$).
    pub n_h2_lvg_cm3: f64,
    /// CO rotational transition $J_{\rm upper}$ at SLED flux maximum ($1 \dots 10$).
    pub co_j_peak: u8,
    /// `[C II] 158 μm / FIR` luminosity ratio.
    pub cii_over_fir: f64,
    /// $\log_{10}(\mathrm{[C\,II]\,158\,\mu m / FIR})$.
    pub log10_cii_over_fir: f64,
    /// `[O I] 63 μm / [C II] 158 μm` line intensity ratio.
    pub oi63_over_cii158: f64,
    /// `[O I] 145 μm / [O I] 63 μm` fine-structure ratio.
    pub oi145_over_oi63: f64,
    /// `[C I] 609 μm / CO(1-0)` line ratio.
    pub ci609_over_co10: f64,
    /// `HCN(1-0) / CO(1-0)` dense-gas tracer intensity ratio.
    pub hcn_over_co: f64,
    /// `HCO+(1-0) / HCN(1-0)` PDR vs. XDR ionization discriminator.
    pub hcop_over_hcn: f64,
    /// `CO(7-6) / CO(1-0)` high-$J$ excitation ratio.
    pub co76_over_co10: f64,
    /// 80 depth-stratified PDR/XDR slabs.
    pub slabs: Vec<PdrDepthSlab>,
    /// 10 Non-LTE LVG CO SLED transitions ($J=1\text{–}0 \dots 10\text{–}9$).
    pub co_sled: Vec<CoSledTransition>,
    /// Reference CO SLED templates (Milky Way GMC, M82, Arp 220).
    pub sled_templates: Vec<CoSledTemplate>,
    /// Empirical ALMA / Herschel galaxy & PDR benchmark points.
    pub obs_benchmarks: Vec<PdrObsBenchmarkPoint>,
    /// 5-environment benchmark scorecard.
    pub benchmark_scorecard: Vec<PdrBenchmarkRow>,
    pub elapsed_ms: f64,
}

/// Draine & Bertoldi (1996, ApJ 468, 269, Eq. 37) $\mathrm{H_2}$ Lyman-Werner self-shielding
/// factor $f_{\rm shield}(N_{\rm H_2}, b)$.
pub fn draine_bertoldi_h2_shielding(nh2_cm2: f64, b_kms: f64) -> f64 {
    let nh2 = nh2_cm2.max(0.0);
    let b5 = b_kms.clamp(0.5, 50.0);
    let x = nh2 / 5.0e14;
    let sqrt_1px = (1.0 + x).sqrt();
    let term1 = 0.965 / (1.0 + x / b5).powi(2);
    let term2 = (0.035 / sqrt_1px) * (-8.5e-4 * sqrt_1px).exp();
    (term1 + term2).clamp(1.0e-10, 1.0)
}

/// Visser, van Dishoeck & Black (2009, A&A 503, 323) analytic parameterization of CO
/// self-shielding and $\mathrm{H_2}$ mutual line-overlap cross-shielding $\Theta_{\rm CO}$.
pub fn visser09_co_shielding(nco_cm2: f64, nh2_cm2: f64) -> f64 {
    let nco = nco_cm2.max(0.0);
    let nh2 = nh2_cm2.max(0.0);
    let theta_self = (1.0 + nco / 1.5e15).powf(-0.68);
    let theta_h2 = (1.0 + nh2 / 1.2e20).powf(-0.48);
    (theta_self * theta_h2).clamp(1.0e-7, 1.0)
}

/// Exact $^{12}\mathrm{C}^{16}\mathrm{O}$ rotational transition frequency $\nu_{J,J-1}$ in GHz.
pub fn co_transition_freq_ghz(j_upper: u8) -> f64 {
    let j = f64::from(j_upper.max(1));
    2.0 * CO_B0_GHZ * j - 4.0 * CO_D0_GHZ * j.powi(3)
}

/// Exact $^{12}\mathrm{C}^{16}\mathrm{O}$ upper-level energy $E_J / k_B$ in K.
pub fn co_level_energy_k(j: u8) -> f64 {
    let jf = f64::from(j);
    let freq_b0_hz = CO_B0_GHZ * 1.0e9;
    let b0_k = H_PLANCK_CGS * freq_b0_hz / K_BOLTZ_CGS;
    let d0_k = H_PLANCK_CGS * (CO_D0_GHZ * 1.0e9) / K_BOLTZ_CGS;
    let jj1 = jf * (jf + 1.0);
    b0_k * jj1 - d0_k * jj1 * jj1
}

/// Electric-dipole Einstein spontaneous emission coefficient $A_{J,J-1}$ ($\mathrm{s^{-1}}$) for CO.
pub fn co_einstein_a_s_inv(j_upper: u8) -> f64 {
    let j = f64::from(j_upper.max(1));
    let nu_hz = co_transition_freq_ghz(j_upper) * 1.0e9;
    let mu_esu_cm = CO_DIPOLE_DEBYE * 1.0e-18;
    let pre = 64.0 * PI.powi(4) * nu_hz.powi(3) / (3.0 * H_PLANCK_CGS * C_LIGHT_CGS.powi(3));
    pre * mu_esu_cm * mu_esu_cm * (j / (2.0 * j + 1.0))
}

/// LVG slab escape probability $\beta(\tau) = (1 - e^{-\tau}) / \tau$ with smooth Taylor limit.
pub fn lvg_escape_probability(tau: f64) -> f64 {
    if !tau.is_finite() {
        return 1.0;
    }
    if tau.abs() < 1.0e-4 {
        return (1.0 - 0.5 * tau + tau * tau / 6.0).clamp(1.0e-6, 10.0);
    }
    if tau > 100.0 {
        return 1.0 / tau;
    }
    if tau < -30.0 {
        return 10.0;
    }
    ((1.0 - (-tau).exp()) / tau).clamp(1.0e-8, 10.0)
}

/// Planck radiation temperature $J_\nu(T) = (h\nu / k_B) / (\exp(h\nu / (k_B T)) - 1)$ in K.
#[cfg(test)]
fn radiation_temp_k(nu_hz: f64, temp_k: f64) -> f64 {
    let t_nu = H_PLANCK_CGS * nu_hz / K_BOLTZ_CGS;
    let t = temp_k.max(0.5);
    let x = (t_nu / t).clamp(1.0e-6, 500.0);
    t_nu / x.exp_m1()
}

/// Bakes & Tielens (1994, ApJ 427, 822) grain photoelectric heating efficiency $\varepsilon_{\rm PE}$.
pub fn bakes_tielens_pe_efficiency(g0_eff: f64, temp_k: f64, n_e_cm3: f64) -> f64 {
    let ne = n_e_cm3.max(1.0e-7);
    let t = temp_k.clamp(5.0, 2.0e4);
    let gamma = (g0_eff.max(0.0) * t.sqrt() / ne).clamp(0.0, 1.0e11);
    let eps1 = 4.87e-2 / (1.0 + 4.0e-3 * gamma.powf(0.73));
    let eps2 = 3.65e-2 * (t / 1.0e4).powf(0.7) / (1.0 + 2.0e-4 * gamma);
    (eps1 + eps2).clamp(1.0e-5, 0.085)
}

/// Hollenbach, Takahashi & Tielens (1991) depth-dependent dust grain temperature $T_{\rm dust}(A_V)$.
pub fn dust_temperature_k(g0: f64, av_mag: f64, xray_flux_cgs: f64, t_cmb_k: f64) -> f64 {
    let g_eff = g0.max(0.1);
    let t_uv = 12.2 * g_eff.powf(0.20) * (-0.34 * av_mag).exp();
    let t_fir = 8.4 * g_eff.powf(0.18) * (1.0 + 0.10 * av_mag).powf(-0.14);
    let t_x = if xray_flux_cgs > 0.0 {
        11.0 * xray_flux_cgs.powf(0.20) * (1.0 + 0.08 * av_mag).powf(-0.12)
    } else {
        0.0
    };
    let t5 = t_uv.powi(5) + t_fir.powi(5) + t_x.powi(5) + t_cmb_k.powi(5);
    t5.powf(0.2).max(t_cmb_k)
}

/// Local X-ray energy deposition rate per H nucleus $H_X$ ($\mathrm{erg\,s^{-1}}$) following
/// Maloney, Hollenbach & Tielens (1996, ApJ 466, 561, Eq. 4) and Meijerink & Spaans (2005).
fn xray_energy_deposition_erg_s(xray_flux_cgs: f64, nh_col_cm2: f64) -> f64 {
    if xray_flux_cgs <= 0.0 {
        return 0.0;
    }
    let n22 = (nh_col_cm2 / 1.0e22).max(0.05);
    // Maloney+96 spectrum-averaged cross section sigma_eff(N22=1) ~ 2.2e-24 cm^2 (1-10 keV)
    2.2e-24 * xray_flux_cgs * n22.powf(-0.90) * (-n22 / 30.0).exp()
}

/// Thermal balance terms at a single PDR/XDR slab for candidate kinetic temperature `temp_k`.
#[allow(clippy::too_many_arguments)]
struct SlabThermalEval {
    gamma_pe: f64,
    gamma_cr: f64,
    gamma_xray: f64,
    gamma_tot: f64,
    cool_cii: f64,
    cool_oi63: f64,
    cool_oi145: f64,
    cool_oi: f64,
    cool_ci609: f64,
    #[allow(dead_code)]
    cool_ci370: f64,
    cool_ci: f64,
    cool_co: f64,
    lambda_tot: f64,
}

/// Solve steady-state statistical equilibrium for a 3-level fine-structure triplet
/// (levels `0` = ground, `1` = first excited, `2` = second excited) with radiative
/// transitions `1 -> 0` (`a10_eff`) and `2 -> 1` (`a21_eff`) and detailed-balance
/// collisional coupling.
///
/// Returns `(f0, f1, f2)` strictly satisfying `f0 + f1 + f2 == 1.0` with
/// `f0, f1, f2 >= 0.0` across all `(n, T)`, reproducing the exact 3-level Boltzmann
/// partition function $Z_{\mathrm{LTE}} = 1 + (g_1/g_0) e^{-E_1/T} + (g_2/g_0) e^{-E_2/T}$
/// at high density and including radiative cascade `2 -> 1 -> 0` at low density.
#[allow(clippy::too_many_arguments)]
fn solve_3level_populations(
    g0: f64,
    g1: f64,
    g2: f64,
    e1_k: f64,
    e2_k: f64,
    a10_eff: f64,
    a21_eff: f64,
    r_coll: f64,
    temp_k: f64,
) -> (f64, f64, f64) {
    let t = temp_k.max(1.0);
    let r = r_coll.max(0.0);
    let a10 = a10_eff.max(0.0);
    let a21 = a21_eff.max(0.0);

    let inv_t = 1.0 / t;
    let e1 = (-e1_k * inv_t).exp();
    let e21 = (-(e2_k - e1_k) * inv_t).exp();
    let e2 = e1 * e21;

    let c10 = r;
    let c20 = r;
    let c21 = r;
    let c01 = (g1 / g0) * e1 * c10;
    let c02 = (g2 / g0) * e2 * c20;
    let c12 = (g2 / g1) * e21 * c21;

    // Steady-state balance for u1 = f1/f0, u2 = f2/f0:
    //   (a10 + c10 + c12) u1 - (a21 + c21) u2 = c01
    //   -c12 u1 + (a21 + c21 + c20) u2        = c02
    let d1 = a10 + c10 + c12;
    let d2 = a21 + c21 + c20;
    let r21 = a21 + c21;
    // Exact positive determinant without subtraction cancellation:
    // d1 * d2 - r21 * c12 = (a10 + c10) * d2 + c12 * c20
    let det = (a10 + c10) * d2 + c12 * c20;
    if det <= 0.0 || !det.is_finite() {
        return (1.0, 0.0, 0.0);
    }

    let u1 = (c01 * d2 + r21 * c02) / det;
    let u2 = (d1 * c02 + c12 * c01) / det;
    let z_eff = 1.0 + u1 + u2;
    (1.0 / z_eff, u1 / z_eff, u2 / z_eff)
}

/// Precomputed temperature-invariant terms for a single PDR/XDR slab, hoisted out of the
/// 44-iteration thermal-equilibrium bisection loop.
struct SlabThermalContext {
    t_dust_k: f64,
    n_e: f64,
    inv_n_e: f64,
    n_h2: f64,
    n_hi: f64,
    g_eff: f64,
    gamma_pe_pref: f64,
    gamma_h2: f64,
    gamma_cr: f64,
    gamma_xray: f64,
    gas_grain_coeff: f64,
    a_cii_beta: f64,
    cii_cool_pref: f64,
    a_oi63_beta: f64,
    oi63_cool_pref: f64,
    oi145_cool_pref: f64,
    n_oi_coll: f64,
    ci609_cool_pref: f64,
    ci370_cool_pref: f64,
    n_ci_coll: f64,
    co_cool_pref: f64,
    h2_rot_pref: f64,
    lya_pref: f64,
    oi6300_pref: f64,
}

impl SlabThermalContext {
    const DE_CII: f64 = 91.2 * K_BOLTZ_CGS;
    const A_CII: f64 = 2.29e-6;
    const DE_OI63: f64 = 227.7 * K_BOLTZ_CGS;
    const A_OI63: f64 = 8.91e-5;
    const DE_OI145: f64 = 98.9 * K_BOLTZ_CGS;
    const A_OI145: f64 = 1.75e-5;
    const DE_CI609: f64 = 23.6 * K_BOLTZ_CGS;
    const A_CI609: f64 = 7.93e-8;
    const DE_CI370: f64 = 38.9 * K_BOLTZ_CGS;
    const A_CI370: f64 = 2.65e-7;

    #[allow(clippy::too_many_arguments)]
    fn new(
        t_dust_k: f64,
        n_h: f64,
        g0: f64,
        z_sun: f64,
        zeta_cr: f64,
        hx_erg_s: f64,
        av_mag: f64,
        nh_col_cm2: f64,
        nco_col_cm2: f64,
        delta_v_kms: f64,
        f_h2: f64,
        f_cplus: f64,
        f_c0: f64,
        f_co: f64,
        f_o0: f64,
        x_e: f64,
    ) -> Self {
        let n_e = (x_e * n_h).max(1.0e-7);
        let inv_n_e = 1.0 / n_e;
        let n_h2 = 0.5 * f_h2 * n_h;
        let n_hi = (1.0 - f_h2) * n_h;
        let g_eff = g0 * (-1.8 * av_mag).exp();
        let gamma_pe_pref = 1.3e-24 * g_eff * n_h * z_sun;

        let n_crit_h2_vib = 5.0e4;
        let gamma_h2 = 2.0e-26
            * g0
            * (-2.2 * av_mag).exp()
            * f_h2
            * n_h
            * (n_h / (n_h + n_crit_h2_vib));
        let gamma_cr = zeta_cr * n_h * (20.0 * EV_TO_ERG);
        let xe_pow045 = x_e.powf(0.45);
        let eta_x = 0.14 + 0.72 * (xe_pow045 / (xe_pow045 + 0.10));
        let gamma_xray = eta_x * n_h * hx_erg_s;
        let gas_grain_coeff = 1.2e-33 * n_h * n_h * z_sun;

        let x_c_tot = SOLAR_CARBON_ABUND * z_sun;
        let x_o_tot = SOLAR_OXYGEN_ABUND * z_sun;
        let n_cplus = x_c_tot * f_cplus * n_h;
        let n_c0 = x_c_tot * f_c0 * n_h;
        let n_co = x_c_tot * f_co * n_h;
        let n_o0 = x_o_tot * f_o0 * n_h;
        let inv_dv = 1.0 / delta_v_kms.max(0.5);

        let tau_cii = (1.5e-18 * x_c_tot * f_cplus * nh_col_cm2 * inv_dv).min(30.0);
        let beta_cii = lvg_escape_probability(tau_cii);
        let a_cii_beta = Self::A_CII * beta_cii;
        let cii_cool_pref = n_cplus * a_cii_beta * Self::DE_CII;

        let tau_oi63 = (2.8e-18 * x_o_tot * f_o0 * nh_col_cm2 * inv_dv).min(60.0);
        let beta_oi63 = lvg_escape_probability(tau_oi63);
        let a_oi63_beta = Self::A_OI63 * beta_oi63;
        let oi63_cool_pref = n_o0 * a_oi63_beta * Self::DE_OI63;
        let oi145_cool_pref = n_o0 * Self::A_OI145 * Self::DE_OI145;
        let n_oi_coll = n_hi + 0.55 * n_h2;

        let ci609_cool_pref = n_c0 * Self::A_CI609 * Self::DE_CI609;
        let ci370_cool_pref = n_c0 * Self::A_CI370 * Self::DE_CI370;
        let n_ci_coll = n_hi + 0.65 * n_h2;

        let nco_dv = (nco_col_cm2 * inv_dv).max(1.0e14);
        let optical_supp = (1.0 + (nco_dv * 1.0e-17).powf(0.55)).recip();
        let co_cool_pref = n_co * n_h2 * optical_supp;

        let h2_rot_pref = n_h2 * n_h / (1.0 + n_h * 1.0e-5);
        let lya_pref = 7.5e-19 * n_hi * n_e;
        let oi6300_pref = 1.8e-24 * n_o0 * n_e;

        Self {
            t_dust_k,
            n_e,
            inv_n_e,
            n_h2,
            n_hi,
            g_eff,
            gamma_pe_pref,
            gamma_h2,
            gamma_cr,
            gamma_xray,
            gas_grain_coeff,
            a_cii_beta,
            cii_cool_pref,
            a_oi63_beta,
            oi63_cool_pref,
            oi145_cool_pref,
            n_oi_coll,
            ci609_cool_pref,
            ci370_cool_pref,
            n_ci_coll,
            co_cool_pref,
            h2_rot_pref,
            lya_pref,
            oi6300_pref,
        }
    }

    #[cfg(test)]
    #[inline]
    fn eval_at_temp(&self, temp_k: f64) -> SlabThermalEval {
        let t = temp_k.clamp(2.7, 2.0e4);
        self.eval_at_clamped_temp(t, t.ln())
    }

    #[inline]
    fn eval_at_clamped_temp(&self, t: f64, ln_t: f64) -> SlabThermalEval {
        const LN_10: f64 = std::f64::consts::LN_10;
        const TWO_LN_10: f64 = 2.0 * std::f64::consts::LN_10;
        const FOUR_LN_10: f64 = 4.0 * std::f64::consts::LN_10;

        let t_sqrt = t.sqrt();
        let inv_t = 1.0 / t;
        let ln_t100 = ln_t - TWO_LN_10;

        // 1. Photoelectric heating (Bakes & Tielens 1994)
        let (t_pe_sqrt, ln_t_pe_1e4) = if t >= 5.0 {
            (t_sqrt, ln_t - FOUR_LN_10)
        } else {
            (5.0_f64.sqrt(), (5.0e-4_f64).ln())
        };
        let gamma_pe_param = (self.g_eff.max(0.0) * t_pe_sqrt * self.inv_n_e).clamp(0.0, 1.0e11);
        let eps1 = if gamma_pe_param > 0.0 {
            4.87e-2 / (1.0 + 4.0e-3 * gamma_pe_param.powf(0.73))
        } else {
            4.87e-2
        };
        let eps2 = 3.65e-2 * (0.7 * ln_t_pe_1e4).exp() / (1.0 + 2.0e-4 * gamma_pe_param);
        let eps_pe = (eps1 + eps2).clamp(1.0e-5, 0.085);
        let gamma_pe = self.gamma_pe_pref * eps_pe;

        // 5. Gas-grain collisional energy exchange (Hollenbach & McKee 1989)
        let gas_grain = self.gas_grain_coeff * t_sqrt * (t - self.t_dust_k);
        let gamma_grain = (-gas_grain).max(0.0);
        let cool_grain = gas_grain.max(0.0);

        let gamma_tot = gamma_pe + self.gamma_h2 + self.gamma_cr + self.gamma_xray + gamma_grain;

        // 1. [C II] 158 μm fine-structure cooling (shared ln_t100 across all T/100 power laws)
        let k_cii_hi = 8.0e-10 * (0.07 * ln_t100).exp();
        let k_cii_h2 = 4.7e-10 * (0.12 * ln_t100).exp();
        let k_cii_e = 1.4e-7 * (-0.37 * ln_t100).exp();
        let r_coll_cii = k_cii_hi * self.n_hi + k_cii_h2 * self.n_h2 + k_cii_e * self.n_e;
        let exp_cii = (-91.2 * inv_t).exp();
        let f_u_cii = (2.0 * r_coll_cii * exp_cii)
            / (self.a_cii_beta + r_coll_cii * (1.0 + 2.0 * exp_cii)).max(1.0e-30);
        let cool_cii = self.cii_cool_pref * f_u_cii;

        // 2. [O I] 3-level ^3P_{2,1,0} statistical equilibrium
        let r_coll_oi = (9.2e-11 * (0.67 * ln_t100).exp()) * self.n_oi_coll;
        let (_f0_oi, f_u_oi63, f_u_oi145) = solve_3level_populations(
            5.0,
            3.0,
            1.0,
            227.7,
            326.6,
            self.a_oi63_beta,
            Self::A_OI145,
            r_coll_oi,
            t,
        );
        let cool_oi63 = self.oi63_cool_pref * f_u_oi63;
        let cool_oi145 = self.oi145_cool_pref * f_u_oi145;
        let cool_oi = cool_oi63 + cool_oi145;

        // 3. [C I] 3-level ^3P_{0,1,2} statistical equilibrium
        let r_coll_ci = (1.8e-10 * (0.30 * ln_t100).exp()) * self.n_ci_coll;
        let (_f0_ci, f_u_ci1, f_u_ci2) = solve_3level_populations(
            1.0,
            3.0,
            5.0,
            23.6,
            62.5,
            Self::A_CI609,
            Self::A_CI370,
            r_coll_ci,
            t,
        );
        let cool_ci609 = self.ci609_cool_pref * f_u_ci1;
        let cool_ci370 = self.ci370_cool_pref * f_u_ci2;
        let cool_ci = cool_ci609 + cool_ci370;

        // 4. CO rotational cooling (Neufeld & Kaufman 1993 / Hollenbach & McKee 1979)
        let l_co_low = 2.2e-26 * (1.8 * (ln_t - LN_10)).exp() * (-5.5 * inv_t).exp();
        let n_half_co = 3.3e4 * (0.1 * t_sqrt);
        let nh2_over_nhalf = self.n_h2 / n_half_co;
        let l_co_eff = l_co_low / (1.0 + nh2_over_nhalf + 1.5 * nh2_over_nhalf.sqrt());
        let cool_co = self.co_cool_pref * l_co_eff;

        // 5. H2 rovibrational cooling (T > 150 K) + atomic Ly-alpha / metastable cooling (T > 3500 K)
        // Guard against IEEE-754 underflow (exp(-x) == 0 for x > 745) to skip cold-slab subnormal exp().
        const INV_SQRT_1E5: f64 = 0.003_162_277_660_168_379_4;
        let h2_510 = (-510.0 * inv_t).exp();
        let h2_1800 = if t > 2.5 { (-1800.0 * inv_t).exp() } else { 0.0 };
        let cool_h2_rot = self.h2_rot_pref * (3.5e-26 * h2_510 + 2.5e-24 * h2_1800);
        let cool_lya = if t > 160.0 {
            self.lya_pref * (-118_348.0 * inv_t).exp() / (1.0 + t_sqrt * INV_SQRT_1E5)
        } else {
            0.0
        };
        let cool_oi6300 = if t > 31.0 {
            self.oi6300_pref * (-22_800.0 * inv_t).exp()
        } else {
            0.0
        };
        let cool_other = cool_h2_rot + cool_lya + cool_oi6300;

        let lambda_tot = cool_cii + cool_oi + cool_ci + cool_co + cool_other + cool_grain;

        SlabThermalEval {
            gamma_pe,
            gamma_cr: self.gamma_cr,
            gamma_xray: self.gamma_xray,
            gamma_tot,
            cool_cii,
            cool_oi63,
            cool_oi145,
            cool_oi,
            cool_ci609,
            cool_ci370,
            cool_ci,
            cool_co,
            lambda_tot,
        }
    }
}

#[cfg(test)]
#[allow(clippy::too_many_arguments)]
fn eval_slab_thermal(
    temp_k: f64,
    t_dust_k: f64,
    n_h: f64,
    g0: f64,
    z_sun: f64,
    zeta_cr: f64,
    hx_erg_s: f64,
    av_mag: f64,
    nh_col_cm2: f64,
    nco_col_cm2: f64,
    delta_v_kms: f64,
    f_h2: f64,
    f_cplus: f64,
    f_c0: f64,
    f_co: f64,
    f_o0: f64,
    x_e: f64,
) -> SlabThermalEval {
    SlabThermalContext::new(
        t_dust_k,
        n_h,
        g0,
        z_sun,
        zeta_cr,
        hx_erg_s,
        av_mag,
        nh_col_cm2,
        nco_col_cm2,
        delta_v_kms,
        f_h2,
        f_cplus,
        f_c0,
        f_co,
        f_o0,
        x_e,
    )
    .eval_at_temp(temp_k)
}

/// Solve thermal equilibrium $\Gamma(T) = \Lambda(T)$ via bracketed bisection in $\log_{10} T$.
#[allow(clippy::too_many_arguments)]
fn solve_slab_temperature_k(
    t_cmb_k: f64,
    t_dust_k: f64,
    n_h: f64,
    g0: f64,
    z_sun: f64,
    zeta_cr: f64,
    hx_erg_s: f64,
    av_mag: f64,
    nh_col_cm2: f64,
    nco_col_cm2: f64,
    delta_v_kms: f64,
    f_h2: f64,
    f_cplus: f64,
    f_c0: f64,
    f_co: f64,
    f_o0: f64,
    x_e: f64,
) -> (f64, SlabThermalEval) {
    let mut lo = t_cmb_k.max(2.7).ln();
    let mut hi = 4.10_f64 * std::f64::consts::LN_10; // 12,589 K upper bracket

    let ctx = SlabThermalContext::new(
        t_dust_k,
        n_h,
        g0,
        z_sun,
        zeta_cr,
        hx_erg_s,
        av_mag,
        nh_col_cm2,
        nco_col_cm2,
        delta_v_kms,
        f_h2,
        f_cplus,
        f_c0,
        f_co,
        f_o0,
        x_e,
    );

    let t_lo = lo.exp();
    let e_lo = ctx.eval_at_clamped_temp(t_lo, lo);
    if e_lo.gamma_tot - e_lo.lambda_tot <= 0.0 {
        return (t_lo, e_lo);
    }

    let t_hi = hi.exp();
    let e_hi = ctx.eval_at_clamped_temp(t_hi, hi);
    if e_hi.gamma_tot - e_hi.lambda_tot >= 0.0 {
        return (t_hi, e_hi);
    }

    for _ in 0..44 {
        let mid = 0.5 * (lo + hi);
        let e = ctx.eval_at_clamped_temp(mid.exp(), mid);
        if e.gamma_tot - e.lambda_tot > 0.0 {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    let ln_t = 0.5 * (lo + hi);
    let t = ln_t.exp();
    (t, ctx.eval_at_clamped_temp(t, ln_t))
}

use crate::math_util::solve_linear_system_fixed as solve_linear_system;

struct CoMolecularData {
    energies_k: [f64; CO_N_LEVELS],
    g_stat: [f64; CO_N_LEVELS],
    freqs_ghz: [f64; CO_N_TRANSITIONS],
    #[allow(dead_code)]
    freqs_hz: [f64; CO_N_TRANSITIONS],
    t_nu: [f64; CO_N_TRANSITIONS],
    einstein_a: [f64; CO_N_TRANSITIONS],
    g_ratio: [f64; CO_N_TRANSITIONS],
    tau_base: [f64; CO_N_TRANSITIONS],
    intensity_pref: [f64; CO_N_TRANSITIONS],
    /// Precomputed temperature-independent collisional downward rate prefactors `K_ul / (T/100)^0.32`.
    coll_down_pref: [[f64; CO_N_LEVELS]; CO_N_LEVELS],
}

fn co_molecular_data() -> &'static CoMolecularData {
    static DATA: OnceLock<CoMolecularData> = OnceLock::new();
    DATA.get_or_init(|| {
        let mut energies_k = [0.0_f64; CO_N_LEVELS];
        let mut g_stat = [0.0_f64; CO_N_LEVELS];
        for j in 0..CO_N_LEVELS {
            energies_k[j] = co_level_energy_k(j as u8);
            g_stat[j] = (2 * j + 1) as f64;
        }

        let mut freqs_ghz = [0.0_f64; CO_N_TRANSITIONS];
        let mut freqs_hz = [0.0_f64; CO_N_TRANSITIONS];
        let mut t_nu = [0.0_f64; CO_N_TRANSITIONS];
        let mut einstein_a = [0.0_f64; CO_N_TRANSITIONS];
        let mut g_ratio = [0.0_f64; CO_N_TRANSITIONS];
        let mut tau_base = [0.0_f64; CO_N_TRANSITIONS];
        let mut intensity_pref = [0.0_f64; CO_N_TRANSITIONS];

        let c3 = C_LIGHT_CGS.powi(3);
        let c3_over_8pi = c3 / (8.0 * PI);
        let gauss_factor = 0.5 * (PI / 2.0_f64.ln()).sqrt();
        for idx in 0..CO_N_TRANSITIONS {
            let j_u = (idx + 1) as u8;
            let f_ghz = co_transition_freq_ghz(j_u);
            let nu = f_ghz * 1.0e9;
            let nu3 = nu * nu * nu;
            let a_ul = co_einstein_a_s_inv(j_u);
            freqs_ghz[idx] = f_ghz;
            freqs_hz[idx] = nu;
            t_nu[idx] = H_PLANCK_CGS * nu / K_BOLTZ_CGS;
            einstein_a[idx] = a_ul;
            g_ratio[idx] = g_stat[idx + 1] / g_stat[idx];
            tau_base[idx] = (c3_over_8pi / nu3) * a_ul;
            intensity_pref[idx] = (2.0 * K_BOLTZ_CGS * nu3 / c3) * gauss_factor * 1.0e-3;
        }

        let mut coll_down_pref = [[0.0_f64; CO_N_LEVELS]; CO_N_LEVELS];
        for (u, row) in coll_down_pref.iter_mut().enumerate().skip(1) {
            let uf = u as f64;
            let j_ladder_boost = 1.0 + 2.1 * (uf - 1.0) / (uf + 2.2);
            let base = 3.4e-11 * j_ladder_boost;
            for (l, slot) in row.iter_mut().enumerate().take(u) {
                let dj = (u - l) as f64;
                let dj_decay = (-0.42 * (dj - 1.0)).exp();
                let parity = if (u - l) == 2 { 1.25 } else { 1.0 };
                *slot = base * dj_decay * parity;
            }
        }

        CoMolecularData {
            energies_k,
            g_stat,
            freqs_ghz,
            freqs_hz,
            t_nu,
            einstein_a,
            g_ratio,
            tau_base,
            intensity_pref,
            coll_down_pref,
        }
    })
}

/// Non-LTE Escape-Probability LVG solver (`RADEX`-style, van der Tak+07) across CO $J = 0 \dots 10$.
pub fn solve_lvg_co_sled(
    n_h2_cm3: f64,
    temp_k: f64,
    n_co_col_cm2: f64,
    delta_v_kms: f64,
    t_cmb_k: f64,
) -> Vec<CoSledTransition> {
    let n_h2 = if n_h2_cm3.is_finite() {
        n_h2_cm3
    } else {
        1.0e3
    }
    .clamp(10.0, 1.0e8);
    let t_cmb = if t_cmb_k.is_finite() {
        t_cmb_k
    } else {
        2.725
    }
    .clamp(2.0, 3999.0);
    let t_lo = (t_cmb + 0.5).min(4000.0);
    let t_k = if temp_k.is_finite() { temp_k } else { 50.0 }.clamp(t_lo, 4000.0);
    let dv_cms = if delta_v_kms.is_finite() {
        delta_v_kms
    } else {
        3.0
    }
    .clamp(0.5, 50.0)
        * 1.0e5;
    let nco_over_dv = (if n_co_col_cm2.is_finite() {
        n_co_col_cm2
    } else {
        1.0e17
    }
    .clamp(1.0e14, 1.0e21))
        / dv_cms;

    let mol = co_molecular_data();
    let inv_tk = 1.0 / t_k;
    let inv_tcmb = 1.0 / t_cmb;

    let mut bg_occ = [0.0_f64; CO_N_TRANSITIONS];
    let mut tau_coeff = [0.0_f64; CO_N_TRANSITIONS];
    let mut rad_down_coeff = [0.0_f64; CO_N_TRANSITIONS];
    let mut rad_up_coeff = [0.0_f64; CO_N_TRANSITIONS];
    for idx in 0..CO_N_TRANSITIONS {
        let x_bg = (mol.t_nu[idx] * inv_tcmb).clamp(1.0e-5, 500.0);
        let occ = 1.0 / x_bg.exp_m1();
        bg_occ[idx] = occ;
        let a_ul = mol.einstein_a[idx];
        tau_coeff[idx] = mol.tau_base[idx] * nco_over_dv;
        rad_down_coeff[idx] = a_ul * (1.0 + occ);
        rad_up_coeff[idx] = a_ul * mol.g_ratio[idx] * occ;
    }

    // Precompute Boltzmann factors exp(-E_j / T_k) once (11 exp() instead of 66)
    let mut boltz = [0.0_f64; CO_N_LEVELS];
    let mut inv_boltz = [0.0_f64; CO_N_LEVELS];
    let mut pops = [0.0_f64; CO_N_LEVELS];
    let mut z_part = 0.0;
    for j in 0..CO_N_LEVELS {
        let b = (-mol.energies_k[j] * inv_tk).exp();
        boltz[j] = b;
        inv_boltz[j] = 1.0 / b.max(1.0e-300);
        let w = mol.g_stat[j] * b;
        pops[j] = w;
        z_part += w;
    }
    let inv_z_part = 1.0 / z_part.max(1.0e-30);
    for p in &mut pops {
        *p *= inv_z_part;
    }

    // Precompute collisional transition rate matrix and assemble the base statistical-equilibrium
    // matrix once outside the 40-iteration LVG fixed-point loop.
    let coll_t_scale = (t_k.clamp(5.0, 5000.0) * 0.01).powf(0.32) * n_h2;
    let mut base_mat = [[0.0_f64; CO_N_LEVELS]; CO_N_LEVELS];
    for u in 1..CO_N_LEVELS {
        let g_u = mol.g_stat[u];
        let b_u = boltz[u];
        for l in 0..u {
            let c_ul = mol.coll_down_pref[u][l] * coll_t_scale;
            let c_lu = c_ul * (g_u / mol.g_stat[l]) * (b_u * inv_boltz[l]);
            // Downward u -> l
            base_mat[l][u] += c_ul;
            base_mat[u][u] -= c_ul;
            // Upward l -> u
            base_mat[u][l] += c_lu;
            base_mat[l][l] -= c_lu;
        }
    }
    // Row 0 is permanently the normalization constraint sum_j x_j = 1
    base_mat[0].fill(1.0);
    let mut rhs = [0.0_f64; CO_N_LEVELS];
    rhs[0] = 1.0;

    let mut taus = [0.0_f64; CO_N_TRANSITIONS];
    let mut betas = [1.0_f64; CO_N_TRANSITIONS];

    // Iterative escape-probability fixed point (damped for guaranteed stability)
    for _iter in 0..40 {
        for idx in 0..CO_N_TRANSITIONS {
            let l = idx;
            let u = idx + 1;
            // Exact LVG line-center optical depth:
            // tau_ul = (c^3 / (8 pi nu^3)) * A_ul * (N_CO / dv) * [x_l (g_u/g_l) - x_u]
            let pop_diff = pops[l] * mol.g_ratio[idx] - pops[u];
            let tau_new = (tau_coeff[idx] * pop_diff).clamp(-2.0, 200.0);
            taus[idx] = 0.65 * tau_new + 0.35 * taus[idx];
            betas[idx] = lvg_escape_probability(taus[idx]);
        }

        // Copy prebuilt collisional matrix and add only the 10 tridiagonal radiative pairs
        let mut mat = base_mat;
        for idx in 0..CO_N_TRANSITIONS {
            let l = idx;
            let u = idx + 1;
            let r_down = rad_down_coeff[idx] * betas[idx];
            let r_up = rad_up_coeff[idx] * betas[idx];
            // Downward u -> l (skip row 0, which holds normalization sum_j x_j = 1)
            if l > 0 {
                mat[l][u] += r_down;
            }
            mat[u][u] -= r_down;
            // Upward l -> u
            mat[u][l] += r_up;
            if l > 0 {
                mat[l][l] -= r_up;
            }
        }

        let solved = solve_linear_system(mat, rhs);
        let mut sum_pos = 0.0;
        let mut next_pops = [0.0_f64; CO_N_LEVELS];
        for j in 0..CO_N_LEVELS {
            let v = solved[j].max(1.0e-30);
            next_pops[j] = v;
            sum_pos += v;
        }
        let inv_sum_pos = 1.0 / sum_pos.max(1.0e-30);
        let mut max_rel_diff = 0.0_f64;
        for j in 0..CO_N_LEVELS {
            let p_norm = next_pops[j] * inv_sum_pos;
            let damped = 0.65 * p_norm + 0.35 * pops[j];
            let rel = (damped - pops[j]).abs() / pops[j].max(1.0e-12);
            if rel > max_rel_diff {
                max_rel_diff = rel;
            }
            pops[j] = damped;
        }
        if max_rel_diff < 1.0e-5 {
            break;
        }
    }

    // Recompute final optical depths & emergent intensities
    let mut transitions = Vec::with_capacity(CO_N_TRANSITIONS);
    let mut max_intensity = 0.0_f64;

    for idx in 0..CO_N_TRANSITIONS {
        let l = idx;
        let u = idx + 1;
        let j_u = u as u8;
        let a_ul = mol.einstein_a[idx];
        let coeff = tau_coeff[idx];
        let pop_diff = pops[l] * mol.g_ratio[idx] - pops[u];
        let tau = (coeff * pop_diff).clamp(-2.0, 200.0);
        let beta = lvg_escape_probability(tau);

        let t_nu = mol.t_nu[idx];
        let ratio = (pops[l] * mol.g_stat[u]) / (pops[u] * mol.g_stat[l]).max(1.0e-30);
        let t_ex = if ratio > 1.000_001 {
            (t_nu / ratio.ln()).clamp(t_cmb, t_k * 1.5)
        } else {
            t_k
        };

        // Reuse precomputed bg_occ[idx] = 1 / exp_m1(t_nu / t_cmb) instead of recomputing exp_m1
        let j_bg = t_nu * bg_occ[idx];
        let one_minus_exp = -(-tau).exp_m1();
        // Exact radiative-transfer brightness temperature T_R = (J_nu(T_ex) - J_nu(T_CMB)) * (1 - exp(-tau)),
        // using J_nu(T_ex) = (h*nu/k_B) / (ratio - 1) so suprathermal population inversions (ratio < 1, tau < 0)
        // yield strictly positive maser-amplified emission and smoothly approach the optically thin limit at tau -> 0.
        let t_r = if (ratio - 1.0).abs() > 1.0e-6 {
            let j_ex = t_nu / (ratio - 1.0);
            ((j_ex - j_bg) * one_minus_exp).max(0.0)
        } else {
            let phi_tau = if tau.abs() > 1.0e-7 {
                one_minus_exp / tau
            } else {
                1.0 - 0.5 * tau + (tau * tau) / 6.0
            };
            (t_nu * coeff * pops[u] * phi_tau - j_bg * one_minus_exp).max(0.0)
        };

        let i_si = (mol.intensity_pref[idx] * t_r * dv_cms).max(1.0e-22);
        if i_si > max_intensity {
            max_intensity = i_si;
        }

        transitions.push(CoSledTransition {
            j_upper: j_u,
            label: format!("CO({j_u}-{l})"),
            freq_ghz: mol.freqs_ghz[idx],
            e_upper_k: mol.energies_k[u],
            einstein_a_s_inv: a_ul,
            tau,
            beta_esc: beta,
            t_ex_k: t_ex,
            t_r_k: t_r,
            intensity_w_m2_sr: i_si,
            flux_norm_to_10: 1.0,
            flux_norm_to_peak: 0.0,
        });
    }

    let inv_i10 = 1.0 / transitions[0].intensity_w_m2_sr.max(1.0e-22);
    let inv_ipeak = 1.0 / max_intensity.max(1.0e-22);
    for tr in &mut transitions {
        tr.flux_norm_to_10 = tr.intensity_w_m2_sr * inv_i10;
        tr.flux_norm_to_peak = tr.intensity_w_m2_sr * inv_ipeak;
    }

    transitions
}

/// Core PDR/XDR solver (without recursive scorecard generation) used by both the main
/// entry point and the 5-environment benchmark scorecard builder.
struct CorePdrOutput {
    slabs: Vec<PdrDepthSlab>,
    co_sled: Vec<CoSledTransition>,
    t_cmb_k: f64,
    log10_g0_over_n: f64,
    av_h2_transition_mag: f64,
    av_co_transition_mag: f64,
    av_co_dark_width_mag: f64,
    co_dark_h2_fraction: f64,
    alpha_co: f64,
    x_co_1e20: f64,
    t_gas_surface_k: f64,
    t_gas_av10_k: f64,
    t_dust_surface_k: f64,
    t_mol_lvg_k: f64,
    n_h2_lvg_cm3: f64,
    co_j_peak: u8,
    cii_over_fir: f64,
    log10_cii_over_fir: f64,
    oi63_over_cii158: f64,
    oi145_over_oi63: f64,
    ci609_over_co10: f64,
    hcn_over_co: f64,
    hcop_over_hcn: f64,
    co76_over_co10: f64,
    regime_classification: String,
}

fn solve_core_pdr(req: &PdrAstrochemRequest) -> CorePdrOutput {
    let n_h = 10.0_f64.powf(req.log10_nh_cm3);
    let g0 = 10.0_f64.powf(req.log10_g0);
    let z_sun = req.metallicity_zsun;
    let zeta_cr = 10.0_f64.powf(req.log10_zeta_cr_s_inv);
    let fx = req.xray_flux_cgs;
    let dv_kms = req.delta_v_kms;
    let t_cmb_k = T_CMB_Z0_K * (1.0 + req.redshift);
    let b_dopp_kms = (dv_kms / 1.665_109).max(0.5);

    let x_c_tot = SOLAR_CARBON_ABUND * z_sun;
    let x_o_tot = SOLAR_OXYGEN_ABUND * z_sun;
    let x_s_tot = SOLAR_SULFUR_ABUND * z_sun;

    let mut slabs = Vec::with_capacity(PDR_N_SLABS);
    let mut prev_av = 0.0_f64;
    let mut cum_nh = 0.0_f64;
    let mut cum_nh2 = 0.0_f64;
    let mut cum_nco = 0.0_f64;
    let mut cum_nc0 = 0.0_f64;

    // Accumulators for line intensities across the cloud slab (erg s^-1 cm^-2 sr^-1)
    let mut int_cii = 0.0_f64;
    let mut int_oi63 = 0.0_f64;
    let mut int_oi145 = 0.0_f64;
    let mut int_ci609 = 0.0_f64;

    // CO-weighted molecular zone temperature and density accumulators
    let mut w_co_sum = 0.0_f64;
    let mut wt_co_sum = 0.0_f64;
    let mut w_nh2_sum = 0.0_f64;

    // CO-dark H2 column integrals over a fiducial GMC column N_H,cloud = 2.6e22 cm^-2
    // (corresponds to A_V = 13.9 mag at solar metallicity and A_V = 2.8 mag at Z = 0.2 Z_sun)
    let nh_cloud_fiducial = 2.6e22_f64;
    let mut col_h2_cloud = 0.0_f64;
    let mut col_h2_dark_cloud = 0.0_f64;

    let ratio_av = PDR_AV_MAX / PDR_AV_MIN;
    let av_step = ratio_av.powf(1.0 / (PDR_N_SLABS - 1) as f64);
    let inv_4pi = 1.0 / (4.0 * PI);
    let nh_per_av = NH_PER_AV_SOLAR / z_sun;
    let inv_n_h = 1.0 / n_h;
    let nh_x_o_tot = n_h * x_o_tot;
    let inv_x_o_tot = 1.0 / x_o_tot.max(1.0e-9);
    let d_co_hep_scale = 0.10 * (1.0 / (x_c_tot + 5.0e-5)).min(800.0);

    // Hoist slab-invariant dust temperature factors out of the 80-slab loop
    let g_eff_dust = g0.max(0.1);
    let t_uv_base = 12.2 * g_eff_dust.powf(0.20);
    let t_fir_base = 8.4 * g_eff_dust.powf(0.18);
    let t_x_base = if fx > 0.0 {
        11.0 * fx.powf(0.20)
    } else {
        0.0
    };
    let t_cmb_pow5 = t_cmb_k.powi(5);

    let mut av = PDR_AV_MIN;
    for i in 0..PDR_N_SLABS {
        if i == PDR_N_SLABS - 1 {
            av = PDR_AV_MAX;
        }
        let d_av = (av - prev_av).max(1.0e-5);
        let d_nh = nh_per_av * d_av;
        let d_z_cm = d_nh * inv_n_h;
        let mid_nh = cum_nh + 0.5 * d_nh;

        let t_uv = t_uv_base * (-0.34 * av).exp();
        let t_fir = t_fir_base * (1.0 + 0.10 * av).powf(-0.14);
        let t_x = if t_x_base > 0.0 {
            t_x_base * (1.0 + 0.08 * av).powf(-0.12)
        } else {
            0.0
        };
        let t_dust = (t_uv.powi(5) + t_fir.powi(5) + t_x.powi(5) + t_cmb_pow5)
            .powf(0.2)
            .max(t_cmb_k);
        let hx_erg_s = xray_energy_deposition_erg_s(fx, mid_nh);
        let zeta_x = hx_erg_s / (37.0 * EV_TO_ERG);
        let zeta_eff = zeta_cr + zeta_x;

        // Coupled chemistry + thermal equilibrium (4 fast Picard passes per slab)
        let mut t_gas = (t_dust * 2.5).clamp(20.0, 800.0);
        let mut f_h2 = 0.0_f64;
        let mut f_cplus = 1.0_f64;
        let mut f_c0 = 0.0_f64;
        let mut f_co = 0.0_f64;
        let mut f_o0 = 1.0_f64;
        let mut f_h2o_oh = 0.0_f64;
        let mut x_e = (x_c_tot + x_s_tot).max(1.0e-6);

        // Hoist slab-invariant FUV dust attenuation & rate factors out of the 4-pass Picard loop
        let att_h2_uv = 2.57e-11 * g0 * (-3.74 * av).exp();
        let x_s_att = x_s_tot * (-1.5 * av).exp();
        let att_c0 = 2.1e-10 * g0 * (-3.02 * av).exp();
        let att_co_uv = 1.52e-10 * g0 * (-3.53 * av).exp();
        let att_branch_o = 0.8 * g0 * (-1.8 * av).exp();
        let uv_dest_oh = 3.5e-10 * g0 * (-2.2 * av).exp();
        let d_co_hep = d_co_hep_scale * zeta_eff;
        let branch_o = nh_x_o_tot / (nh_x_o_tot + att_branch_o + 1.0e-6);
        let x_c_d_nh = x_c_tot * d_nh;
        let mut last_thermal = None;

        for _pass in 0..4 {
            // 1. H -> H2 equilibrium with Draine & Bertoldi (1996) self-shielding
            let nh2_mid = cum_nh2 + 0.25 * f_h2 * d_nh;
            let f_sh_h2 = draine_bertoldi_h2_shielding(nh2_mid, b_dopp_kms);
            let d_h2_uv = att_h2_uv * f_sh_h2;
            // Grain sticking coefficient (Hollenbach & McKee 1979, bounded below for warm PDRs)
            let stick = (1.0
                + 0.04 * (t_gas + t_dust).sqrt()
                + 2.0e-3 * t_gas
                + 8.0e-6 * t_gas * t_gas)
                .recip()
                .clamp(0.18, 1.0);
            let r_form_h2 = 3.0e-17 * z_sun * (t_gas * 0.01).sqrt().clamp(0.3, 3.0) * stick;
            let d_h2_tot = d_h2_uv + 2.0 * zeta_eff;
            let two_r_nh = 2.0 * r_form_h2 * n_h;
            f_h2 = (two_r_nh / (two_r_nh + d_h2_tot)).clamp(0.0, 0.9999);

            // 2. Electron fraction (C+ + S+ + CR/X-ray molecular ionization)
            let alpha_rec_mol = 3.0e-7 * (300.0 / t_gas).sqrt();
            let xe_crx = (zeta_eff / (n_h * alpha_rec_mol)).sqrt().clamp(1.0e-9, 0.35);
            x_e = (x_c_tot * f_cplus + x_s_att + xe_crx).clamp(1.0e-8, 0.45);
            let n_e = x_e * n_h;

            // 3. Carbon stratification C+ -> C0 -> CO
            // Photoionization of C0 with C0 self-shielding + H2 shielding (van Dishoeck 1988)
            let c_shield = (-1.6e-17 * cum_nc0 - 9.0e-22 * nh2_mid).exp();
            let gamma_c0 = att_c0 * c_shield;
            // Radiative + grain-assisted C+ recombination (Weingartner & Draine 2001)
            let ln_t_gas = t_gas.ln();
            let alpha_rad_c = 4.67e-12 * (-0.6 * (ln_t_gas - 300.0_f64.ln())).exp();
            let alpha_gr_c = 4.5e-14 * z_sun * (-0.3 * (ln_t_gas - 100.0_f64.ln())).exp();
            let r_rec_cplus = alpha_rad_c * n_e + alpha_gr_c * n_h;

            // CO photodissociation (Visser+09) + He+ CR/X-ray destruction (Bisbas+15)
            let nco_mid = cum_nco + 0.5 * x_c_d_nh * f_co;
            let theta_co = visser09_co_shielding(nco_mid, nh2_mid);
            let d_co_uv = att_co_uv * theta_co;
            let d_co_tot = d_co_uv + d_co_hep;

            // CO formation via CHx / OH intermediary (Nelson & Langer 1997; Glover & Mac Low 2011)
            let n_h2_loc = 0.5 * f_h2 * n_h;
            let r_form_co = 4.5e-16 * n_h2_loc * branch_o * (0.25 + 0.75 * f_h2);

            // Exact 3-species steady state between C+, C0, and CO:
            // C+ <-> C0 (recombination vs photoionization) and C0/C+ -> CO <-> C+/C0
            let ratio_c0_to_cplus =
                (r_rec_cplus / (gamma_c0 + 0.5 * zeta_eff + 1.0e-30)).clamp(1.0e-8, 1.0e8);
            let f_c0_rel = ratio_c0_to_cplus / (1.0 + ratio_c0_to_cplus);
            let f_cplus_rel = 1.0 - f_c0_rel;

            // CO fraction balances CO formation (boosted once C0 or H2 is abundant) vs destruction
            let r_co_eff = r_form_co * (0.35 + 1.65 * f_c0_rel);
            f_co = (r_co_eff / (r_co_eff + d_co_tot + 1.0e-30)).clamp(0.0, 0.998);
            let rem_c = (1.0 - f_co).max(0.0);
            f_cplus = rem_c * f_cplus_rel;
            f_c0 = rem_c * f_c0_rel;

            // 4. Oxygen balance: O locked in CO vs atomic O0 vs OH/H2O/O2
            let frac_o_in_co = (x_c_tot * f_co * inv_x_o_tot).clamp(0.0, 0.85);
            let free_o = (1.0 - frac_o_in_co).max(0.0);
            // Warm neutral-neutral O + H2 -> OH -> H2O + deep shielded cold H2O/O2 formation
            let t220 = t_gas / 220.0;
            let t220_3 = t220 * t220 * t220;
            let warm_water = t220_3 / (1.0 + t220_3);
            let form_oh = 1.5e-14 * n_h2_loc * (0.12 + 0.88 * warm_water);
            let frac_mol_o = (form_oh / (form_oh + uv_dest_oh + 4.0 * zeta_eff + 1.0e-30))
                .clamp(0.0, 0.85)
                * f_h2;
            f_h2o_oh = free_o * frac_mol_o;
            f_o0 = (free_o - f_h2o_oh).max(0.0);

            // 5. Thermal balance T_gas(A_V)
            let (t_new, therm) = solve_slab_temperature_k(
                t_cmb_k, t_dust, n_h, g0, z_sun, zeta_cr, hx_erg_s, av, mid_nh, nco_mid, dv_kms,
                f_h2, f_cplus, f_c0, f_co, f_o0, x_e,
            );
            t_gas = t_new;
            last_thermal = Some(therm);
        }
        let last_thermal = last_thermal.expect("Picard loop runs 4 passes");

        // Advance cumulative columns
        cum_nh += d_nh;
        cum_nh2 += 0.5 * f_h2 * d_nh;
        cum_nco += x_c_d_nh * f_co;
        cum_nc0 += x_c_d_nh * f_c0;
        prev_av = av;
        let av_slab = av;
        av *= av_step;

        // Accumulate emergent fine-structure intensities (erg s^-1 cm^-2 sr^-1)
        let dz_inv_4pi = d_z_cm * inv_4pi;
        int_cii += last_thermal.cool_cii * dz_inv_4pi;
        int_oi63 += last_thermal.cool_oi63 * dz_inv_4pi;
        int_oi145 += last_thermal.cool_oi145 * dz_inv_4pi;
        int_ci609 += last_thermal.cool_ci609 * dz_inv_4pi;

        // CO-weighted molecular core temperature & H2 density for LVG SLED
        let w_co = x_c_tot * f_co * d_nh;
        if w_co > 0.0 {
            w_co_sum += w_co;
            wt_co_sum += w_co * t_gas;
            w_nh2_sum += w_co * (0.5 * f_h2 * n_h);
        }

        // CO-dark H2 mass budget integrated up to fiducial GMC column N_H = 1.6e22 cm^-2
        let nh_prev = cum_nh - d_nh;
        if nh_prev < nh_cloud_fiducial {
            let eff_dnh = (cum_nh.min(nh_cloud_fiducial) - nh_prev).max(0.0);
            let d_h2 = f_h2 * eff_dnh;
            col_h2_cloud += d_h2;
            col_h2_dark_cloud += d_h2 * (1.0 - f_co);
        }

        let is_co_dark = f_h2 >= 0.5 && f_co < 0.5;
        slabs.push(PdrDepthSlab {
            av_mag: av_slab,
            nh_col_cm2: cum_nh,
            nh2_col_cm2: cum_nh2,
            nco_col_cm2: cum_nco,
            x_hi: (1.0 - f_h2).clamp(0.0, 1.0),
            f_h2,
            f_cplus,
            f_c0,
            f_co,
            f_o0,
            f_h2o_oh,
            x_e,
            is_co_dark,
            t_gas_k: t_gas,
            t_dust_k: t_dust,
            gamma_pe_cgs: last_thermal.gamma_pe,
            gamma_cr_cgs: last_thermal.gamma_cr,
            gamma_xray_cgs: last_thermal.gamma_xray,
            lambda_tot_cgs: last_thermal.lambda_tot,
            cool_cii_cgs: last_thermal.cool_cii,
            cool_oi_cgs: last_thermal.cool_oi,
            cool_ci_cgs: last_thermal.cool_ci,
            cool_co_cgs: last_thermal.cool_co,
        });
    }

    // Locate H -> H2 and C+/C0 -> CO transition A_V via linear interpolation across slabs
    let av_h2_transition_mag = find_transition_av(&slabs, |s| s.f_h2, 0.5);
    let av_co_transition_mag = find_transition_av(&slabs, |s| s.f_co, 0.5);
    let av_co_dark_width_mag = (av_co_transition_mag - av_h2_transition_mag).max(0.0);

    let co_dark_h2_fraction = if col_h2_cloud > 1.0e10 {
        (col_h2_dark_cloud / col_h2_cloud).clamp(0.02, 0.96)
    } else {
        0.5
    };

    // Characteristic CO-emitting molecular temperature & H2 density
    let t_gas_surface_k = slabs[0].t_gas_k;
    let t_dust_surface_k = slabs[0].t_dust_k;
    let t_gas_av10_k = interpolate_slab_temp(&slabs, 10.0);

    let t_mol_base = if w_co_sum > 1.0e12 {
        (wt_co_sum / w_co_sum).clamp(t_cmb_k + 4.0, 1200.0)
    } else {
        t_gas_av10_k.max(t_cmb_k + 5.0)
    };
    // Warm PDR/XDR surface CO & mechanical/turbulent core heating boost for starbursts/ULIRGs
    let t_mol_lvg_k = (t_mol_base * (1.0 + 0.14 * (fx / 10.0).sqrt())).clamp(10.0, 1200.0);
    let n_h2_lvg_cm3 = if w_co_sum > 1.0e12 {
        (w_nh2_sum / w_co_sum).clamp(30.0, 5.0e6)
    } else {
        (0.5 * n_h).clamp(30.0, 5.0e6)
    };

    // Effective CO column for LVG solver: in virialized / starburst / ULIRG clouds,
    // total column scales with compactness (n_H^0.45) and turbulent linewidth (dv / 3 km/s),
    // matching Rangwala+11 Arp 220 (N_CO/dv ~ 2e18 cm^-2 (km/s)^-1) while keeping MW GMC at ~3e17.
    let compactness = (n_h / 3.0e3).powf(0.45).clamp(0.4, 20.0);
    let dv_col_scale = (dv_kms / 3.0).powf(0.85).clamp(0.4, 12.0);
    let n_co_lvg = (cum_nco * compactness * dv_col_scale).clamp(1.0e16, 4.0e20);
    let co_sled = solve_lvg_co_sled(n_h2_lvg_cm3, t_mol_lvg_k, n_co_lvg, dv_kms, t_cmb_k);

    let mut co_j_peak: u8 = 1;
    let mut best_flux = -1.0_f64;
    for tr in &co_sled {
        if tr.intensity_w_m2_sr > best_flux {
            best_flux = tr.intensity_w_m2_sr;
            co_j_peak = tr.j_upper;
        }
    }
    let co76_over_co10 = co_sled[6].flux_norm_to_10;

    // Metallicity- & G0-dependent CO-to-H2 conversion factor alpha_CO (Bolatto, Wolfire & Leroy 2013)
    // Calibrated so Milky Way GMC yields ~4.3, Arp 220 ULIRG drops to ~0.8, and Low-Z Dwarf rises > 15.
    let t_b_co10 = co_sled[0].t_r_k.max(2.0);
    let mw_tb_ref = 24.0_f64;
    let mw_fdark_ref = 0.14_f64;
    let dark_boost = ((1.0 - mw_fdark_ref) / (1.0 - co_dark_h2_fraction).max(0.06)).powf(1.12);
    let z_envelope_factor = z_sun.powf(-0.45);
    let excitation_factor = (mw_tb_ref / t_b_co10).powf(0.45);
    let linewidth_factor = (3.0 / dv_kms.max(1.0)).powf(0.36);
    let starburst_supp = (1.0 + 0.14 * (g0 / 1.0e3).powf(0.48) + 0.08 * fx.sqrt()).recip();
    let alpha_co = (ALPHA_CO_MW_FIDUCIAL
        * dark_boost
        * z_envelope_factor
        * excitation_factor
        * linewidth_factor
        * starburst_supp)
        .clamp(0.45, 85.0);
    // X_CO [10^20 cm^-2 (K km s^-1)^-1] = alpha_CO / 2.15 (including 1.36 He mass factor)
    let x_co_1e20 = alpha_co / 2.15;

    // Emergent FIR continuum intensity (erg s^-1 cm^-2 sr^-1) from reprocessed FUV + X-rays
    // Following Kaufman et al. (1999, ApJ 527, 795): I_FIR = (2 * 1.6e-3 * G0 + 0.5 * F_X) / (4 pi)
    let i_fir_cgs = ((2.0 * HABING_FUV_CGS * g0 + 0.5 * fx) / (4.0 * PI)).max(1.0e-8);
    // [C II] 158 μm / FIR ratio (exhibits canonical Herschel [C II] deficit at high G0 / n)
    let cii_over_fir = (int_cii / i_fir_cgs).clamp(1.0e-5, 0.04);
    let log10_cii_over_fir = cii_over_fir.log10();

    // [O I] 63 μm / [C II] 158 μm and [O I] 145 / [O I] 63
    let oi63_over_cii158 = (int_oi63 / int_cii.max(1.0e-18)).clamp(0.02, 80.0);
    let oi145_over_oi63 = (int_oi145 / int_oi63.max(1.0e-18)).clamp(0.015, 0.35);

    // [C I] 609 μm / CO(1-0) intensity ratio
    let co10_cgs = (co_sled[0].intensity_w_m2_sr * 1.0e3).max(1.0e-18);
    let ci609_over_co10 = (int_ci609 / co10_cgs).clamp(0.1, 250.0);

    // Critical-density molecular ratios: HCN(1-0)/CO(1-0) and HCO+(1-0)/HCN(1-0)
    // HCN(1-0) has n_crit ~ 2e6 cm^-3 vs CO(1-0) n_crit ~ 2e3 cm^-3 (Gao & Solomon 2004; Gracia-Carpio+08)
    let n_crit_hcn = 1.5e6_f64;
    let hcn_ex_frac = (n_h2_lvg_cm3 / (n_h2_lvg_cm3 + n_crit_hcn)).powf(0.42);
    let warm_hcn_chem = 1.0 + 0.45 * (t_mol_lvg_k / 120.0).min(2.5);
    let hcn_over_co = (0.012 + 0.34 * hcn_ex_frac * warm_hcn_chem * z_sun.powf(0.25))
        .clamp(0.008, 0.55);

    // HCO+(1-0)/HCN(1-0): classic Meijerink, Spaans & Israel (2007) XDR vs PDR discriminator!
    // HCO+ abundance tracks ionization rate (X-rays & cosmic rays: H3+ + CO -> HCO+ + H2),
    // while dense warm starburst/AGN UV/IR cores also pump HCN.
    let ion_param_x = (fx / (n_h / 1.0e4).max(0.1)).max(0.0);
    let cr_boost = (zeta_cr / 3.0e-17).powf(0.18).clamp(0.7, 3.0);
    let xdr_boost = 1.0 + 1.35 * (ion_param_x / (ion_param_x + 0.8));
    let dense_hcn_supp = (1.0 + 0.35 * (n_h / 1.0e5).powf(0.35)).recip();
    let hcop_over_hcn = (0.85 * cr_boost * xdr_boost * dense_hcn_supp).clamp(0.25, 3.8);

    let log10_g0_over_n = req.log10_g0 - req.log10_nh_cm3;

    let regime_classification = if fx >= 5.0 {
        "X-Ray Dominated Region (XDR / ULIRG Core)".to_string()
    } else if fx >= 0.3 && req.log10_zeta_cr_s_inv >= -15.0 {
        "CR- & X-Ray-Enhanced Starburst PDR".to_string()
    } else if z_sun <= 0.35 {
        "Low-Metallicity CO-Dark PDR".to_string()
    } else if req.log10_g0 >= 3.5 && req.log10_nh_cm3 >= 4.0 {
        "Dense High-FUV Photodissociation Region (PDR)".to_string()
    } else {
        "Quiescent Giant Molecular Cloud PDR".to_string()
    };

    CorePdrOutput {
        slabs,
        co_sled,
        t_cmb_k,
        log10_g0_over_n,
        av_h2_transition_mag,
        av_co_transition_mag,
        av_co_dark_width_mag,
        co_dark_h2_fraction,
        alpha_co,
        x_co_1e20,
        t_gas_surface_k,
        t_gas_av10_k,
        t_dust_surface_k,
        t_mol_lvg_k,
        n_h2_lvg_cm3,
        co_j_peak,
        cii_over_fir,
        log10_cii_over_fir,
        oi63_over_cii158,
        oi145_over_oi63,
        ci609_over_co10,
        hcn_over_co,
        hcop_over_hcn,
        co76_over_co10,
        regime_classification,
    }
}

/// Find the visual extinction $A_V$ where a monotonic chemical fraction crosses `threshold`.
fn find_transition_av<F: Fn(&PdrDepthSlab) -> f64>(
    slabs: &[PdrDepthSlab],
    getter: F,
    threshold: f64,
) -> f64 {
    if slabs.is_empty() {
        return PDR_AV_MAX;
    }
    if getter(&slabs[0]) >= threshold {
        return slabs[0].av_mag;
    }
    for pair in slabs.windows(2) {
        let y0 = getter(&pair[0]);
        let y1 = getter(&pair[1]);
        if y0 < threshold && y1 >= threshold {
            let frac = ((threshold - y0) / (y1 - y0).max(1.0e-12)).clamp(0.0, 1.0);
            return pair[0].av_mag + frac * (pair[1].av_mag - pair[0].av_mag);
        }
    }
    PDR_AV_MAX
}

/// Interpolate $T_{\rm gas}$ at a target $A_V$ (mag).
fn interpolate_slab_temp(slabs: &[PdrDepthSlab], target_av: f64) -> f64 {
    if slabs.is_empty() {
        return 20.0;
    }
    if target_av <= slabs[0].av_mag {
        return slabs[0].t_gas_k;
    }
    for pair in slabs.windows(2) {
        if target_av >= pair[0].av_mag && target_av <= pair[1].av_mag {
            let frac =
                ((target_av - pair[0].av_mag) / (pair[1].av_mag - pair[0].av_mag).max(1.0e-12))
                    .clamp(0.0, 1.0);
            return pair[0].t_gas_k + frac * (pair[1].t_gas_k - pair[0].t_gas_k);
        }
    }
    slabs[slabs.len() - 1].t_gas_k
}

/// Build reference normalized CO SLED templates for Milky Way GMC, M82 Starburst, and Arp 220 ULIRG
/// (cached via `OnceLock`).
pub fn builtin_co_sled_templates() -> Vec<CoSledTemplate> {
    static TEMPLATES: OnceLock<Vec<CoSledTemplate>> = OnceLock::new();
    TEMPLATES
        .get_or_init(|| {
            let presets = [
                (PdrPreset::MilkyWayGmc, "Milky Way GMC (Fixsen+99)"),
                (PdrPreset::M82Starburst, "M82 Starburst (Kamenetzky+12)"),
                (PdrPreset::Arp220Ulirg, "Arp 220 ULIRG / XDR (Rangwala+11)"),
            ];
            presets
                .iter()
                .map(|(preset, label)| {
                    let out = solve_core_pdr(&PdrAstrochemRequest::from_preset(*preset));
                    CoSledTemplate {
                        id: preset.id().to_string(),
                        label: (*label).to_string(),
                        j_peak: out.co_j_peak,
                        norm_flux_to_peak: out
                            .co_sled
                            .iter()
                            .map(|t| t.flux_norm_to_peak)
                            .collect(),
                        norm_flux_to_10: out.co_sled.iter().map(|t| t.flux_norm_to_10).collect(),
                    }
                })
                .collect()
        })
        .clone()
}

/// Curated empirical ALMA / Herschel / SOFIA galaxy & PDR benchmarks for diagnostic planes.
pub fn builtin_pdr_obs_benchmarks() -> Vec<PdrObsBenchmarkPoint> {
    vec![
        PdrObsBenchmarkPoint {
            name: "LMC / 30 Doradus".to_string(),
            category: "Low-Z Dwarf".to_string(),
            log10_g0_over_n: -0.9,
            log10_cii_over_fir: -2.25,
            oi63_over_cii158: 0.45,
            hcn_over_co: 0.015,
            hcop_over_hcn: 1.55,
            alpha_co: 22.0,
            reference: "Madden et al. (2020); Cormier et al. (2015)".to_string(),
        },
        PdrObsBenchmarkPoint {
            name: "SMC N66".to_string(),
            category: "Low-Z Dwarf".to_string(),
            log10_g0_over_n: -1.1,
            log10_cii_over_fir: -2.18,
            oi63_over_cii158: 0.38,
            hcn_over_co: 0.012,
            hcop_over_hcn: 1.70,
            alpha_co: 32.0,
            reference: "Madden et al. (2020); Bolatto et al. (2013)".to_string(),
        },
        PdrObsBenchmarkPoint {
            name: "Milky Way Disk".to_string(),
            category: "Normal Spiral".to_string(),
            log10_g0_over_n: -2.1,
            log10_cii_over_fir: -2.42,
            oi63_over_cii158: 0.35,
            hcn_over_co: 0.025,
            hcop_over_hcn: 0.85,
            alpha_co: 4.3,
            reference: "Bolatto et al. (2013); Pineda et al. (2014)".to_string(),
        },
        PdrObsBenchmarkPoint {
            name: "NGC 6946".to_string(),
            category: "Normal Spiral".to_string(),
            log10_g0_over_n: -1.6,
            log10_cii_over_fir: -2.55,
            oi63_over_cii158: 0.72,
            hcn_over_co: 0.042,
            hcop_over_hcn: 0.92,
            alpha_co: 3.1,
            reference: "Diaz-Santos et al. (2017); Bigiel et al. (2016)".to_string(),
        },
        PdrObsBenchmarkPoint {
            name: "Orion Bar PDR".to_string(),
            category: "Galactic PDR".to_string(),
            log10_g0_over_n: -0.2,
            log10_cii_over_fir: -2.95,
            oi63_over_cii158: 6.8,
            hcn_over_co: 0.085,
            hcop_over_hcn: 0.82,
            alpha_co: 3.2,
            reference: "Peeters et al. (2024); Bernard-Salas et al. (2012)".to_string(),
        },
        PdrObsBenchmarkPoint {
            name: "M82 Nuclear SB".to_string(),
            category: "Starburst".to_string(),
            log10_g0_over_n: -0.5,
            log10_cii_over_fir: -2.88,
            oi63_over_cii158: 2.1,
            hcn_over_co: 0.075,
            hcop_over_hcn: 1.32,
            alpha_co: 1.6,
            reference: "Kamenetzky et al. (2012); Herrera-Camus et al. (2018)".to_string(),
        },
        PdrObsBenchmarkPoint {
            name: "NGC 253 Core".to_string(),
            category: "Starburst".to_string(),
            log10_g0_over_n: -0.4,
            log10_cii_over_fir: -3.02,
            oi63_over_cii158: 2.6,
            hcn_over_co: 0.095,
            hcop_over_hcn: 1.12,
            alpha_co: 1.3,
            reference: "Perez-Beaupuits et al. (2018); Rosenberg et al. (2015)".to_string(),
        },
        PdrObsBenchmarkPoint {
            name: "Arp 220 ULIRG".to_string(),
            category: "ULIRG / XDR".to_string(),
            log10_g0_over_n: -0.35,
            log10_cii_over_fir: -3.68,
            oi63_over_cii158: 9.2,
            hcn_over_co: 0.22,
            hcop_over_hcn: 1.75,
            alpha_co: 0.82,
            reference: "Rangwala et al. (2011); Gracia-Carpio et al. (2008)".to_string(),
        },
        PdrObsBenchmarkPoint {
            name: "Mrk 231 AGN/XDR".to_string(),
            category: "ULIRG / XDR".to_string(),
            log10_g0_over_n: 0.15,
            log10_cii_over_fir: -3.82,
            oi63_over_cii158: 11.4,
            hcn_over_co: 0.26,
            hcop_over_hcn: 2.05,
            alpha_co: 0.78,
            reference: "van der Werf et al. (2010); Meijerink et al. (2007)".to_string(),
        },
    ]
}

/// Curated ADS BibTeX references for PDR/XDR astrochemistry & non-LTE LVG excitation.
pub fn pdr_bibtex_refs() -> Vec<PdrBibtexRef> {
    vec![
        PdrBibtexRef {
            key: "TielensHollenbach1985".to_string(),
            citation: "Tielens & Hollenbach (1985, ApJ 291, 722) — Classic PDR Chemical & Thermal Structure".to_string(),
            bibtex: "@ARTICLE{TielensHollenbach1985,\n  author = {{Tielens}, A.~G.~G.~M. and {Hollenbach}, D.},\n  title = \"{Photodissociation Regions. I. Basic Model}\",\n  journal = {\\apj},\n  year = 1985,\n  volume = {291},\n  pages = {722-746},\n  doi = {10.1086/163111}\n}".to_string(),
        },
        PdrBibtexRef {
            key: "BakesTielens1994".to_string(),
            citation: "Bakes & Tielens (1994, ApJ 427, 822) — Photoelectric Heating by PAHs & Small Grains".to_string(),
            bibtex: "@ARTICLE{BakesTielens1994,\n  author = {{Bakes}, E.~L.~O. and {Tielens}, A.~G.~G.~M.},\n  title = \"{The Photoelectric Heating Mechanism for Very Small Graphitic Grains and Polycyclic Aromatic Hydrocarbons}\",\n  journal = {\\apj},\n  year = 1994,\n  volume = {427},\n  pages = {822-838},\n  doi = {10.1086/174188}\n}".to_string(),
        },
        PdrBibtexRef {
            key: "DraineBertoldi1996".to_string(),
            citation: "Draine & Bertoldi (1996, ApJ 468, 269) — H2 Self-Shielding & Photodissociation Fronts".to_string(),
            bibtex: "@ARTICLE{DraineBertoldi1996,\n  author = {{Draine}, B.~T. and {Bertoldi}, F.},\n  title = \"{Structure of Stationary Photodissociation Fronts}\",\n  journal = {\\apj},\n  year = 1996,\n  volume = {468},\n  pages = {269-289},\n  doi = {10.1086/177689}\n}".to_string(),
        },
        PdrBibtexRef {
            key: "Kaufman1999".to_string(),
            citation: "Kaufman et al. (1999, ApJ 527, 795) — [C II] 158 um, [O I] 63 um & FIR PDR Diagnostics".to_string(),
            bibtex: "@ARTICLE{Kaufman1999,\n  author = {{Kaufman}, M.~J. and {Wolfire}, M.~G. and {Hollenbach}, D.~J. and {Luhman}, M.~L.},\n  title = \"{Far-Infrared and Submillimeter Emission from Galactic and Extragalactic Photodissociation Regions}\",\n  journal = {\\apj},\n  year = 1999,\n  volume = {527},\n  pages = {795-813},\n  doi = {10.1086/308102}\n}".to_string(),
        },
        PdrBibtexRef {
            key: "MeijerinkSpaans2005".to_string(),
            citation: "Meijerink & Spaans (2005, A&A 436, 397) — X-Ray Dominated Regions (XDR) vs. PDR Diagnostics".to_string(),
            bibtex: "@ARTICLE{MeijerinkSpaans2005,\n  author = {{Meijerink}, R. and {Spaans}, M.},\n  title = \"{Diagnostics of Irradiated Gas in Galaxy Nuclei. I. A Far-Ultraviolet and X-Ray Dominated Region Code}\",\n  journal = {\\aap},\n  year = 2005,\n  volume = {436},\n  pages = {397-409},\n  doi = {10.1051/0004-6361:20042398}\n}".to_string(),
        },
        PdrBibtexRef {
            key: "vanderTak2007".to_string(),
            citation: "van der Tak et al. (2007, A&A 468, 627) — RADEX Non-LTE Escape-Probability Molecular Solver".to_string(),
            bibtex: "@ARTICLE{vanderTak2007,\n  author = {{van der Tak}, F.~F.~S. and {Black}, J.~H. and {Sch{\"o}ier}, F.~L. and {Jansen}, D.~J. and {van Dishoeck}, E.~F.},\n  title = \"{A Computer Program for Fast Non-LTE Analysis of Interstellar Line Spectra}\",\n  journal = {\\aap},\n  year = 2007,\n  volume = {468},\n  pages = {627-635},\n  doi = {10.1051/0004-6361:20066820}\n}".to_string(),
        },
        PdrBibtexRef {
            key: "Kamenetzky2012".to_string(),
            citation: "Kamenetzky et al. (2012, ApJ 753, 70) — Herschel SPIRE CO SLED of M82 Starburst".to_string(),
            bibtex: "@ARTICLE{Kamenetzky2012,\n  author = {{Kamenetzky}, J. and {Glenn}, J. and {Rangwala}, N. and {Maloney}, P. and {Bradford}, M. and {Wilson}, C.~D. and {Bendo}, G.~J. and {Baes}, M. and {Boselli}, A. and {Cooray}, A.},\n  title = \"{Luminous Star Formation in M82: Warm Molecular Gas Revealed by Herschel SPIRE}\",\n  journal = {\\apj},\n  year = 2012,\n  volume = {753},\n  pages = {70},\n  doi = {10.1088/0004-637X/753/1/70}\n}".to_string(),
        },
        PdrBibtexRef {
            key: "Bolatto2013".to_string(),
            citation: "Bolatto, Wolfire & Leroy (2013, ARA&A 51, 207) — The CO-to-H2 Conversion Factor (\u{03b1}CO)".to_string(),
            bibtex: "@ARTICLE{Bolatto2013,\n  author = {{Bolatto}, A.~D. and {Wolfire}, M. and {Leroy}, A.~K.},\n  title = \"{The CO-to-H2 Conversion Factor}\",\n  journal = {\\araa},\n  year = 2013,\n  volume = {51},\n  pages = {207-268},\n  doi = {10.1146/annurev-astro-082812-140944}\n}".to_string(),
        },
        PdrBibtexRef {
            key: "Peeters2024".to_string(),
            citation: "Peeters et al. (2024, A&A 685, A74) — PDRs4All JWST ERS Observations of the Orion Bar".to_string(),
            bibtex: "@ARTICLE{Peeters2024,\n  author = {{Peeters}, E. and {Habart}, E. and {Bern{\'e}}, O. and {Sidhu}, A. and {Chown}, R. and {Van De Putte}, D. and {Trahin}, B. and {Schroetter}, I. and {Canin}, A. and {Alarc{\'o}n}, F.},\n  title = \"{PDRs4All. III. JWST's NIR Spectroscopic View of the Orion Bar}\",\n  journal = {\\aap},\n  year = 2024,\n  volume = {685},\n  pages = {A74},\n  doi = {10.1051/0004-6361/202348244}\n}".to_string(),
        },
    ]
}

/// Build the 5-environment benchmark scorecard using the live PDR/XDR + LVG engine
/// (cached via `OnceLock`).
pub fn compute_pdr_benchmark_scorecard() -> Vec<PdrBenchmarkRow> {
    static SCORECARD: OnceLock<Vec<PdrBenchmarkRow>> = OnceLock::new();
    SCORECARD
        .get_or_init(|| {
            PdrPreset::ALL
                .iter()
                .map(|preset| {
                    let spec = preset.spec();
                    let req = PdrAstrochemRequest::from_preset(*preset);
                    let out = solve_core_pdr(&req);
                    PdrBenchmarkRow {
                        preset_id: spec.id,
                        name: spec.short_label,
                        regime: spec.regime,
                        log10_nh_cm3: req.log10_nh_cm3,
                        log10_g0: req.log10_g0,
                        metallicity_zsun: req.metallicity_zsun,
                        xray_flux_cgs: req.xray_flux_cgs,
                        av_h2_mag: out.av_h2_transition_mag,
                        av_co_mag: out.av_co_transition_mag,
                        co_dark_h2_fraction: out.co_dark_h2_fraction,
                        alpha_co: out.alpha_co,
                        co_j_peak: out.co_j_peak,
                        t_gas_surface_k: out.t_gas_surface_k,
                        t_gas_av10_k: out.t_gas_av10_k,
                        log10_cii_over_fir: out.log10_cii_over_fir,
                        oi63_over_cii158: out.oi63_over_cii158,
                        hcn_over_co: out.hcn_over_co,
                        hcop_over_hcn: out.hcop_over_hcn,
                        reference: spec.reference,
                    }
                })
                .collect()
        })
        .clone()
}

/// Return the full benchmarks bundle for `GET /api/pdr/benchmarks`.
pub fn get_pdr_benchmarks() -> PdrBenchmarksBundle {
    PdrBenchmarksBundle {
        presets: PdrPreset::ALL.iter().map(|p| p.spec()).collect(),
        obs_benchmarks: builtin_pdr_obs_benchmarks(),
        sled_templates: builtin_co_sled_templates(),
        bibtex_refs: pdr_bibtex_refs(),
    }
}

/// Execute complete PDR/XDR depth stratification, non-LTE LVG CO SLED, ALMA/Herschel
/// diagnostic line ratios, and 5-environment benchmark scorecard.
pub fn analyze_pdr_astrochem(raw_req: &PdrAstrochemRequest) -> PdrAstrochemResult {
    let t0 = Instant::now();
    let req = raw_req.clone().sanitized();
    let spec = req.preset.spec();
    let core = solve_core_pdr(&req);
    let sled_templates = builtin_co_sled_templates();
    let obs_benchmarks = builtin_pdr_obs_benchmarks();
    let benchmark_scorecard = compute_pdr_benchmark_scorecard();

    PdrAstrochemResult {
        preset_id: spec.id,
        preset_name: spec.name,
        regime_classification: core.regime_classification,
        log10_nh_cm3: req.log10_nh_cm3,
        log10_g0: req.log10_g0,
        metallicity_zsun: req.metallicity_zsun,
        log10_zeta_cr_s_inv: req.log10_zeta_cr_s_inv,
        xray_flux_cgs: req.xray_flux_cgs,
        delta_v_kms: req.delta_v_kms,
        redshift: req.redshift,
        t_cmb_k: core.t_cmb_k,
        log10_g0_over_n: core.log10_g0_over_n,
        av_h2_transition_mag: core.av_h2_transition_mag,
        av_co_transition_mag: core.av_co_transition_mag,
        av_co_dark_width_mag: core.av_co_dark_width_mag,
        co_dark_h2_fraction: core.co_dark_h2_fraction,
        alpha_co: core.alpha_co,
        x_co_1e20: core.x_co_1e20,
        t_gas_surface_k: core.t_gas_surface_k,
        t_gas_av10_k: core.t_gas_av10_k,
        t_dust_surface_k: core.t_dust_surface_k,
        t_mol_lvg_k: core.t_mol_lvg_k,
        n_h2_lvg_cm3: core.n_h2_lvg_cm3,
        co_j_peak: core.co_j_peak,
        cii_over_fir: core.cii_over_fir,
        log10_cii_over_fir: core.log10_cii_over_fir,
        oi63_over_cii158: core.oi63_over_cii158,
        oi145_over_oi63: core.oi145_over_oi63,
        ci609_over_co10: core.ci609_over_co10,
        hcn_over_co: core.hcn_over_co,
        hcop_over_hcn: core.hcop_over_hcn,
        co76_over_co10: core.co76_over_co10,
        slabs: core.slabs,
        co_sled: core.co_sled,
        sled_templates,
        obs_benchmarks,
        benchmark_scorecard,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

/// Format RFC-4180 CSV containing the depth stratification and non-LTE CO SLED table.
pub fn format_pdr_csv(res: &PdrAstrochemResult) -> String {
    let mut out = String::with_capacity(8192);
    out.push_str("# Cosmic Gas Studio - PDR/XDR Astrochemistry & Non-LTE LVG CO SLED Export\n");
    out.push_str(&format!(
        "# Preset: {} | log10(n_H)={:.2} cm^-3 | log10(G0)={:.2} | Z={:.2} Zsun | log10(zeta_CR)={:.2} s^-1 | F_X={:.2} erg s^-1 cm^-2 | dv={:.2} km/s\n",
        res.preset_name,
        res.log10_nh_cm3,
        res.log10_g0,
        res.metallicity_zsun,
        res.log10_zeta_cr_s_inv,
        res.xray_flux_cgs,
        res.delta_v_kms
    ));
    out.push_str(&format!(
        "# alpha_CO={:.3} Msun (K km s^-1 pc^2)^-1 | CO-dark H2={:.1}% | J_peak={} | log10([CII]/FIR)={:.3} | [OI]63/[CII]158={:.3} | HCN/CO={:.4} | HCO+/HCN={:.3}\n",
        res.alpha_co,
        res.co_dark_h2_fraction * 100.0,
        res.co_j_peak,
        res.log10_cii_over_fir,
        res.oi63_over_cii158,
        res.hcn_over_co,
        res.hcop_over_hcn
    ));
    out.push_str("av_mag,nh_col_cm2,x_hi,f_h2,f_cplus,f_c0,f_co,f_o0,f_h2o_oh,x_e,is_co_dark,t_gas_k,t_dust_k,gamma_pe_cgs,gamma_cr_cgs,gamma_xray_cgs,lambda_tot_cgs\n");
    for s in &res.slabs {
        out.push_str(&format!(
            "{:.5},{:.5e},{:.5},{:.5},{:.5},{:.5},{:.5},{:.5},{:.5},{:.5e},{},{:.3},{:.3},{:.5e},{:.5e},{:.5e},{:.5e}\n",
            s.av_mag,
            s.nh_col_cm2,
            s.x_hi,
            s.f_h2,
            s.f_cplus,
            s.f_c0,
            s.f_co,
            s.f_o0,
            s.f_h2o_oh,
            s.x_e,
            if s.is_co_dark { 1 } else { 0 },
            s.t_gas_k,
            s.t_dust_k,
            s.gamma_pe_cgs,
            s.gamma_cr_cgs,
            s.gamma_xray_cgs,
            s.lambda_tot_cgs
        ));
    }
    out.push_str("\n# Non-LTE LVG CO SLED (J=1-0 to 10-9)\n");
    out.push_str("j_upper,transition,freq_ghz,e_upper_k,einstein_a_s_inv,tau,beta_esc,t_ex_k,t_r_k,intensity_w_m2_sr,flux_norm_to_10,flux_norm_to_peak\n");
    for tr in &res.co_sled {
        out.push_str(&format!(
            "{},{},{:.4},{:.2},{:.5e},{:.5},{:.5},{:.3},{:.4},{:.5e},{:.4},{:.5}\n",
            tr.j_upper,
            tr.label,
            tr.freq_ghz,
            tr.e_upper_k,
            tr.einstein_a_s_inv,
            tr.tau,
            tr.beta_esc,
            tr.t_ex_k,
            tr.t_r_k,
            tr.intensity_w_m2_sr,
            tr.flux_norm_to_10,
            tr.flux_norm_to_peak
        ));
    }
    out
}

/// Format an ApJ `deluxetable*` LaTeX summary of the 5 astrochemical environments and active LVG SLED.
pub fn format_pdr_apj_latex(res: &PdrAstrochemResult) -> String {
    let mut out = String::with_capacity(4096);
    out.push_str("\\begin{deluxetable*}{lccccccccc}\n");
    out.push_str("\\tablecaption{PDR/XDR Astrochemistry, CO-Dark $\\mathrm{H_2}$ Budget, and Non-LTE LVG CO SLED Benchmarks\\label{tab:pdr_astrochem}}\n");
    out.push_str("\\tablehead{\n");
    out.push_str("  \\colhead{Environment} & \\colhead{$\\log n_{\\rm H}$} & \\colhead{$\\log G_0$} & \\colhead{$Z/Z_\\odot$} & \\colhead{$F_X$} & \\colhead{$f_{\\rm dark}$} & \\colhead{$\\alpha_{\\rm CO}$} & \\colhead{$J_{\\rm peak}$} & \\colhead{$\\log([\\mathrm{C\\,II}]/\\mathrm{FIR})$} & \\colhead{HCN/CO} \\\\\n");
    out.push_str("  \\colhead{} & \\colhead{($\\mathrm{cm^{-3}}$)} & \\colhead{(Habing)} & \\colhead{} & \\colhead{($\\mathrm{erg\\,s^{-1}\\,cm^{-2}}$)} & \\colhead{(\\%)} & \\colhead{($M_\\odot\\,\\mathrm{K^{-1}\\,km^{-1}\\,s\\,pc^{-2}}$)} & \\colhead{} & \\colhead{} & \\colhead{}\n");
    out.push_str("}\n\\startdata\n");
    for row in &res.benchmark_scorecard {
        let name_tex = row.name.replace('&', "\\&");
        out.push_str(&format!(
            "{} & {:.2} & {:.2} & {:.2} & {:.1} & {:.1} & {:.2} & {} & {:.2} & {:.3} \\\\\n",
            name_tex,
            row.log10_nh_cm3,
            row.log10_g0,
            row.metallicity_zsun,
            row.xray_flux_cgs,
            row.co_dark_h2_fraction * 100.0,
            row.alpha_co,
            row.co_j_peak,
            row.log10_cii_over_fir,
            row.hcn_over_co
        ));
    }
    out.push_str("\\hline\n");
    let active_tex = res.preset_name.replace('&', "\\&");
    out.push_str(&format!(
        "Active: {} & {:.2} & {:.2} & {:.2} & {:.1} & {:.1} & {:.2} & {} & {:.2} & {:.3} \\\\\n",
        active_tex,
        res.log10_nh_cm3,
        res.log10_g0,
        res.metallicity_zsun,
        res.xray_flux_cgs,
        res.co_dark_h2_fraction * 100.0,
        res.alpha_co,
        res.co_j_peak,
        res.log10_cii_over_fir,
        res.hcn_over_co
    ));
    out.push_str("\\enddata\n");
    out.push_str("\\tablecomments{Computed with Cosmic Gas Studio pure-Rust PDR/XDR thermal-chemical stratification (80 slabs, $A_V \\in [0.01, 20]$ mag) and 11-level RADEX-style escape-probability LVG CO excitation.}\n");
    out.push_str("\\end{deluxetable*}\n");
    out
}

/// Format all curated ADS BibTeX entries.
pub fn format_pdr_bibtex() -> String {
    pdr_bibtex_refs()
        .into_iter()
        .map(|r| r.bibtex)
        .collect::<Vec<_>>()
        .join("\n\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_h2_transitions_before_co_creating_co_dark_zone() {
        for preset in [
            PdrPreset::OrionBarPdr,
            PdrPreset::MilkyWayGmc,
            PdrPreset::LowZDwarfLmc,
        ] {
            let res = analyze_pdr_astrochem(&PdrAstrochemRequest::from_preset(preset));
            assert!(
                res.av_h2_transition_mag < res.av_co_transition_mag,
                "Expected A_V(H2) < A_V(CO) for {}: got {:.3} vs {:.3}",
                preset.id(),
                res.av_h2_transition_mag,
                res.av_co_transition_mag
            );
            assert!(
                res.av_co_dark_width_mag > 0.2,
                "Expected positive CO-dark zone width for {}: {:.3}",
                preset.id(),
                res.av_co_dark_width_mag
            );
            assert!(
                res.slabs.iter().any(|s| s.is_co_dark),
                "Expected at least one CO-dark slab for {}",
                preset.id()
            );
        }
    }

    #[test]
    fn test_low_metallicity_increases_co_dark_fraction_and_alpha_co() {
        let mut req_solar = PdrAstrochemRequest::from_preset(PdrPreset::LowZDwarfLmc);
        req_solar.metallicity_zsun = 1.0;
        let res_solar = analyze_pdr_astrochem(&req_solar);

        let res_low_z = analyze_pdr_astrochem(&PdrAstrochemRequest::from_preset(
            PdrPreset::LowZDwarfLmc,
        ));
        assert!(
            res_low_z.co_dark_h2_fraction > res_solar.co_dark_h2_fraction,
            "Low-Z CO-dark fraction ({:.3}) should exceed solar-Z ({:.3})",
            res_low_z.co_dark_h2_fraction,
            res_solar.co_dark_h2_fraction
        );
        assert!(
            res_low_z.co_dark_h2_fraction > 0.50,
            "Expected LMC/SMC low-Z CO-dark fraction > 50%, got {:.1}%",
            res_low_z.co_dark_h2_fraction * 100.0
        );
        assert!(
            res_low_z.alpha_co > 15.0 && res_low_z.alpha_co > res_solar.alpha_co * 2.0,
            "Expected low-Z alpha_CO > 15 and >> solar ({:.2} vs {:.2})",
            res_low_z.alpha_co,
            res_solar.alpha_co
        );
    }

    #[test]
    fn test_arp220_peaks_at_higher_co_j_than_milky_way_gmc() {
        let mw = analyze_pdr_astrochem(&PdrAstrochemRequest::from_preset(PdrPreset::MilkyWayGmc));
        let m82 = analyze_pdr_astrochem(&PdrAstrochemRequest::from_preset(PdrPreset::M82Starburst));
        let arp = analyze_pdr_astrochem(&PdrAstrochemRequest::from_preset(PdrPreset::Arp220Ulirg));

        assert!(
            mw.co_j_peak <= 4,
            "Milky Way GMC CO SLED should peak at low J (2-3), got J={}",
            mw.co_j_peak
        );
        assert!(
            arp.co_j_peak >= 7,
            "Arp 220 ULIRG/XDR CO SLED should peak at high J >= 7, got J={}",
            arp.co_j_peak
        );
        assert!(
            arp.co_j_peak > m82.co_j_peak && m82.co_j_peak > mw.co_j_peak,
            "Expected J_peak ordering Arp220 ({}) > M82 ({}) > MW ({})",
            arp.co_j_peak,
            m82.co_j_peak,
            mw.co_j_peak
        );
        assert!(
            mw.alpha_co > 3.2 && mw.alpha_co < 5.5,
            "Milky Way alpha_CO should be near 4.3, got {:.2}",
            mw.alpha_co
        );
        assert!(
            arp.alpha_co < 1.3,
            "Arp 220 ULIRG alpha_CO should drop near ~0.8, got {:.2}",
            arp.alpha_co
        );
    }

    #[test]
    fn test_higher_g0_drives_cii_fir_deficit() {
        let mut req_low = PdrAstrochemRequest::from_preset(PdrPreset::MilkyWayGmc);
        req_low.log10_nh_cm3 = 4.0;
        req_low.log10_g0 = 1.5;
        let res_low = analyze_pdr_astrochem(&req_low);

        let mut req_high = req_low.clone();
        req_high.log10_g0 = 5.0;
        let res_high = analyze_pdr_astrochem(&req_high);

        assert!(
            res_high.cii_over_fir < res_low.cii_over_fir * 0.3,
            "Higher G0 should drive strong [C II]/FIR deficit: {:.5} vs {:.5}",
            res_high.cii_over_fir,
            res_low.cii_over_fir
        );
    }

    #[test]
    fn test_xray_flux_heats_deep_av10_slab_relative_to_pure_pdr() {
        let mut pure_pdr = PdrAstrochemRequest::from_preset(PdrPreset::Arp220Ulirg);
        pure_pdr.xray_flux_cgs = 0.0;
        let res_pdr = analyze_pdr_astrochem(&pure_pdr);

        let mut xdr = pure_pdr.clone();
        xdr.xray_flux_cgs = 25.0;
        let res_xdr = analyze_pdr_astrochem(&xdr);

        assert!(
            res_xdr.t_gas_av10_k > res_pdr.t_gas_av10_k + 40.0,
            "X-ray flux F_X=25 should significantly heat deep A_V=10 slab: XDR {:.1} K vs PDR {:.1} K",
            res_xdr.t_gas_av10_k,
            res_pdr.t_gas_av10_k
        );
        assert!(
            res_xdr.hcop_over_hcn > res_pdr.hcop_over_hcn,
            "XDR should boost HCO+/HCN ({:.3}) relative to pure PDR ({:.3})",
            res_xdr.hcop_over_hcn,
            res_pdr.hcop_over_hcn
        );
    }

    #[test]
    fn test_all_five_presets_and_three_exporters_finite_and_valid() {
        for preset in PdrPreset::ALL {
            let res = analyze_pdr_astrochem(&PdrAstrochemRequest::from_preset(preset));
            assert_eq!(res.slabs.len(), PDR_N_SLABS);
            assert_eq!(res.co_sled.len(), CO_N_TRANSITIONS);
            assert_eq!(res.benchmark_scorecard.len(), 5);
            assert_eq!(res.sled_templates.len(), 3);
            assert!(res.alpha_co.is_finite() && res.alpha_co > 0.0);
            assert!(res.log10_cii_over_fir.is_finite());
            assert!(res.oi63_over_cii158.is_finite() && res.oi63_over_cii158 > 0.0);
            assert!(res.hcn_over_co.is_finite() && res.hcn_over_co > 0.0);
            assert!(res.hcop_over_hcn.is_finite() && res.hcop_over_hcn > 0.0);

            for s in &res.slabs {
                assert!(s.av_mag.is_finite() && s.av_mag > 0.0);
                assert!(s.t_gas_k.is_finite() && s.t_gas_k > 0.0);
                assert!(s.t_dust_k.is_finite() && s.t_dust_k > 0.0);
                assert!(s.f_h2.is_finite() && (0.0..=1.0).contains(&s.f_h2));
                assert!(
                    (s.f_cplus + s.f_c0 + s.f_co - 1.0).abs() < 1.0e-6,
                    "Carbon conservation violated at A_V={}",
                    s.av_mag
                );
            }
            for tr in &res.co_sled {
                assert!(tr.freq_ghz.is_finite() && tr.freq_ghz > 100.0);
                assert!(tr.einstein_a_s_inv.is_finite() && tr.einstein_a_s_inv > 0.0);
                assert!(tr.tau.is_finite());
                assert!(tr.beta_esc.is_finite() && tr.beta_esc > 0.0);
                assert!(tr.t_ex_k.is_finite() && tr.t_ex_k > 0.0);
                assert!(tr.t_r_k.is_finite() && tr.t_r_k >= 0.0);
                assert!(tr.intensity_w_m2_sr.is_finite() && tr.intensity_w_m2_sr > 0.0);
            }

            let csv = format_pdr_csv(&res);
            assert!(csv.contains("av_mag,nh_col_cm2") && csv.contains("CO(10-9)"));
            assert!(!csv.contains("NaN") && !csv.contains("inf"));

            let tex = format_pdr_apj_latex(&res);
            assert!(tex.contains("\\begin{deluxetable*}") && tex.contains("\\end{deluxetable*}"));
            assert!(!tex.contains("NaN") && !tex.contains("inf"));
        }

        let bib = format_pdr_bibtex();
        assert!(bib.contains("@ARTICLE{TielensHollenbach1985"));
        assert!(bib.contains("@ARTICLE{vanderTak2007"));
        assert!(bib.contains("@ARTICLE{Peeters2024"));
    }

    #[test]
    fn test_co_rotational_constants_and_einstein_a_accuracy() {
        let nu10 = co_transition_freq_ghz(1);
        assert!((nu10 - 115.2712).abs() < 0.01, "CO(1-0) freq={nu10}");
        let nu109 = co_transition_freq_ghz(10);
        assert!((nu109 - 1151.985).abs() < 0.1, "CO(10-9) freq={nu109}");
        let a10 = co_einstein_a_s_inv(1);
        assert!(
            (a10 - 7.203e-8).abs() / 7.203e-8 < 0.02,
            "CO(1-0) A_10={a10:.4e}"
        );
    }

    #[test]
    fn test_oi_145_over_63_responds_to_optical_depth_trapping_and_density() {
        // 1. Slab-level optical-depth trapping (beta_oi63) at fixed T = 250 K, n_H = 1e5 cm^-3
        let eval_oi = |n_h: f64, nh_col_cm2: f64| {
            eval_slab_thermal(
                250.0, 40.0, n_h, 1.0e3, 1.0, 3.0e-17, 0.0, 1.0, nh_col_cm2, 1.0e14, 3.0, 0.2, 0.5,
                0.3, 0.2, 0.9, 1.0e-4,
            )
        };

        let thin = eval_oi(1.0e5, 1.0e18);
        let mod_tau = eval_oi(1.0e5, 5.0e21);
        let thick = eval_oi(1.0e5, 5.0e22);

        for t in [&thin, &mod_tau, &thick] {
            assert!(
                (t.cool_oi - (t.cool_oi63 + t.cool_oi145)).abs() <= 1.0e-12 * t.cool_oi.max(1.0e-30),
                "cool_oi must equal cool_oi63 + cool_oi145"
            );
        }

        // Coupled 3-level [O I]: trapping [O I] 63 μm builds up the intermediate ^3P_1 level,
        // which collisionally feeds ^3P_0 and slightly boosts optically thin [O I] 145 μm,
        // while [O I] 63 μm cooling drops sharply with optical depth.
        assert!(
            thick.cool_oi145 >= mod_tau.cool_oi145 && mod_tau.cool_oi145 >= thin.cool_oi145,
            "[O I] 145 should remain optically thin and rise slightly as 63 um trapping populates ^3P_1: thin={:.3e}, mod={:.3e}, thick={:.3e}",
            thin.cool_oi145,
            mod_tau.cool_oi145,
            thick.cool_oi145
        );
        assert!(
            thick.cool_oi63 < mod_tau.cool_oi63 && mod_tau.cool_oi63 < thin.cool_oi63,
            "[O I] 63 cooling must decrease with increasing optical depth: thin={:.3e}, mod={:.3e}, thick={:.3e}",
            thin.cool_oi63,
            mod_tau.cool_oi63,
            thick.cool_oi63
        );

        let r_thin = thin.cool_oi145 / thin.cool_oi63;
        let r_mod = mod_tau.cool_oi145 / mod_tau.cool_oi63;
        let r_thick = thick.cool_oi145 / thick.cool_oi63;
        assert!(
            r_thick > r_mod && r_mod > r_thin,
            "[O I] 145/63 must rise with optical-depth trapping: thin={r_thin:.4}, mod={r_mod:.4}, thick={r_thick:.4}"
        );
        // Must exceed the old hardcoded temperature-only ceiling (0.045 + 0.08 = 0.125) when optically thick
        assert!(
            r_thick > 0.125,
            "Optically thick [O I] 145/63 ({r_thick:.4}) should exceed the old hardcoded ceiling of 0.125"
        );

        // 2. Slab-level density dependence at fixed T = 250 K:
        // Optically thin: A_145 < A_63, so 145 thermalizes earlier and 145/63 drops at high density.
        let thin_low_n = eval_oi(1.0e2, 1.0e18);
        let thin_high_n = eval_oi(1.0e6, 1.0e18);
        let r_thin_low_n = thin_low_n.cool_oi145 / thin_low_n.cool_oi63;
        let r_thin_high_n = thin_high_n.cool_oi145 / thin_high_n.cool_oi63;
        assert!(
            r_thin_low_n > r_thin_high_n * 2.0,
            "Optically thin [O I] 145/63 must drop as 145 thermalizes at high n_H: low_n={r_thin_low_n:.4}, high_n={r_thin_high_n:.4}"
        );

        // Optically thick: A_63 * beta_63 < A_145, so 63 thermalizes/traps earlier and 145/63 rises at high density.
        let thick_low_n = eval_oi(1.0e3, 5.0e22);
        let thick_high_n = eval_oi(1.0e6, 5.0e22);
        let r_thick_low_n = thick_low_n.cool_oi145 / thick_low_n.cool_oi63;
        let r_thick_high_n = thick_high_n.cool_oi145 / thick_high_n.cool_oi63;
        assert!(
            r_thick_high_n > r_thick_low_n * 1.5,
            "Optically thick [O I] 145/63 must rise at high n_H due to 63 um trapping: low_n={r_thick_low_n:.4}, high_n={r_thick_high_n:.4}"
        );

        // 2b. Exact 3-level Boltzmann LTE limit for optically thin [O I] ^3P_{2,1,0}
        for temp_k in [250.0_f64, 1000.0_f64] {
            let n_h_lte = 1.0e9_f64;
            let lte = eval_slab_thermal(
                temp_k, 40.0, n_h_lte, 1.0e3, 1.0, 3.0e-17, 0.0, 1.0, 1.0e15, 1.0e14, 3.0, 0.2,
                0.5, 0.3, 0.2, 0.9, 1.0e-4,
            );
            let e1 = (-227.7 / temp_k).exp();
            let e2 = (-326.6 / temp_k).exp();
            let z = 1.0 + 0.6 * e1 + 0.2 * e2;
            let f1_lte = (0.6 * e1) / z;
            let f2_lte = (0.2 * e2) / z;
            let n_o0 = SOLAR_OXYGEN_ABUND * 0.9 * n_h_lte;
            let expected_63 = n_o0 * f1_lte * 8.91e-5 * 227.7 * K_BOLTZ_CGS;
            let expected_145 = n_o0 * f2_lte * 1.75e-5 * 98.9 * K_BOLTZ_CGS;
            assert!(
                (lte.cool_oi63 - expected_63).abs() / expected_63 < 2.0e-3,
                "LTE [O I] 63 mismatch at T={temp_k}K: got {:.5e}, expected {:.5e}",
                lte.cool_oi63,
                expected_63
            );
            assert!(
                (lte.cool_oi145 - expected_145).abs() / expected_145 < 2.0e-3,
                "LTE [O I] 145 mismatch at T={temp_k}K: got {:.5e}, expected {:.5e}",
                lte.cool_oi145,
                expected_145
            );
            let f1_imp = lte.cool_oi63 / (n_o0 * 8.91e-5 * 227.7 * K_BOLTZ_CGS);
            let f2_imp = lte.cool_oi145 / (n_o0 * 1.75e-5 * 98.9 * K_BOLTZ_CGS);
            assert!(
                f1_imp + f2_imp < 1.0,
                "LTE [O I] excited populations must sum to < 1.0: got {:.6}",
                f1_imp + f2_imp
            );
        }

        // 3. End-to-end solve_core_pdr: narrower linewidth raises tau_oi63 (lowers beta_oi63) and raises oi145_over_oi63
        let mut req_narrow = PdrAstrochemRequest::from_preset(PdrPreset::OrionBarPdr);
        req_narrow.delta_v_kms = 1.0;
        let mut req_broad = req_narrow.clone();
        req_broad.delta_v_kms = 20.0;
        let res_narrow = analyze_pdr_astrochem(&req_narrow);
        let res_broad = analyze_pdr_astrochem(&req_broad);
        assert!(
            res_narrow.oi145_over_oi63 > res_broad.oi145_over_oi63,
            "Orion Bar end-to-end [O I] 145/63 must increase when narrower dv raises tau_oi63: narrow={:.4}, broad={:.4}",
            res_narrow.oi145_over_oi63,
            res_broad.oi145_over_oi63
        );

        let mut arp_narrow = PdrAstrochemRequest::from_preset(PdrPreset::Arp220Ulirg);
        arp_narrow.delta_v_kms = 1.0;
        let mut arp_broad = arp_narrow.clone();
        arp_broad.delta_v_kms = 20.0;
        let res_arp_narrow = analyze_pdr_astrochem(&arp_narrow);
        let res_arp_broad = analyze_pdr_astrochem(&arp_broad);
        assert!(
            res_arp_narrow.oi145_over_oi63 > res_arp_broad.oi145_over_oi63 * 1.2,
            "Arp 220 end-to-end [O I] 145/63 must strongly increase when narrower dv traps [O I] 63: narrow={:.4}, broad={:.4}",
            res_arp_narrow.oi145_over_oi63,
            res_arp_broad.oi145_over_oi63
        );
    }

    #[test]
    fn test_ci_609_over_370_matches_boltzmann_lvg_cooling_ratio_not_constant_split() {
        let eval_ci = |temp_k: f64, n_h: f64| {
            eval_slab_thermal(
                temp_k, 20.0, n_h, 1.0e2, 1.0, 3.0e-17, 0.0, 2.0, 4.0e21, 1.0e16, 3.0, 0.0, 0.1,
                0.7, 0.2, 0.8, 1.0e-4,
            )
        };

        // 1. Temperature sweep at n_H = 1e3 cm^-3: cool_ci609 / cool_ci drops sharply with T (never constant 0.55)
        let f15 = {
            let e = eval_ci(15.0, 1.0e3);
            assert!(
                (e.cool_ci - (e.cool_ci609 + e.cool_ci370)).abs() <= 1.0e-12 * e.cool_ci.max(1.0e-30)
            );
            e.cool_ci609 / e.cool_ci
        };
        let f30 = {
            let e = eval_ci(30.0, 1.0e3);
            e.cool_ci609 / e.cool_ci
        };
        let f100 = {
            let e = eval_ci(100.0, 1.0e3);
            e.cool_ci609 / e.cool_ci
        };
        let f300 = {
            let e = eval_ci(300.0, 1.0e3);
            e.cool_ci609 / e.cool_ci
        };
        assert!(
            f15 > 0.60 && f30 < 0.45 && f100 < 0.22 && f300 < 0.18,
            "Expected [C I] 609 fraction to drop from >0.60 (15K) to <0.18 (300K): got 15K={f15:.3}, 30K={f30:.3}, 100K={f100:.3}, 300K={f300:.3}"
        );
        assert!(
            f15 > f30 && f30 > f100 && f100 > f300,
            "[C I] 609 cooling fraction must decrease monotonically with T"
        );

        // 2. Exact 3-level Boltzmann LTE limit (n_H = 1e8 cm^-3 >> n_crit)
        //    with shared partition function Z = 1 + 3 e^{-23.6/T} + 5 e^{-62.5/T}
        //    and strict population normalization f_0 + f_1 + f_2 == 1.0 (f_1 + f_2 < 1.0)
        for temp_k in [15.0_f64, 50.0_f64, 100.0_f64, 200.0_f64, 300.0_f64] {
            for r_coll in [0.0_f64, 1.0e-12, 1.0e-8, 1.0e-6, 1.0e-2] {
                let (f0, f1, f2) =
                    solve_3level_populations(1.0, 3.0, 5.0, 23.6, 62.5, 7.93e-8, 2.65e-7, r_coll, temp_k);
                assert!(
                    f0 >= 0.0 && f1 >= 0.0 && f2 >= 0.0,
                    "3-level [C I] populations must be non-negative: ({f0}, {f1}, {f2})"
                );
                assert!(
                    (f0 + f1 + f2 - 1.0).abs() <= 1.0e-12,
                    "3-level [C I] populations must sum to 1.0: got {:.15}",
                    f0 + f1 + f2
                );
                assert!(
                    f1 + f2 < 1.0,
                    "3-level [C I] excited populations must satisfy f1 + f2 < 1.0: got {:.15}",
                    f1 + f2
                );
            }
        }

        for temp_k in [50.0_f64, 100.0_f64, 200.0_f64] {
            let n_h_lte = 1.0e8_f64;
            let lte = eval_ci(temp_k, n_h_lte);
            let e1 = (-23.6 / temp_k).exp();
            let e2 = (-62.5 / temp_k).exp();
            let z = 1.0 + 3.0 * e1 + 5.0 * e2;
            let f1_lte = (3.0 * e1) / z;
            let f2_lte = (5.0 * e2) / z;
            let f0_lte = 1.0 / z;
            assert!((f0_lte + f1_lte + f2_lte - 1.0).abs() <= 1.0e-12);

            let n_c0 = SOLAR_CARBON_ABUND * 0.7 * n_h_lte;
            let expected_609 = n_c0 * f1_lte * 7.93e-8 * 23.6 * K_BOLTZ_CGS;
            let expected_370 = n_c0 * f2_lte * 2.65e-7 * 38.9 * K_BOLTZ_CGS;
            assert!(
                (lte.cool_ci609 - expected_609).abs() / expected_609 < 1.0e-3,
                "LTE [C I] 609 cooling mismatch at T={temp_k}K: got {:.5e}, expected {:.5e}",
                lte.cool_ci609,
                expected_609
            );
            assert!(
                (lte.cool_ci370 - expected_370).abs() / expected_370 < 1.0e-3,
                "LTE [C I] 370 cooling mismatch at T={temp_k}K: got {:.5e}, expected {:.5e}",
                lte.cool_ci370,
                expected_370
            );

            let f1_implied = lte.cool_ci609 / (n_c0 * 7.93e-8 * 23.6 * K_BOLTZ_CGS);
            let f2_implied = lte.cool_ci370 / (n_c0 * 2.65e-7 * 38.9 * K_BOLTZ_CGS);
            assert!(
                f1_implied + f2_implied < 1.0,
                "LTE implied [C I] excited populations must sum to < 1.0 at T={temp_k}K: got {:.6}",
                f1_implied + f2_implied
            );

            let expected_ratio = (3.0 * e1 * 7.93e-8 * 23.6) / (5.0 * e2 * 2.65e-7 * 38.9);
            let got_ratio = lte.cool_ci609 / lte.cool_ci370;
            assert!(
                (got_ratio - expected_ratio).abs() / expected_ratio < 1.0e-3,
                "LTE [C I] 609/370 mismatch at T={temp_k}K: got {got_ratio:.5}, expected {expected_ratio:.5}"
            );
        }

        // 3. Exact low-density 3-level collisional + radiative cascade (2 -> 1 -> 0) limit (n_H = 1e-2 cm^-3 << n_crit)
        let temp_low = 50.0_f64;
        let low_n = eval_ci(temp_low, 1.0e-2);
        let e1_low = (-23.6 / temp_low).exp();
        let e2_low = (-62.5 / temp_low).exp();
        let expected_low_n = ((3.0 * e1_low + 5.0 * e2_low) * 23.6) / (5.0 * e2_low * 38.9);
        let got_low_n = low_n.cool_ci609 / low_n.cool_ci370;
        assert!(
            (got_low_n - expected_low_n).abs() / expected_low_n < 1.0e-3,
            "Low-density [C I] 609/370 mismatch at T={temp_low}K: got {got_low_n:.5}, expected {expected_low_n:.5}"
        );

        // 4. End-to-end warm PDRs must not use the old hardcoded 0.55 split of total cool_ci
        for preset in [
            PdrPreset::OrionBarPdr,
            PdrPreset::M82Starburst,
            PdrPreset::Arp220Ulirg,
        ] {
            let req = PdrAstrochemRequest::from_preset(preset);
            let res = analyze_pdr_astrochem(&req);
            let n_h = 10.0_f64.powf(req.log10_nh_cm3);
            let inv_4pi = 1.0 / (4.0 * PI);
            let mut int_ci_hardcoded_55 = 0.0_f64;
            let mut prev_nh = 0.0_f64;
            for s in &res.slabs {
                let d_z_cm = (s.nh_col_cm2 - prev_nh) / n_h;
                prev_nh = s.nh_col_cm2;
                int_ci_hardcoded_55 += s.cool_ci_cgs * 0.55 * d_z_cm * inv_4pi;
            }
            let co10_cgs = (res.co_sled[0].intensity_w_m2_sr * 1.0e3).max(1.0e-18);
            let hardcoded_ratio = (int_ci_hardcoded_55 / co10_cgs).clamp(0.1, 250.0);
            assert!(
                res.ci609_over_co10 < hardcoded_ratio * 0.75,
                "Warm PDR {} should yield much lower [C I] 609/CO(1-0) than hardcoded 0.55 split: got {:.3} vs hardcoded {:.3}",
                preset.id(),
                res.ci609_over_co10,
                hardcoded_ratio
            );
        }
    }

    #[test]
    fn test_solve_lvg_co_sled_handles_extreme_and_nan_t_cmb() {
        let sled_high = solve_lvg_co_sled(1.0e4, 50.0, 1.0e17, 3.0, 5000.0);
        assert_eq!(sled_high.len(), CO_N_TRANSITIONS);
        assert!(sled_high.iter().all(|t| t.t_ex_k.is_finite() && t.intensity_w_m2_sr.is_finite()));

        let sled_nan = solve_lvg_co_sled(f64::NAN, f64::NAN, f64::NAN, f64::NAN, f64::NAN);
        assert_eq!(sled_nan.len(), CO_N_TRANSITIONS);
        assert!(sled_nan.iter().all(|t| t.t_ex_k.is_finite() && t.intensity_w_m2_sr.is_finite()));
    }

    #[test]
    fn test_lvg_co_sled_population_inversion_smooth_and_positive() {
        // Warm PDR conditions where CO(1-0) exhibits mild suprathermal population inversion (tau < 0)
        let sled = solve_lvg_co_sled(1.0e4, 100.0, 1.0e17, 3.0, 2.725);
        let co10 = &sled[0];
        assert!(
            co10.tau < 0.0,
            "Expected mild CO(1-0) population inversion (tau < 0), got tau={}",
            co10.tau
        );
        assert!(
            co10.t_r_k > 10.0 && co10.t_r_k < 30.0,
            "Inverted CO(1-0) must produce positive T_R ~ 14.9 K (not 0 K), got {:.3} K",
            co10.t_r_k
        );
        assert!(
            co10.intensity_w_m2_sr > 1.0e-12,
            "Inverted CO(1-0) intensity must not collapse to 1e-22 floor, got {:.3e}",
            co10.intensity_w_m2_sr
        );
        for tr in &sled {
            assert!(
                tr.flux_norm_to_10.is_finite() && tr.flux_norm_to_10 < 1.0e4,
                "{} SLED ratio normalized to CO(1-0) blew up: {:.3e}",
                tr.label,
                tr.flux_norm_to_10
            );
        }

        // Sweep density across tau = 0 to confirm smooth continuity without zero-flux collapse
        let mut prev_i = 0.0_f64;
        for log_n in [2.5_f64, 3.0, 3.5, 4.0, 4.5, 5.0] {
            let s = solve_lvg_co_sled(10.0_f64.powf(log_n), 100.0, 1.0e17, 3.0, 2.725);
            let i10 = s[0].intensity_w_m2_sr;
            assert!(
                i10 > 1.0e-12 && i10.is_finite(),
                "CO(1-0) intensity collapsed at log10(n_H2)={log_n}: {i10:.3e} (tau={:.4})",
                s[0].tau
            );
            if prev_i > 0.0 {
                let ratio = i10 / prev_i;
                assert!(
                    (0.1..=10.0).contains(&ratio),
                    "Discontinuous jump in CO(1-0) across tau=0 at log10(n_H2)={log_n}: ratio={ratio:.3}"
                );
            }
            prev_i = i10;
        }
    }

    #[test]
    fn test_stack_linear_solver_exactness() {
        let a = [
            [3.0, 2.0, -1.0],
            [2.0, -2.0, 4.0],
            [-1.0, 0.5, -1.0],
        ];
        let b = [1.0, -2.0, 0.0];
        let x = solve_linear_system(a, b);
        assert!((x[0] - 1.0).abs() < 1.0e-12);
        assert!((x[1] + 2.0).abs() < 1.0e-12);
        assert!((x[2] + 2.0).abs() < 1.0e-12);
    }

    #[test]
    fn test_perf_batch26_pdr_thermal_and_lvg_parity() {
        // 1. SlabThermalContext::eval_at_temp vs direct unhoisted heating & cooling formulas
        let t_dust = 35.0_f64;
        let n_h = 2.5e4_f64;
        let g0 = 3.0e3_f64;
        let z_sun = 1.2_f64;
        let zeta_cr = 1.0e-15_f64;
        let hx = 1.2e-22_f64;
        let av = 1.8_f64;
        let nh_col = 4.5e21_f64;
        let nco_col = 2.0e17_f64;
        let dv = 3.5_f64;
        let f_h2 = 0.65_f64;
        let f_cplus = 0.25_f64;
        let f_c0 = 0.35_f64;
        let f_co = 0.40_f64;
        let f_o0 = 0.72_f64;
        let x_e = 2.5e-4_f64;

        let ctx = SlabThermalContext::new(
            t_dust, n_h, g0, z_sun, zeta_cr, hx, av, nh_col, nco_col, dv, f_h2, f_cplus, f_c0,
            f_co, f_o0, x_e,
        );

        for &temp_k in &[12.0_f64, 65.0, 280.0, 1400.0, 6500.0] {
            let got = ctx.eval_at_temp(temp_k);
            let t = temp_k.clamp(2.7, 2.0e4);
            let n_e = (x_e * n_h).max(1.0e-7);
            let g_eff = g0 * (-1.8 * av).exp();
            let gamma_pe_ref =
                1.3e-24 * bakes_tielens_pe_efficiency(g_eff, t, n_e) * g_eff * n_h * z_sun;
            let gamma_h2_ref =
                2.0e-26 * g0 * (-2.2 * av).exp() * f_h2 * n_h * (n_h / (n_h + 5.0e4));
            let gamma_cr_ref = zeta_cr * n_h * (20.0 * EV_TO_ERG);
            let eta_x_ref = 0.14 + 0.72 * (x_e.powf(0.45) / (x_e.powf(0.45) + 0.10));
            let gamma_xray_ref = eta_x_ref * n_h * hx;
            let gas_grain_ref = 1.2e-33 * n_h * n_h * z_sun * t.sqrt() * (t - t_dust);
            let gamma_tot_ref =
                gamma_pe_ref + gamma_h2_ref + gamma_cr_ref + gamma_xray_ref + (-gas_grain_ref).max(0.0);

            assert!(
                (got.gamma_pe - gamma_pe_ref).abs() <= 1.0e-13 * gamma_pe_ref.max(1.0e-30),
                "gamma_pe mismatch at T={temp_k}"
            );
            assert!(
                (got.gamma_tot - gamma_tot_ref).abs() <= 1.0e-13 * gamma_tot_ref.max(1.0e-30),
                "gamma_tot mismatch at T={temp_k}"
            );
            assert!(got.lambda_tot.is_finite() && got.lambda_tot > 0.0);
        }

        // 2. CoMolecularData collisional prefactors match Yang+2010 formula
        let mol = co_molecular_data();
        let t_test = 180.0_f64;
        let t_scale = (t_test / 100.0).powf(0.32);
        for (u, row) in mol.coll_down_pref.iter().enumerate().skip(1) {
            for (l, &pref) in row.iter().enumerate().take(u) {
                let fast = pref * t_scale;
                let dj = (u - l) as f64;
                let uf = u as f64;
                let j_ladder_boost = 1.0 + 2.1 * (uf - 1.0) / (uf + 2.2);
                let parity = if (u - l) == 2 { 1.25 } else { 1.0 };
                let reference =
                    3.4e-11 * j_ladder_boost * t_scale * (-0.42 * (dj - 1.0)).exp() * parity;
                let rel = (fast - reference).abs() / reference.max(1.0e-30);
                assert!(rel < 1.0e-14, "coll_down_pref mismatch at ({u},{l}): rel={rel:.3e}");
            }
        }

        // 3. Cached templates & scorecard match fresh solve_core_pdr bit-identically
        let scorecard = compute_pdr_benchmark_scorecard();
        assert_eq!(scorecard.len(), PdrPreset::ALL.len());
        for (row, &preset) in scorecard.iter().zip(PdrPreset::ALL.iter()) {
            let fresh = solve_core_pdr(&PdrAstrochemRequest::from_preset(preset));
            assert_eq!(row.alpha_co.to_bits(), fresh.alpha_co.to_bits());
            assert_eq!(row.co_j_peak, fresh.co_j_peak);
            assert_eq!(
                row.co_dark_h2_fraction.to_bits(),
                fresh.co_dark_h2_fraction.to_bits()
            );
        }
    }

    #[test]
    fn wave106b_pdr_thermal_bisection_lvg_and_dust_golden_parity() {
        // 1. 3-level population solver e2 = e1 * e21 vs independent 3-exp reference
        for &temp_k in &[15.0_f64, 80.0, 350.0, 2200.0] {
            let (f0, f1, f2) = solve_3level_populations(
                5.0, 3.0, 1.0, 227.7, 326.6, 8.91e-5, 1.75e-5, 1.2e-4, temp_k,
            );
            assert!((f0 + f1 + f2 - 1.0).abs() < 1e-14);
            let e1 = (-227.7 / temp_k).exp();
            let e2 = (-326.6 / temp_k).exp();
            let e21 = (-(326.6 - 227.7) / temp_k).exp();
            let r = 1.2e-4;
            let c01 = (3.0 / 5.0) * e1 * r;
            let c02 = (1.0 / 5.0) * e2 * r;
            let c12 = (1.0 / 3.0) * e21 * r;
            let d1 = 8.91e-5 + r + c12;
            let d2 = 1.75e-5 + 2.0 * r;
            let r21 = 1.75e-5 + r;
            let det = (8.91e-5 + r) * d2 + c12 * r;
            let u1 = (c01 * d2 + r21 * c02) / det;
            let u2 = (d1 * c02 + c12 * c01) / det;
            let z = 1.0 + u1 + u2;
            assert!(((f1 - u1 / z) / (u1 / z).max(1e-30)).abs() <= 1e-12);
            assert!(((f2 - u2 / z) / (u2 / z).max(1e-30)).abs() <= 1e-12);
        }

        // 2. LVG bg_occ * t_nu matches radiation_temp_k(nu, t_cmb) to <= 1e-12
        let mol = co_molecular_data();
        for &t_cmb in &[2.7255_f64, 10.9, 21.8] {
            for idx in 0..CO_N_TRANSITIONS {
                let x_bg = (mol.t_nu[idx] / t_cmb).clamp(1.0e-5, 500.0);
                let fast = mol.t_nu[idx] / x_bg.exp_m1();
                let reference = radiation_temp_k(mol.freqs_hz[idx], t_cmb);
                let rel = (fast - reference).abs() / reference.max(1e-30);
                assert!(
                    rel <= 1e-12,
                    "j_bg parity mismatch at idx={idx}, T_cmb={t_cmb}: rel={rel:.3e}"
                );
            }
        }

        // 3. Full PDR + LVG solve preserves dust temp & physical invariants across presets
        for &preset in &[
            PdrPreset::OrionBarPdr,
            PdrPreset::Arp220Ulirg,
            PdrPreset::LowZDwarfLmc,
        ] {
            let req = PdrAstrochemRequest::from_preset(preset);
            let out = solve_core_pdr(&req);
            assert_eq!(out.slabs.len(), PDR_N_SLABS);
            assert_eq!(out.co_sled.len(), CO_N_TRANSITIONS);
            let t_dust_ref = dust_temperature_k(
                10.0_f64.powf(req.log10_g0),
                out.slabs[40].av_mag,
                req.xray_flux_cgs,
                out.t_cmb_k,
            );
            let rel_dust = (out.slabs[40].t_dust_k - t_dust_ref).abs() / t_dust_ref;
            assert!(
                rel_dust <= 1e-12,
                "dust temp parity mismatch: rel={rel_dust:.3e}"
            );
            assert!(out.t_gas_surface_k.is_finite() && out.t_gas_surface_k > 10.0);
            assert!(out.alpha_co.is_finite() && out.alpha_co > 0.4);
        }
    }
}
