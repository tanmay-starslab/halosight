//! 16-ion atomic transition database and selectable CLOUDY 4D ionization equilibrium grids
//! (`CLOUDY c17.03 / FG11` and an approximate FG20 variant of it).
//!
//! Embeds the pre-computed CLOUDY c17.03 4D ionization fraction lookup table
//! (FG11 UVB, GASS10 solar abundances, `temet` `hydrogen.uvbPhotoionAtten` self-shielding)
//! across `(redshift z in [0, 0.5, 1, 2, 3], log10 nH in [-7..+4], log10 Z/Zsun in [-3..+1], log10 T in [3..9])`,
//! and an approximate FG20 response (`c23-fg20`): the same c17.03 table evaluated with hand-set
//! offsets (Faucher-Giguere 2020 UVB log U shift `-0.18 dex` at z=0, a He II boost for high ions at
//! z >= 2, and small dielectronic-recombination terms). It is not a CLOUDY c23.01 grid.
//!
//! Covers neutral, low, intermediate, high, and X-ray ions across ISM, CGM, ICM, and IGM:
//! `HI, OI, MgII, FeII, SiII, CII, SiIII, CIII, SiIV, CIV, NV, OVI, NeVIII, OVII, OVIII, FeXVII`.

use serde::{Deserialize, Serialize};
use std::str::FromStr;

/// Embedded CLOUDY c17.03 uint8 lookup table `(16, 5, 56, 6, 61)` = 1,639,680 bytes.
static CLOUDY_ION_LUT: &[u8] = include_bytes!("../data/cloudy_ions_16.bin");

pub const CLOUDY_ION_PROVENANCE: &str =
    "CLOUDY c17.03 (FG11 UVB, GASS10 solar abundances, temet hydrogen.uvbPhotoionAtten self-shielding)";

pub const CLOUDY_C23_FG20_PROVENANCE: &str =
    "Approximate FG20: CLOUDY c17.03 / FG11 table with hand-set offsets (-0.18 dex log U shift at z=0, He II boost for high ions at z>=2, small C/O/Si dielectronic recombination terms); not a CLOUDY c23.01 run";

/// Selectable CLOUDY photoionization/collisional ionization equilibrium grid.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
pub enum IonizationModel {
    /// Embedded bit-exact CLOUDY c17.03 / FG11 grid (THOR / IllustrisTNG reference).
    #[default]
    #[serde(rename = "c17-fg11")]
    Cloudy17Fg11,
    /// Approximate FG20 response: the c17.03 / FG11 grid with hand-set offsets (not a c23.01 grid).
    #[serde(rename = "c23-fg20")]
    Cloudy23Fg20,
}

/// All selectable ionization models in canonical display order.
pub const ALL_IONIZATION_MODELS: [IonizationModel; 2] = [
    IonizationModel::Cloudy17Fg11,
    IonizationModel::Cloudy23Fg20,
];

/// Serializable metadata describing a selectable CLOUDY ionization model.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IonizationModelInfo {
    pub id: String,
    pub aliases: Vec<String>,
    pub label: String,
    pub cloudy_version: String,
    pub uvb: String,
    pub provenance: String,
    pub is_default: bool,
    pub description: String,
}

impl IonizationModel {
    /// Canonical machine identifier (`"c17-fg11"` or `"c23-fg20"`).
    #[inline]
    pub const fn id(self) -> &'static str {
        match self {
            Self::Cloudy17Fg11 => "c17-fg11",
            Self::Cloudy23Fg20 => "c23-fg20",
        }
    }

    /// Human-readable display label (`"CLOUDY c17.03 / FG11"` or `"FG20 approx. (c17.03 + offsets)"`).
    #[inline]
    pub const fn label(self) -> &'static str {
        match self {
            Self::Cloudy17Fg11 => "CLOUDY c17.03 / FG11",
            Self::Cloudy23Fg20 => "FG20 approx. (c17.03 + offsets)",
        }
    }

    /// Full scientific provenance string.
    #[inline]
    pub const fn provenance(self) -> &'static str {
        match self {
            Self::Cloudy17Fg11 => CLOUDY_ION_PROVENANCE,
            Self::Cloudy23Fg20 => CLOUDY_C23_FG20_PROVENANCE,
        }
    }

    /// Parse a model identifier string (`"c17-fg11"`, `"c17"`, `"c23-fg20"`, `"c23"`, etc.).
    pub fn from_name(s: &str) -> Option<Self> {
        let key = s.trim().to_ascii_lowercase().replace([' ', '_'], "-");
        match key.as_str() {
            "c17-fg11" | "c17" | "c17.03" | "c17.03-fg11" | "cloudy17" | "cloudy17-fg11"
            | "fg11" => Some(Self::Cloudy17Fg11),
            "c23-fg20" | "c23" | "c23.01" | "c23.01-fg20" | "cloudy23" | "cloudy23-fg20"
            | "fg20" => Some(Self::Cloudy23Fg20),
            _ => None,
        }
    }

    /// Structured metadata for API discovery (`GET /api/cloudy/models`).
    pub fn info(self) -> IonizationModelInfo {
        match self {
            Self::Cloudy17Fg11 => IonizationModelInfo {
                id: self.id().to_string(),
                aliases: vec!["c17-fg11".into(), "c17".into()],
                label: self.label().to_string(),
                cloudy_version: "c17.03".to_string(),
                uvb: "FG11".to_string(),
                provenance: self.provenance().to_string(),
                is_default: true,
                description: "Embedded bit-exact CLOUDY c17.03 4D CIE+PIE lookup table with Faucher-Giguere (2011) UVB, GASS10 solar abundances, and temet self-shielding (THOR / IllustrisTNG reference).".to_string(),
            },
            Self::Cloudy23Fg20 => IonizationModelInfo {
                id: self.id().to_string(),
                aliases: vec!["c23-fg20".into(), "c23".into()],
                label: self.label().to_string(),
                cloudy_version: "c17.03".to_string(),
                uvb: "FG20".to_string(),
                provenance: self.provenance().to_string(),
                is_default: false,
                description: "Approximation to a Faucher-Giguere (2020) UVB: the c17.03 / FG11 table evaluated with hand-set offsets (-0.18 dex log U shift at z=0, He II boost for high ions at z>=2, small C/O/Si dielectronic recombination terms), fading to the c17.03 values in dense or hot CIE gas. Not a CLOUDY c23.01 run.".to_string(),
            },
        }
    }
}

impl FromStr for IonizationModel {
    type Err = String;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        Self::from_name(s).ok_or_else(|| {
            format!("Unknown ionization model '{s}' (expected 'c17-fg11' or 'c23-fg20')")
        })
    }
}

/// Return metadata for all selectable CLOUDY ionization models.
pub fn ionization_model_catalog() -> Vec<IonizationModelInfo> {
    ALL_IONIZATION_MODELS.iter().map(|m| m.info()).collect()
}

fn default_model_id() -> String {
    IonizationModel::Cloudy17Fg11.id().to_string()
}

fn default_model_label() -> String {
    IonizationModel::Cloudy17Fg11.label().to_string()
}

fn default_model_provenance() -> String {
    IonizationModel::Cloudy17Fg11.provenance().to_string()
}

pub const Z_RED_LEN: usize = 5;
pub const REDSHIFT_GRID: [f64; Z_RED_LEN] = [0.0, 0.5, 1.0, 2.0, 3.0];

pub const NH_LEN: usize = 56;
pub const NH_MIN: f64 = -7.0;
pub const NH_MAX: f64 = 4.0;

pub const Z_LEN: usize = 6;
pub const Z_MIN: f64 = -3.0;
pub const Z_MAX: f64 = 1.0;

pub const T_LEN: usize = 61;
pub const T_MIN: f64 = 3.0;
pub const T_MAX: f64 = 9.0;

pub const LOGF_MIN: f64 = -12.0;
pub const LOGF_MAX: f64 = 0.0;

/// Canonical 16 astrophysical ions tracked by Cosmic Gas Studio.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum IonId {
    HI = 0,
    OI = 1,
    MgII = 2,
    FeII = 3,
    SiII = 4,
    CII = 5,
    SiIII = 6,
    CIII = 7,
    SiIV = 8,
    CIV = 9,
    NV = 10,
    OVI = 11,
    NeVIII = 12,
    OVII = 13,
    OVIII = 14,
    FeXVII = 15,
}

pub const NUM_IONS: usize = 16;

/// Ordered list of all 16 ions.
pub const ALL_IONS: [IonId; NUM_IONS] = [
    IonId::HI,
    IonId::OI,
    IonId::MgII,
    IonId::FeII,
    IonId::SiII,
    IonId::CII,
    IonId::SiIII,
    IonId::CIII,
    IonId::SiIV,
    IonId::CIV,
    IonId::NV,
    IonId::OVI,
    IonId::NeVIII,
    IonId::OVII,
    IonId::OVIII,
    IonId::FeXVII,
];

/// Atomic and ionization parameters for a single resonance transition.
#[derive(Debug, Clone, Copy, Serialize)]
pub struct IonSpec {
    pub id: IonId,
    pub name: &'static str,
    pub label: &'static str,
    /// Rest wavelength in Angstroms.
    pub lambda_a: f64,
    /// Oscillator strength (dimensionless).
    pub f_osc: f64,
    /// Natural radiative damping constant Gamma [s^-1].
    pub gamma_s: f64,
    /// Atomic mass [amu].
    pub mass_amu: f64,
    /// Solar elemental abundance by number (X/H)_sun (Asplund et al. 2009).
    pub solar_abundance: f64,
    /// Whether this ion scales linearly with metallicity Z/Zsun (false for HI).
    pub scales_with_z: bool,
    /// Peak CIE log10(T / K).
    pub log_t_cie: f64,
    /// CIE Gaussian width in log10(T).
    pub sigma_log_t: f64,
    /// Peak CIE ionization fraction.
    pub f_cie_peak: f64,
    /// Peak PIE log10(U) ionization parameter (if photoionized).
    pub log_u_pie: f64,
    /// PIE Gaussian width in log10(U).
    pub sigma_log_u: f64,
    /// Peak PIE ionization fraction at T ~ 10^4 K.
    pub f_pie_peak: f64,
    /// Upper log10(T) cutoff for photoionization regime.
    pub log_t_pie_max: f64,
    /// Excitation energy E_exc / k_B [K] for emission surface-brightness kernel.
    pub t_exc_k: f64,
}

/// Complete atomic and CIE/PIE table for all 16 ions (Morton 2003; Verner et al. 1996;
/// Asplund et al. 2009; Gnat & Sternberg 2007; Oppenheimer & Schaye 2013).
/// The lambda / f / Gamma columns must match the fitter's `voigt_fit::LINE_ID_CATALOG`
/// (pinned by `test_ion_specs_match_line_id_catalog`).
pub const ION_SPECS: [IonSpec; NUM_IONS] = [
    IonSpec {
        id: IonId::HI,
        name: "HI",
        label: "HI 1216",
        lambda_a: 1215.6701,
        f_osc: 0.4164,
        gamma_s: 6.265e8,
        mass_amu: 1.00794,
        solar_abundance: 1.0,
        scales_with_z: false,
        log_t_cie: 3.80,
        sigma_log_t: 0.35,
        f_cie_peak: 0.99,
        log_u_pie: -4.5,
        sigma_log_u: 1.2,
        f_pie_peak: 0.95,
        log_t_pie_max: 4.6,
        t_exc_k: 1.18e5,
    },
    IonSpec {
        id: IonId::OI,
        name: "OI",
        label: "OI 1302",
        lambda_a: 1302.1685,
        f_osc: 0.0480,
        gamma_s: 5.65e8, // Morton (2003) Table 2 Gamma column (damping constant), not the single-branch A
        mass_amu: 15.9994,
        solar_abundance: 4.90e-4,
        scales_with_z: true,
        log_t_cie: 3.70,
        sigma_log_t: 0.32,
        f_cie_peak: 0.95,
        log_u_pie: -4.8,
        sigma_log_u: 0.85,
        f_pie_peak: 0.90,
        log_t_pie_max: 4.3,
        t_exc_k: 1.10e5,
    },
    IonSpec {
        id: IonId::MgII,
        name: "MgII",
        label: "MgII 2796",
        lambda_a: 2796.3543,
        f_osc: 0.6155,
        gamma_s: 2.625e8,
        mass_amu: 24.305,
        solar_abundance: 3.98e-5,
        scales_with_z: true,
        log_t_cie: 4.15,
        sigma_log_t: 0.22,
        f_cie_peak: 0.85,
        log_u_pie: -3.2,
        sigma_log_u: 0.75,
        f_pie_peak: 0.80,
        log_t_pie_max: 4.5,
        t_exc_k: 5.14e4,
    },
    IonSpec {
        id: IonId::FeII,
        name: "FeII",
        label: "FeII 2600",
        lambda_a: 2600.1729,
        f_osc: 0.2394,
        gamma_s: 2.70e8, // Morton (2003, ApJS 149, 205) Table 2 (total Gamma = A_2600 + A_2626)
        mass_amu: 55.845,
        solar_abundance: 3.16e-5,
        scales_with_z: true,
        log_t_cie: 4.12,
        sigma_log_t: 0.22,
        f_cie_peak: 0.85,
        log_u_pie: -3.4,
        sigma_log_u: 0.70,
        f_pie_peak: 0.78,
        log_t_pie_max: 4.45,
        t_exc_k: 5.53e4,
    },
    IonSpec {
        id: IonId::SiII,
        name: "SiII",
        label: "SiII 1260",
        lambda_a: 1260.4221,
        f_osc: 1.180,
        gamma_s: 2.95e9, // Morton (2003, ApJS 149, 205) Table 2
        mass_amu: 28.0855,
        solar_abundance: 3.24e-5,
        scales_with_z: true,
        log_t_cie: 4.18,
        sigma_log_t: 0.22,
        f_cie_peak: 0.85,
        log_u_pie: -3.1,
        sigma_log_u: 0.75,
        f_pie_peak: 0.82,
        log_t_pie_max: 4.55,
        t_exc_k: 1.14e5,
    },
    IonSpec {
        id: IonId::CII,
        name: "CII",
        label: "CII 1335",
        lambda_a: 1334.5323,
        f_osc: 0.1278,
        gamma_s: 2.88e8,
        mass_amu: 12.0107,
        solar_abundance: 2.69e-4,
        scales_with_z: true,
        log_t_cie: 4.35,
        sigma_log_t: 0.24,
        f_cie_peak: 0.88,
        log_u_pie: -2.9,
        sigma_log_u: 0.80,
        f_pie_peak: 0.84,
        log_t_pie_max: 4.65,
        t_exc_k: 1.08e5,
    },
    IonSpec {
        id: IonId::SiIII,
        name: "SiIII",
        label: "SiIII 1207",
        lambda_a: 1206.5000,
        f_osc: 1.630,
        gamma_s: 2.48e9, // Morton (2003, ApJS 149, 205) Table 2
        mass_amu: 28.0855,
        solar_abundance: 3.24e-5,
        scales_with_z: true,
        log_t_cie: 4.55,
        sigma_log_t: 0.23,
        f_cie_peak: 0.82,
        log_u_pie: -2.2,
        sigma_log_u: 0.65,
        f_pie_peak: 0.75,
        log_t_pie_max: 4.80,
        t_exc_k: 1.19e5,
    },
    IonSpec {
        id: IonId::CIII,
        name: "CIII",
        label: "CIII 977",
        lambda_a: 977.0201,
        f_osc: 0.7570,
        gamma_s: 1.76e9, // Morton (2003, ApJS 149, 205) Table 2
        mass_amu: 12.0107,
        solar_abundance: 2.69e-4,
        scales_with_z: true,
        log_t_cie: 4.82,
        sigma_log_t: 0.24,
        f_cie_peak: 0.85,
        log_u_pie: -1.9,
        sigma_log_u: 0.65,
        f_pie_peak: 0.78,
        log_t_pie_max: 4.95,
        t_exc_k: 1.47e5,
    },
    IonSpec {
        id: IonId::SiIV,
        name: "SiIV",
        label: "SiIV 1394",
        lambda_a: 1393.7602, // Morton (2003); 1393.755 is the superseded Morton (1991) value
        f_osc: 0.5130,
        gamma_s: 8.80e8,
        mass_amu: 28.0855,
        solar_abundance: 3.24e-5,
        scales_with_z: true,
        log_t_cie: 4.85,
        sigma_log_t: 0.20,
        f_cie_peak: 0.42,
        log_u_pie: -1.6,
        sigma_log_u: 0.55,
        f_pie_peak: 0.45,
        log_t_pie_max: 5.05,
        t_exc_k: 1.03e5,
    },
    IonSpec {
        id: IonId::CIV,
        name: "CIV",
        label: "CIV 1548",
        lambda_a: 1548.2040, // Morton (2003); 1548.195 is the superseded Morton (1991) value
        f_osc: 0.1899,
        gamma_s: 2.643e8,
        mass_amu: 12.0107,
        solar_abundance: 2.69e-4,
        scales_with_z: true,
        log_t_cie: 5.02,
        sigma_log_t: 0.19,
        f_cie_peak: 0.36,
        log_u_pie: -1.3,
        sigma_log_u: 0.55,
        f_pie_peak: 0.42,
        log_t_pie_max: 5.15,
        t_exc_k: 9.29e4,
    },
    IonSpec {
        id: IonId::NV,
        name: "NV",
        label: "NV 1239",
        lambda_a: 1238.8210,
        f_osc: 0.1560,
        gamma_s: 3.40e8,
        mass_amu: 14.0067,
        solar_abundance: 6.76e-5,
        scales_with_z: true,
        log_t_cie: 5.26,
        sigma_log_t: 0.18,
        f_cie_peak: 0.24,
        log_u_pie: -0.9,
        sigma_log_u: 0.50,
        f_pie_peak: 0.22,
        log_t_pie_max: 5.30,
        t_exc_k: 1.16e5,
    },
    IonSpec {
        id: IonId::OVI,
        name: "OVI",
        label: "OVI 1032",
        lambda_a: 1031.9261,
        f_osc: 0.1325,
        gamma_s: 4.149e8,
        mass_amu: 15.9994,
        solar_abundance: 4.90e-4,
        scales_with_z: true,
        log_t_cie: 5.48,
        sigma_log_t: 0.19,
        f_cie_peak: 0.22,
        log_u_pie: -0.5,
        sigma_log_u: 0.50,
        f_pie_peak: 0.20,
        log_t_pie_max: 5.45,
        t_exc_k: 1.39e5,
    },
    IonSpec {
        id: IonId::NeVIII,
        name: "NeVIII",
        label: "NeVIII 770",
        lambda_a: 770.4090,
        f_osc: 0.1030,
        gamma_s: 5.79e8,
        mass_amu: 20.1797,
        solar_abundance: 8.51e-5,
        scales_with_z: true,
        log_t_cie: 5.82,
        sigma_log_t: 0.20,
        f_cie_peak: 0.24,
        log_u_pie: 0.1,
        sigma_log_u: 0.45,
        f_pie_peak: 0.12,
        log_t_pie_max: 5.65,
        t_exc_k: 1.87e5,
    },
    IonSpec {
        id: IonId::OVII,
        name: "OVII",
        label: "OVII 21.6",
        lambda_a: 21.6019,
        f_osc: 0.6960,
        gamma_s: 3.31e12,
        mass_amu: 15.9994,
        solar_abundance: 4.90e-4,
        scales_with_z: true,
        log_t_cie: 6.05,
        sigma_log_t: 0.34,
        f_cie_peak: 0.96,
        log_u_pie: 0.8,
        sigma_log_u: 0.55,
        f_pie_peak: 0.35,
        log_t_pie_max: 5.80,
        t_exc_k: 6.66e6,
    },
    IonSpec {
        id: IonId::OVIII,
        name: "OVIII",
        label: "OVIII 18.97",
        // Blended Ly-alpha doublet (18.9671 + 18.9725, f = 0.277 + 0.139; Verner et al. 1996),
        // the same convention the fitter (LINE_ID_CATALOG) and UI use.
        // shortcut: the components are 85 km/s apart, so the blend is exact only for optically
        // thin lines at R <~ 1000; split into two lines for saturated or high-R O VIII.
        lambda_a: 18.9689,
        f_osc: 0.416,
        gamma_s: 2.57e12,
        mass_amu: 15.9994,
        solar_abundance: 4.90e-4,
        scales_with_z: true,
        log_t_cie: 6.45,
        sigma_log_t: 0.28,
        f_cie_peak: 0.45,
        log_u_pie: 1.5,
        sigma_log_u: 0.50,
        f_pie_peak: 0.15,
        log_t_pie_max: 6.00,
        t_exc_k: 7.58e6,
    },
    IonSpec {
        id: IonId::FeXVII,
        name: "FeXVII",
        label: "FeXVII 15.01",
        lambda_a: 15.0140,
        // 3C line 2p6 1S0 - 2p5 3d 1P1: NIST ASD (Kramida et al.), A_ki = 2.28e13 s^-1, f = 2.31
        // (accuracy C+); EBIT measurement f = 2.32 +/- 0.17 (Kuehn et al. 2022, PRL 129, 245001).
        // Gamma = A_ki (SALSA, Nelson et al. 2025, Sect. 2.4: sum of Einstein A coefficients).
        f_osc: 2.31,
        gamma_s: 2.28e13,
        mass_amu: 55.845,
        solar_abundance: 3.16e-5,
        scales_with_z: true,
        log_t_cie: 6.65,
        sigma_log_t: 0.25,
        f_cie_peak: 0.62,
        log_u_pie: 2.0,
        sigma_log_u: 0.45,
        f_pie_peak: 0.08,
        log_t_pie_max: 6.10,
        t_exc_k: 9.58e6,
    },
];

impl IonSpec {
    /// Observing band of the transition ("UV", "EUV" or "X-ray"), split at 100 A and the
    /// 912 A Lyman limit; the same rule the UI catalogue uses.
    pub fn band(&self) -> &'static str {
        if self.lambda_a < 100.0 {
            "X-ray"
        } else if self.lambda_a < 912.0 {
            "EUV"
        } else {
            "UV"
        }
    }
}

impl IonId {
    #[inline]
    pub fn spec(self) -> &'static IonSpec {
        &ION_SPECS[self as usize]
    }

    #[inline]
    pub fn index(self) -> usize {
        self as usize
    }

    pub fn from_name(s: &str) -> Option<Self> {
        let key = s.trim().to_ascii_lowercase().replace([' ', '_', '-'], "");
        let lookup = |k: &str| match k {
            "hi" | "lya" | "lyalpha" | "hi1216" => Some(Self::HI),
            "oi" | "oi1302" => Some(Self::OI),
            "mgii" | "mgii2796" => Some(Self::MgII),
            "feii" | "feii2600" => Some(Self::FeII),
            "siii" | "siii1260" => Some(Self::SiII),
            "cii" | "cii1335" | "cii1334" => Some(Self::CII),
            "siiii" | "siiii1207" | "siiii1206" => Some(Self::SiIII),
            "ciii" | "ciii977" => Some(Self::CIII),
            "siiv" | "siiv1394" => Some(Self::SiIV),
            "civ" | "civ1548" => Some(Self::CIV),
            "nv" | "nv1239" => Some(Self::NV),
            "ovi" | "ovi1032" => Some(Self::OVI),
            "neviii" | "neviii770" => Some(Self::NeVIII),
            "ovii" | "ovii21.6" | "ovii216" => Some(Self::OVII),
            "oviii" | "oviii18.97" | "oviii1897" => Some(Self::OVIII),
            "fexvii" | "fexvii15.01" | "fexvii1501" => Some(Self::FeXVII),
            _ => None,
        };
        if let Some(ion) = lookup(&key) {
            return Some(ion);
        }
        // Fallback: allow flexible ion+wavelength strings such as "OVI 1038", "CIV 1551",
        // "MgII 2796/03", or "O VI 1031.9 A" by stripping a trailing numeric wavelength suffix.
        let alpha_end = key
            .find(|c: char| !c.is_ascii_alphabetic())
            .unwrap_or(key.len());
        if alpha_end > 0 && alpha_end < key.len() {
            let prefix = &key[..alpha_end];
            let suffix = &key[alpha_end..];
            let suffix_is_wavelength = suffix
                .chars()
                .all(|c| c.is_ascii_digit() || matches!(c, '.' | '/' | 'a' | 'å'));
            if suffix_is_wavelength {
                return lookup(prefix);
            }
        }
        None
    }
}

const NH_INV_SPAN: f64 = (NH_LEN - 1) as f64 / (NH_MAX - NH_MIN);
const Z_INV_SPAN: f64 = (Z_LEN - 1) as f64 / (Z_MAX - Z_MIN);
const T_INV_SPAN: f64 = (T_LEN - 1) as f64 / (T_MAX - T_MIN);

const LUT_Z_STRIDE: usize = T_LEN;
const LUT_NH_STRIDE: usize = Z_LEN * T_LEN;
const LUT_Z_RED_STRIDE: usize = NH_LEN * LUT_NH_STRIDE;
const LUT_ION_STRIDE: usize = Z_RED_LEN * LUT_Z_RED_STRIDE;

const fn build_decode_u8_logf_lut() -> [f64; 256] {
    let mut lut = [LOGF_MIN; 256];
    let mut q = 1usize;
    while q < 256 {
        lut[q] = LOGF_MIN + (q as f64 / 255.0) * (LOGF_MAX - LOGF_MIN);
        q += 1;
    }
    lut
}

static DECODE_U8_LOGF_LUT: [f64; 256] = build_decode_u8_logf_lut();

#[inline]
fn decode_u8_logf(q: u8) -> f64 {
    DECODE_U8_LOGF_LUT[q as usize]
}

/// Precomputed 4D quadrilinear interpolation coordinates for `(z, log10 nH, log10 Z/Zsun, log10 T)`.
#[derive(Debug, Clone, Copy)]
struct InterpCoords4D {
    iz_r0: usize,
    fz_r: f64,
    i_nh0: usize,
    f_nh: f64,
    i_z0: usize,
    f_z: f64,
    i_t0: usize,
    f_t: f64,
}

impl InterpCoords4D {
    #[inline]
    fn redshift_coords(redshift: f64) -> (usize, f64) {
        let z_safe = if redshift.is_finite() {
            redshift
        } else {
            REDSHIFT_GRID[0]
        };
        let z_clamped = z_safe.clamp(REDSHIFT_GRID[0], REDSHIFT_GRID[Z_RED_LEN - 1]);
        let mut iz_r0 = 0usize;
        for (k, &zg) in REDSHIFT_GRID.iter().enumerate().take(Z_RED_LEN - 1) {
            if z_clamped >= zg {
                iz_r0 = k;
            }
        }
        let z0 = REDSHIFT_GRID[iz_r0];
        let z1 = REDSHIFT_GRID[iz_r0 + 1];
        let fz_r = ((z_clamped - z0) / (z1 - z0)).clamp(0.0, 1.0);
        (iz_r0, fz_r)
    }

    #[inline]
    fn from_physical(n_h_cm3: f64, temp_k: f64, metallicity_zsun: f64, redshift: f64) -> Self {
        let log_nh = n_h_cm3.max(1e-12).log10().clamp(NH_MIN, NH_MAX);
        let log_z = metallicity_zsun.max(1e-6).log10().clamp(Z_MIN, Z_MAX);
        let log_t = temp_k.max(10.0).log10().clamp(T_MIN, T_MAX);
        Self::from_log(log_nh, log_z, log_t, redshift)
    }

    #[inline]
    fn from_log(log_nh: f64, log_z: f64, log_t: f64, redshift: f64) -> Self {
        let (iz_r0, fz_r) = Self::redshift_coords(redshift);
        let log_nh_safe = if log_nh.is_finite() { log_nh } else { NH_MIN };
        let log_z_safe = if log_z.is_finite() { log_z } else { Z_MIN };
        let log_t_safe = if log_t.is_finite() { log_t } else { T_MIN };

        let x_nh = (log_nh_safe.clamp(NH_MIN, NH_MAX) - NH_MIN) * NH_INV_SPAN;
        let x_z = (log_z_safe.clamp(Z_MIN, Z_MAX) - Z_MIN) * Z_INV_SPAN;
        let x_t = (log_t_safe.clamp(T_MIN, T_MAX) - T_MIN) * T_INV_SPAN;

        let i_nh0 = (x_nh.floor() as usize).min(NH_LEN - 2);
        let i_z0 = (x_z.floor() as usize).min(Z_LEN - 2);
        let i_t0 = (x_t.floor() as usize).min(T_LEN - 2);

        Self {
            iz_r0,
            fz_r,
            i_nh0,
            f_nh: (x_nh - i_nh0 as f64).clamp(0.0, 1.0),
            i_z0,
            f_z: (x_z - i_z0 as f64).clamp(0.0, 1.0),
            i_t0,
            f_t: (x_t - i_t0 as f64).clamp(0.0, 1.0),
        }
    }

    /// Evaluate exact 4D quadrilinear interpolation in `log10(f_ion)` for `ion_idx`.
    /// Returns `None` when all 16 bounding grid corners are quantized zero (`q == 0`).
    #[inline]
    fn eval_log10_fraction(&self, ion_idx: usize) -> Option<f64> {
        let base0 = ion_idx * LUT_ION_STRIDE
            + self.iz_r0 * LUT_Z_RED_STRIDE
            + self.i_nh0 * LUT_NH_STRIDE
            + self.i_z0 * LUT_Z_STRIDE
            + self.i_t0;

        let lut = CLOUDY_ION_LUT;
        let q0000 = lut[base0];
        let q0001 = lut[base0 + 1];
        let q0010 = lut[base0 + LUT_Z_STRIDE];
        let q0011 = lut[base0 + LUT_Z_STRIDE + 1];
        let b01 = base0 + LUT_NH_STRIDE;
        let q0100 = lut[b01];
        let q0101 = lut[b01 + 1];
        let q0110 = lut[b01 + LUT_Z_STRIDE];
        let q0111 = lut[b01 + LUT_Z_STRIDE + 1];
        let mask0 = q0000 | q0001 | q0010 | q0011 | q0100 | q0101 | q0110 | q0111;

        let ft = self.f_t;
        let fz = self.f_z;
        let fnh = self.f_nh;

        // Exact redshift grid node fast path (e.g. z = 0, 0.5, 1, 2, 3): skip iz_r0 + 1 slice entirely.
        if self.fz_r == 0.0 {
            if mask0 == 0 {
                return None;
            }
            let m000 = decode_u8_logf(q0000);
            let m00 = m000 + (decode_u8_logf(q0001) - m000) * ft;
            let m010 = decode_u8_logf(q0010);
            let m01 = m010 + (decode_u8_logf(q0011) - m010) * ft;
            let nh00 = m00 + (m01 - m00) * fz;

            let m100 = decode_u8_logf(q0100);
            let m10 = m100 + (decode_u8_logf(q0101) - m100) * ft;
            let m110 = decode_u8_logf(q0110);
            let m11 = m110 + (decode_u8_logf(q0111) - m110) * ft;
            let nh01 = m10 + (m11 - m10) * fz;
            return Some((nh00 + (nh01 - nh00) * fnh).clamp(LOGF_MIN, LOGF_MAX));
        }

        let base1 = base0 + LUT_Z_RED_STRIDE;
        let q1000 = lut[base1];
        let q1001 = lut[base1 + 1];
        let q1010 = lut[base1 + LUT_Z_STRIDE];
        let q1011 = lut[base1 + LUT_Z_STRIDE + 1];
        let b11 = base1 + LUT_NH_STRIDE;
        let q1100 = lut[b11];
        let q1101 = lut[b11 + 1];
        let q1110 = lut[b11 + LUT_Z_STRIDE];
        let q1111 = lut[b11 + LUT_Z_STRIDE + 1];

        // Fast-path exit when all 16 corners are at the quantized zero floor (common outside ion peak).
        if (mask0 | q1000 | q1001 | q1010 | q1011 | q1100 | q1101 | q1110 | q1111) == 0 {
            return None;
        }

        let m000 = decode_u8_logf(q0000);
        let m00 = m000 + (decode_u8_logf(q0001) - m000) * ft;
        let m010 = decode_u8_logf(q0010);
        let m01 = m010 + (decode_u8_logf(q0011) - m010) * ft;
        let nh00 = m00 + (m01 - m00) * fz;

        let m100 = decode_u8_logf(q0100);
        let m10 = m100 + (decode_u8_logf(q0101) - m100) * ft;
        let m110 = decode_u8_logf(q0110);
        let m11 = m110 + (decode_u8_logf(q0111) - m110) * ft;
        let nh01 = m10 + (m11 - m10) * fz;
        let z0 = nh00 + (nh01 - nh00) * fnh;

        let n000 = decode_u8_logf(q1000);
        let n00 = n000 + (decode_u8_logf(q1001) - n000) * ft;
        let n010 = decode_u8_logf(q1010);
        let n01 = n010 + (decode_u8_logf(q1011) - n010) * ft;
        let nh10 = n00 + (n01 - n00) * fz;

        let n100 = decode_u8_logf(q1100);
        let n10 = n100 + (decode_u8_logf(q1101) - n100) * ft;
        let n110 = decode_u8_logf(q1110);
        let n11 = n110 + (decode_u8_logf(q1111) - n110) * ft;
        let nh11 = n10 + (n11 - n10) * fz;
        let z1 = nh10 + (nh11 - nh10) * fnh;

        Some((z0 + (z1 - z0) * self.fz_r).clamp(LOGF_MIN, LOGF_MAX))
    }

    #[inline]
    fn eval_fraction(&self, ion_idx: usize) -> f64 {
        match self.eval_log10_fraction(ion_idx) {
            None => 0.0,
            Some(log_f) if log_f <= LOGF_MIN + 1e-12 => 0.0,
            Some(log_f) => (log_f * std::f64::consts::LN_10).exp().clamp(0.0, 1.0),
        }
    }
}

/// Compute the approximate FG20 (`c23-fg20`) coordinate and atomic-data offsets relative to
/// the embedded `CLOUDY c17.03 / FG11` 4D LUT. These are hand-set values, not a CLOUDY c23.01 fit.
///
/// Returns `(log_nh_eff, delta_log_f_dr)` where:
/// - `log_nh_eff = log_nh - delta_log_u_eff` accounts for the Faucher-Giguere (2020, MNRAS 493, 1614)
///   UVB shift relative to FG11:
///   - At `z = 0`: `delta_log_u = -0.18 dex` (weaker local H I / EUV ionizing background in FG20
///     than FG11, equivalent to evaluating the FG11 table at `+0.18 dex` higher density in PIE).
///   - At `z >= 2`: harder EUV / He II reionization spectrum (> 4 Ry = 54.4 eV) boosting the
///     effective ionization parameter of high ions (`CIV`, `NV`, `OVI`, `NeVIII`, `OVII`, `OVIII`,
///     `FeXVII`).
/// - `delta_log_f_dr` applies small hand-set offsets meant to mimic the c23.01 CHIANTI v10 + C/O/Si
///   dielectronic recombination updates (`CII`: -0.0008 dex, `MgII`: +0.0003 dex, larger for warm
///   C/O/Si ions). The cold-phase values quote c17.03 vs c23.01 slab checks recorded elsewhere;
///   the warm-phase scaling is not fitted to CLOUDY output.
/// - Both terms are smoothly multiplied by the PIE regime weight `w_pie(log_nh, log_t)` so that
///   dense self-shielded ISM and high-density collisional ionization equilibrium (CIE) converge
///   cleanly to the exact CIE curve.
#[inline]
fn cloudy23_heii_ion_boost(ion: IonId) -> f64 {
    match ion {
        IonId::CIII => 0.03,
        IonId::SiIV => 0.04,
        IonId::CIV => 0.10,
        IonId::NV => 0.15,
        IonId::OVI => 0.22,
        IonId::NeVIII => 0.24,
        IonId::OVII => 0.18,
        IonId::OVIII => 0.16,
        IonId::FeXVII => 0.12,
        _ => 0.0,
    }
}

#[inline]
fn cloudy23_dr_dex(ion: IonId, warm_dr_scale: f64) -> f64 {
    match ion {
        IonId::CII => -0.0008,
        IonId::CIII => -0.0120 * warm_dr_scale,
        IonId::CIV => -0.0010 - 0.0150 * warm_dr_scale,
        IonId::SiII => -0.0040 * warm_dr_scale,
        IonId::SiIII => -0.0015 - 0.0120 * warm_dr_scale,
        IonId::SiIV => -0.0180 * warm_dr_scale,
        IonId::OVI => -0.0017 - 0.0140 * warm_dr_scale,
        IonId::OVII => 0.0060 * warm_dr_scale,
        IonId::OVIII => -0.0050 * warm_dr_scale,
        IonId::MgII => 0.0003,
        _ => 0.0,
    }
}

#[inline]
fn cloudy23_redshift_terms(redshift: f64) -> (f64, f64) {
    let z_eff = if redshift.is_finite() {
        redshift.clamp(REDSHIFT_GRID[0], REDSHIFT_GRID[Z_RED_LEN - 1])
    } else {
        0.0
    };
    // Piecewise-linear FG20 vs FG11 H I-normalised log U shift across [0.0, 0.5, 1.0, 2.0, 3.0].
    const Z_NODES: [f64; 5] = [0.0, 0.5, 1.0, 2.0, 3.0];
    const DU_BASE: [f64; 5] = [-0.18, -0.14, -0.10, -0.05, -0.04];
    let mut delta_log_u_base = DU_BASE[4];
    for k in 0..4 {
        if z_eff <= Z_NODES[k + 1] {
            let t = ((z_eff - Z_NODES[k]) / (Z_NODES[k + 1] - Z_NODES[k])).clamp(0.0, 1.0);
            delta_log_u_base = DU_BASE[k] + (DU_BASE[k + 1] - DU_BASE[k]) * t;
            break;
        }
    }
    // Harder He II reionization EUV spectrum (> 4 Ry) at z >= 2 in FG20 vs FG11.
    let heii_t = ((z_eff - 1.2) / 1.3).clamp(0.0, 1.0);
    let heii_ramp = heii_t * heii_t * (3.0 - 2.0 * heii_t);
    (delta_log_u_base, heii_ramp)
}

#[inline]
fn cloudy23_fg20_transform(ion: IonId, log_nh: f64, log_t: f64, redshift: f64) -> (f64, f64) {
    // Sanitize non-finite log_nh / log_t to NH_MIN / T_MIN (matching InterpCoords4D::from_log)
    // so NaN or +/-inf inputs never propagate NaN through w_pie or delta_log_f_dr (Audit A56C-18).
    let log_nh_safe = if log_nh.is_finite() { log_nh } else { NH_MIN };
    let log_t_safe = if log_t.is_finite() { log_t } else { T_MIN };

    // Smooth PIE regime envelope: ~1 in diffuse cool/warm photoionized gas, -> 0 in high-density
    // self-shielded ISM (log nH >= -0.5) or hot collisional ionization equilibrium (log T >= 6).
    let s_nh = 1.0 / (1.0 + ((log_nh_safe - (-1.75)) / 0.45).exp());
    let s_t = 1.0 / (1.0 + ((log_t_safe - 5.65) / 0.25).exp());
    let w_pie = s_nh * s_t;

    if w_pie < 1e-6 {
        return (log_nh_safe, 0.0);
    }

    let (delta_log_u_base, heii_ramp) = cloudy23_redshift_terms(redshift);
    let heii_ion_boost = cloudy23_heii_ion_boost(ion);

    let delta_log_u = (delta_log_u_base + heii_ramp * heii_ion_boost) * w_pie;
    // U = Phi / (c * n_H) => shifting log U by +dU is equivalent to shifting log n_H by -dU.
    let log_nh_eff = (log_nh_safe - delta_log_u).clamp(NH_MIN, NH_MAX);

    // Hand-set DR offsets (cold 1e4 K PIE: CII -0.0008, CIV -0.0010, OVI -0.0017, SiIII -0.0015,
    // MgII +0.0003 dex); the warm-phase C/O/Si scaling is an assumption, not a CLOUDY fit.
    let warm_dr_scale = 0.25 + 0.75 / (1.0 + (-(log_t_safe - 4.45) / 0.25).exp());
    let dr_dex = cloudy23_dr_dex(ion, warm_dr_scale);

    (log_nh_eff, dr_dex * w_pie)
}

/// Evaluate `log10(f_ion)` under the requested [`IonizationModel`].
/// Returns `None` when below the `-12.0` table floor.
#[inline]
fn eval_log10_fraction_model(
    ion: IonId,
    log_nh: f64,
    log_z_sun: f64,
    log_t: f64,
    redshift: f64,
    model: IonizationModel,
) -> Option<f64> {
    match model {
        IonizationModel::Cloudy17Fg11 => {
            let coords = InterpCoords4D::from_log(log_nh, log_z_sun, log_t, redshift);
            coords.eval_log10_fraction(ion.index())
        }
        IonizationModel::Cloudy23Fg20 => {
            let (log_nh_eff, delta_log_f_dr) =
                cloudy23_fg20_transform(ion, log_nh, log_t, redshift);
            let coords = InterpCoords4D::from_log(log_nh_eff, log_z_sun, log_t, redshift);
            coords
                .eval_log10_fraction(ion.index())
                .map(|log_f| (log_f + delta_log_f_dr).clamp(LOGF_MIN, LOGF_MAX))
        }
    }
}

#[inline]
fn eval_fraction_model(
    ion: IonId,
    log_nh: f64,
    log_z_sun: f64,
    log_t: f64,
    redshift: f64,
    model: IonizationModel,
) -> f64 {
    match eval_log10_fraction_model(ion, log_nh, log_z_sun, log_t, redshift, model) {
        None => 0.0,
        Some(log_f) if log_f <= LOGF_MIN + 1e-12 => 0.0,
        Some(log_f) => 10.0_f64.powf(log_f).clamp(0.0, 1.0),
    }
}

/// Exact CLOUDY c17.03 4D quadrilinear ionization fraction `f_ion(n_H, T, Z, z)` in `[0, 1]`.
#[inline]
pub fn ion_fraction_cloudy(
    ion: IonId,
    n_h_cm3: f64,
    temp_k: f64,
    metallicity_zsun: f64,
    redshift: f64,
) -> f64 {
    let coords = InterpCoords4D::from_physical(n_h_cm3, temp_k, metallicity_zsun, redshift);
    coords.eval_fraction(ion.index())
}

/// Ionization fraction `f_ion(n_H, T, Z, z)` in `[0, 1]` using the specified [`IonizationModel`].
///
/// For [`IonizationModel::Cloudy17Fg11`], this is 100% bit-exact with [`ion_fraction_cloudy`].
#[inline]
pub fn ion_fraction_cloudy_with_model(
    ion: IonId,
    n_h_cm3: f64,
    temp_k: f64,
    metallicity_zsun: f64,
    redshift: f64,
    model: IonizationModel,
) -> f64 {
    match model {
        IonizationModel::Cloudy17Fg11 => {
            ion_fraction_cloudy(ion, n_h_cm3, temp_k, metallicity_zsun, redshift)
        }
        IonizationModel::Cloudy23Fg20 => {
            let log_nh = n_h_cm3.max(1e-12).log10().clamp(NH_MIN, NH_MAX);
            let log_z = metallicity_zsun.max(1e-6).log10().clamp(Z_MIN, Z_MAX);
            let log_t = temp_k.max(10.0).log10().clamp(T_MIN, T_MAX);
            eval_fraction_model(ion, log_nh, log_z, log_t, redshift, model)
        }
    }
}

/// Exact CLOUDY c17.03 4D quadrilinear `log10(f_ion)` given `(log10 nH, log10 Z/Zsun, log10 T, z)`.
/// Returns `f64::NEG_INFINITY` when the ionization fraction is below the `-12.0` table floor.
#[inline]
pub fn log10_ion_fraction(
    ion: IonId,
    log_nh: f64,
    log_z_sun: f64,
    log_t: f64,
    redshift: f64,
) -> f64 {
    let coords = InterpCoords4D::from_log(log_nh, log_z_sun, log_t, redshift);
    coords
        .eval_log10_fraction(ion.index())
        .unwrap_or(f64::NEG_INFINITY)
}

/// Fixed-redshift 3D slice of the 4D CLOUDY ionization LUT for a subset of ions.
///
/// Pre-interpolates along the redshift axis once at construction so repeated MCMC / nested-sampling
/// lookups at fixed absorber redshift perform 8-corner trilinear interpolation instead of
/// 16-corner 4D quadrilinear interpolation and skip per-call redshift grid search.
#[derive(Debug, Clone)]
pub struct FixedRedshiftCloudyLut {
    model: IonizationModel,
    delta_log_u_base: f64,
    heii_ramp: f64,
    /// Offset into `data` for each `IonId::index()` (`usize::MAX` if not sliced).
    ion_offsets: [usize; 16],
    /// Contiguous 3D slices `[ion_slot][i_nh][i_z][i_t]` of pre-decoded, z-interpolated `log10(f_ion)`.
    data: Vec<f64>,
}

impl FixedRedshiftCloudyLut {
    const SLICE_LEN: usize = NH_LEN * Z_LEN * T_LEN;
    const NH_STRIDE: usize = Z_LEN * T_LEN;
    const Z_STRIDE: usize = T_LEN;

    /// Build a fixed-redshift 3D LUT slice for the requested `ions` (plus `IonId::HI` automatically).
    pub fn new(redshift: f64, model: IonizationModel, ions: &[IonId]) -> Self {
        let z_safe = if redshift.is_finite() {
            redshift
        } else {
            REDSHIFT_GRID[0]
        };
        let z_clamped = z_safe.clamp(REDSHIFT_GRID[0], REDSHIFT_GRID[Z_RED_LEN - 1]);
        let mut iz_r0 = 0usize;
        for (k, &zg) in REDSHIFT_GRID.iter().enumerate().take(Z_RED_LEN - 1) {
            if z_clamped >= zg {
                iz_r0 = k;
            }
        }
        let z0 = REDSHIFT_GRID[iz_r0];
        let z1 = REDSHIFT_GRID[iz_r0 + 1];
        let fz_r = ((z_clamped - z0) / (z1 - z0)).clamp(0.0, 1.0);

        // Precompute FG20 redshift-only offsets once
        const Z_NODES: [f64; 5] = [0.0, 0.5, 1.0, 2.0, 3.0];
        const DU_BASE: [f64; 5] = [-0.18, -0.14, -0.10, -0.05, -0.04];
        let mut delta_log_u_base = DU_BASE[4];
        for k in 0..4 {
            if z_clamped <= Z_NODES[k + 1] {
                let t = ((z_clamped - Z_NODES[k]) / (Z_NODES[k + 1] - Z_NODES[k])).clamp(0.0, 1.0);
                delta_log_u_base = DU_BASE[k] + (DU_BASE[k + 1] - DU_BASE[k]) * t;
                break;
            }
        }
        let heii_t = ((z_clamped - 1.2) / 1.3).clamp(0.0, 1.0);
        let heii_ramp = heii_t * heii_t * (3.0 - 2.0 * heii_t);

        let mut needed = [false; 16];
        needed[IonId::HI.index()] = true;
        for &ion in ions {
            needed[ion.index()] = true;
        }
        let n_slices = needed.iter().filter(|&&b| b).count();
        let mut ion_offsets = [usize::MAX; 16];
        let mut data = Vec::with_capacity(n_slices * Self::SLICE_LEN);

        let lut = CLOUDY_ION_LUT;
        for (ion_idx, &need) in needed.iter().enumerate() {
            if !need {
                continue;
            }
            ion_offsets[ion_idx] = data.len();
            let s0_start = ion_idx * LUT_ION_STRIDE + iz_r0 * LUT_Z_RED_STRIDE;
            let slice0 = &lut[s0_start..s0_start + Self::SLICE_LEN];
            if fz_r == 0.0 {
                for &q0 in slice0 {
                    data.push(decode_u8_logf(q0));
                }
            } else {
                let s1_start = s0_start + LUT_Z_RED_STRIDE;
                let slice1 = &lut[s1_start..s1_start + Self::SLICE_LEN];
                for (&q0, &q1) in slice0.iter().zip(slice1.iter()) {
                    let v0 = decode_u8_logf(q0);
                    let v1 = decode_u8_logf(q1);
                    data.push(v0 + (v1 - v0) * fz_r);
                }
            }
        }

        Self {
            model,
            delta_log_u_base,
            heii_ramp,
            ion_offsets,
            data,
        }
    }

    /// Trilinear interpolation at a precomputed relative 3D index `base_rel = i_nh0 * NH_STRIDE + i_z0 * Z_STRIDE + i_t0`.
    #[inline]
    fn trilinear_at_rel(
        &self,
        offset: usize,
        base_rel: usize,
        f_nh: f64,
        f_z: f64,
        f_t: f64,
    ) -> f64 {
        let base = offset + base_rel;
        let s = &self.data;

        let c000 = s[base];
        let c001 = s[base + 1];
        let c010 = s[base + Self::Z_STRIDE];
        let c011 = s[base + Self::Z_STRIDE + 1];

        let base1 = base + Self::NH_STRIDE;
        let c100 = s[base1];
        let c101 = s[base1 + 1];
        let c110 = s[base1 + Self::Z_STRIDE];
        let c111 = s[base1 + Self::Z_STRIDE + 1];

        let c00 = c000 + (c001 - c000) * f_t;
        let c01 = c010 + (c011 - c010) * f_t;
        let c10 = c100 + (c101 - c100) * f_t;
        let c11 = c110 + (c111 - c110) * f_t;

        let c0 = c00 + (c01 - c00) * f_z;
        let c1 = c10 + (c11 - c10) * f_z;

        (c0 + (c1 - c0) * f_nh).clamp(LOGF_MIN, LOGF_MAX)
    }

    /// Trilinear interpolation at precomputed `(i_nh0, f_nh, i_z0, f_z, i_t0, f_t)`.
    #[inline]
    #[allow(clippy::too_many_arguments)]
    fn trilinear_at(
        &self,
        offset: usize,
        i_nh0: usize,
        f_nh: f64,
        i_z0: usize,
        f_z: f64,
        i_t0: usize,
        f_t: f64,
    ) -> f64 {
        let base_rel = i_nh0 * Self::NH_STRIDE + i_z0 * Self::Z_STRIDE + i_t0;
        self.trilinear_at_rel(offset, base_rel, f_nh, f_z, f_t)
    }

    #[inline]
    fn nh_axis_coords(log_nh: f64) -> (usize, f64) {
        let log_nh_safe = if log_nh.is_finite() { log_nh } else { NH_MIN };
        let x_nh = (log_nh_safe.clamp(NH_MIN, NH_MAX) - NH_MIN) * NH_INV_SPAN;
        let i_nh0 = (x_nh.floor() as usize).min(NH_LEN - 2);
        let f_nh = (x_nh - i_nh0 as f64).clamp(0.0, 1.0);
        (i_nh0, f_nh)
    }

    #[inline]
    fn zt_axis_coords(log_z_sun: f64, log_t: f64) -> (usize, f64, usize, f64) {
        let log_z_safe = if log_z_sun.is_finite() { log_z_sun } else { Z_MIN };
        let log_t_safe = if log_t.is_finite() { log_t } else { T_MIN };
        let x_z = (log_z_safe.clamp(Z_MIN, Z_MAX) - Z_MIN) * Z_INV_SPAN;
        let x_t = (log_t_safe.clamp(T_MIN, T_MAX) - T_MIN) * T_INV_SPAN;
        let i_z0 = (x_z.floor() as usize).min(Z_LEN - 2);
        let i_t0 = (x_t.floor() as usize).min(T_LEN - 2);
        let f_z = (x_z - i_z0 as f64).clamp(0.0, 1.0);
        let f_t = (x_t - i_t0 as f64).clamp(0.0, 1.0);
        (i_z0, f_z, i_t0, f_t)
    }

    /// Evaluate `log10(f_ion)` clamped to `[LOGF_MIN, LOGF_MAX]` using 8-corner trilinear interpolation.
    #[inline]
    pub fn log10_ion_fraction_clamped(
        &self,
        ion: IonId,
        log_nh: f64,
        log_z_sun: f64,
        log_t: f64,
    ) -> f64 {
        let offset = self.ion_offsets[ion.index()];
        debug_assert!(offset != usize::MAX, "ion {:?} was not included in FixedRedshiftCloudyLut", ion);

        let log_nh_safe = if log_nh.is_finite() { log_nh } else { NH_MIN };
        let log_t_safe = if log_t.is_finite() { log_t } else { T_MIN };

        let (log_nh_eff, delta_log_f_dr) = match self.model {
            IonizationModel::Cloudy17Fg11 => (log_nh_safe, 0.0),
            IonizationModel::Cloudy23Fg20 => {
                const INV_045: f64 = 1.0 / 0.45;
                let s_nh = 1.0 / (1.0 + ((log_nh_safe + 1.75) * INV_045).exp());
                let s_t = 1.0 / (1.0 + ((log_t_safe - 5.65) * 4.0).exp());
                let w_pie = s_nh * s_t;
                if w_pie < 1e-6 {
                    (log_nh_safe, 0.0)
                } else {
                    let heii_ion_boost = cloudy23_heii_ion_boost(ion);
                    let delta_log_u =
                        (self.delta_log_u_base + self.heii_ramp * heii_ion_boost) * w_pie;
                    let nh_eff = (log_nh_safe - delta_log_u).clamp(NH_MIN, NH_MAX);
                    let warm_dr_scale = 0.25 + 0.75 / (1.0 + ((4.45 - log_t_safe) * 4.0).exp());
                    let dr_dex = cloudy23_dr_dex(ion, warm_dr_scale);
                    (nh_eff, dr_dex * w_pie)
                }
            }
        };

        let (i_nh0, f_nh) = Self::nh_axis_coords(log_nh_eff);
        let (i_z0, f_z, i_t0, f_t) = Self::zt_axis_coords(log_z_sun, log_t_safe);
        let val = self.trilinear_at(offset, i_nh0, f_nh, i_z0, f_z, i_t0, f_t);
        if val <= LOGF_MIN + 1e-12 {
            LOGF_MIN
        } else {
            (val + delta_log_f_dr).clamp(LOGF_MIN, LOGF_MAX)
        }
    }

    /// Evaluate linear ionization fraction `f_ion` in `[0, 1]` using the pre-sliced 3D LUT.
    #[inline]
    pub fn ion_fraction_from_log(
        &self,
        ion: IonId,
        log_nh: f64,
        log_z_sun: f64,
        log_t: f64,
    ) -> f64 {
        let log_f = self.log10_ion_fraction_clamped(ion, log_nh, log_z_sun, log_t);
        if log_f <= LOGF_MIN + 1e-12 {
            0.0
        } else {
            (log_f * std::f64::consts::LN_10).exp().clamp(0.0, 1.0)
        }
    }

    /// Evaluate ion number density `n_ion [cm^-3]` using the pre-sliced 3D LUT.
    #[inline]
    pub fn ion_number_density(
        &self,
        ion: IonId,
        n_h_cm3: f64,
        temp_k: f64,
        metallicity_zsun: f64,
    ) -> f64 {
        let nh_pos = n_h_cm3.max(0.0);
        if nh_pos == 0.0 {
            return 0.0;
        }
        let spec = ion.spec();
        let log_nh = nh_pos.max(1e-12).log10().clamp(NH_MIN, NH_MAX);
        let log_z = metallicity_zsun.max(1e-6).log10().clamp(Z_MIN, Z_MAX);
        let log_t = temp_k.max(10.0).log10().clamp(T_MIN, T_MAX);
        let f_ion = self.ion_fraction_from_log(ion, log_nh, log_z, log_t);
        let z_factor = if spec.scales_with_z {
            metallicity_zsun.max(0.0)
        } else {
            1.0
        };
        nh_pos * spec.solar_abundance * z_factor * f_ion
    }

    /// Evaluate a fixed-size batch of `N` ion number densities `[cm^-3]` at identical `(n_H, T, Z)`,
    /// computing `log10` and trilinear grid coordinates once per cell.
    #[inline]
    pub fn ion_number_densities<const N: usize>(
        &self,
        ions: [IonId; N],
        n_h_cm3: f64,
        temp_k: f64,
        metallicity_zsun: f64,
    ) -> [f64; N] {
        let mut out = [0.0_f64; N];
        let nh_pos = n_h_cm3.max(0.0);
        if nh_pos == 0.0 {
            return out;
        }
        let z_pos = metallicity_zsun.max(0.0);
        let log_nh = nh_pos.max(1e-12).log10().clamp(NH_MIN, NH_MAX);
        let log_z = metallicity_zsun.max(1e-6).log10().clamp(Z_MIN, Z_MAX);
        let log_t = temp_k.max(10.0).log10().clamp(T_MIN, T_MAX);
        let (i_z0, f_z, i_t0, f_t) = Self::zt_axis_coords(log_z, log_t);
        let zt_off = i_z0 * Self::Z_STRIDE + i_t0;

        match self.model {
            IonizationModel::Cloudy17Fg11 => {
                let (i_nh0, f_nh) = Self::nh_axis_coords(log_nh);
                let base_rel = i_nh0 * Self::NH_STRIDE + zt_off;
                for (k, &ion) in ions.iter().enumerate() {
                    let offset = self.ion_offsets[ion.index()];
                    debug_assert!(
                        offset != usize::MAX,
                        "ion {:?} was not included in FixedRedshiftCloudyLut",
                        ion
                    );
                    let log_f = self.trilinear_at_rel(offset, base_rel, f_nh, f_z, f_t);
                    if log_f > LOGF_MIN + 1e-12 {
                        let spec = ion.spec();
                        let f_ion = (log_f * std::f64::consts::LN_10).exp().clamp(0.0, 1.0);
                        let z_factor = if spec.scales_with_z { z_pos } else { 1.0 };
                        out[k] = nh_pos * spec.solar_abundance * z_factor * f_ion;
                    }
                }
            }
            IonizationModel::Cloudy23Fg20 => {
                const INV_045: f64 = 1.0 / 0.45;
                let s_nh = 1.0 / (1.0 + ((log_nh + 1.75) * INV_045).exp());
                let s_t = 1.0 / (1.0 + ((log_t - 5.65) * 4.0).exp());
                let w_pie = s_nh * s_t;
                if w_pie < 1e-6 {
                    let (i_nh0, f_nh) = Self::nh_axis_coords(log_nh);
                    let base_rel = i_nh0 * Self::NH_STRIDE + zt_off;
                    for (k, &ion) in ions.iter().enumerate() {
                        let offset = self.ion_offsets[ion.index()];
                        debug_assert!(
                            offset != usize::MAX,
                            "ion {:?} was not included in FixedRedshiftCloudyLut",
                            ion
                        );
                        let log_f = self.trilinear_at_rel(offset, base_rel, f_nh, f_z, f_t);
                        if log_f > LOGF_MIN + 1e-12 {
                            let spec = ion.spec();
                            let f_ion = (log_f * std::f64::consts::LN_10).exp().clamp(0.0, 1.0);
                            let z_factor = if spec.scales_with_z { z_pos } else { 1.0 };
                            out[k] = nh_pos * spec.solar_abundance * z_factor * f_ion;
                        }
                    }
                } else {
                    let warm_dr_scale = 0.25 + 0.75 / (1.0 + ((4.45 - log_t) * 4.0).exp());
                    let base_nh_eff =
                        (log_nh - self.delta_log_u_base * w_pie).clamp(NH_MIN, NH_MAX);
                    let (base_i_nh0, base_f_nh) = Self::nh_axis_coords(base_nh_eff);
                    let base_rel_default = base_i_nh0 * Self::NH_STRIDE + zt_off;
                    for (k, &ion) in ions.iter().enumerate() {
                        let offset = self.ion_offsets[ion.index()];
                        debug_assert!(
                            offset != usize::MAX,
                            "ion {:?} was not included in FixedRedshiftCloudyLut",
                            ion
                        );
                        let boost = cloudy23_heii_ion_boost(ion);
                        let (base_rel, f_nh) = if boost == 0.0 || self.heii_ramp == 0.0 {
                            (base_rel_default, base_f_nh)
                        } else {
                            let d_u = (self.delta_log_u_base + self.heii_ramp * boost) * w_pie;
                            let (i_nh0, f_nh) =
                                Self::nh_axis_coords((log_nh - d_u).clamp(NH_MIN, NH_MAX));
                            (i_nh0 * Self::NH_STRIDE + zt_off, f_nh)
                        };
                        let val = self.trilinear_at_rel(offset, base_rel, f_nh, f_z, f_t);
                        if val > LOGF_MIN + 1e-12 {
                            let dr = cloudy23_dr_dex(ion, warm_dr_scale) * w_pie;
                            let log_f = (val + dr).clamp(LOGF_MIN, LOGF_MAX);
                            if log_f > LOGF_MIN + 1e-12 {
                                let spec = ion.spec();
                                let f_ion =
                                    (log_f * std::f64::consts::LN_10).exp().clamp(0.0, 1.0);
                                let z_factor = if spec.scales_with_z { z_pos } else { 1.0 };
                                out[k] = nh_pos * spec.solar_abundance * z_factor * f_ion;
                            }
                        }
                    }
                }
            }
        }
        out
    }

    /// Evaluate all 16 ion number densities `[cm^-3]` in one pass using the pre-sliced 3D LUT.
    /// Requires the LUT to have been built with `&ALL_IONS`.
    #[inline]
    pub fn all_16_ion_densities(
        &self,
        n_h_cm3: f64,
        temp_k: f64,
        metallicity_zsun: f64,
    ) -> [f64; NUM_IONS] {
        self.ion_number_densities(ALL_IONS, n_h_cm3, temp_k, metallicity_zsun)
    }
}

/// `log10(f_ion)` given `(log10 nH, log10 Z/Zsun, log10 T, z)` under the specified [`IonizationModel`].
#[inline]
pub fn log10_ion_fraction_with_model(
    ion: IonId,
    log_nh: f64,
    log_z_sun: f64,
    log_t: f64,
    redshift: f64,
    model: IonizationModel,
) -> f64 {
    eval_log10_fraction_model(ion, log_nh, log_z_sun, log_t, redshift, model)
        .unwrap_or(f64::NEG_INFINITY)
}

/// CLOUDY c17.03 ionization fraction `f_ion(n_H, T, z)` at solar metallicity (`Z = Z_sun`).
#[inline]
pub fn ion_fraction(ion: IonId, n_h_cm3: f64, temp_k: f64, redshift: f64) -> f64 {
    ion_fraction_cloudy(ion, n_h_cm3, temp_k, 1.0, redshift)
}

/// Ionization fraction `f_ion(n_H, T, z)` at solar metallicity under the specified [`IonizationModel`].
#[inline]
pub fn ion_fraction_with_model(
    ion: IonId,
    n_h_cm3: f64,
    temp_k: f64,
    redshift: f64,
    model: IonizationModel,
) -> f64 {
    ion_fraction_cloudy_with_model(ion, n_h_cm3, temp_k, 1.0, redshift, model)
}

/// Ion number density n_ion [cm^-3] given (n_H [cm^-3], T [K], Z [Zsun], redshift).
#[inline]
pub fn ion_number_density(
    ion: IonId,
    n_h_cm3: f64,
    temp_k: f64,
    metallicity_zsun: f64,
    redshift: f64,
) -> f64 {
    let spec = ion.spec();
    let f_ion = ion_fraction_cloudy(ion, n_h_cm3, temp_k, metallicity_zsun, redshift);
    let z_factor = if spec.scales_with_z {
        metallicity_zsun.max(0.0)
    } else {
        1.0
    };
    n_h_cm3.max(0.0) * spec.solar_abundance * z_factor * f_ion
}

/// Ion number density n_ion [cm^-3] under the specified [`IonizationModel`].
#[inline]
pub fn ion_number_density_with_model(
    ion: IonId,
    n_h_cm3: f64,
    temp_k: f64,
    metallicity_zsun: f64,
    redshift: f64,
    model: IonizationModel,
) -> f64 {
    let spec = ion.spec();
    let f_ion = ion_fraction_cloudy_with_model(ion, n_h_cm3, temp_k, metallicity_zsun, redshift, model);
    let z_factor = if spec.scales_with_z {
        metallicity_zsun.max(0.0)
    } else {
        1.0
    };
    n_h_cm3.max(0.0) * spec.solar_abundance * z_factor * f_ion
}

/// Compute all 16 ion number densities [cm^-3] in one pass using exact 4D CLOUDY interpolation.
#[inline]
pub fn all_16_ion_densities(
    n_h_cm3: f64,
    temp_k: f64,
    metallicity_zsun: f64,
    redshift: f64,
) -> [f64; NUM_IONS] {
    let mut out = [0.0_f64; NUM_IONS];
    let nh_pos = n_h_cm3.max(0.0);
    if nh_pos == 0.0 {
        return out;
    }
    let z_pos = metallicity_zsun.max(0.0);
    let coords = InterpCoords4D::from_physical(nh_pos, temp_k, metallicity_zsun, redshift);
    for (idx, spec) in ION_SPECS.iter().enumerate() {
        let f_ion = coords.eval_fraction(idx);
        let z_factor = if spec.scales_with_z { z_pos } else { 1.0 };
        out[idx] = nh_pos * spec.solar_abundance * z_factor * f_ion;
    }
    out
}

/// Per-cell elemental mass fractions `[C, N, O, Ne, Mg, Si, Fe]` extracted from TNG50
/// `GFM_Metals`, FIRE-2 `Metallicity[:, 2..11]`, or EAGLE `ElementAbundance/*`.
/// When provided, each metal ion uses the cell's true `(n_X / n_H) = (X_elem / X_H) * (m_H / m_X)`
/// instead of scaling solar abundances uniformly by `Z / Z_sun` (eliminating 2x-3x alpha-enhancement bias).
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
pub struct ElementMassFractions {
    pub c: f64,
    pub n: f64,
    pub o: f64,
    pub ne: f64,
    pub mg: f64,
    pub si: f64,
    pub fe: f64,
}

impl ElementMassFractions {
    /// Return the mass fraction of the parent element for `ion`, if tracked.
    #[inline]
    pub fn mass_fraction_for_ion(self, ion: IonId) -> Option<f64> {
        match ion {
            IonId::HI => None,
            IonId::CII | IonId::CIII | IonId::CIV => Some(self.c),
            IonId::NV => Some(self.n),
            IonId::OI | IonId::OVI | IonId::OVII | IonId::OVIII => Some(self.o),
            IonId::NeVIII => Some(self.ne),
            IonId::MgII => Some(self.mg),
            IonId::SiII | IonId::SiIII | IonId::SiIV => Some(self.si),
            IonId::FeII | IonId::FeXVII => Some(self.fe),
        }
    }
}

/// Compute all 16 ion number densities [cm^-3] under the specified [`IonizationModel`],
/// optionally overriding solar-scaled metal abundances with per-cell [`ElementMassFractions`].
#[inline]
pub fn all_16_ion_densities_with_elements(
    n_h_cm3: f64,
    temp_k: f64,
    metallicity_zsun: f64,
    redshift: f64,
    model: IonizationModel,
    x_h_mass_frac: f64,
    elements: Option<ElementMassFractions>,
) -> [f64; NUM_IONS] {
    let mut out = all_16_ion_densities_with_model(
        n_h_cm3,
        temp_k,
        metallicity_zsun,
        redshift,
        model,
    );
    let Some(el) = elements else {
        return out;
    };
    let nh_pos = n_h_cm3.max(0.0);
    if nh_pos == 0.0 {
        return out;
    }
    let x_h = if x_h_mass_frac.is_finite() && x_h_mass_frac > 0.1 && x_h_mass_frac <= 1.0 {
        x_h_mass_frac
    } else {
        0.76
    };
    const M_H_AMU: f64 = 1.00794;
    let z_pos = metallicity_zsun.max(0.0);
    for (idx, spec) in ION_SPECS.iter().enumerate() {
        if !spec.scales_with_z {
            continue;
        }
        if let Some(x_elem) = el.mass_fraction_for_ion(spec.id) {
            if x_elem.is_finite() && x_elem > 0.0 {
                let n_x_over_n_h = (x_elem / x_h) * (M_H_AMU / spec.mass_amu);
                if z_pos > 0.0 && spec.solar_abundance > 0.0 {
                    out[idx] *= n_x_over_n_h / (spec.solar_abundance * z_pos);
                } else {
                    let f_ion = ion_fraction_cloudy_with_model(
                        spec.id,
                        nh_pos,
                        temp_k,
                        metallicity_zsun,
                        redshift,
                        model,
                    );
                    out[idx] = nh_pos * n_x_over_n_h * f_ion;
                }
            }
        }
    }
    out
}

/// Compute all 16 ion number densities [cm^-3] under the specified [`IonizationModel`].
#[inline]
pub fn all_16_ion_densities_with_model(
    n_h_cm3: f64,
    temp_k: f64,
    metallicity_zsun: f64,
    redshift: f64,
    model: IonizationModel,
) -> [f64; NUM_IONS] {
    match model {
        IonizationModel::Cloudy17Fg11 => {
            all_16_ion_densities(n_h_cm3, temp_k, metallicity_zsun, redshift)
        }
        IonizationModel::Cloudy23Fg20 => {
            let mut out = [0.0_f64; NUM_IONS];
            let nh_pos = n_h_cm3.max(0.0);
            if nh_pos == 0.0 {
                return out;
            }
            let log_nh = nh_pos.max(1e-12).log10().clamp(NH_MIN, NH_MAX);
            let log_t = temp_k.max(10.0).log10().clamp(T_MIN, T_MAX);

            let s_nh = 1.0 / (1.0 + ((log_nh - (-1.75)) / 0.45).exp());
            let s_t = 1.0 / (1.0 + ((log_t - 5.65) / 0.25).exp());
            let w_pie = s_nh * s_t;
            let z_pos = metallicity_zsun.max(0.0);
            let log_z = metallicity_zsun.max(1e-6).log10().clamp(Z_MIN, Z_MAX);
            if w_pie < 1e-6 {
                // Reuse already-computed (log_nh, log_z, log_t) without re-evaluating log10().
                let coords = InterpCoords4D::from_log(log_nh, log_z, log_t, redshift);
                for (idx, spec) in ION_SPECS.iter().enumerate() {
                    let f_ion = coords.eval_fraction(idx);
                    let z_factor = if spec.scales_with_z { z_pos } else { 1.0 };
                    out[idx] = nh_pos * spec.solar_abundance * z_factor * f_ion;
                }
                return out;
            }
            let (delta_log_u_base, heii_ramp) = cloudy23_redshift_terms(redshift);
            let warm_dr_scale = 0.25 + 0.75 / (1.0 + (-(log_t - 4.45) / 0.25).exp());

            let base_log_nh_eff = (log_nh - delta_log_u_base * w_pie).clamp(NH_MIN, NH_MAX);
            let base_coords = InterpCoords4D::from_log(base_log_nh_eff, log_z, log_t, redshift);

            for (idx, spec) in ION_SPECS.iter().enumerate() {
                let boost = cloudy23_heii_ion_boost(spec.id);
                let coords = if boost == 0.0 || heii_ramp == 0.0 {
                    base_coords
                } else {
                    let delta_log_u = (delta_log_u_base + heii_ramp * boost) * w_pie;
                    let log_nh_eff = (log_nh - delta_log_u).clamp(NH_MIN, NH_MAX);
                    let (i_nh0, f_nh) = FixedRedshiftCloudyLut::nh_axis_coords(log_nh_eff);
                    InterpCoords4D {
                        i_nh0,
                        f_nh,
                        ..base_coords
                    }
                };
                let delta_log_f_dr = cloudy23_dr_dex(spec.id, warm_dr_scale) * w_pie;
                let f_ion = match coords
                    .eval_log10_fraction(idx)
                    .map(|log_f| (log_f + delta_log_f_dr).clamp(LOGF_MIN, LOGF_MAX))
                {
                    None => 0.0,
                    Some(log_f) if log_f <= LOGF_MIN + 1e-12 => 0.0,
                    Some(log_f) => 10.0_f64.powf(log_f).clamp(0.0, 1.0),
                };
                let z_factor = if spec.scales_with_z { z_pos } else { 1.0 };
                out[idx] = nh_pos * spec.solar_abundance * z_factor * f_ion;
            }
            out
        }
    }
}

/// Exact 2D `(log10 T, log10 nH)` CLOUDY ionization fraction slice at fixed redshift `z`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudyIonSlice {
    pub ion: String,
    pub z: f64,
    #[serde(default = "default_model_id")]
    pub model: String,
    #[serde(default = "default_model_label")]
    pub model_label: String,
    #[serde(default = "default_model_provenance")]
    pub provenance: String,
    pub log_nh_axis: Vec<f64>,
    pub log_t_axis: Vec<f64>,
    pub grid: Vec<Vec<f64>>,
    pub f_max: f64,
    pub cie_peak_log_t: f64,
    pub pie_peak_log_nh: f64,
}

/// Query the exact embedded CLOUDY c17.03 `cloudy_ions_16.bin` LUT across the full
/// `(log10 T, log10 nH)` plane at solar metallicity (`log Z/Zsun = 0`) and redshift `z`.
///
/// Backward-compatible wrapper defaulting to [`IonizationModel::Cloudy17Fg11`].
pub fn ion_fraction_slice(ion_name: &str, z: f64) -> Option<CloudyIonSlice> {
    ion_fraction_slice_with_model(ion_name, z, IonizationModel::Cloudy17Fg11)
}

/// Query a 2D `(log10 T, log10 nH)` ionization fraction slice at solar metallicity (`log Z/Zsun = 0`)
/// and redshift `z` under the specified [`IonizationModel`].
///
/// Returns `grid[i_t][i_nh]` with shape `log_t_axis.len() × log_nh_axis.len()` (`61 × 56`)
/// containing linear ionization fractions in `[0.0, 1.0]`, together with `f_max`,
/// `cie_peak_log_t` (peak temperature at high density `log10 nH >= -1.0`), and
/// `pie_peak_log_nh` (peak density in the cool photoionized band `log10 T in [4.0, 4.6]`).
pub fn ion_fraction_slice_with_model(
    ion_name: &str,
    z: f64,
    model: IonizationModel,
) -> Option<CloudyIonSlice> {
    let ion = IonId::from_name(ion_name)?;
    let z_eff = if z.is_finite() {
        z.clamp(REDSHIFT_GRID[0], REDSHIFT_GRID[Z_RED_LEN - 1])
    } else {
        0.0
    };

    let round6 = |v: f64| (v * 1_000_000.0).round() / 1_000_000.0;
    let log_nh_axis: Vec<f64> = (0..NH_LEN)
        .map(|i| round6(NH_MIN + (NH_MAX - NH_MIN) * (i as f64) / ((NH_LEN - 1) as f64)))
        .collect();
    let log_t_axis: Vec<f64> = (0..T_LEN)
        .map(|i| round6(T_MIN + (T_MAX - T_MIN) * (i as f64) / ((T_LEN - 1) as f64)))
        .collect();

    let mut grid = Vec::with_capacity(T_LEN);
    let mut f_max = 0.0_f64;

    // Per-temperature peak fraction in the high-density CIE regime (log10 nH >= -1.0)
    // and per-density peak fraction in the cool photoionized band (log10 T in [4.0, 4.6]).
    let mut cie_profile = [0.0_f64; T_LEN];
    let mut pie_profile = [0.0_f64; NH_LEN];
    let mut best_cie_f = 0.0_f64;
    let mut best_pie_f = 0.0_f64;

    // Hoist redshift, metallicity (log_z = 0.0), and nH-axis invariants outside the 61x56 grid loop.
    let ion_idx = ion.index();
    let (iz_r0, fz_r) = InterpCoords4D::redshift_coords(z_eff);
    let (i_z0, f_z, _, _) = FixedRedshiftCloudyLut::zt_axis_coords(0.0, T_MIN);
    let mut nh_coords = [(0usize, 0.0_f64); NH_LEN];
    let mut s_nh_arr = [0.0_f64; NH_LEN];
    for (i_nh, &log_nh) in log_nh_axis.iter().enumerate() {
        nh_coords[i_nh] = FixedRedshiftCloudyLut::nh_axis_coords(log_nh);
        if model == IonizationModel::Cloudy23Fg20 {
            s_nh_arr[i_nh] = 1.0 / (1.0 + ((log_nh - (-1.75)) / 0.45).exp());
        }
    }
    let (delta_log_u_base, heii_ramp) = if model == IonizationModel::Cloudy23Fg20 {
        cloudy23_redshift_terms(z_eff)
    } else {
        (0.0, 0.0)
    };
    let delta_log_u_coeff = delta_log_u_base + heii_ramp * cloudy23_heii_ion_boost(ion);

    for (i_t, &log_t) in log_t_axis.iter().enumerate() {
        let mut row = Vec::with_capacity(NH_LEN);
        let in_pie_t_band = (4.0 - 1e-9..=4.6 + 1e-9).contains(&log_t);
        let (_, _, i_t0, f_t) = FixedRedshiftCloudyLut::zt_axis_coords(0.0, log_t);
        let (s_t, dr_dex) = if model == IonizationModel::Cloudy23Fg20 {
            let st = 1.0 / (1.0 + ((log_t - 5.65) / 0.25).exp());
            let warm_dr_scale = 0.25 + 0.75 / (1.0 + (-(log_t - 4.45) / 0.25).exp());
            (st, cloudy23_dr_dex(ion, warm_dr_scale))
        } else {
            (0.0, 0.0)
        };

        for (i_nh, &log_nh) in log_nh_axis.iter().enumerate() {
            let f_val = match model {
                IonizationModel::Cloudy17Fg11 => {
                    let (i_nh0, f_nh) = nh_coords[i_nh];
                    let coords = InterpCoords4D {
                        iz_r0,
                        fz_r,
                        i_nh0,
                        f_nh,
                        i_z0,
                        f_z,
                        i_t0,
                        f_t,
                    };
                    coords.eval_fraction(ion_idx)
                }
                IonizationModel::Cloudy23Fg20 => {
                    let w_pie = s_nh_arr[i_nh] * s_t;
                    let ((i_nh0, f_nh), delta_log_f_dr) = if w_pie < 1e-6 {
                        (nh_coords[i_nh], 0.0)
                    } else {
                        let log_nh_eff =
                            (log_nh - delta_log_u_coeff * w_pie).clamp(NH_MIN, NH_MAX);
                        (
                            FixedRedshiftCloudyLut::nh_axis_coords(log_nh_eff),
                            dr_dex * w_pie,
                        )
                    };
                    let coords = InterpCoords4D {
                        iz_r0,
                        fz_r,
                        i_nh0,
                        f_nh,
                        i_z0,
                        f_z,
                        i_t0,
                        f_t,
                    };
                    match coords
                        .eval_log10_fraction(ion_idx)
                        .map(|log_f| (log_f + delta_log_f_dr).clamp(LOGF_MIN, LOGF_MAX))
                    {
                        None => 0.0,
                        Some(log_f) if log_f <= LOGF_MIN + 1e-12 => 0.0,
                        Some(log_f) => 10.0_f64.powf(log_f).clamp(0.0, 1.0),
                    }
                }
            };
            row.push(f_val);

            if f_val > f_max {
                f_max = f_val;
            }
            if log_nh >= -1.0 - 1e-9 && f_val > cie_profile[i_t] {
                cie_profile[i_t] = f_val;
                if f_val > best_cie_f {
                    best_cie_f = f_val;
                }
            }
            if in_pie_t_band && f_val > pie_profile[i_nh] {
                pie_profile[i_nh] = f_val;
                if f_val > best_pie_f {
                    best_pie_f = f_val;
                }
            }
        }
        grid.push(row);
    }

    // Compute peak centroids (handles both sharp peaks like O VI and flat f~1.0 plateaus like Mg II / O VII).
    let weighted_peak = |axis: &[f64], profile: &[f64], max_val: f64, fallback: f64| -> f64 {
        if max_val <= 0.0 {
            return fallback;
        }
        let thresh = 0.90 * max_val;
        let mut w_sum = 0.0_f64;
        let mut x_sum = 0.0_f64;
        for (&x, &f) in axis.iter().zip(profile.iter()) {
            if f >= thresh {
                let w = (f / max_val).powi(4);
                w_sum += w;
                x_sum += w * x;
            }
        }
        if w_sum > 0.0 {
            round6(x_sum / w_sum)
        } else {
            fallback
        }
    };

    let cie_peak_log_t = weighted_peak(&log_t_axis, &cie_profile, best_cie_f, ion.spec().log_t_cie);
    let pie_peak_log_nh = weighted_peak(&log_nh_axis, &pie_profile, best_pie_f, log_nh_axis[0]);

    Some(CloudyIonSlice {
        ion: ion.spec().name.to_string(),
        z: z_eff,
        model: model.id().to_string(),
        model_label: model.label().to_string(),
        provenance: model.provenance().to_string(),
        log_nh_axis,
        log_t_axis,
        grid,
        f_max,
        cie_peak_log_t,
        pie_peak_log_nh,
    })
}

/// Exact CLOUDY CIE & PIE ion-to-ion column-density ratio diagnostics
/// (`log10(N_num / N_den)`) at fixed redshift `z` and assumed metallicity `log10(Z / Z_sun)`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudyIonRatio {
    pub ion_num: String,
    pub ion_den: String,
    pub z: f64,
    pub log_z_sun_assumed: f64,
    #[serde(default = "default_model_id")]
    pub model: String,
    #[serde(default = "default_model_label")]
    pub model_label: String,
    #[serde(default = "default_model_provenance")]
    pub provenance: String,
    pub cie_ratio_min: f64,
    pub cie_ratio_max: f64,
    pub cie_ratio_peak: f64,
    pub cie_log_ratio_min: f64,
    pub cie_log_ratio_max: f64,
    pub cie_peak_log_ratio: f64,
    pub cie_peak_log_t: f64,
    pub pie_ratio_min: f64,
    pub pie_ratio_max: f64,
    pub pie_ratio_peak: f64,
    pub pie_log_ratio_min: f64,
    pub pie_log_ratio_max: f64,
    pub pie_peak_log_ratio: f64,
    pub pie_peak_log_nh: f64,
}

use crate::math_util::sorted_percentile;

/// Compute exact CLOUDY c17.03 CIE & PIE ion-to-ion ratio bands `log10(N_num / N_den)`
/// from the embedded `cloudy_ions_16.bin` LUT and Asplund et al. (2009) solar abundances
/// (scaling metal abundances linearly by `10^log_z_sun` relative to H).
///
/// Backward-compatible wrapper defaulting to [`IonizationModel::Cloudy17Fg11`].
pub fn compute_cloudy_ion_ratio(
    ion_num: &str,
    ion_den: &str,
    z: f64,
    log_z_sun: f64,
) -> Option<CloudyIonRatio> {
    compute_cloudy_ion_ratio_with_model(ion_num, ion_den, z, log_z_sun, IonizationModel::Cloudy17Fg11)
}

/// Compute CIE & PIE ion-to-ion ratio bands `log10(N_num / N_den)` under the specified
/// [`IonizationModel`] and Asplund et al. (2009) solar abundances.
///
/// Scans the exact `(log10 nH, log10 T)` plane at redshift `z`:
/// - **CIE regime** (`log10 nH >= -2.5`, `log10 T >= 4.7`): records 10th–90th percentile spread,
///   weighted peak ratio, and `cie_peak_log_t`.
/// - **PIE regime** (`log10 nH <= -3.0`, `log10 T <= 4.7`): records 10th–90th percentile spread,
///   weighted peak ratio, and `pie_peak_log_nh`.
pub fn compute_cloudy_ion_ratio_with_model(
    ion_num: &str,
    ion_den: &str,
    z: f64,
    log_z_sun: f64,
    model: IonizationModel,
) -> Option<CloudyIonRatio> {
    let num_id = IonId::from_name(ion_num)?;
    let den_id = IonId::from_name(ion_den)?;
    let num_spec = num_id.spec();
    let den_spec = den_id.spec();
    let is_identity = num_id == den_id;

    let z_eff = if z.is_finite() {
        z.clamp(REDSHIFT_GRID[0], REDSHIFT_GRID[Z_RED_LEN - 1])
    } else {
        0.0
    };
    let log_z_eff = if log_z_sun.is_finite() {
        log_z_sun.clamp(-4.0, 2.0)
    } else {
        -0.5
    };

    let round6 = |v: f64| {
        let r = (v * 1_000_000.0).round() / 1_000_000.0;
        if r == 0.0 { 0.0 } else { r }
    };

    let mut log_nh_axis = [0.0_f64; NH_LEN];
    let mut nh_coords = [(0usize, 0.0_f64); NH_LEN];
    let mut s_nh_arr = [0.0_f64; NH_LEN];
    for i in 0..NH_LEN {
        let log_nh = round6(NH_MIN + (NH_MAX - NH_MIN) * (i as f64) / ((NH_LEN - 1) as f64));
        log_nh_axis[i] = log_nh;
        nh_coords[i] = FixedRedshiftCloudyLut::nh_axis_coords(log_nh);
        if model == IonizationModel::Cloudy23Fg20 {
            s_nh_arr[i] = 1.0 / (1.0 + ((log_nh - (-1.75)) / 0.45).exp());
        }
    }
    let mut log_t_axis = [0.0_f64; T_LEN];
    for (i, slot) in log_t_axis.iter_mut().enumerate() {
        *slot = round6(T_MIN + (T_MAX - T_MIN) * (i as f64) / ((T_LEN - 1) as f64));
    }

    let z_scale = 10.0_f64.powf(log_z_eff);
    let abund_num = num_spec.solar_abundance * if num_spec.scales_with_z { z_scale } else { 1.0 };
    let abund_den = den_spec.solar_abundance * if den_spec.scales_with_z { z_scale } else { 1.0 };
    let log_abund_ratio = (abund_num / abund_den).log10();

    struct RegimeCell {
        f_num: f64,
        f_den: f64,
        coord: f64,
    }

    // Hoist redshift, metallicity, and FG20 ion constants outside the 61x56 scan.
    let num_idx = num_id.index();
    let den_idx = den_id.index();
    let (iz_r0, fz_r) = InterpCoords4D::redshift_coords(z_eff);
    let (i_z0, f_z, _, _) = FixedRedshiftCloudyLut::zt_axis_coords(log_z_eff, T_MIN);
    let (delta_log_u_base, heii_ramp) = if model == IonizationModel::Cloudy23Fg20 {
        cloudy23_redshift_terms(z_eff)
    } else {
        (0.0, 0.0)
    };
    let du_coeff_num = delta_log_u_base + heii_ramp * cloudy23_heii_ion_boost(num_id);
    let du_coeff_den = delta_log_u_base + heii_ramp * cloudy23_heii_ion_boost(den_id);

    let mut cie_cells = Vec::with_capacity(T_LEN * NH_LEN / 2);
    let mut pie_cells = Vec::with_capacity(T_LEN * NH_LEN / 4);

    for &log_t in &log_t_axis {
        let in_cie_t = log_t >= 4.7 - 1e-9;
        let in_pie_t = log_t <= 4.7 + 1e-9;
        if !in_cie_t && !in_pie_t {
            continue;
        }
        let (_, _, i_t0, f_t) = FixedRedshiftCloudyLut::zt_axis_coords(log_z_eff, log_t);
        let (s_t, dr_num, dr_den) = if model == IonizationModel::Cloudy23Fg20 {
            let st = 1.0 / (1.0 + ((log_t - 5.65) / 0.25).exp());
            let warm_dr_scale = 0.25 + 0.75 / (1.0 + (-(log_t - 4.45) / 0.25).exp());
            (
                st,
                cloudy23_dr_dex(num_id, warm_dr_scale),
                cloudy23_dr_dex(den_id, warm_dr_scale),
            )
        } else {
            (0.0, 0.0, 0.0)
        };
        for (i_nh, &log_nh) in log_nh_axis.iter().enumerate() {
            let in_cie = in_cie_t && log_nh >= -2.5 - 1e-9;
            let in_pie = in_pie_t && log_nh <= -3.0 + 1e-9;
            if !in_cie && !in_pie {
                continue;
            }
            let (f_num, f_den) = match model {
                IonizationModel::Cloudy17Fg11 => {
                    let (i_nh0, f_nh) = nh_coords[i_nh];
                    let coords = InterpCoords4D {
                        iz_r0,
                        fz_r,
                        i_nh0,
                        f_nh,
                        i_z0,
                        f_z,
                        i_t0,
                        f_t,
                    };
                    let fn_v = coords.eval_fraction(num_idx);
                    let fd_v = if is_identity {
                        fn_v
                    } else {
                        coords.eval_fraction(den_idx)
                    };
                    (fn_v, fd_v)
                }
                IonizationModel::Cloudy23Fg20 => {
                    let w_pie = s_nh_arr[i_nh] * s_t;
                    if w_pie < 1e-6 {
                        let (i_nh0, f_nh) = nh_coords[i_nh];
                        let coords = InterpCoords4D {
                            iz_r0,
                            fz_r,
                            i_nh0,
                            f_nh,
                            i_z0,
                            f_z,
                            i_t0,
                            f_t,
                        };
                        let fn_v = coords.eval_fraction(num_idx);
                        let fd_v = if is_identity {
                            fn_v
                        } else {
                            coords.eval_fraction(den_idx)
                        };
                        (fn_v, fd_v)
                    } else {
                        let (i_nh_num, f_nh_num) = FixedRedshiftCloudyLut::nh_axis_coords(
                            (log_nh - du_coeff_num * w_pie).clamp(NH_MIN, NH_MAX),
                        );
                        let coords_num = InterpCoords4D {
                            iz_r0,
                            fz_r,
                            i_nh0: i_nh_num,
                            f_nh: f_nh_num,
                            i_z0,
                            f_z,
                            i_t0,
                            f_t,
                        };
                        let fn_v = match coords_num
                            .eval_log10_fraction(num_idx)
                            .map(|lf| (lf + dr_num * w_pie).clamp(LOGF_MIN, LOGF_MAX))
                        {
                            None => 0.0,
                            Some(lf) if lf <= LOGF_MIN + 1e-12 => 0.0,
                            Some(lf) => 10.0_f64.powf(lf).clamp(0.0, 1.0),
                        };
                        let fd_v = if is_identity {
                            fn_v
                        } else {
                            let coords_den = if (du_coeff_den - du_coeff_num).abs() == 0.0 {
                                coords_num
                            } else {
                                let (i_nh_den, f_nh_den) = FixedRedshiftCloudyLut::nh_axis_coords(
                                    (log_nh - du_coeff_den * w_pie).clamp(NH_MIN, NH_MAX),
                                );
                                InterpCoords4D {
                                    i_nh0: i_nh_den,
                                    f_nh: f_nh_den,
                                    ..coords_num
                                }
                            };
                            match coords_den
                                .eval_log10_fraction(den_idx)
                                .map(|lf| (lf + dr_den * w_pie).clamp(LOGF_MIN, LOGF_MAX))
                            {
                                None => 0.0,
                                Some(lf) if lf <= LOGF_MIN + 1e-12 => 0.0,
                                Some(lf) => 10.0_f64.powf(lf).clamp(0.0, 1.0),
                            }
                        };
                        (fn_v, fd_v)
                    }
                }
            };
            if in_cie {
                cie_cells.push(RegimeCell {
                    f_num,
                    f_den,
                    coord: log_t,
                });
            }
            if in_pie {
                pie_cells.push(RegimeCell {
                    f_num,
                    f_den,
                    coord: log_nh,
                });
            }
        }
    }

    let summarize_regime = |cells: &[RegimeCell], fallback_coord: f64| -> (f64, f64, f64, f64) {
        // Tier 1: primary overlap where numerator is significant and denominator is non-negligible.
        let mut selected: Vec<(f64, f64, f64)> = Vec::new(); // (ratio, score, coord)
        for c in cells {
            if c.f_num >= 0.02 && c.f_den >= 1e-5 {
                let ratio = if is_identity {
                    0.0
                } else {
                    ((c.f_num / c.f_den).log10() + log_abund_ratio).clamp(-8.0, 8.0)
                };
                selected.push((ratio, c.f_num, c.coord));
            }
        }

        // Tier 2: around the peak of f_num when f_den is small (e.g., O VI / H I in hot CIE gas).
        if selected.is_empty() {
            let f_num_max = cells.iter().map(|c| c.f_num).fold(0.0_f64, f64::max);
            if f_num_max > 0.0 {
                let thresh = 0.25 * f_num_max;
                for c in cells {
                    if c.f_num >= thresh && c.f_den > 0.0 {
                        let ratio = if is_identity {
                            0.0
                        } else {
                            ((c.f_num / c.f_den).log10() + log_abund_ratio).clamp(-8.0, 8.0)
                        };
                        selected.push((ratio, c.f_num, c.coord));
                    }
                }
            }
        }

        // Tier 3: joint overlap weighted by f_num * f_den when peaks are separated (e.g., H I / O VI).
        if selected.is_empty() {
            let max_prod = cells
                .iter()
                .map(|c| c.f_num * c.f_den)
                .fold(0.0_f64, f64::max);
            if max_prod > 0.0 {
                let thresh = 0.05 * max_prod;
                for c in cells {
                    let prod = c.f_num * c.f_den;
                    if prod >= thresh && c.f_num > 0.0 && c.f_den > 0.0 {
                        let ratio = if is_identity {
                            0.0
                        } else {
                            ((c.f_num / c.f_den).log10() + log_abund_ratio).clamp(-8.0, 8.0)
                        };
                        selected.push((ratio, prod, c.coord));
                    }
                }
            }
        }

        if selected.is_empty() {
            // Tier 4: completely disjoint regime fallback at f_num maximum.
            let mut best_f = -1.0_f64;
            let mut best_coord = fallback_coord;
            for c in cells {
                if c.f_num > best_f {
                    best_f = c.f_num;
                    best_coord = c.coord;
                }
            }
            let r = if is_identity {
                0.0
            } else {
                ((best_f.max(1e-12) / 1e-12).log10() + log_abund_ratio).clamp(-8.0, 8.0)
            };
            let r6 = round6(r);
            return (r6, r6, r6, round6(best_coord));
        }

        let mut sorted_ratios: Vec<f64> = selected.iter().map(|s| s.0).collect();
        sorted_ratios.sort_by(|a, b| a.total_cmp(b));
        let p10 = sorted_percentile(&sorted_ratios, 0.10);
        let p90 = sorted_percentile(&sorted_ratios, 0.90);

        let max_score = selected.iter().map(|s| s.1).fold(0.0_f64, f64::max);
        let score_thresh = 0.90 * max_score;
        let mut w_sum = 0.0_f64;
        let mut r_sum = 0.0_f64;
        let mut x_sum = 0.0_f64;
        for &(ratio, score, coord) in &selected {
            if max_score > 0.0 && score >= score_thresh {
                let w = (score / max_score).powi(4);
                w_sum += w;
                r_sum += w * ratio;
                x_sum += w * coord;
            }
        }

        let peak_ratio = if is_identity {
            0.0
        } else if w_sum > 0.0 {
            (r_sum / w_sum).clamp(-8.0, 8.0)
        } else {
            sorted_percentile(&sorted_ratios, 0.50)
        };
        let peak_coord = if w_sum > 0.0 {
            x_sum / w_sum
        } else {
            fallback_coord
        };

        let ratio_min = if is_identity { 0.0 } else { p10.min(peak_ratio) };
        let ratio_max = if is_identity { 0.0 } else { p90.max(peak_ratio) };

        (
            round6(ratio_min),
            round6(ratio_max),
            round6(peak_ratio),
            round6(peak_coord),
        )
    };

    let (cie_ratio_min, cie_ratio_max, cie_ratio_peak, cie_peak_log_t) =
        summarize_regime(&cie_cells, num_spec.log_t_cie.clamp(4.7, T_MAX));
    let (pie_ratio_min, pie_ratio_max, pie_ratio_peak, pie_peak_log_nh) =
        summarize_regime(&pie_cells, -4.5);

    Some(CloudyIonRatio {
        ion_num: num_spec.name.to_string(),
        ion_den: den_spec.name.to_string(),
        z: z_eff,
        log_z_sun_assumed: round6(log_z_eff),
        model: model.id().to_string(),
        model_label: model.label().to_string(),
        provenance: model.provenance().to_string(),
        cie_ratio_min,
        cie_ratio_max,
        cie_ratio_peak,
        cie_log_ratio_min: cie_ratio_min,
        cie_log_ratio_max: cie_ratio_max,
        cie_peak_log_ratio: cie_ratio_peak,
        cie_peak_log_t,
        pie_ratio_min,
        pie_ratio_max,
        pie_ratio_peak,
        pie_log_ratio_min: pie_ratio_min,
        pie_log_ratio_max: pie_ratio_max,
        pie_peak_log_ratio: pie_ratio_peak,
        pie_peak_log_nh,
    })
}

/// Single ion fraction entry at a queried `(log10 nH, log10 T, z)` phase-space point.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IonFractionPoint {
    pub ion: String,
    pub f_ion: f64,
    pub log_f_ion: f64,
}

/// Exact 16-ion CLOUDY c17.03 ionization fraction vector at `(log10 nH, log10 T, z)`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudyIonFractionsResponse {
    pub log_nh: f64,
    pub log_t: f64,
    pub z: f64,
    pub fractions: Vec<IonFractionPoint>,
}

/// Evaluate all 16 CLOUDY c17.03 ionization fractions at `(log10 nH, log10 T, z)` (at solar
/// metallicity `log10 Z/Z_sun = 0.0`) via exact trilinear interpolation over `(z, log10 nH, log10 T)`
/// from the embedded `cloudy_ions_16.bin` lookup table.
///
/// Out-of-bounds coordinates are gracefully clamped to valid table limits
/// (`log_nh in [-7, +4]`, `log_t in [3, 9]`, `z in [0, 3]`).
pub fn evaluate_all_ion_fractions(log_nh: f64, log_t: f64, z: f64) -> CloudyIonFractionsResponse {
    let log_nh_eff = if log_nh.is_finite() {
        log_nh.clamp(NH_MIN, NH_MAX)
    } else {
        NH_MIN
    };
    let log_t_eff = if log_t.is_finite() {
        log_t.clamp(T_MIN, T_MAX)
    } else {
        T_MIN
    };
    let z_eff = if z.is_finite() {
        z.clamp(REDSHIFT_GRID[0], REDSHIFT_GRID[Z_RED_LEN - 1])
    } else {
        0.0
    };

    let coords = InterpCoords4D::from_log(log_nh_eff, 0.0, log_t_eff, z_eff);
    let mut fractions = Vec::with_capacity(NUM_IONS);

    for (idx, spec) in ION_SPECS.iter().enumerate() {
        let (f_ion, log_f_ion) = match coords.eval_log10_fraction(idx) {
            None => (0.0, LOGF_MIN),
            Some(log_f) if log_f <= LOGF_MIN + 1e-12 => (0.0, LOGF_MIN),
            Some(log_f) => {
                let log_f_clamped = log_f.clamp(LOGF_MIN, LOGF_MAX);
                (10.0_f64.powf(log_f_clamped).clamp(0.0, 1.0), log_f_clamped)
            }
        };
        fractions.push(IonFractionPoint {
            ion: spec.name.to_string(),
            f_ion,
            log_f_ion,
        });
    }

    CloudyIonFractionsResponse {
        log_nh: log_nh_eff,
        log_t: log_t_eff,
        z: z_eff,
        fractions,
    }
}

// ============================================================================
// Wave 87A: External CLOUDY c23.01 / FG20 Grid Loader & Atomic Line Emissivity
// ============================================================================

/// Provenance tag when evaluating against a user-supplied external CLOUDY `c23.01 / FG20`
/// (or Trident `hm2012`/`fg2020`) HDF5 or binary grid table.
pub const TABLE_SOURCE_EXTERNAL_C23_FG20: &str = "external_cloudy_c23_fg20";

/// Provenance tag when evaluating against an external `CLOUDY c17.03 / FG11` grid table
/// (e.g., canonical shipped `cloudy_ions_16.bin` or c17.03 HDF5 table).
pub const TABLE_SOURCE_EXTERNAL_C17_FG11: &str = "external_cloudy_c17_fg11";

/// Provenance tag when evaluating against a headerless external raw `u8` LUT whose CLOUDY/UVB
/// version is not embedded in the payload.
pub const TABLE_SOURCE_EXTERNAL_RAW_U8: &str = "external_raw_u8_lut";

/// Provenance tag for the built-in embedded `CLOUDY c17.03 / FG11` lookup table.
pub const TABLE_SOURCE_EMBEDDED_C17_FG11: &str = "embedded_c17_fg11";

/// Provenance tag for the built-in embedded `CLOUDY c17.03 / FG11` table with the approximate
/// FG20 UVB + dielectronic-recombination shift applied.
pub const TABLE_SOURCE_EMBEDDED_C17_FG11_WITH_FG20_SHIFT: &str =
    "embedded_c17_fg11_with_fg20_shift";

/// Magic header for self-describing binary CLOUDY 4D ionization grids (`CGSC23G1`).
pub const EXTERNAL_CLOUDY_BIN_MAGIC: &[u8; 8] = b"CGSC23G1";

/// HDF5 file signature (`\x89HDF\r\n\x1a\n`).
const HDF5_MAGIC: &[u8; 8] = b"\x89HDF\r\n\x1a\n";

/// Explicit provenance metadata describing which CLOUDY ionization table backed an evaluation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CloudyGridProvenance {
    /// Canonical provenance tag (`"external_cloudy_c23_fg20"`, `"embedded_c17_fg11_with_fg20_shift"`,
    /// or `"embedded_c17_fg11"`).
    pub table_source: String,
    /// Optional filesystem path to the loaded external HDF5 or binary table.
    pub source_path: Option<String>,
    /// CLOUDY release string (e.g. `"c23.01"` or `"c17.03"`).
    pub cloudy_version: String,
    /// Ionizing background model (e.g. `"FG20"`, `"HM2012"`, `"FG11"`).
    pub uvb_model: String,
    /// `true` when loaded from an external user-provided table; `false` for embedded fallback.
    pub is_external: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ExternalCloudyBinHeader {
    table_source: String,
    cloudy_version: String,
    uvb_model: String,
    shape: [usize; 5],
    dtype: String,
}

/// Full-precision 4D CLOUDY ionization equilibrium table `(16 ions, z, log10 nH, log10 Z/Zsun, log10 T)`
/// supporting arbitrary monotonic axes and zero-approximation quadrilinear interpolation.
#[derive(Debug, Clone)]
pub struct ExternalCloudyGridTable {
    redshifts: Vec<f64>,
    log_nh: Vec<f64>,
    log_z: Vec<f64>,
    log_t: Vec<f64>,
    /// Contiguous row-major `[ion][iz][inh][imet][it]` of `log10(f_ion)` clamped to `[LOGF_MIN, LOGF_MAX]`.
    log10_fractions: Vec<f64>,
    provenance: CloudyGridProvenance,
}

impl ExternalCloudyGridTable {
    fn validate_axis(name: &str, axis: &[f64]) -> Result<(), String> {
        if axis.len() < 2 {
            return Err(format!(
                "CLOUDY grid axis '{name}' must have at least 2 points (got {})",
                axis.len()
            ));
        }
        for (idx, &v) in axis.iter().enumerate() {
            if !v.is_finite() {
                return Err(format!(
                    "CLOUDY grid axis '{name}' contains non-finite value at index {idx}"
                ));
            }
            if idx > 0 && v <= axis[idx - 1] {
                return Err(format!(
                    "CLOUDY grid axis '{name}' must be strictly increasing (index {idx}: {} <= {})",
                    v,
                    axis[idx - 1]
                ));
            }
        }
        Ok(())
    }

    /// Construct a validated [`ExternalCloudyGridTable`] directly from monotonic axes and flat
    /// `log10(f_ion)` values in row-major `[NUM_IONS, nz, nnh, nmet, nt]` order.
    pub fn from_axes_and_log10_fractions(
        redshifts: Vec<f64>,
        log_nh: Vec<f64>,
        log_z: Vec<f64>,
        log_t: Vec<f64>,
        mut log10_fractions: Vec<f64>,
        provenance: CloudyGridProvenance,
    ) -> Result<Self, String> {
        Self::validate_axis("redshifts", &redshifts)?;
        Self::validate_axis("log_nh", &log_nh)?;
        Self::validate_axis("log_z", &log_z)?;
        Self::validate_axis("log_t", &log_t)?;

        let expected_len = NUM_IONS
            .checked_mul(redshifts.len())
            .and_then(|v| v.checked_mul(log_nh.len()))
            .and_then(|v| v.checked_mul(log_z.len()))
            .and_then(|v| v.checked_mul(log_t.len()))
            .ok_or_else(|| "CLOUDY grid dimensions overflow usize".to_string())?;
        if log10_fractions.len() != expected_len {
            return Err(format!(
                "CLOUDY grid payload length mismatch: expected {expected_len} ([{NUM_IONS}, {}, {}, {}, {}]), got {}",
                redshifts.len(),
                log_nh.len(),
                log_z.len(),
                log_t.len(),
                log10_fractions.len()
            ));
        }

        for v in &mut log10_fractions {
            if !v.is_finite() {
                *v = LOGF_MIN;
            } else {
                *v = v.clamp(LOGF_MIN, LOGF_MAX);
            }
        }

        Ok(Self {
            redshifts,
            log_nh,
            log_z,
            log_t,
            log10_fractions,
            provenance,
        })
    }

    /// Build a table from the built-in embedded CLOUDY c17.03 LUT as a seamless fallback when no
    /// external `grid_ions.hdf5` / binary table is configured.
    pub fn from_embedded_fallback(model: IonizationModel) -> Self {
        let redshifts = REDSHIFT_GRID.to_vec();
        let log_nh: Vec<f64> = (0..NH_LEN)
            .map(|i| NH_MIN + (NH_MAX - NH_MIN) * (i as f64) / ((NH_LEN - 1) as f64))
            .collect();
        let log_z: Vec<f64> = (0..Z_LEN)
            .map(|i| Z_MIN + (Z_MAX - Z_MIN) * (i as f64) / ((Z_LEN - 1) as f64))
            .collect();
        let log_t: Vec<f64> = (0..T_LEN)
            .map(|i| T_MIN + (T_MAX - T_MIN) * (i as f64) / ((T_LEN - 1) as f64))
            .collect();

        let total = NUM_IONS * Z_RED_LEN * NH_LEN * Z_LEN * T_LEN;
        let mut log10_fractions = Vec::with_capacity(total);

        for ion in ALL_IONS {
            for &z in &redshifts {
                for &lnh in &log_nh {
                    for &lz in &log_z {
                        for &lt in &log_t {
                            let val = eval_log10_fraction_model(ion, lnh, lz, lt, z, model)
                                .unwrap_or(LOGF_MIN);
                            log10_fractions.push(val.clamp(LOGF_MIN, LOGF_MAX));
                        }
                    }
                }
            }
        }

        let provenance = match model {
            IonizationModel::Cloudy17Fg11 => CloudyGridProvenance {
                table_source: TABLE_SOURCE_EMBEDDED_C17_FG11.to_string(),
                source_path: None,
                cloudy_version: "c17.03".to_string(),
                uvb_model: "FG11".to_string(),
                is_external: false,
            },
            IonizationModel::Cloudy23Fg20 => CloudyGridProvenance {
                table_source: TABLE_SOURCE_EMBEDDED_C17_FG11_WITH_FG20_SHIFT.to_string(),
                source_path: None,
                cloudy_version: "c17.03+fg20-shift".to_string(),
                uvb_model: "FG20-approx".to_string(),
                is_external: false,
            },
        };

        Self {
            redshifts,
            log_nh,
            log_z,
            log_t,
            log10_fractions,
            provenance,
        }
    }

    /// Provenance metadata for this table.
    #[inline]
    pub fn provenance(&self) -> &CloudyGridProvenance {
        &self.provenance
    }

    /// Canonical `table_source` string (`"external_cloudy_c23_fg20"` vs embedded fallback).
    #[inline]
    pub fn table_source(&self) -> &str {
        &self.provenance.table_source
    }

    /// Shape `[NUM_IONS, nz, nnh, nmet, nt]`.
    #[inline]
    pub fn shape(&self) -> [usize; 5] {
        [
            NUM_IONS,
            self.redshifts.len(),
            self.log_nh.len(),
            self.log_z.len(),
            self.log_t.len(),
        ]
    }

    #[inline]
    fn axis_bracket(axis: &[f64], value: f64) -> (usize, f64) {
        let last = axis.len() - 1;
        let v_safe = if value.is_finite() { value } else { axis[0] };
        let v = v_safe.clamp(axis[0], axis[last]);
        let hi = axis.partition_point(|&x| x <= v).clamp(1, last);
        let lo = hi - 1;
        let span = axis[hi] - axis[lo];
        let frac = if span > 0.0 {
            ((v - axis[lo]) / span).clamp(0.0, 1.0)
        } else {
            0.0
        };
        (lo, frac)
    }

    /// Exact zero-approximation 4D quadrilinear interpolation of `log10(f_ion)` over arbitrary
    /// monotonic `(z, log10 nH, log10 Z/Zsun, log10 T)` axes.
    pub fn eval_log10_fraction(
        &self,
        ion: IonId,
        log_nh: f64,
        log_z_sun: f64,
        log_t: f64,
        redshift: f64,
    ) -> f64 {
        let (iz0, fz_r) = Self::axis_bracket(&self.redshifts, redshift);
        let (inh0, fnh) = Self::axis_bracket(&self.log_nh, log_nh);
        let (imet0, fmet) = Self::axis_bracket(&self.log_z, log_z_sun);
        let (it0, ft) = Self::axis_bracket(&self.log_t, log_t);

        let nt = self.log_t.len();
        let nmet = self.log_z.len();
        let nnh = self.log_nh.len();
        let nz = self.redshifts.len();

        let met_stride = nt;
        let nh_stride = nmet * met_stride;
        let z_stride = nnh * nh_stride;
        let ion_stride = nz * z_stride;

        let base0 = ion.index() * ion_stride
            + iz0 * z_stride
            + inh0 * nh_stride
            + imet0 * met_stride
            + it0;
        let base1 = base0 + z_stride;
        let d = &self.log10_fractions;

        let c000 = d[base0] + (d[base0 + 1] - d[base0]) * ft;
        let c001 = d[base0 + met_stride] + (d[base0 + met_stride + 1] - d[base0 + met_stride]) * ft;
        let c00 = c000 + (c001 - c000) * fmet;

        let b01 = base0 + nh_stride;
        let c010 = d[b01] + (d[b01 + 1] - d[b01]) * ft;
        let c011 = d[b01 + met_stride] + (d[b01 + met_stride + 1] - d[b01 + met_stride]) * ft;
        let c01 = c010 + (c011 - c010) * fmet;
        let z0 = c00 + (c01 - c00) * fnh;

        let c100 = d[base1] + (d[base1 + 1] - d[base1]) * ft;
        let c101 = d[base1 + met_stride] + (d[base1 + met_stride + 1] - d[base1 + met_stride]) * ft;
        let c10 = c100 + (c101 - c100) * fmet;

        let b11 = base1 + nh_stride;
        let c110 = d[b11] + (d[b11 + 1] - d[b11]) * ft;
        let c111 = d[b11 + met_stride] + (d[b11 + met_stride + 1] - d[b11 + met_stride]) * ft;
        let c11 = c110 + (c111 - c110) * fmet;
        let z1 = c10 + (c11 - c10) * fnh;

        (z0 + (z1 - z0) * fz_r).clamp(LOGF_MIN, LOGF_MAX)
    }

    /// Exact linear ionization fraction `f_ion(n_H, T, Z, z)` in `[0, 1]`.
    pub fn eval_fraction(
        &self,
        ion: IonId,
        n_h_cm3: f64,
        temp_k: f64,
        metallicity_zsun: f64,
        redshift: f64,
    ) -> f64 {
        if !n_h_cm3.is_finite() || n_h_cm3 <= 0.0 || !temp_k.is_finite() || temp_k <= 0.0 {
            return 0.0;
        }
        let log_nh = n_h_cm3.max(1e-12).log10();
        let log_z = if metallicity_zsun.is_finite() && metallicity_zsun > 0.0 {
            metallicity_zsun.max(1e-6).log10()
        } else {
            self.log_z[0]
        };
        let log_t = temp_k.max(10.0).log10();
        let log_f = self.eval_log10_fraction(ion, log_nh, log_z, log_t, redshift);
        if !log_f.is_finite() || log_f <= LOGF_MIN + 1e-12 {
            0.0
        } else {
            10.0_f64.powf(log_f).clamp(0.0, 1.0)
        }
    }

    /// Compute all 16 ion number densities `[cm^-3]` using this external or fallback table.
    pub fn eval_all_16_densities(
        &self,
        n_h_cm3: f64,
        temp_k: f64,
        metallicity_zsun: f64,
        redshift: f64,
    ) -> [f64; NUM_IONS] {
        let mut out = [0.0_f64; NUM_IONS];
        if !n_h_cm3.is_finite() || n_h_cm3 <= 0.0 || !temp_k.is_finite() || temp_k <= 0.0 {
            return out;
        }
        let z_pos = if metallicity_zsun.is_finite() {
            metallicity_zsun.max(0.0)
        } else {
            0.0
        };
        for (idx, spec) in ION_SPECS.iter().enumerate() {
            let f_ion = self.eval_fraction(spec.id, n_h_cm3, temp_k, z_pos, redshift);
            let z_factor = if spec.scales_with_z { z_pos } else { 1.0 };
            out[idx] = n_h_cm3 * spec.solar_abundance * z_factor * f_ion;
        }
        out
    }

    /// Serialize this table to the self-describing `CGSC23G1` little-endian FP64 binary format.
    pub fn to_binary_bytes(&self) -> Vec<u8> {
        let header = ExternalCloudyBinHeader {
            table_source: self.provenance.table_source.clone(),
            cloudy_version: self.provenance.cloudy_version.clone(),
            uvb_model: self.provenance.uvb_model.clone(),
            shape: self.shape(),
            dtype: "f64".to_string(),
        };
        let header_bytes = serde_json::to_vec(&header).unwrap_or_default();
        let axis_count =
            self.redshifts.len() + self.log_nh.len() + self.log_z.len() + self.log_t.len();
        let mut buf = Vec::with_capacity(
            8 + 4 + header_bytes.len() + (axis_count + self.log10_fractions.len()) * 8,
        );
        buf.extend_from_slice(EXTERNAL_CLOUDY_BIN_MAGIC);
        buf.extend_from_slice(&(header_bytes.len() as u32).to_le_bytes());
        buf.extend_from_slice(&header_bytes);
        for &v in &self.redshifts {
            buf.extend_from_slice(&v.to_le_bytes());
        }
        for &v in &self.log_nh {
            buf.extend_from_slice(&v.to_le_bytes());
        }
        for &v in &self.log_z {
            buf.extend_from_slice(&v.to_le_bytes());
        }
        for &v in &self.log_t {
            buf.extend_from_slice(&v.to_le_bytes());
        }
        for &v in &self.log10_fractions {
            buf.extend_from_slice(&v.to_le_bytes());
        }
        buf
    }

    /// Parse an [`ExternalCloudyGridTable`] from either the self-describing `CGSC23G1` binary
    /// container or a raw `1,639,680`-byte `u8` CLOUDY LUT (`[16, 5, 56, 6, 61]`).
    pub fn from_binary_bytes(bytes: &[u8], source_path: Option<String>) -> Result<Self, String> {
        // Format 1: Self-describing CGSC23G1 binary container (f64 / f32 / u8 payload).
        if bytes.len() >= 12 && &bytes[0..8] == EXTERNAL_CLOUDY_BIN_MAGIC {
            let meta_len = u32::from_le_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]) as usize;
            let meta_end = 12usize
                .checked_add(meta_len)
                .ok_or_else(|| "CGSC23G1 header length overflow".to_string())?;
            if bytes.len() < meta_end {
                return Err("Truncated CGSC23G1 metadata header".to_string());
            }
            let header: ExternalCloudyBinHeader = serde_json::from_slice(&bytes[12..meta_end])
                .map_err(|e| format!("Invalid CGSC23G1 JSON metadata: {e}"))?;
            if header.shape[0] != NUM_IONS {
                return Err(format!(
                    "Expected {NUM_IONS} ions in CGSC23G1 grid, got {}",
                    header.shape[0]
                ));
            }

            let mut cursor = meta_end;
            let read_f64_vec = |cursor: &mut usize, len: usize| -> Result<Vec<f64>, String> {
                let nbytes = len
                    .checked_mul(8)
                    .ok_or_else(|| "Axis byte length overflow".to_string())?;
                let end = cursor
                    .checked_add(nbytes)
                    .ok_or_else(|| "Axis cursor overflow".to_string())?;
                if bytes.len() < end {
                    return Err("Truncated CGSC23G1 axis payload".to_string());
                }
                let mut out = Vec::with_capacity(len);
                for chunk in bytes[*cursor..end].as_chunks::<8>().0 {
                    out.push(f64::from_le_bytes(*chunk));
                }
                *cursor = end;
                Ok(out)
            };

            let redshifts = read_f64_vec(&mut cursor, header.shape[1])?;
            let log_nh = read_f64_vec(&mut cursor, header.shape[2])?;
            let log_z = read_f64_vec(&mut cursor, header.shape[3])?;
            let log_t = read_f64_vec(&mut cursor, header.shape[4])?;

            let total = NUM_IONS
                .checked_mul(header.shape[1])
                .and_then(|v| v.checked_mul(header.shape[2]))
                .and_then(|v| v.checked_mul(header.shape[3]))
                .and_then(|v| v.checked_mul(header.shape[4]))
                .ok_or_else(|| "CGSC23G1 payload size overflow".to_string())?;

            let log10_fractions = match header.dtype.as_str() {
                "f64" => read_f64_vec(&mut cursor, total)?,
                "f32" => {
                    let nbytes = total
                        .checked_mul(4)
                        .ok_or_else(|| "f32 payload byte length overflow".to_string())?;
                    let end = cursor
                        .checked_add(nbytes)
                        .ok_or_else(|| "f32 payload cursor overflow".to_string())?;
                    if bytes.len() < end {
                        return Err("Truncated CGSC23G1 f32 data payload".to_string());
                    }
                    let mut out = Vec::with_capacity(total);
                    for chunk in bytes[cursor..end].as_chunks::<4>().0 {
                        out.push(f32::from_le_bytes(*chunk) as f64);
                    }
                    out
                }
                "u8" => {
                    let end = cursor
                        .checked_add(total)
                        .ok_or_else(|| "u8 payload cursor overflow".to_string())?;
                    if bytes.len() < end {
                        return Err("Truncated CGSC23G1 u8 data payload".to_string());
                    }
                    bytes[cursor..end]
                        .iter()
                        .map(|&q| decode_u8_logf(q))
                        .collect()
                }
                other => {
                    return Err(format!(
                        "Unsupported CGSC23G1 dtype '{other}' (expected 'f64', 'f32', or 'u8')"
                    ));
                }
            };

            let table_source = if header.table_source.trim().is_empty() {
                TABLE_SOURCE_EXTERNAL_C23_FG20.to_string()
            } else {
                header.table_source
            };

            return Self::from_axes_and_log10_fractions(
                redshifts,
                log_nh,
                log_z,
                log_t,
                log10_fractions,
                CloudyGridProvenance {
                    table_source,
                    source_path,
                    cloudy_version: if header.cloudy_version.trim().is_empty() {
                        "c23.01".to_string()
                    } else {
                        header.cloudy_version
                    },
                    uvb_model: if header.uvb_model.trim().is_empty() {
                        "FG20".to_string()
                    } else {
                        header.uvb_model
                    },
                    is_external: true,
                },
            );
        }

        // Format 2: Raw quantized u8 LUT with canonical [16, 5, 56, 6, 61] layout (1,639,680 bytes).
        // Headerless raw bytes carry no embedded provenance metadata: match the canonical shipped
        // c17.03/FG11 payload explicitly, and label any other headerless raw LUT as unknown rather
        // than asserting c23.01/FG20.
        let raw_len = NUM_IONS * Z_RED_LEN * NH_LEN * Z_LEN * T_LEN;
        if bytes.len() == raw_len {
            let redshifts = REDSHIFT_GRID.to_vec();
            let log_nh: Vec<f64> = (0..NH_LEN)
                .map(|i| NH_MIN + (NH_MAX - NH_MIN) * (i as f64) / ((NH_LEN - 1) as f64))
                .collect();
            let log_z: Vec<f64> = (0..Z_LEN)
                .map(|i| Z_MIN + (Z_MAX - Z_MIN) * (i as f64) / ((Z_LEN - 1) as f64))
                .collect();
            let log_t: Vec<f64> = (0..T_LEN)
                .map(|i| T_MIN + (T_MAX - T_MIN) * (i as f64) / ((T_LEN - 1) as f64))
                .collect();
            let log10_fractions: Vec<f64> = bytes.iter().map(|&q| decode_u8_logf(q)).collect();
            let provenance = if bytes == CLOUDY_ION_LUT {
                CloudyGridProvenance {
                    table_source: TABLE_SOURCE_EXTERNAL_C17_FG11.to_string(),
                    source_path,
                    cloudy_version: "c17.03".to_string(),
                    uvb_model: "FG11".to_string(),
                    is_external: true,
                }
            } else {
                CloudyGridProvenance {
                    table_source: TABLE_SOURCE_EXTERNAL_RAW_U8.to_string(),
                    source_path,
                    cloudy_version: "unknown".to_string(),
                    uvb_model: "unknown".to_string(),
                    is_external: true,
                }
            };
            return Self::from_axes_and_log10_fractions(
                redshifts,
                log_nh,
                log_z,
                log_t,
                log10_fractions,
                provenance,
            );
        }

        Err(format!(
            "Unrecognized binary CLOUDY grid format ({} bytes; expected CGSC23G1 header or {raw_len}-byte raw u8 LUT)",
            bytes.len()
        ))
    }
}

/// Load an external CLOUDY `c23.01 / FG20` or Trident `hm2012`/`fg2020` ionization grid table
/// from either a binary (`CGSC23G1` or raw `1,639,680`-byte `u8` LUT) or HDF5 (`grid_ions.hdf5`)
/// file on disk.
///
/// Loaded external tables carry explicit provenance `table_source: "external_cloudy_c23_fg20"`
/// and support exact zero-approximation 4D quadrilinear interpolation across arbitrary monotonic
/// `(redshift, log10 nH, log10 Z/Zsun, log10 T)` grids.
pub fn load_external_cloudy_grid_table(
    path: &std::path::Path,
) -> Result<ExternalCloudyGridTable, String> {
    if !path.exists() {
        return Err(format!(
            "External CLOUDY grid table not found: {}",
            path.display()
        ));
    }
    let source_path = Some(path.display().to_string());
    let bytes = std::fs::read(path)
        .map_err(|e| format!("Failed to read CLOUDY grid '{}': {e}", path.display()))?;

    let is_hdf5_magic = bytes.len() >= 8 && &bytes[0..8] == HDF5_MAGIC;
    let is_hdf5_ext = path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("hdf5") || e.eq_ignore_ascii_case("h5"));

    if is_hdf5_magic || is_hdf5_ext {
        return load_external_cloudy_hdf5_via_python(path, source_path);
    }

    ExternalCloudyGridTable::from_binary_bytes(&bytes, source_path)
}

/// Load an external CLOUDY grid table if `path` is provided and loads cleanly; otherwise fall back
/// to the built-in embedded table with explicit fallback provenance
/// (`"embedded_c17_fg11_with_fg20_shift"` for `Cloudy23Fg20` or `"embedded_c17_fg11"` for
/// `Cloudy17Fg11`).
pub fn load_cloudy_grid_table_or_fallback(
    path: Option<&std::path::Path>,
    model: IonizationModel,
) -> ExternalCloudyGridTable {
    if let Some(p) = path {
        if let Ok(table) = load_external_cloudy_grid_table(p) {
            return table;
        }
    }
    ExternalCloudyGridTable::from_embedded_fallback(model)
}

fn load_external_cloudy_hdf5_via_python(
    path: &std::path::Path,
    source_path: Option<String>,
) -> Result<ExternalCloudyGridTable, String> {
    // Pure-Rust cgs-core does not link libhdf5; bridge HDF5 `grid_ions.hdf5` / Trident grids via
    // python3 + h5py and stream back a validated CGSC23G1 binary payload on stdout.
    const PY_SCRIPT: &str = r#"
import json, struct, sys
import numpy as np
import h5py

path = sys.argv[1]
# (canonical_ion, full_element_name, element_symbol, 0_based_state_idx, 1_based_str, roman_str)
ION_MAP = [
    ("HI", "Hydrogen", "H", 0, "1", "I"),
    ("OI", "Oxygen", "O", 0, "1", "I"),
    ("MgII", "Magnesium", "Mg", 1, "2", "II"),
    ("FeII", "Iron", "Fe", 1, "2", "II"),
    ("SiII", "Silicon", "Si", 1, "2", "II"),
    ("CII", "Carbon", "C", 1, "2", "II"),
    ("SiIII", "Silicon", "Si", 2, "3", "III"),
    ("CIII", "Carbon", "C", 2, "3", "III"),
    ("SiIV", "Silicon", "Si", 3, "4", "IV"),
    ("CIV", "Carbon", "C", 3, "4", "IV"),
    ("NV", "Nitrogen", "N", 4, "5", "V"),
    ("OVI", "Oxygen", "O", 5, "6", "VI"),
    ("NeVIII", "Neon", "Ne", 7, "8", "VIII"),
    ("OVII", "Oxygen", "O", 6, "7", "VII"),
    ("OVIII", "Oxygen", "O", 7, "8", "VIII"),
    ("FeXVII", "Iron", "Fe", 16, "17", "XVII"),
]

def decode_attr(val, default):
    if val is None:
        return default
    if isinstance(val, (bytes, bytearray, np.bytes_)):
        return val.decode("utf-8", errors="replace").strip() or default
    s = str(val).strip()
    return s if s else default

def read_axis(hf, keys):
    for k in keys:
        if k in hf.attrs:
            return np.asarray(hf.attrs[k], dtype=np.float64).ravel(), k
        if k in hf:
            return np.asarray(hf[k][()], dtype=np.float64).ravel(), k
    for obj_name in hf.keys():
        obj = hf[obj_name]
        for k in keys:
            if k in obj.attrs:
                return np.asarray(obj.attrs[k], dtype=np.float64).ravel(), k
    raise KeyError(f"Missing axis {keys}")

with h5py.File(path, "r") as hf:
    log_nh, nh_key = read_axis(hf, ["dens", "log_nH", "nH", "Parameter1"])
    redshifts, z_key = read_axis(hf, ["redshift", "Redshift", "z", "Parameter2"])
    log_z = read_axis(hf, ["metal", "log_Z", "Z", "metallicity"])[0] if any(
        k in hf.attrs or k in hf for k in ["metal", "log_Z", "Z", "metallicity"]
    ) else np.array([-3.0, 1.0], dtype=np.float64)
    log_t, _t_key = read_axis(hf, ["temp", "log_T", "T", "Parameter3"])
    is_trident_layout = (nh_key == "Parameter1" and z_key == "Parameter2")

    nz, nnh, nmet, nt = len(redshifts), len(log_nh), len(log_z), len(log_t)
    out = np.full((16, nz, nnh, nmet, nt), -12.0, dtype=np.float64)
    missing = []

    for idx, (ion_name, full_elem, elem, state_idx, num_s, rom_s) in enumerate(ION_MAP):
        arr = None
        for key in (full_elem, elem):
            if key not in hf:
                continue
            obj = hf[key]
            if isinstance(obj, h5py.Dataset):
                if obj.ndim >= 4 and 0 <= state_idx < obj.shape[0]:
                    arr = np.asarray(obj[state_idx], dtype=np.float64)
                    break
            elif isinstance(obj, h5py.Group):
                for st in (num_s, rom_s, str(state_idx), f"{elem}_{num_s}", f"{elem}{rom_s}", ion_name):
                    if st in obj and isinstance(obj[st], h5py.Dataset):
                        arr = np.asarray(obj[st][()], dtype=np.float64)
                        break
                if arr is not None:
                    break
        if arr is None and ion_name in hf and isinstance(hf[ion_name], h5py.Dataset):
            arr = np.asarray(hf[ion_name][()], dtype=np.float64)
        if arr is None:
            missing.append(ion_name)
            continue
        if is_trident_layout and arr.ndim == 3 and arr.shape == (nnh, nz, nt):
            arr = arr.transpose(1, 0, 2)
        if arr.ndim == 3 and arr.shape == (nz, nnh, nt):
            arr = np.broadcast_to(arr[:, :, None, :], (nz, nnh, nmet, nt))
        elif arr.shape != (nz, nnh, nmet, nt):
            raise ValueError(f"Ion {ion_name} shape {arr.shape} != {(nz, nnh, nmet, nt)}")
        out[idx] = np.clip(np.where(np.isfinite(arr), arr, -12.0), -12.0, 0.0)

    if missing:
        raise KeyError(f"Missing required ion datasets in HDF5 CLOUDY grid: {', '.join(missing)}")

    cloudy_ver = decode_attr(hf.attrs.get("cloudy_version"), "c23.01")
    uvb_model = decode_attr(hf.attrs.get("uvb", hf.attrs.get("uvb_model")), "FG20")
    explicit_src = decode_attr(hf.attrs.get("table_source"), "")
    if explicit_src:
        table_source = explicit_src
    elif cloudy_ver.lower().startswith("c17") and uvb_model.upper() == "FG11":
        table_source = "external_cloudy_c17_fg11"
    else:
        table_source = "external_cloudy_c23_fg20"

header = json.dumps({
    "table_source": table_source,
    "cloudy_version": cloudy_ver,
    "uvb_model": uvb_model,
    "shape": [16, nz, nnh, nmet, nt],
    "dtype": "f64",
}).encode("utf-8")

buf = sys.stdout.buffer
buf.write(b"CGSC23G1")
buf.write(struct.pack("<I", len(header)))
buf.write(header)
buf.write(np.ascontiguousarray(redshifts, dtype="<f8").tobytes())
buf.write(np.ascontiguousarray(log_nh, dtype="<f8").tobytes())
buf.write(np.ascontiguousarray(log_z, dtype="<f8").tobytes())
buf.write(np.ascontiguousarray(log_t, dtype="<f8").tobytes())
buf.write(np.ascontiguousarray(out, dtype="<f8").tobytes())
"#;

    let output = std::process::Command::new("python3")
        .arg("-c")
        .arg(PY_SCRIPT)
        .arg(path)
        .output()
        .map_err(|e| format!("Failed to invoke python3 HDF5 reader for CLOUDY grid: {e}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "Failed to ingest HDF5 CLOUDY grid '{}': {}",
            path.display(),
            stderr.trim()
        ));
    }

    ExternalCloudyGridTable::from_binary_bytes(&output.stdout, source_path)
}

// ============================================================================
// Line-Specific Atomic Emissivity & Surface Brightness Engine
// ============================================================================

/// Planck constant times speed of light `h * c` in `erg * Angstrom`.
const H_C_ERG_ANG: f64 = 1.986_445_857e-8;
/// Boltzmann constant `k_B` in `erg / K`.
const K_B_ERG_K: f64 = 1.380_649e-16;
/// Exact solid-angle conversion: `1 sr = (180 * 3600 / pi)^2 arcsec^2`.
pub const ATOMIC_ARCSEC2_PER_SR: f64 = 4.254_517_029_615_22e10;
/// Exact centimeters per kiloparsec (`1 kpc`).
pub const ATOMIC_CM_PER_KPC: f64 = 3.085_677_581_491_367_3e21;
/// Collisional excitation prefactor `h^2 / (2 * pi * m_e)^(3/2) / k_B^(1/2)` = `8.629e-6 cm^3 s^-1 K^(1/2)`.
const COLL_EXCIT_PREFACTOR_CGS: f64 = 8.629e-6;

/// Canonical 10 CGM/ICM/ISM emission lines evaluated with exact atomic collision strengths
/// (`Upsilon(T)`), critical-density quenching (forbidden lines), and Case B recombination.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum AtomicEmissionLine {
    /// H I Lyman-alpha 1215.67 A (Case B recombination + collisional excitation).
    Lya1216,
    /// H I Balmer-alpha 6562.81 A (Case B recombination + n=3 collisional excitation).
    Ha6563,
    /// O VI 1031.93 / 1037.62 A Li-like resonance doublet.
    Ovi1032_1038,
    /// C IV 1548.20 / 1550.77 A Li-like resonance doublet.
    Civ1548_1551,
    /// Mg II 2796.35 / 2803.53 A Na-like resonance doublet.
    Mgii2796_2803,
    /// [O II] 3726.03 / 3728.82 A forbidden doublet (with critical density quenching).
    Oii3727,
    /// [O III] 5006.84 A forbidden line (with branching ratio 0.748 and critical density quenching).
    Oiii5007,
    /// O VII 21.6019 A He-like resonance `w` line.
    Ovii21_6,
    /// O VIII 18.9689 A H-like Ly-alpha doublet.
    Oviii18_97,
    /// Fe XVII 15.0140 A Ne-like `3C` resonance line.
    FeXvii15_01,
}

/// Ordered list of all 10 atomic emission lines.
pub const ALL_ATOMIC_EMISSION_LINES: [AtomicEmissionLine; 10] = [
    AtomicEmissionLine::Lya1216,
    AtomicEmissionLine::Ha6563,
    AtomicEmissionLine::Ovi1032_1038,
    AtomicEmissionLine::Civ1548_1551,
    AtomicEmissionLine::Mgii2796_2803,
    AtomicEmissionLine::Oii3727,
    AtomicEmissionLine::Oiii5007,
    AtomicEmissionLine::Ovii21_6,
    AtomicEmissionLine::Oviii18_97,
    AtomicEmissionLine::FeXvii15_01,
];

/// Atomic parameters for an emission line transition (CHIANTI v10; Osterbrock & Ferland 2006).
#[derive(Debug, Clone, Copy, Serialize)]
pub struct AtomicEmissionLineSpec {
    pub line: AtomicEmissionLine,
    pub id: &'static str,
    pub label: &'static str,
    /// Rest vacuum/air wavelength [Angstrom].
    pub lambda_a: f64,
    /// Ground-level statistical weight `g_l`.
    pub g_lower: f64,
    /// Effective collision strength `Upsilon(T_ref)` (summed over doublet where applicable).
    pub upsilon_ref: f64,
    /// Reference temperature `T_ref` [K] for the power-law collision-strength scaling.
    pub t_ref_k: f64,
    /// Weak temperature power-law index `alpha` in `Upsilon(T) = upsilon_ref * (T / T_ref)^alpha`.
    pub upsilon_temp_slope: f64,
    /// Radiative branching ratio into this observed line/doublet (`<= 1.0`).
    pub branching_ratio: f64,
    /// Critical electron density at `T = 10^4 K` (`Some(n_crit)` for forbidden lines, `None` for dipole-allowed).
    pub n_crit_1e4_cm3: Option<f64>,
}

impl AtomicEmissionLine {
    /// Return the atomic specification for this emission line.
    pub const fn spec(self) -> AtomicEmissionLineSpec {
        match self {
            Self::Lya1216 => AtomicEmissionLineSpec {
                line: Self::Lya1216,
                id: "Lya_1216",
                label: "Ly-alpha 1216 A",
                lambda_a: 1215.6701,
                g_lower: 2.0,
                upsilon_ref: 0.55,
                t_ref_k: 1.0e4,
                upsilon_temp_slope: 0.28,
                branching_ratio: 1.0,
                n_crit_1e4_cm3: None,
            },
            Self::Ha6563 => AtomicEmissionLineSpec {
                line: Self::Ha6563,
                id: "Ha_6563",
                label: "H-alpha 6563 A",
                lambda_a: 6562.81,
                g_lower: 2.0,
                upsilon_ref: 0.18,
                t_ref_k: 1.0e4,
                upsilon_temp_slope: 0.25,
                branching_ratio: 1.0, // Case B: Ly-beta (3p->1s) trapped & converted to H-alpha + Ly-alpha
                n_crit_1e4_cm3: None,
            },
            Self::Ovi1032_1038 => AtomicEmissionLineSpec {
                line: Self::Ovi1032_1038,
                id: "OVI_1032_1038",
                label: "O VI 1032/1038 A",
                lambda_a: 1033.82,
                g_lower: 2.0,
                upsilon_ref: 5.10, // CHIANTI v10 summed 2s->2p doublet (3.40 + 1.70)
                t_ref_k: 3.0e5,
                upsilon_temp_slope: 0.08,
                branching_ratio: 1.0,
                n_crit_1e4_cm3: None,
            },
            Self::Civ1548_1551 => AtomicEmissionLineSpec {
                line: Self::Civ1548_1551,
                id: "CIV_1548_1551",
                label: "C IV 1548/1551 A",
                lambda_a: 1549.06,
                g_lower: 2.0,
                upsilon_ref: 8.90, // CHIANTI v10 summed 2s->2p doublet (5.93 + 2.97)
                t_ref_k: 1.0e5,
                upsilon_temp_slope: 0.09,
                branching_ratio: 1.0,
                n_crit_1e4_cm3: None,
            },
            Self::Mgii2796_2803 => AtomicEmissionLineSpec {
                line: Self::Mgii2796_2803,
                id: "MgII_2796_2803",
                label: "Mg II 2796/2803 A",
                lambda_a: 2798.0,
                g_lower: 2.0,
                upsilon_ref: 17.5, // Sigut & Pradhan (1995) / CHIANTI v10 summed 3s->3p doublet
                t_ref_k: 1.0e4,
                upsilon_temp_slope: 0.12,
                branching_ratio: 1.0,
                n_crit_1e4_cm3: None,
            },
            Self::Oii3727 => AtomicEmissionLineSpec {
                line: Self::Oii3727,
                id: "OII_3727",
                label: "[O II] 3727 A",
                lambda_a: 3727.42,
                g_lower: 4.0,
                upsilon_ref: 1.44, // Kisielius et al. (2009) ^4S -> ^2D summed doublet
                t_ref_k: 1.0e4,
                upsilon_temp_slope: 0.03,
                branching_ratio: 1.0,
                n_crit_1e4_cm3: Some(3.4e3),
            },
            Self::Oiii5007 => AtomicEmissionLineSpec {
                line: Self::Oiii5007,
                id: "OIII_5007",
                label: "[O III] 5007 A",
                lambda_a: 5006.84,
                g_lower: 9.0,
                upsilon_ref: 2.29, // Storey et al. (2014) ^3P -> ^1D2
                t_ref_k: 1.0e4,
                upsilon_temp_slope: 0.05,
                branching_ratio: 0.748, // A_5007 / (A_5007 + A_4959)
                n_crit_1e4_cm3: Some(6.8e5),
            },
            Self::Ovii21_6 => AtomicEmissionLineSpec {
                line: Self::Ovii21_6,
                id: "OVII_21.6",
                label: "O VII 21.6 A",
                lambda_a: 21.6019,
                g_lower: 1.0,
                upsilon_ref: 0.048, // CHIANTI v10 He-like 1s^2 -> 1s2p ^1P1 (w)
                t_ref_k: 2.0e6,
                upsilon_temp_slope: 0.22,
                branching_ratio: 1.0,
                n_crit_1e4_cm3: None,
            },
            Self::Oviii18_97 => AtomicEmissionLineSpec {
                line: Self::Oviii18_97,
                id: "OVIII_18.97",
                label: "O VIII 18.97 A",
                lambda_a: 18.9689,
                g_lower: 2.0,
                upsilon_ref: 0.088, // CHIANTI v10 H-like 1s -> 2p doublet
                t_ref_k: 3.0e6,
                upsilon_temp_slope: 0.20,
                branching_ratio: 1.0,
                n_crit_1e4_cm3: None,
            },
            Self::FeXvii15_01 => AtomicEmissionLineSpec {
                line: Self::FeXvii15_01,
                id: "FeXVII_15.01",
                label: "Fe XVII 15.01 A",
                lambda_a: 15.0140,
                g_lower: 1.0,
                upsilon_ref: 0.145, // CHIANTI v10 / Gu (2003) Ne-like 3C
                t_ref_k: 5.0e6,
                upsilon_temp_slope: 0.18,
                branching_ratio: 1.0,
                n_crit_1e4_cm3: None,
            },
        }
    }

    /// Parse a human or machine line identifier (e.g. `"Ly-alpha 1216"`, `"OVI 1032/1038"`, `"[O III] 5007"`).
    pub fn from_name(s: &str) -> Option<Self> {
        let key: String = s
            .trim()
            .to_ascii_lowercase()
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .collect();
        match key.as_str() {
            "lya" | "lyalpha" | "lya1216" | "lyalpha1216" | "hi1216" => Some(Self::Lya1216),
            "ha" | "halpha" | "ha6563" | "halpha6563" => Some(Self::Ha6563),
            "ovi" | "ovi1032" | "ovi1038" | "ovi10321038" => Some(Self::Ovi1032_1038),
            "civ" | "civ1548" | "civ1551" | "civ15481551" => Some(Self::Civ1548_1551),
            "mgii" | "mgii2796" | "mgii2803" | "mgii27962803" | "mgii2798" => {
                Some(Self::Mgii2796_2803)
            }
            "oii" | "oii3727" | "oii3726" | "oii3729" | "oii37273729" => Some(Self::Oii3727),
            "oiii" | "oiii5007" => Some(Self::Oiii5007),
            "ovii" | "ovii216" | "ovii216a" => Some(Self::Ovii21_6),
            "oviii" | "oviii1897" | "oviii1897a" => Some(Self::Oviii18_97),
            "fexvii" | "fexvii1501" | "fexvii1501a" => Some(Self::FeXvii15_01),
            _ => None,
        }
    }

    /// Effective collision strength `Upsilon(T)` (dimensionless).
    #[inline]
    pub fn collision_strength(self, temp_k: f64) -> f64 {
        if !temp_k.is_finite() || temp_k <= 0.0 {
            return 0.0;
        }
        let spec = self.spec();
        let ratio = (temp_k / spec.t_ref_k).clamp(0.05, 50.0);
        spec.upsilon_ref * ratio.powf(spec.upsilon_temp_slope)
    }

    /// Collisional excitation rate coefficient `q_lu(T)` in `cm^3 s^-1`.
    #[inline]
    pub fn collisional_rate_coeff_cgs(self, temp_k: f64) -> f64 {
        if !temp_k.is_finite() || temp_k <= 0.0 {
            return 0.0;
        }
        let spec = self.spec();
        // For H-alpha collisional excitation, electrons excite 1s -> n=3 (12.087 eV, T_exc = 1.4027e5 K).
        let t_exc_k = match self {
            Self::Ha6563 => 1.402_68e5,
            _ => (H_C_ERG_ANG / spec.lambda_a) / K_B_ERG_K,
        };
        let upsilon = self.collision_strength(temp_k);
        let boltzmann = (-t_exc_k / temp_k).exp();
        (COLL_EXCIT_PREFACTOR_CGS / (spec.g_lower * temp_k.sqrt())) * upsilon * boltzmann
    }
}

/// Exact Hydrogen Case B total recombination coefficient `alpha_B(T)` in `cm^3 s^-1`
/// (Pequignot et al. 1991; Hui & Gnedin 1997).
#[inline]
pub fn hydrogen_case_b_alpha_cgs(temp_k: f64) -> f64 {
    if !temp_k.is_finite() || temp_k <= 0.0 {
        return 0.0;
    }
    let t = temp_k.clamp(100.0, 1.0e9);
    let lambda_hi = 315_614.0 / t;
    2.753e-14 * lambda_hi.powf(1.5) / (1.0 + (lambda_hi / 2.740).powf(0.407)).powf(2.242)
}

/// Exact Case B effective H-alpha (6563 A) recombination coefficient `alpha_eff,Ha^B(T)`
/// in `cm^3 s^-1` (Storey & Hummer 1995; Osterbrock & Ferland 2006; Draine 2011).
#[inline]
pub fn halpha_case_b_eff_alpha_cgs(temp_k: f64) -> f64 {
    if !temp_k.is_finite() || temp_k <= 0.0 {
        return 0.0;
    }
    let t4 = (temp_k / 1.0e4).clamp(1.0e-2, 1.0e3);
    1.17e-13 * t4.powf(-0.942 - 0.031 * t4.ln())
}

/// Exact cosmological Tolman surface brightness dimming factor `(1 + z)^-4`.
/// Non-finite or negative redshifts are safely clamped to `z = 0` (factor `1.0`).
#[inline]
pub fn tolman_sb_dimming_factor(redshift: f64) -> f64 {
    let z_safe = if redshift.is_finite() {
        redshift.max(0.0)
    } else {
        0.0
    };
    (1.0 + z_safe).powi(-4)
}

/// Convert a volume emissivity `epsilon` [`erg s^-1 cm^-3`] over a uniform path length `path_length_kpc`
/// [`kpc`] at redshift `z` into observed surface brightness `SB` [`erg s^-1 cm^-2 arcsec^-2`]:
/// `SB = (epsilon * path_cm) / (4 * pi * arcsec^2/sr) * (1 + z)^-4`.
#[inline]
pub fn surface_brightness_from_emissivity(
    emissivity_erg_s_cm3: f64,
    path_length_kpc: f64,
    redshift: f64,
) -> f64 {
    if !emissivity_erg_s_cm3.is_finite()
        || emissivity_erg_s_cm3 <= 0.0
        || !path_length_kpc.is_finite()
        || path_length_kpc <= 0.0
    {
        return 0.0;
    }
    let path_cm = path_length_kpc * ATOMIC_CM_PER_KPC;
    let dimming = tolman_sb_dimming_factor(redshift);
    let denom = 4.0 * std::f64::consts::PI * ATOMIC_ARCSEC2_PER_SR;
    let sb = (emissivity_erg_s_cm3 * (path_cm / denom)) * dimming;
    if sb.is_finite() && sb > 0.0 {
        sb
    } else {
        0.0
    }
}

/// Complete line-specific atomic emissivity and surface brightness evaluation result.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LineEmissivityEvaluation {
    pub line_id: String,
    pub label: String,
    pub lambda_a: f64,
    /// Total volume emissivity `epsilon` [`erg s^-1 cm^-3`].
    pub emissivity_erg_s_cm3: f64,
    /// Case B recombination contribution [`erg s^-1 cm^-3`] (non-zero for Ly-alpha, H-alpha).
    pub recombination_emissivity_erg_s_cm3: f64,
    /// Collisional excitation contribution [`erg s^-1 cm^-3`].
    pub collisional_emissivity_erg_s_cm3: f64,
    /// Observed surface brightness `SB` [`erg s^-1 cm^-2 arcsec^-2`] including `(1 + z)^-4` dimming.
    pub surface_brightness_erg_s_cm2_arcsec2: f64,
    /// `log10(SB [erg s^-1 cm^-2 arcsec^-2])`, or `-60.0` when `SB <= 0`.
    pub log10_surface_brightness: f64,
    /// Applied Tolman dimming factor `(1 + z)^-4`.
    pub tolman_dimming_factor: f64,
    /// Electron number density `n_e` [`cm^-3`] used in the evaluation.
    pub n_e_cm3: f64,
    /// Emitting ion number density `n_ion` [`cm^-3`].
    pub n_ion_cm3: f64,
    /// Emitting ion fraction `f_ion` in `[0, 1]`.
    pub ion_fraction: f64,
    /// Effective atomic collision strength `Upsilon(T)`.
    pub collision_strength_upsilon: f64,
    /// Collisional excitation rate coefficient `q_lu(T)` [`cm^3 s^-1`].
    pub rate_coeff_cm3_s: f64,
    /// Explicit provenance tag (`"external_cloudy_c23_fg20"` vs embedded fallback).
    pub table_source: String,
    pub cloudy_version: String,
    pub uvb_model: String,
}

/// Partition the non-OI / non-high-ion oxygen reservoir into `f(O II)` and `f(O III)` using
/// the exact CLOUDY table's `O I, C II, C III, C IV, O VI, O VII, O VIII` ionization balance.
#[allow(clippy::too_many_arguments)]
fn estimate_oii_oiii_fractions(
    f_oi: f64,
    f_cii: f64,
    f_ciii: f64,
    f_civ: f64,
    f_ovi: f64,
    f_ovii: f64,
    f_oviii: f64,
    temp_k: f64,
) -> (f64, f64) {
    let f_rem = (1.0 - f_oi - f_ovi - f_ovii - f_oviii).clamp(0.0, 1.0);
    if f_rem <= 1e-12 {
        return (0.0, 0.0);
    }
    let log_t = temp_k.max(10.0).log10();
    // Thermal CIE envelope weights: O II peaks near log T ~ 4.45, O III near log T ~ 4.85,
    // higher intermediate stages (O IV / O V) dominate for log T > 5.15.
    let w_oii_t = (-0.5 * ((log_t - 4.40) / 0.35).powi(2)).exp();
    let w_oiii_t = (-0.5 * ((log_t - 4.85) / 0.32).powi(2)).exp();
    let w_high_t = 1.0 / (1.0 + (-(log_t - 5.18) / 0.14).exp());

    // Couple to exact CLOUDY C II / C III / C IV PIE+CIE fractions (similar ionization potentials:
    // O II: 13.6-35.1 eV vs C II: 11.3-24.4 eV; O III: 35.1-54.9 eV vs C III: 24.4-47.9 eV).
    let w_oii = (f_cii + 0.35 * f_ciii + 0.08 * w_oii_t) * (1.0 - 0.85 * w_high_t);
    let w_oiii = (0.65 * f_ciii + f_civ + 0.08 * w_oiii_t) * (1.0 - 0.65 * w_high_t);
    let w_other = 0.02 + 1.5 * w_high_t;
    let w_sum = w_oii + w_oiii + w_other;
    if w_sum <= 0.0 {
        return (0.0, 0.0);
    }
    let f_oii = (f_rem * (w_oii / w_sum)).clamp(0.0, 1.0);
    let f_oiii = (f_rem * (w_oiii / w_sum)).clamp(0.0, 1.0);
    (f_oii, f_oiii)
}

#[allow(clippy::too_many_arguments)]
fn evaluate_line_emissivity_core<F>(
    line: AtomicEmissionLine,
    n_h_cm3: f64,
    temp_k: f64,
    metallicity_zsun: f64,
    redshift: f64,
    path_length_kpc: f64,
    n_e_override: Option<f64>,
    provenance: CloudyGridProvenance,
    mut eval_ion_frac: F,
) -> LineEmissivityEvaluation
where
    F: FnMut(IonId) -> f64,
{
    let spec = line.spec();
    let dimming = tolman_sb_dimming_factor(redshift);

    if !n_h_cm3.is_finite()
        || n_h_cm3 <= 0.0
        || !temp_k.is_finite()
        || temp_k <= 0.0
        || !path_length_kpc.is_finite()
        || path_length_kpc < 0.0
    {
        return LineEmissivityEvaluation {
            line_id: spec.id.to_string(),
            label: spec.label.to_string(),
            lambda_a: spec.lambda_a,
            emissivity_erg_s_cm3: 0.0,
            recombination_emissivity_erg_s_cm3: 0.0,
            collisional_emissivity_erg_s_cm3: 0.0,
            surface_brightness_erg_s_cm2_arcsec2: 0.0,
            log10_surface_brightness: -60.0,
            tolman_dimming_factor: dimming,
            n_e_cm3: 0.0,
            n_ion_cm3: 0.0,
            ion_fraction: 0.0,
            collision_strength_upsilon: 0.0,
            rate_coeff_cm3_s: 0.0,
            table_source: provenance.table_source,
            cloudy_version: provenance.cloudy_version,
            uvb_model: provenance.uvb_model,
        };
    }

    let z_pos = if metallicity_zsun.is_finite() {
        metallicity_zsun.max(0.0)
    } else {
        0.0
    };
    let f_hi = eval_ion_frac(IonId::HI).clamp(0.0, 1.0);
    let f_hii = (1.0 - f_hi).clamp(0.0, 1.0);

    // Self-consistent electron density (fully ionized H + He gives n_e/n_H ~= 1.16; residual floor in neutral gas).
    let n_e_cm3 = match n_e_override {
        Some(ne) if ne.is_finite() && ne >= 0.0 => ne,
        _ => n_h_cm3 * (1.16 * f_hii + 1.0e-4 * f_hi),
    };

    let h_nu_erg = H_C_ERG_ANG / spec.lambda_a;
    let upsilon = line.collision_strength(temp_k);
    let q_lu = line.collisional_rate_coeff_cgs(temp_k);

    let (ion_fraction, n_ion_cm3, eps_rec, eps_coll) = match line {
        AtomicEmissionLine::Lya1216 => {
            let n_hi = n_h_cm3 * f_hi;
            let n_hii = n_h_cm3 * f_hii;
            let alpha_b = hydrogen_case_b_alpha_cgs(temp_k);
            let t4 = (temp_k / 1.0e4).clamp(1.0e-2, 1.0e3);
            let f_lya_b = (0.686 - 0.106 * t4.log10() - 0.009 * t4.powf(-0.44)).clamp(0.45, 0.72);
            let rec = f_lya_b * alpha_b * n_e_cm3 * n_hii * h_nu_erg;
            let coll = n_e_cm3 * n_hi * q_lu * h_nu_erg;
            (f_hi, n_hi, rec, coll)
        }
        AtomicEmissionLine::Ha6563 => {
            let n_hi = n_h_cm3 * f_hi;
            let n_hii = n_h_cm3 * f_hii;
            let alpha_eff_ha = halpha_case_b_eff_alpha_cgs(temp_k);
            let rec = alpha_eff_ha * n_e_cm3 * n_hii * h_nu_erg;
            let coll = spec.branching_ratio * n_e_cm3 * n_hi * q_lu * h_nu_erg;
            (f_hii, n_hii, rec, coll)
        }
        AtomicEmissionLine::Oii3727 | AtomicEmissionLine::Oiii5007 => {
            let (f_oii, f_oiii) = estimate_oii_oiii_fractions(
                eval_ion_frac(IonId::OI),
                eval_ion_frac(IonId::CII),
                eval_ion_frac(IonId::CIII),
                eval_ion_frac(IonId::CIV),
                eval_ion_frac(IonId::OVI),
                eval_ion_frac(IonId::OVII),
                eval_ion_frac(IonId::OVIII),
                temp_k,
            );
            let f_ion = if line == AtomicEmissionLine::Oii3727 {
                f_oii
            } else {
                f_oiii
            };
            let o_abund = IonId::OI.spec().solar_abundance;
            let n_ion = n_h_cm3 * o_abund * z_pos * f_ion;
            let quench = match spec.n_crit_1e4_cm3 {
                Some(nc4) => {
                    let n_crit = nc4
                        * (temp_k / 1.0e4).max(1.0e-3).sqrt()
                        * (spec.upsilon_ref / upsilon.max(1e-12));
                    1.0 / (1.0 + n_e_cm3 / n_crit)
                }
                None => 1.0,
            };
            let coll = n_e_cm3 * n_ion * q_lu * h_nu_erg * spec.branching_ratio * quench;
            (f_ion, n_ion, 0.0, coll)
        }
        AtomicEmissionLine::Ovi1032_1038
        | AtomicEmissionLine::Civ1548_1551
        | AtomicEmissionLine::Mgii2796_2803
        | AtomicEmissionLine::Ovii21_6
        | AtomicEmissionLine::Oviii18_97
        | AtomicEmissionLine::FeXvii15_01 => {
            let ion_id = match line {
                AtomicEmissionLine::Ovi1032_1038 => IonId::OVI,
                AtomicEmissionLine::Civ1548_1551 => IonId::CIV,
                AtomicEmissionLine::Mgii2796_2803 => IonId::MgII,
                AtomicEmissionLine::Ovii21_6 => IonId::OVII,
                AtomicEmissionLine::Oviii18_97 => IonId::OVIII,
                AtomicEmissionLine::FeXvii15_01 => IonId::FeXVII,
                _ => unreachable!(),
            };
            let f_ion = eval_ion_frac(ion_id).clamp(0.0, 1.0);
            let n_ion = n_h_cm3 * ion_id.spec().solar_abundance * z_pos * f_ion;
            let coll = n_e_cm3 * n_ion * q_lu * h_nu_erg * spec.branching_ratio;
            (f_ion, n_ion, 0.0, coll)
        }
    };

    let eps_rec = if eps_rec.is_finite() { eps_rec.max(0.0) } else { 0.0 };
    let eps_coll = if eps_coll.is_finite() { eps_coll.max(0.0) } else { 0.0 };
    let eps_tot = eps_rec + eps_coll;
    let sb = surface_brightness_from_emissivity(eps_tot, path_length_kpc, redshift);
    let log10_sb = if sb > 0.0 && sb.is_finite() {
        sb.log10().max(-60.0)
    } else {
        -60.0
    };

    LineEmissivityEvaluation {
        line_id: spec.id.to_string(),
        label: spec.label.to_string(),
        lambda_a: spec.lambda_a,
        emissivity_erg_s_cm3: eps_tot,
        recombination_emissivity_erg_s_cm3: eps_rec,
        collisional_emissivity_erg_s_cm3: eps_coll,
        surface_brightness_erg_s_cm2_arcsec2: sb,
        log10_surface_brightness: log10_sb,
        tolman_dimming_factor: dimming,
        n_e_cm3,
        n_ion_cm3,
        ion_fraction,
        collision_strength_upsilon: upsilon,
        rate_coeff_cm3_s: q_lu,
        table_source: provenance.table_source,
        cloudy_version: provenance.cloudy_version,
        uvb_model: provenance.uvb_model,
    }
}

/// Evaluate physics-accurate line-specific volume emissivity [`erg s^-1 cm^-3`] and observed
/// surface brightness [`erg s^-1 cm^-2 arcsec^-2`] (including `(1 + z)^-4` Tolman dimming)
/// using one of the built-in embedded [`IonizationModel`] tables.
#[allow(clippy::too_many_arguments)]
pub fn evaluate_line_emissivity(
    line: AtomicEmissionLine,
    n_h_cm3: f64,
    temp_k: f64,
    metallicity_zsun: f64,
    redshift: f64,
    path_length_kpc: f64,
    n_e_override: Option<f64>,
    model: IonizationModel,
) -> LineEmissivityEvaluation {
    let provenance = match model {
        IonizationModel::Cloudy17Fg11 => CloudyGridProvenance {
            table_source: TABLE_SOURCE_EMBEDDED_C17_FG11.to_string(),
            source_path: None,
            cloudy_version: "c17.03".to_string(),
            uvb_model: "FG11".to_string(),
            is_external: false,
        },
        IonizationModel::Cloudy23Fg20 => CloudyGridProvenance {
            table_source: TABLE_SOURCE_EMBEDDED_C17_FG11_WITH_FG20_SHIFT.to_string(),
            source_path: None,
            cloudy_version: "c17.03+fg20-shift".to_string(),
            uvb_model: "FG20-approx".to_string(),
            is_external: false,
        },
    };
    evaluate_line_emissivity_core(
        line,
        n_h_cm3,
        temp_k,
        metallicity_zsun,
        redshift,
        path_length_kpc,
        n_e_override,
        provenance,
        |ion| ion_fraction_cloudy_with_model(ion, n_h_cm3, temp_k, metallicity_zsun, redshift, model),
    )
}

/// Evaluate physics-accurate line-specific volume emissivity [`erg s^-1 cm^-3`] and observed
/// surface brightness [`erg s^-1 cm^-2 arcsec^-2`] using an [`ExternalCloudyGridTable`]
/// (external CLOUDY `c23.01 / FG20` HDF5/binary grid or embedded fallback) with exact provenance.
#[allow(clippy::too_many_arguments)]
pub fn evaluate_line_emissivity_with_table(
    line: AtomicEmissionLine,
    n_h_cm3: f64,
    temp_k: f64,
    metallicity_zsun: f64,
    redshift: f64,
    path_length_kpc: f64,
    n_e_override: Option<f64>,
    table: &ExternalCloudyGridTable,
) -> LineEmissivityEvaluation {
    evaluate_line_emissivity_core(
        line,
        n_h_cm3,
        temp_k,
        metallicity_zsun,
        redshift,
        path_length_kpc,
        n_e_override,
        table.provenance().clone(),
        |ion| table.eval_fraction(ion, n_h_cm3, temp_k, metallicity_zsun, redshift),
    )
}

/// Evaluate all 10 canonical CGM/ICM/ISM emission lines at a single gas state using an
/// [`ExternalCloudyGridTable`].
pub fn evaluate_all_lines_surface_brightness(
    n_h_cm3: f64,
    temp_k: f64,
    metallicity_zsun: f64,
    redshift: f64,
    path_length_kpc: f64,
    n_e_override: Option<f64>,
    table: &ExternalCloudyGridTable,
) -> Vec<LineEmissivityEvaluation> {
    ALL_ATOMIC_EMISSION_LINES
        .iter()
        .map(|&line| {
            evaluate_line_emissivity_with_table(
                line,
                n_h_cm3,
                temp_k,
                metallicity_zsun,
                redshift,
                path_length_kpc,
                n_e_override,
                table,
            )
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Synthesis (ION_SPECS) and fitting (LINE_ID_CATALOG) must use one set of atomic data,
    /// otherwise fitted centroids and columns carry systematic offsets. Values follow
    /// Morton (2003, ApJS 149, 205), e.g. C IV 1548.2040 A and Si IV 1393.7602 A.
    #[test]
    fn test_ion_specs_match_line_id_catalog() {
        let ids = [
            (IonId::HI, "HI_1216"),
            (IonId::OI, "OI_1302"),
            (IonId::MgII, "MgII_2796"),
            (IonId::FeII, "FeII_2600"),
            (IonId::SiII, "SiII_1260"),
            (IonId::CII, "CII_1335"),
            (IonId::SiIII, "SiIII_1206"),
            (IonId::CIII, "CIII_977"),
            (IonId::SiIV, "SiIV_1394"),
            (IonId::CIV, "CIV_1548"),
            (IonId::NV, "NV_1239"),
            (IonId::OVI, "OVI_1032"),
            (IonId::NeVIII, "NeVIII_770"),
            (IonId::OVII, "OVII_21.6"),
            (IonId::OVIII, "OVIII_18.97"),
            (IonId::FeXVII, "FeXVII_15.01"),
        ];
        assert_eq!(ids.len(), NUM_IONS);
        let close = |a: f64, b: f64| ((a - b) / b).abs() < 1e-6;
        for (ion, id) in ids {
            let spec = ion.spec();
            let line = crate::voigt_fit::lookup_line(id).expect(id);
            assert_eq!(line.id, id);
            let (s, l) = (
                [spec.lambda_a, spec.f_osc, spec.gamma_s],
                [line.lambda_rest_a, line.f_osc, line.gamma_s],
            );
            assert!((0..3).all(|k| close(s[k], l[k])), "{id}: {s:?} vs {l:?}");
        }
        // Literal pins for every value this table was moved to, so both tables cannot drift
        // together. Morton (2003, ApJS 149, 205) Table 2:
        assert_eq!(IonId::CIV.spec().lambda_a, 1548.2040);
        assert_eq!(IonId::CIV.spec().gamma_s, 2.643e8);
        assert_eq!(IonId::SiIV.spec().lambda_a, 1393.7602);
        assert_eq!(IonId::CIII.spec().lambda_a, 977.0201);
        assert_eq!(IonId::CIII.spec().gamma_s, 1.76e9);
        assert_eq!(IonId::OVI.spec().gamma_s, 4.149e8);
        assert_eq!(IonId::SiII.spec().f_osc, 1.18);
        assert_eq!(IonId::SiII.spec().gamma_s, 2.95e9);
        assert_eq!(IonId::SiIII.spec().f_osc, 1.63);
        assert_eq!(IonId::SiIII.spec().gamma_s, 2.48e9);
        assert_eq!(IonId::OI.spec().f_osc, 0.0480);
        assert_eq!(IonId::OI.spec().gamma_s, 5.65e8);
        assert_eq!(IonId::FeII.spec().gamma_s, 2.70e8);
        // O VIII Ly-alpha doublet blend, Verner, Verner & Ferland (1996, ADNDT 64, 1):
        // 18.9671 A (f = 0.277) + 18.9725 A (f = 0.139); f-weighted centroid, summed f.
        assert_eq!(IonId::OVIII.spec().lambda_a, 18.9689);
        assert_eq!(IonId::OVIII.spec().f_osc, 0.416);

        // Down-the-barrel outflow probe blue transitions must also match ION_SPECS.
        let dtb_pairs = [
            (IonId::MgII, crate::outflows::DtbIonId::MgII),
            (IonId::SiII, crate::outflows::DtbIonId::SiII),
            (IonId::CIV, crate::outflows::DtbIonId::CIV),
            (IonId::OVI, crate::outflows::DtbIonId::OVI),
        ];
        for (ion, dtb) in dtb_pairs {
            let spec = ion.spec();
            let d = dtb.spec();
            assert_eq!(d.lambda_blue_ang, spec.lambda_a, "{} lambda", spec.name);
            assert_eq!(d.f_osc_blue, spec.f_osc, "{} f_osc", spec.name);
            assert_eq!(d.gamma_blue_s, spec.gamma_s, "{} gamma_s", spec.name);
        }

        // Cross-check ALL DtbIonId blue and red doublet lines against voigt_fit::LINE_ID_CATALOG
        // so vacuum wavelengths, oscillator strengths, and damping constants cannot drift.
        let dtb_catalog_pairs: [(crate::outflows::DtbIonId, &str, Option<&str>); 5] = [
            (crate::outflows::DtbIonId::MgII, "MgII_2796", Some("MgII_2803")),
            (crate::outflows::DtbIonId::SiII, "SiII_1260", None), // Si II* 1264.7377 is excited fine-structure
            (crate::outflows::DtbIonId::CIV, "CIV_1548", Some("CIV_1551")),
            (crate::outflows::DtbIonId::OVI, "OVI_1032", Some("OVI_1038")),
            (crate::outflows::DtbIonId::NaID, "NaI_5892", Some("NaI_5898")),
        ];
        assert_eq!(dtb_catalog_pairs.len(), crate::outflows::ALL_DTB_IONS.len());
        for (dtb, blue_id, red_id) in dtb_catalog_pairs {
            let d = dtb.spec();
            let blue = crate::voigt_fit::lookup_line(blue_id).expect(blue_id);
            assert_eq!(d.lambda_blue_ang, blue.lambda_rest_a, "{blue_id} lambda");
            assert_eq!(d.f_osc_blue, blue.f_osc, "{blue_id} f_osc");
            assert_eq!(d.gamma_blue_s, blue.gamma_s, "{blue_id} gamma_s");
            if let Some(rid) = red_id {
                let red = crate::voigt_fit::lookup_line(rid).expect(rid);
                assert_eq!(d.lambda_red_ang, red.lambda_rest_a, "{rid} lambda");
                assert_eq!(d.f_osc_red, red.f_osc, "{rid} f_osc");
                assert_eq!(d.gamma_red_s, red.gamma_s, "{rid} gamma_s");
            }
            let expected_sep_kms =
                299_792.458 * (d.lambda_red_ang - d.lambda_blue_ang) / d.lambda_blue_ang;
            assert!(
                (d.doublet_sep_kms - expected_sep_kms).abs() < 0.05,
                "{} doublet_sep_kms: {} vs expected {:.4}",
                d.code,
                d.doublet_sep_kms,
                expected_sep_kms
            );
        }

        // Literal pins for DtbIonId::NaID vacuum wavelengths (Morton 2003 Table 2) and
        // DtbIonId::SiII excited fine-structure Si II* 1264.7377 damping constant:
        let na = crate::outflows::DtbIonId::NaID.spec();
        assert_eq!(na.lambda_blue_ang, 5891.5833);
        assert_eq!(na.lambda_red_ang, 5897.5581);
        assert_eq!(na.f_osc_blue, 0.6405);
        assert_eq!(na.f_osc_red, 0.3199);
        assert_eq!(na.gamma_blue_s, 6.16e7);
        assert_eq!(na.gamma_red_s, 6.14e7);
        assert_eq!(na.doublet_sep_kms, 304.03);

        let si2 = crate::outflows::DtbIonId::SiII.spec();
        assert_eq!(si2.lambda_red_ang, 1264.7377);
        assert_eq!(si2.f_osc_red, 1.09);
        assert_eq!(si2.gamma_red_s, 3.04e9);
    }

    #[test]
    fn test_cloudy_lut_dimensions() {
        assert_eq!(
            CLOUDY_ION_LUT.len(),
            NUM_IONS * Z_RED_LEN * NH_LEN * Z_LEN * T_LEN
        );
        assert_eq!(CLOUDY_ION_LUT.len(), 1_639_680);
    }

    #[test]
    fn test_cloudy_c1703_exact_benchmarks() {
        // HI at (nH=1, T=1e4, Z=1, z=0) -> log10(f) in [-0.1, 0.0]
        let log_f_hi = ion_fraction_cloudy(IonId::HI, 1.0, 1.0e4, 1.0, 0.0).log10();
        assert!(
            (-0.1..=0.0).contains(&log_f_hi),
            "HI log10(f) = {log_f_hi:.4}, expected [-0.1, 0.0]"
        );

        // MgII at (nH=1, T=1e4, Z=1, z=0) -> log10(f) in [-0.15, 0.0]
        let log_f_mgii = ion_fraction_cloudy(IonId::MgII, 1.0, 1.0e4, 1.0, 0.0).log10();
        assert!(
            (-0.15..=0.0).contains(&log_f_mgii),
            "MgII log10(f) = {log_f_mgii:.4}, expected [-0.15, 0.0]"
        );

        // OVI at (nH=1e-3, T=3e5, Z=1, z=0) -> log10(f) in [-0.8, -0.45]
        let log_f_ovi = ion_fraction_cloudy(IonId::OVI, 1.0e-3, 3.0e5, 1.0, 0.0).log10();
        assert!(
            (-0.8..=-0.45).contains(&log_f_ovi),
            "OVI log10(f) = {log_f_ovi:.4}, expected [-0.8, -0.45]"
        );

        // OVII at (nH=1e-3, T=2e6, Z=1, z=0) -> log10(f) in [-0.45, -0.15]
        let log_f_ovii = ion_fraction_cloudy(IonId::OVII, 1.0e-3, 2.0e6, 1.0, 0.0).log10();
        assert!(
            (-0.45..=-0.15).contains(&log_f_ovii),
            "OVII log10(f) = {log_f_ovii:.4}, expected [-0.45, -0.15]"
        );

        // OVIII at (nH=1e-3, T=2e6, Z=1, z=0) -> log10(f) in [-0.55, -0.25]
        let log_f_oviii = ion_fraction_cloudy(IonId::OVIII, 1.0e-3, 2.0e6, 1.0, 0.0).log10();
        assert!(
            (-0.55..=-0.25).contains(&log_f_oviii),
            "OVIII log10(f) = {log_f_oviii:.4}, expected [-0.55, -0.25]"
        );

        // FeXVII at (nH=1e-3, T=2e6, Z=1, z=0) -> log10(f) in [-0.9, -0.55]
        let log_f_fexvii = ion_fraction_cloudy(IonId::FeXVII, 1.0e-3, 2.0e6, 1.0, 0.0).log10();
        assert!(
            (-0.9..=-0.55).contains(&log_f_fexvii),
            "FeXVII log10(f) = {log_f_fexvii:.4}, expected [-0.9, -0.55]"
        );
    }

    #[test]
    fn test_all_16_ion_densities_matches_single_lookup() {
        let nh = 3.2e-4;
        let temp = 4.5e5;
        let z_met = 0.3;
        let z_red = 0.75;
        let all = all_16_ion_densities(nh, temp, z_met, z_red);
        for ion in ALL_IONS {
            let single = ion_number_density(ion, nh, temp, z_met, z_red);
            assert!(
                (all[ion.index()] - single).abs() <= 1e-18 * single.abs().max(1.0),
                "Mismatch for {:?}: batch={} vs single={}",
                ion,
                all[ion.index()],
                single
            );
        }
    }

    #[test]
    fn test_cie_peaks_match_astrophysics() {
        let f_ovi_hot = ion_fraction(IonId::OVI, 1e-4, 3.0e5, 0.0);
        let f_ovi_cold = ion_fraction(IonId::OVI, 1e-1, 1.0e3, 0.0);
        assert!(f_ovi_hot > 0.15, "OVI at 3e5 K should be significant: {f_ovi_hot}");
        assert!(f_ovi_cold < 1e-6, "OVI in cold neutral gas should vanish: {f_ovi_cold}");

        let f_ovii = ion_fraction(IonId::OVII, 1e-4, 1.2e6, 0.0);
        assert!(f_ovii > 0.7, "OVII at 1.2e6 K should dominate: {f_ovii}");

        let f_hi_cold = ion_fraction(IonId::HI, 1.0, 1.0e3, 0.0);
        let f_hi_hot = ion_fraction(IonId::HI, 1e-4, 1.0e6, 0.0);
        assert!(f_hi_cold > 0.9, "Dense cold gas should be neutral: {f_hi_cold}");
        assert!(f_hi_hot < 1e-5, "Hot diffuse gas should be ionized: {f_hi_hot}");
    }

    #[test]
    fn test_cloudy_ion_slice_ovi_cie_peak() {
        let slice = ion_fraction_slice("OVI", 0.0).expect("OVI slice");
        assert_eq!(slice.ion, "OVI");
        assert_eq!(slice.z, 0.0);
        assert!(
            (5.2..=5.7).contains(&slice.cie_peak_log_t),
            "OVI CIE peak log T = {:.3}, expected [5.2, 5.7]",
            slice.cie_peak_log_t
        );
        assert!(
            slice.f_max > 0.1,
            "OVI f_max = {:.4}, expected > 0.1",
            slice.f_max
        );

        // Flexible ion name normalization should yield identical OVI slice
        let alt1 = ion_fraction_slice("OVI 1032", 0.0).expect("OVI 1032 slice");
        let alt2 = ion_fraction_slice("O VI", 0.0).expect("O VI slice");
        assert_eq!(alt1.ion, "OVI");
        assert_eq!(alt2.ion, "OVI");
        assert!((alt1.cie_peak_log_t - slice.cie_peak_log_t).abs() < 1e-12);
        assert!((alt2.f_max - slice.f_max).abs() < 1e-12);
    }

    #[test]
    fn test_cloudy_ion_slice_mgii_cool_peak() {
        let slice = ion_fraction_slice("MgII 2796", 0.0).expect("MgII slice");
        assert_eq!(slice.ion, "MgII");
        assert!(
            (3.5..=4.5).contains(&slice.cie_peak_log_t),
            "MgII cool CIE peak log T = {:.3}, expected [3.5, 4.5]",
            slice.cie_peak_log_t
        );
        assert!(
            slice.f_max > 0.3,
            "MgII f_max = {:.4}, expected > 0.3",
            slice.f_max
        );
    }

    #[test]
    fn test_cloudy_ion_slice_ovii_hot_peak() {
        let slice = ion_fraction_slice("OVII 21.6", 0.0).expect("OVII slice");
        assert_eq!(slice.ion, "OVII");
        assert!(
            (5.7..=6.5).contains(&slice.cie_peak_log_t),
            "OVII hot CIE peak log T = {:.3}, expected [5.7, 6.5]",
            slice.cie_peak_log_t
        );
        assert!(
            slice.f_max > 0.5,
            "OVII f_max = {:.4}, expected > 0.5",
            slice.f_max
        );
    }

    #[test]
    fn test_cloudy_ion_slice_grid_shape_and_bounds() {
        for name in ["HI 1216", "C IV", "OVI", "NeVIII 770", "FeXVII 15.01"] {
            let slice = ion_fraction_slice(name, 1.0)
                .unwrap_or_else(|| panic!("expected valid slice for {name}"));
            assert_eq!(slice.log_t_axis.len(), T_LEN);
            assert_eq!(slice.log_nh_axis.len(), NH_LEN);
            assert_eq!(slice.grid.len(), slice.log_t_axis.len());
            assert!(slice.f_max.is_finite() && (0.0..=1.0).contains(&slice.f_max));
            assert!(
                slice.pie_peak_log_nh.is_finite()
                    && (NH_MIN..=NH_MAX).contains(&slice.pie_peak_log_nh)
            );
            for row in &slice.grid {
                assert_eq!(row.len(), slice.log_nh_axis.len());
                for &val in row {
                    assert!(
                        val.is_finite() && (0.0..=1.0).contains(&val),
                        "Invalid grid fraction {val} for {name}"
                    );
                }
            }
        }
        assert!(ion_fraction_slice("UNKNOWN_ION", 0.0).is_none());
        assert!(ion_fraction_slice("", 0.0).is_none());
    }

    #[test]
    fn test_cloudy_ion_ratio_identity_zero_dex() {
        let r = compute_cloudy_ion_ratio("OVI", "OVI", 0.0, -0.5).expect("OVI/OVI ratio");
        assert_eq!(r.ion_num, "OVI");
        assert_eq!(r.ion_den, "OVI");
        assert_eq!(r.z, 0.0);
        assert!((r.log_z_sun_assumed - (-0.5)).abs() < 1e-12);
        assert_eq!(r.cie_ratio_min, 0.0);
        assert_eq!(r.cie_ratio_max, 0.0);
        assert_eq!(r.cie_ratio_peak, 0.0);
        assert_eq!(r.pie_ratio_min, 0.0);
        assert_eq!(r.pie_ratio_max, 0.0);
        assert_eq!(r.pie_ratio_peak, 0.0);
        assert!(
            (5.2..=5.7).contains(&r.cie_peak_log_t),
            "OVI CIE peak log T = {:.3}, expected [5.2, 5.7]",
            r.cie_peak_log_t
        );
        assert!(
            (-7.0..=-3.0).contains(&r.pie_peak_log_nh),
            "OVI PIE peak log nH = {:.3}, expected [-7.0, -3.0]",
            r.pie_peak_log_nh
        );
    }

    #[test]
    fn test_cloudy_ion_ratio_ovi_over_hi_scales_linearly_with_metallicity() {
        let low_z = compute_cloudy_ion_ratio("OVI", "HI", 0.0, -1.0).expect("OVI/HI at -1.0");
        let solar_z = compute_cloudy_ion_ratio("OVI", "HI", 0.0, 0.0).expect("OVI/HI at 0.0");

        assert_eq!(low_z.ion_num, "OVI");
        assert_eq!(low_z.ion_den, "HI");
        assert!(low_z.cie_ratio_min <= low_z.cie_ratio_peak);
        assert!(low_z.cie_ratio_peak <= low_z.cie_ratio_max);
        assert!(low_z.pie_ratio_min <= low_z.pie_ratio_peak);
        assert!(low_z.pie_ratio_peak <= low_z.pie_ratio_max);

        for (label, a, b) in [
            ("cie_ratio_min", low_z.cie_ratio_min, solar_z.cie_ratio_min),
            ("cie_ratio_max", low_z.cie_ratio_max, solar_z.cie_ratio_max),
            ("cie_ratio_peak", low_z.cie_ratio_peak, solar_z.cie_ratio_peak),
            ("pie_ratio_min", low_z.pie_ratio_min, solar_z.pie_ratio_min),
            ("pie_ratio_max", low_z.pie_ratio_max, solar_z.pie_ratio_max),
            ("pie_ratio_peak", low_z.pie_ratio_peak, solar_z.pie_ratio_peak),
        ] {
            let delta = b - a;
            assert!(
                (delta - 1.0).abs() < 0.05,
                "OVI/HI {label} should scale by ~+1.0 dex (plus small 4D CLOUDY Z feedback) when log_z_sun increases by +1.0: low={a:.6}, solar={b:.6}, delta={delta:.6}"
            );
        }
    }

    #[test]
    fn test_cloudy_ion_ratio_civ_over_siiv_metallicity_independent_cgm_range() {
        let r_low = compute_cloudy_ion_ratio("CIV", "SiIV", 0.0, -1.0).expect("CIV/SiIV -1.0");
        let r_mid = compute_cloudy_ion_ratio("CIV", "SiIV", 0.0, -0.5).expect("CIV/SiIV -0.5");
        let r_sol = compute_cloudy_ion_ratio("CIV", "SiIV", 0.0, 0.0).expect("CIV/SiIV 0.0");

        for (a, b) in [(&r_low, &r_mid), (&r_mid, &r_sol)] {
            assert!((a.cie_ratio_min - b.cie_ratio_min).abs() < 0.1);
            assert!((a.cie_ratio_max - b.cie_ratio_max).abs() < 0.1);
            assert!((a.cie_ratio_peak - b.cie_ratio_peak).abs() < 0.1);
            assert!((a.pie_ratio_min - b.pie_ratio_min).abs() < 0.1);
            assert!((a.pie_ratio_max - b.pie_ratio_max).abs() < 0.1);
            assert!((a.pie_ratio_peak - b.pie_ratio_peak).abs() < 0.1);
        }

        assert!(
            (-1.5..=2.5).contains(&r_mid.cie_ratio_peak),
            "CIV/SiIV CIE peak {:.3} outside realistic CGM range [-1.5, +2.5]",
            r_mid.cie_ratio_peak
        );
        assert!(
            (-1.5..=2.5).contains(&r_mid.pie_ratio_peak),
            "CIV/SiIV PIE peak {:.3} outside realistic CGM range [-1.5, +2.5]",
            r_mid.pie_ratio_peak
        );
    }

    #[test]
    fn test_cloudy_ion_ratio_unknown_ion_returns_none() {
        assert!(compute_cloudy_ion_ratio("UNKNOWN_ION", "HI", 0.0, -0.5).is_none());
        assert!(compute_cloudy_ion_ratio("OVI", "UNKNOWN_ION", 0.0, -0.5).is_none());
        assert!(compute_cloudy_ion_ratio("", "HI", 0.0, -0.5).is_none());
        assert!(compute_cloudy_ion_ratio("OVI", "", 0.0, -0.5).is_none());
    }

    #[test]
    fn test_cloudy_ion_ratio_alias_normalization_and_bounds() {
        let canonical = compute_cloudy_ion_ratio("OVI", "HI", 0.0, -0.5).expect("canonical OVI/HI");
        let aliased =
            compute_cloudy_ion_ratio("O VI 1032", "H I 1216", 0.0, -0.5).expect("aliased OVI/HI");
        assert_eq!(aliased.ion_num, "OVI");
        assert_eq!(aliased.ion_den, "HI");
        assert!((aliased.cie_ratio_peak - canonical.cie_ratio_peak).abs() < 1e-12);
        assert!((aliased.pie_ratio_peak - canonical.pie_ratio_peak).abs() < 1e-12);

        for (num, den) in [
            ("MgII", "HI"),
            ("HI", "OVI"),
            ("OVII", "OVI"),
            ("NV", "OVI"),
        ] {
            let r = compute_cloudy_ion_ratio(num, den, 1.0, -0.5)
                .unwrap_or_else(|| panic!("expected valid ratio for {num}/{den}"));
            assert!(r.cie_ratio_min.is_finite() && r.cie_ratio_max.is_finite());
            assert!(r.pie_ratio_min.is_finite() && r.pie_ratio_max.is_finite());
            assert!((-8.0..=8.0).contains(&r.cie_ratio_min));
            assert!((-8.0..=8.0).contains(&r.cie_ratio_max));
            assert!((-8.0..=8.0).contains(&r.pie_ratio_min));
            assert!((-8.0..=8.0).contains(&r.pie_ratio_max));
            assert!(r.cie_ratio_min <= r.cie_ratio_peak && r.cie_ratio_peak <= r.cie_ratio_max);
            assert!(r.pie_ratio_min <= r.pie_ratio_peak && r.pie_ratio_peak <= r.pie_ratio_max);
        }
    }

    #[test]
    fn test_cloudy_ion_ratio_ovii_over_ovi_hot_cie_and_asplund09_abundances() {
        // Verify exact Asplund et al. (2009) solar elemental abundances (X/H)_sun
        assert!((IonId::HI.spec().solar_abundance - 1.0).abs() < 1e-12);
        assert!((IonId::CIV.spec().solar_abundance - 2.69e-4).abs() < 1e-12);
        assert!((IonId::NV.spec().solar_abundance - 6.76e-5).abs() < 1e-12);
        assert!((IonId::OVI.spec().solar_abundance - 4.90e-4).abs() < 1e-12);
        assert!((IonId::OVII.spec().solar_abundance - 4.90e-4).abs() < 1e-12);
        assert!((IonId::NeVIII.spec().solar_abundance - 8.51e-5).abs() < 1e-12);
        assert!((IonId::MgII.spec().solar_abundance - 3.98e-5).abs() < 1e-12);
        assert!((IonId::SiIV.spec().solar_abundance - 3.24e-5).abs() < 1e-12);
        assert!((IonId::FeXVII.spec().solar_abundance - 3.16e-5).abs() < 1e-12);

        // OVII/OVI is a same-element oxygen ratio -> elemental abundance cancels,
        // leaving only secondary metallicity feedback in the 4D CLOUDY table (< 0.1 dex).
        let r_low = compute_cloudy_ion_ratio("OVII 21.6", "OVI 1032", 0.0, -1.0)
            .expect("OVII/OVI at -1.0");
        let r_sol =
            compute_cloudy_ion_ratio("OVII", "OVI", 0.0, 0.0).expect("OVII/OVI at solar");

        assert_eq!(r_low.ion_num, "OVII");
        assert_eq!(r_low.ion_den, "OVI");
        assert!((r_low.cie_ratio_min - r_sol.cie_ratio_min).abs() < 0.1);
        assert!((r_low.cie_ratio_max - r_sol.cie_ratio_max).abs() < 0.1);
        assert!((r_low.cie_ratio_peak - r_sol.cie_ratio_peak).abs() < 0.1);
        assert!((r_low.pie_ratio_peak - r_sol.pie_ratio_peak).abs() < 0.1);

        // OVII peaks in hot ~10^6 K CIE gas where f_OVII >> f_OVI
        assert!(
            (5.7..=6.5).contains(&r_sol.cie_peak_log_t),
            "OVII/OVI CIE peak log T = {:.3}, expected [5.7, 6.5]",
            r_sol.cie_peak_log_t
        );
        assert!(
            r_sol.cie_ratio_peak > 0.0,
            "OVII/OVI CIE peak log ratio should be > 0 in hot ~10^6 K gas, got {:.3}",
            r_sol.cie_ratio_peak
        );
        assert!(r_sol.cie_ratio_min <= r_sol.cie_ratio_peak && r_sol.cie_ratio_peak <= r_sol.cie_ratio_max);
        assert!(r_sol.pie_ratio_min.is_finite() && r_sol.pie_ratio_max.is_finite());
        assert!(r_sol.pie_ratio_min <= r_sol.pie_ratio_peak && r_sol.pie_ratio_peak <= r_sol.pie_ratio_max);
    }

    #[test]
    fn test_ionization_model_parsing_and_catalog() {
        assert_eq!(IonizationModel::default(), IonizationModel::Cloudy17Fg11);
        for alias in ["c17-fg11", "c17", "C17-FG11", " c17 ", "cloudy17", "c17.03"] {
            assert_eq!(
                IonizationModel::from_name(alias),
                Some(IonizationModel::Cloudy17Fg11),
                "Expected Cloudy17Fg11 for alias '{alias}'"
            );
        }
        for alias in ["c23-fg20", "c23", "C23-FG20", " c23_fg20 ", "cloudy23", "c23.01"] {
            assert_eq!(
                IonizationModel::from_name(alias),
                Some(IonizationModel::Cloudy23Fg20),
                "Expected Cloudy23Fg20 for alias '{alias}'"
            );
        }
        assert_eq!(IonizationModel::from_name("unknown-grid"), None);
        assert_eq!(IonizationModel::from_name(""), None);
        assert_eq!(
            "c23-fg20".parse::<IonizationModel>().unwrap(),
            IonizationModel::Cloudy23Fg20
        );
        assert!("invalid".parse::<IonizationModel>().is_err());

        let catalog = ionization_model_catalog();
        assert_eq!(catalog.len(), 2);
        assert_eq!(catalog[0].id, "c17-fg11");
        assert_eq!(catalog[0].label, "CLOUDY c17.03 / FG11");
        assert!(catalog[0].is_default);
        assert_eq!(catalog[1].id, "c23-fg20");
        // The approximate FG20 model is a shifted c17.03 table and must not be labelled a c23.01 grid.
        assert_eq!(catalog[1].label, "FG20 approx. (c17.03 + offsets)");
        assert!(!catalog[1].label.contains("c23.01"));
        assert_eq!(catalog[1].cloudy_version, "c17.03");
        assert!(catalog[1].provenance.contains("not a CLOUDY c23.01 run"));
        assert!(!catalog[1].is_default);
    }

    #[test]
    fn test_cloudy17_fg11_bit_exact_unchanged() {
        let probes = [
            (1.0e-5, 1.5e4, 0.3, 0.0),
            (1.0e-4, 3.0e5, 1.0, 0.0),
            (1.0e-3, 1.5e6, 0.1, 0.5),
            (1.0, 1.0e4, 1.0, 2.0),
            (1.0e-5, 2.5e4, 0.5, 3.0),
        ];
        for (nh, temp, z_met, z_red) in probes {
            let all_default = all_16_ion_densities(nh, temp, z_met, z_red);
            let all_c17 = all_16_ion_densities_with_model(
                nh,
                temp,
                z_met,
                z_red,
                IonizationModel::Cloudy17Fg11,
            );
            for ion in ALL_IONS {
                assert_eq!(
                    all_default[ion.index()].to_bits(),
                    all_c17[ion.index()].to_bits(),
                    "Cloudy17Fg11 batch density must be bit-exact for {:?}",
                    ion
                );
                let f_def = ion_fraction_cloudy(ion, nh, temp, z_met, z_red);
                let f_c17 = ion_fraction_cloudy_with_model(
                    ion,
                    nh,
                    temp,
                    z_met,
                    z_red,
                    IonizationModel::Cloudy17Fg11,
                );
                assert_eq!(
                    f_def.to_bits(),
                    f_c17.to_bits(),
                    "Cloudy17Fg11 fraction must be bit-exact for {:?}",
                    ion
                );
            }
        }

        let s_def = ion_fraction_slice("OVI", 0.0).unwrap();
        let s_c17 =
            ion_fraction_slice_with_model("OVI", 0.0, IonizationModel::Cloudy17Fg11).unwrap();
        assert_eq!(s_def.model, "c17-fg11");
        assert_eq!(s_def.model_label, "CLOUDY c17.03 / FG11");
        assert_eq!(s_def.grid, s_c17.grid);
        assert_eq!(s_def.cie_peak_log_t.to_bits(), s_c17.cie_peak_log_t.to_bits());
        assert_eq!(s_def.pie_peak_log_nh.to_bits(), s_c17.pie_peak_log_nh.to_bits());

        let r_def = compute_cloudy_ion_ratio("OVI", "HI", 0.0, -0.5).unwrap();
        let r_c17 = compute_cloudy_ion_ratio_with_model(
            "OVI",
            "HI",
            0.0,
            -0.5,
            IonizationModel::Cloudy17Fg11,
        )
        .unwrap();
        assert_eq!(r_def.model, "c17-fg11");
        assert_eq!(r_def.model_label, "CLOUDY c17.03 / FG11");
        assert_eq!(r_def.cie_ratio_peak.to_bits(), r_c17.cie_ratio_peak.to_bits());
        assert_eq!(r_def.pie_ratio_peak.to_bits(), r_c17.pie_ratio_peak.to_bits());
    }

    #[test]
    fn test_cloudy23_fg20_pie_shift_and_cie_convergence() {
        // 1. Low-density PIE regime at z=0: FG20 (-0.18 dex log U) shifts O VI & C IV measurably.
        let f_ovi_pie_c17 =
            ion_fraction_with_model(IonId::OVI, 3.0e-5, 2.0e4, 0.0, IonizationModel::Cloudy17Fg11);
        let f_ovi_pie_c23 =
            ion_fraction_with_model(IonId::OVI, 3.0e-5, 2.0e4, 0.0, IonizationModel::Cloudy23Fg20);
        assert!(f_ovi_pie_c17 > 0.0 && f_ovi_pie_c23 > 0.0);
        let ovi_pie_dex_diff = (f_ovi_pie_c23.log10() - f_ovi_pie_c17.log10()).abs();
        assert!(
            ovi_pie_dex_diff > 0.08,
            "Expected measurable OVI PIE shift (> 0.08 dex) at z=0: c17={f_ovi_pie_c17:.4e}, c23={f_ovi_pie_c23:.4e} (|dlogf|={ovi_pie_dex_diff:.4})"
        );

        // 2. OVI PIE peak density at z=0 shifts toward lower nH under weaker FG20 UVB (~ -0.18 dex).
        let slice_c17 =
            ion_fraction_slice_with_model("OVI", 0.0, IonizationModel::Cloudy17Fg11).unwrap();
        let slice_c23 =
            ion_fraction_slice_with_model("OVI", 0.0, IonizationModel::Cloudy23Fg20).unwrap();
        assert_eq!(slice_c23.model, "c23-fg20");
        assert_eq!(slice_c23.model_label, "FG20 approx. (c17.03 + offsets)");
        assert!(
            slice_c23.pie_peak_log_nh < slice_c17.pie_peak_log_nh - 0.05,
            "Expected OVI PIE peak log nH to shift lower under FG20 at z=0: c17={:.3}, c23={:.3}",
            slice_c17.pie_peak_log_nh,
            slice_c23.pie_peak_log_nh
        );

        // 3. Harder He II reionization spectrum at z=2.5 boosts photoionized O VI relative to z=0 shift.
        let dlog_z0 = log10_ion_fraction_with_model(
            IonId::OVI,
            -4.0,
            0.0,
            4.3,
            0.0,
            IonizationModel::Cloudy23Fg20,
        ) - log10_ion_fraction_with_model(
            IonId::OVI,
            -4.0,
            0.0,
            4.3,
            0.0,
            IonizationModel::Cloudy17Fg11,
        );
        let dlog_z25 = log10_ion_fraction_with_model(
            IonId::OVI,
            -4.0,
            0.0,
            4.3,
            2.5,
            IonizationModel::Cloudy23Fg20,
        ) - log10_ion_fraction_with_model(
            IonId::OVI,
            -4.0,
            0.0,
            4.3,
            2.5,
            IonizationModel::Cloudy17Fg11,
        );
        assert!(
            dlog_z25 > dlog_z0 + 0.10,
            "Expected harder He II reionization spectrum at z=2.5 to raise dlog(f_OVI) vs z=0: dlog(z=0)={dlog_z0:.4}, dlog(z=2.5)={dlog_z25:.4}"
        );

        // 4. High-density CIE regime: Cloudy23Fg20 converges cleanly to Cloudy17Fg11.
        for (ion, temp_k) in [
            (IonId::CIV, 1.0e5),
            (IonId::OVI, 3.0e5),
            (IonId::OVII, 1.5e6),
            (IonId::OVIII, 2.5e6),
        ] {
            let f17 = ion_fraction_with_model(ion, 1.0, temp_k, 0.0, IonizationModel::Cloudy17Fg11);
            let f23 = ion_fraction_with_model(ion, 1.0, temp_k, 0.0, IonizationModel::Cloudy23Fg20);
            let rel_diff = (f23 - f17).abs() / f17.max(1e-12);
            assert!(
                rel_diff < 0.01,
                "Expected high-density CIE convergence (<1%) for {:?} at T={temp_k:.1e}: c17={f17:.6}, c23={f23:.6} (rel={rel_diff:.4})",
                ion
            );
        }
        assert!(
            (slice_c23.cie_peak_log_t - slice_c17.cie_peak_log_t).abs() < 0.02,
            "OVI CIE peak log T should converge cleanly: c17={:.4}, c23={:.4}",
            slice_c17.cie_peak_log_t,
            slice_c23.cie_peak_log_t
        );
    }

    #[test]
    fn test_cloudy23_fg20_ion_ratio_metadata_and_regime_behavior() {
        let r17 = compute_cloudy_ion_ratio_with_model(
            "OVI",
            "HI",
            0.0,
            -0.5,
            IonizationModel::Cloudy17Fg11,
        )
        .unwrap();
        let r23 = compute_cloudy_ion_ratio_with_model(
            "OVI",
            "HI",
            0.0,
            -0.5,
            IonizationModel::Cloudy23Fg20,
        )
        .unwrap();

        assert_eq!(r23.model, "c23-fg20");
        assert_eq!(r23.model_label, "FG20 approx. (c17.03 + offsets)");
        assert!(r23.provenance.contains("not a CLOUDY c23.01 run"));
        assert!(r23.cie_ratio_min <= r23.cie_ratio_peak && r23.cie_ratio_peak <= r23.cie_ratio_max);
        assert!(r23.pie_ratio_min <= r23.pie_ratio_peak && r23.pie_ratio_peak <= r23.pie_ratio_max);

        // PIE ratio shifts measurably under FG20 while CIE peak temperature converges cleanly
        assert!(
            (r23.pie_peak_log_nh - r17.pie_peak_log_nh).abs() > 0.05
                || (r23.pie_ratio_peak - r17.pie_ratio_peak).abs() > 0.05,
            "Expected measurable OVI/HI PIE shift between c17-fg11 and c23-fg20: c17=(peak={:.3}, nH={:.3}) vs c23=(peak={:.3}, nH={:.3})",
            r17.pie_ratio_peak,
            r17.pie_peak_log_nh,
            r23.pie_ratio_peak,
            r23.pie_peak_log_nh
        );
        assert!(
            (r23.cie_peak_log_t - r17.cie_peak_log_t).abs() < 0.05,
            "Expected OVI/HI CIE peak log T convergence: c17={:.3}, c23={:.3}",
            r17.cie_peak_log_t,
            r23.cie_peak_log_t
        );
    }

    #[test]
    fn test_evaluate_all_ion_fractions_returns_all_16_finite_bounds() {
        let resp = evaluate_all_ion_fractions(-3.8, 5.45, 0.0);
        assert_eq!(resp.fractions.len(), NUM_IONS);
        assert!((resp.log_nh - (-3.8)).abs() < 1e-12);
        assert!((resp.log_t - 5.45).abs() < 1e-12);
        assert!((resp.z - 0.0).abs() < 1e-12);

        for (entry, spec) in resp.fractions.iter().zip(ION_SPECS.iter()) {
            assert_eq!(entry.ion, spec.name);
            assert!(
                entry.f_ion.is_finite() && (0.0..=1.0).contains(&entry.f_ion),
                "Ion {} returned invalid f_ion={}",
                entry.ion,
                entry.f_ion
            );
            assert!(
                entry.log_f_ion.is_finite() && (LOGF_MIN..=LOGF_MAX).contains(&entry.log_f_ion),
                "Ion {} returned invalid log_f_ion={}",
                entry.ion,
                entry.log_f_ion
            );
        }

        // Verify graceful clamping of out-of-range coordinates
        let clamped = evaluate_all_ion_fractions(-25.0, 14.0, 8.5);
        assert_eq!(clamped.log_nh, NH_MIN);
        assert_eq!(clamped.log_t, T_MAX);
        assert_eq!(clamped.z, REDSHIFT_GRID[Z_RED_LEN - 1]);
        assert_eq!(clamped.fractions.len(), NUM_IONS);
    }

    #[test]
    fn test_evaluate_all_ion_fractions_cool_dense_neutral_gas() {
        let resp = evaluate_all_ion_fractions(0.0, 3.8, 0.0);
        assert_eq!(resp.fractions.len(), NUM_IONS);

        let hi = resp
            .fractions
            .iter()
            .find(|p| p.ion == "HI")
            .expect("HI fraction");
        let ovii = resp
            .fractions
            .iter()
            .find(|p| p.ion == "OVII")
            .expect("OVII fraction");

        assert!(
            hi.f_ion > 0.5,
            "Cool dense gas (log_nh=0, log_t=3.8) should have high neutral HI > 0.5, got {}",
            hi.f_ion
        );
        assert!(
            ovii.f_ion < 1e-4,
            "Cool dense gas (log_nh=0, log_t=3.8) should have near-zero OVII < 1e-4, got {}",
            ovii.f_ion
        );
    }

    #[test]
    fn test_evaluate_all_ion_fractions_warm_hot_and_hot_cie_gas() {
        // Warm-hot CIE gas: strong O VI
        let warm_hot = evaluate_all_ion_fractions(-2.0, 5.45, 0.0);
        let ovi = warm_hot
            .fractions
            .iter()
            .find(|p| p.ion == "OVI")
            .expect("OVI fraction");
        assert!(
            ovi.f_ion > 0.1,
            "Warm-hot CIE gas (log_nh=-2.0, log_t=5.45) should have strong OVI > 0.1, got {}",
            ovi.f_ion
        );

        // Hot virial gas: strong O VII
        let hot = evaluate_all_ion_fractions(-2.0, 6.1, 0.0);
        let ovii = hot
            .fractions
            .iter()
            .find(|p| p.ion == "OVII")
            .expect("OVII fraction");
        assert!(
            ovii.f_ion > 0.5,
            "Hot CIE gas (log_nh=-2.0, log_t=6.1) should have strong OVII > 0.5, got {}",
            ovii.f_ion
        );
    }

    #[test]
    fn test_evaluate_all_ion_fractions_matches_single_cloudy_lookup() {
        let log_nh = -3.8;
        let log_t = 5.45;
        let z = 0.75;
        let resp = evaluate_all_ion_fractions(log_nh, log_t, z);
        for (entry, ion) in resp.fractions.iter().zip(ALL_IONS.iter()) {
            let direct = ion_fraction_cloudy(
                *ion,
                10.0_f64.powf(log_nh),
                10.0_f64.powf(log_t),
                1.0,
                z,
            );
            assert!(
                (entry.f_ion - direct).abs() < 1e-12,
                "Mismatch for {:?}: batch={} vs direct={}",
                ion,
                entry.f_ion,
                direct
            );
        }
    }

    #[test]
    fn test_interp_coords_4d_from_log_guards_non_finite_inputs() {
        let bad_cases = [
            (f64::NAN, -1.0, 5.0, 0.5),
            (-3.0, f64::NAN, 5.0, 0.5),
            (-3.0, -1.0, f64::NAN, 0.5),
            (-3.0, -1.0, 5.0, f64::NAN),
            (f64::INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::NEG_INFINITY),
        ];
        for (lnh, lz, lt, z) in bad_cases {
            let c = InterpCoords4D::from_log(lnh, lz, lt, z);
            assert!(c.fz_r.is_finite() && (0.0..=1.0).contains(&c.fz_r));
            assert!(c.f_nh.is_finite() && (0.0..=1.0).contains(&c.f_nh));
            assert!(c.f_z.is_finite() && (0.0..=1.0).contains(&c.f_z));
            assert!(c.f_t.is_finite() && (0.0..=1.0).contains(&c.f_t));
            assert!(c.iz_r0 < Z_RED_LEN - 1);
            assert!(c.i_nh0 < NH_LEN - 1);
            assert!(c.i_z0 < Z_LEN - 1);
            assert!(c.i_t0 < T_LEN - 1);
            if let Some(logf) = c.eval_log10_fraction(0) {
                assert!(logf.is_finite());
            }
        }
    }

    #[test]
    fn test_cloudy_ion_ratio_passes_metallicity_to_4d_table() {
        // For two ions of the SAME element (O VII / O VI), the elemental abundance ratio cancels
        // identically, so any difference between log_z = -2.0 and log_z = +1.0 comes purely
        // from passing log_z_eff (not hardcoded 0.0) into the 4D CLOUDY table.
        let low_z = compute_cloudy_ion_ratio_with_model(
            "OVII",
            "OVI",
            0.0,
            -2.0,
            IonizationModel::Cloudy23Fg20,
        )
        .expect("OVII/OVI at -2.0");
        let high_z = compute_cloudy_ion_ratio_with_model(
            "OVII",
            "OVI",
            0.0,
            1.0,
            IonizationModel::Cloudy23Fg20,
        )
        .expect("OVII/OVI at +1.0");
        let cie_diff = (low_z.cie_ratio_peak - high_z.cie_ratio_peak).abs();
        let pie_diff = (low_z.pie_ratio_peak - high_z.pie_ratio_peak).abs();
        assert!(
            cie_diff > 1.0e-4 || pie_diff > 1.0e-4,
            "4D CLOUDY metallicity axis had no effect on OVII/OVI: cie_diff={cie_diff:.3e}, pie_diff={pie_diff:.3e}"
        );
    }

    #[test]
    fn test_hoisted_all_16_ion_densities_cloudy23_fg20_matches_per_ion_reference() {
        let cases = [
            // Diffuse cool PIE (w_pie ~ 1)
            (1.0e-4, 1.5e4, 0.3, 0.25),
            // Warm-hot transition PIE+CIE at z=2.2 (active He II boost + warm DR)
            (3.0e-3, 1.8e5, 0.6, 2.2),
            // High-density ISM (w_pie < 1e-6 fast-path)
            (5.0, 8.0e3, 1.0, 0.5),
            // Hot CIE halo (w_pie < 1e-6 fast-path)
            (2.0e-4, 8.0e6, 0.4, 1.1),
        ];
        for (nh, t, z_met, z_red) in cases {
            let batch = all_16_ion_densities_with_model(
                nh,
                t,
                z_met,
                z_red,
                IonizationModel::Cloudy23Fg20,
            );
            for (idx, spec) in ION_SPECS.iter().enumerate() {
                let single = ion_number_density_with_model(
                    spec.id,
                    nh,
                    t,
                    z_met,
                    z_red,
                    IonizationModel::Cloudy23Fg20,
                );
                let scale = single.abs().max(batch[idx].abs()).max(1e-30);
                let rel_err = (batch[idx] - single).abs() / scale;
                assert!(
                    rel_err < 1e-12,
                    "Cloudy23Fg20 mismatch for {:?} at (nH={nh}, T={t}, Z={z_met}, z={z_red}): batch={} single={} rel_err={rel_err}",
                    spec.id,
                    batch[idx],
                    single
                );
            }
        }
    }

    #[test]
    fn test_fixed_redshift_cloudy_lut_batch_and_all16_match_exact_4d() {
        for model in [IonizationModel::Cloudy17Fg11, IonizationModel::Cloudy23Fg20] {
            for z_red in [0.0, 0.35, 1.4, 2.5] {
                let lut = FixedRedshiftCloudyLut::new(z_red, model, &ALL_IONS);
                for (nh, t, z_met) in [
                    (1.0e-4, 2.0e4, 0.3),
                    (2.0e-3, 2.5e5, 0.8),
                    (1.0e-1, 1.2e4, 1.0),
                    (5.0e-4, 3.0e6, 0.5),
                ] {
                    let exact = all_16_ion_densities_with_model(nh, t, z_met, z_red, model);
                    let fast16 = lut.all_16_ion_densities(nh, t, z_met);
                    for (idx, spec) in ION_SPECS.iter().enumerate() {
                        let scale = exact[idx].abs().max(fast16[idx].abs());
                        if scale > 1e-24 {
                            let rel_err = (fast16[idx] - exact[idx]).abs() / scale;
                            assert!(
                                rel_err < 1e-12,
                                "FixedRedshiftCloudyLut mismatch ({model:?}, {:?}, z={z_red}): fast={} exact={} rel_err={rel_err}",
                                spec.id,
                                fast16[idx],
                                exact[idx]
                            );
                        }
                    }
                    let four = lut.ion_number_densities(
                        [IonId::HI, IonId::MgII, IonId::CIV, IonId::OVI],
                        nh,
                        t,
                        z_met,
                    );
                    assert_eq!(four[0].to_bits(), fast16[IonId::HI.index()].to_bits());
                    assert_eq!(four[1].to_bits(), fast16[IonId::MgII.index()].to_bits());
                    assert_eq!(four[2].to_bits(), fast16[IonId::CIV.index()].to_bits());
                    assert_eq!(four[3].to_bits(), fast16[IonId::OVI.index()].to_bits());
                }
            }
        }
    }

    #[test]
    fn batch24_hoisted_ionization_slice_ratio_and_lut_decode_parity() {
        // 1. Compile-time DECODE_U8_LOGF_LUT exactness across all 256 values
        assert_eq!(decode_u8_logf(0), LOGF_MIN);
        for q in 1u8..=255 {
            let expected = LOGF_MIN + (q as f64 / 255.0) * (LOGF_MAX - LOGF_MIN);
            assert_eq!(decode_u8_logf(q).to_bits(), expected.to_bits());
        }

        // 2. Hoisted ion_fraction_slice_with_model vs unhoisted cell-by-cell eval_fraction_model
        for model in [IonizationModel::Cloudy17Fg11, IonizationModel::Cloudy23Fg20] {
            for (ion_name, z) in [("OVI", 0.0), ("CIV", 1.5), ("MgII", 2.4), ("OVII", 0.7)] {
                let ion = IonId::from_name(ion_name).unwrap();
                let slice = ion_fraction_slice_with_model(ion_name, z, model).unwrap();
                assert_eq!(slice.grid.len(), T_LEN);
                for (it, &lt) in slice.log_t_axis.iter().enumerate() {
                    for (inh, &lnh) in slice.log_nh_axis.iter().enumerate() {
                        let ref_val = eval_fraction_model(ion, lnh, 0.0, lt, z, model);
                        let got_val = slice.grid[it][inh];
                        assert!(
                            (got_val - ref_val).abs() <= 1e-13,
                            "slice mismatch ({model:?}, {ion_name}, z={z}, T={lt}, nH={lnh}): got={got_val} ref={ref_val}"
                        );
                    }
                }
            }
        }

        // 3. all_16_ion_densities_with_model in both CIE (w_pie < 1e-6) and PIE (w_pie >= 1e-6)
        for (nh, t, z_met, z_red) in [
            (1.0, 2.0e6, 0.8, 0.0),   // hot dense CIE (w_pie < 1e-6)
            (1.0e-4, 3.0e4, 0.3, 2.2), // diffuse PIE (w_pie >= 1e-6)
        ] {
            for model in [IonizationModel::Cloudy17Fg11, IonizationModel::Cloudy23Fg20] {
                let batch = all_16_ion_densities_with_model(nh, t, z_met, z_red, model);
                for ion in ALL_IONS {
                    let single = ion_number_density_with_model(ion, nh, t, z_met, z_red, model);
                    let scale = single.abs().max(batch[ion.index()].abs());
                    if scale > 1e-24 {
                        assert!(
                            (batch[ion.index()] - single).abs() / scale < 1e-13,
                            "all_16 parity mismatch ({model:?}, {:?}): {} vs {}",
                            ion,
                            batch[ion.index()],
                            single
                        );
                    }
                }
            }
        }

        // 4. Hoisted compute_cloudy_ion_ratio_with_model finite & consistent across both models
        for model in [IonizationModel::Cloudy17Fg11, IonizationModel::Cloudy23Fg20] {
            let r = compute_cloudy_ion_ratio_with_model("OVI", "CIV", 2.0, -0.5, model).unwrap();
            assert!(r.cie_ratio_min <= r.cie_ratio_peak + 1e-6);
            assert!(r.cie_ratio_peak <= r.cie_ratio_max + 1e-6);
            assert!(r.pie_ratio_min <= r.pie_ratio_peak + 1e-6);
            assert!(r.pie_ratio_peak <= r.pie_ratio_max + 1e-6);
        }
    }

    #[test]
    fn cloudy23_fg20_sanitizes_non_finite_log_inputs() {
        // Audit A56C-18: NaN / +/-inf in log_nh or log_t must be sanitized to NH_MIN / T_MIN
        // under IonizationModel::Cloudy23Fg20 (matching Cloudy17Fg11), never propagating NaN.
        let ions = [
            IonId::HI,
            IonId::CII,
            IonId::CIV,
            IonId::OVI,
            IonId::SiIII,
            IonId::MgII,
            IonId::OVII,
        ];
        let lut = FixedRedshiftCloudyLut::new(0.5, IonizationModel::Cloudy23Fg20, &ions);
        let non_finite_cases = [
            (f64::NAN, 4.5, NH_MIN, 4.5),
            (-4.0, f64::NAN, -4.0, T_MIN),
            (f64::NAN, f64::NAN, NH_MIN, T_MIN),
            (f64::INFINITY, 4.5, NH_MIN, 4.5),
            (f64::NEG_INFINITY, 4.5, NH_MIN, 4.5),
            (-4.0, f64::INFINITY, -4.0, T_MIN),
            (-4.0, f64::NEG_INFINITY, -4.0, T_MIN),
        ];

        for &ion in &ions {
            for &(lnh, lt, exp_lnh, exp_lt) in &non_finite_cases {
                let direct = log10_ion_fraction_with_model(
                    ion,
                    lnh,
                    -0.5,
                    lt,
                    0.5,
                    IonizationModel::Cloudy23Fg20,
                );
                let direct_ref = log10_ion_fraction_with_model(
                    ion,
                    exp_lnh,
                    -0.5,
                    exp_lt,
                    0.5,
                    IonizationModel::Cloudy23Fg20,
                );
                assert!(
                    !direct.is_nan(),
                    "4D Cloudy23Fg20 returned NaN for {ion:?} at (log_nh={lnh}, log_t={lt})"
                );
                if direct_ref.is_finite() {
                    assert!(
                        direct.is_finite() && (LOGF_MIN..=LOGF_MAX).contains(&direct),
                        "4D Cloudy23Fg20 returned {direct} (expected finite {direct_ref}) for {ion:?} at (log_nh={lnh}, log_t={lt})"
                    );
                    assert!(
                        (direct - direct_ref).abs() <= 1e-12,
                        "4D Cloudy23Fg20 mismatch for {ion:?} at ({lnh}, {lt}): got {direct} vs ref {direct_ref}"
                    );
                } else {
                    assert_eq!(
                        direct, direct_ref,
                        "4D Cloudy23Fg20 floor mismatch for {ion:?} at ({lnh}, {lt})"
                    );
                }

                let sliced = lut.log10_ion_fraction_clamped(ion, lnh, -0.5, lt);
                let sliced_ref = lut.log10_ion_fraction_clamped(ion, exp_lnh, -0.5, exp_lt);
                assert!(
                    sliced.is_finite() && (LOGF_MIN..=LOGF_MAX).contains(&sliced),
                    "3D FixedRedshiftCloudyLut Cloudy23Fg20 returned non-finite/out-of-range {sliced} for {ion:?} at (log_nh={lnh}, log_t={lt})"
                );
                assert!(
                    (sliced - sliced_ref).abs() <= 1e-12,
                    "3D FixedRedshiftCloudyLut Cloudy23Fg20 mismatch for {ion:?} at ({lnh}, {lt}): got {sliced} vs ref {sliced_ref}"
                );
                if direct.is_finite() {
                    assert!(
                        (direct - sliced).abs() <= 1e-12,
                        "4D vs 3D Cloudy23Fg20 mismatch for {ion:?} at ({lnh}, {lt}): direct={direct} vs sliced={sliced}"
                    );
                } else {
                    assert!(
                        sliced <= LOGF_MIN + 1e-12,
                        "3D expected LOGF_MIN floor when 4D is -inf for {ion:?} at ({lnh}, {lt}), got {sliced}"
                    );
                }
            }
        }
    }

    #[test]
    fn test_wave87a_tolman_sb_dimming_exact_1_plus_z_minus_4() {
        let eps = 2.5e-24;
        let path_kpc = 25.0;
        let sb0 = surface_brightness_from_emissivity(eps, path_kpc, 0.0);
        assert!(sb0 > 0.0 && sb0.is_finite());

        for &z in &[0.0, 0.25, 0.5, 1.0, 2.0, 3.0, 5.0] {
            let sb_z = surface_brightness_from_emissivity(eps, path_kpc, z);
            let expected_ratio = (1.0 + z).powi(-4);
            assert!(
                (tolman_sb_dimming_factor(z) - expected_ratio).abs() <= 1e-15,
                "tolman_sb_dimming_factor({z}) mismatch"
            );
            let rel_err = ((sb_z / sb0) - expected_ratio).abs() / expected_ratio;
            assert!(
                rel_err < 1e-12,
                "SB(z={z})/SB(0) = {} vs (1+z)^-4 = {expected_ratio} (rel_err={rel_err})",
                sb_z / sb0
            );
        }

        // Negative or non-finite redshifts clamp safely to z = 0 (dimming = 1.0).
        assert_eq!(tolman_sb_dimming_factor(-0.5), 1.0);
        assert_eq!(tolman_sb_dimming_factor(f64::NAN), 1.0);
        assert_eq!(tolman_sb_dimming_factor(f64::INFINITY), 1.0);
        assert_eq!(tolman_sb_dimming_factor(f64::NEG_INFINITY), 1.0);
    }

    #[test]
    fn test_wave87a_line_emissivity_positivity_and_atomic_scaling() {
        // Textbook Case B hydrogen recombination benchmarks at T = 10^4 K:
        let alpha_b = hydrogen_case_b_alpha_cgs(1.0e4);
        assert!(
            (2.5e-13..=2.7e-13).contains(&alpha_b),
            "Case B alpha_B(1e4 K) = {alpha_b:.3e}, expected ~2.59e-13 cm^3 s^-1"
        );
        let alpha_ha = halpha_case_b_eff_alpha_cgs(1.0e4);
        assert!(
            (1.10e-13..=1.25e-13).contains(&alpha_ha),
            "Case B alpha_eff_Ha(1e4 K) = {alpha_ha:.3e}, expected ~1.17e-13 cm^3 s^-1"
        );

        // Evaluate every one of the 10 canonical CGM/ICM/ISM lines near its physical peak phase.
        let line_peaks: [(AtomicEmissionLine, f64, f64); 10] = [
            (AtomicEmissionLine::Lya1216, 1.0e-1, 1.5e4),
            (AtomicEmissionLine::Ha6563, 1.0e-1, 1.0e4),
            (AtomicEmissionLine::Ovi1032_1038, 1.0e-3, 3.0e5),
            (AtomicEmissionLine::Civ1548_1551, 1.0e-3, 1.0e5),
            (AtomicEmissionLine::Mgii2796_2803, 1.0e-1, 1.2e4),
            (AtomicEmissionLine::Oii3727, 1.0e-1, 1.5e4),
            (AtomicEmissionLine::Oiii5007, 1.0e-2, 4.0e4),
            (AtomicEmissionLine::Ovii21_6, 1.0e-3, 2.0e6),
            (AtomicEmissionLine::Oviii18_97, 1.0e-3, 3.0e6),
            (AtomicEmissionLine::FeXvii15_01, 1.0e-3, 5.0e6),
        ];

        for (line, nh, temp_k) in line_peaks {
            assert_eq!(AtomicEmissionLine::from_name(line.spec().id), Some(line));
            let eval_z0 = evaluate_line_emissivity(
                line,
                nh,
                temp_k,
                1.0,
                0.0,
                10.0,
                None,
                IonizationModel::Cloudy17Fg11,
            );
            assert!(
                eval_z0.emissivity_erg_s_cm3 > 0.0 && eval_z0.emissivity_erg_s_cm3.is_finite(),
                "{:?} emissivity must be positive & finite, got {}",
                line,
                eval_z0.emissivity_erg_s_cm3
            );
            assert!(
                eval_z0.surface_brightness_erg_s_cm2_arcsec2 > 0.0
                    && eval_z0.surface_brightness_erg_s_cm2_arcsec2.is_finite(),
                "{:?} SB must be positive & finite",
                line
            );
            assert_eq!(eval_z0.table_source, TABLE_SOURCE_EMBEDDED_C17_FG11);

            // Verify linear scaling with path_length_kpc and exact (1+z)^-4 dimming at fixed emissivity.
            let eval_2x_path = evaluate_line_emissivity(
                line,
                nh,
                temp_k,
                1.0,
                0.0,
                20.0,
                None,
                IonizationModel::Cloudy17Fg11,
            );
            let ratio_path = eval_2x_path.surface_brightness_erg_s_cm2_arcsec2
                / eval_z0.surface_brightness_erg_s_cm2_arcsec2;
            assert!(
                (ratio_path - 2.0).abs() < 1e-12,
                "{:?} SB must scale linearly with path length (got {ratio_path})",
                line
            );
        }

        // Forbidden line [O II] 3727 critical density quenching check:
        // At n_e = 1e5 cm^-3 >> n_crit (~3.4e3 cm^-3), eps / n_e must be quenched by > 10x vs n_e = 1 cm^-3.
        let oii_low_ne = evaluate_line_emissivity(
            AtomicEmissionLine::Oii3727,
            1.0e-1,
            1.5e4,
            1.0,
            0.0,
            10.0,
            Some(1.0),
            IonizationModel::Cloudy17Fg11,
        );
        let oii_high_ne = evaluate_line_emissivity(
            AtomicEmissionLine::Oii3727,
            1.0e-1,
            1.5e4,
            1.0,
            0.0,
            10.0,
            Some(1.0e5),
            IonizationModel::Cloudy17Fg11,
        );
        let low_per_ne = oii_low_ne.emissivity_erg_s_cm3 / oii_low_ne.n_e_cm3;
        let high_per_ne = oii_high_ne.emissivity_erg_s_cm3 / oii_high_ne.n_e_cm3;
        assert!(
            low_per_ne > 10.0 * high_per_ne,
            "[O II] 3727 must quench above critical density: low_per_ne={low_per_ne:.3e}, high_per_ne={high_per_ne:.3e}"
        );

        // Metal line emissivity scales linearly with metallicity Z at fixed n_e and CIE T:
        let ovi_z1 = evaluate_line_emissivity(
            AtomicEmissionLine::Ovi1032_1038,
            1.0e-3,
            3.0e5,
            1.0,
            0.0,
            10.0,
            Some(1.16e-3),
            IonizationModel::Cloudy17Fg11,
        );
        let ovi_z01 = evaluate_line_emissivity(
            AtomicEmissionLine::Ovi1032_1038,
            1.0e-3,
            3.0e5,
            0.1,
            0.0,
            10.0,
            Some(1.16e-3),
            IonizationModel::Cloudy17Fg11,
        );
        let z_ratio = ovi_z1.emissivity_erg_s_cm3 / ovi_z01.emissivity_erg_s_cm3;
        assert!(
            (z_ratio - 10.0).abs() < 0.8,
            "O VI CIE emissivity should scale ~linearly with Z (Z=1 / Z=0.1 ratio = {z_ratio:.3})"
        );
    }

    #[test]
    fn test_wave87a_external_cloudy_grid_loader_and_quadrilinear_accuracy() {
        // Build an exact analytical multilinear 4D grid on non-uniform monotonic axes.
        let redshifts = vec![0.0, 0.4, 1.5, 3.0];
        let log_nh = vec![-6.0, -3.5, -1.0, 2.0];
        let log_z = vec![-2.5, -0.5, 0.5];
        let log_t = vec![3.5, 5.0, 6.2, 8.0];

        let exact_fn = |ion_idx: usize, z: f64, lnh: f64, lz: f64, lt: f64| -> f64 {
            // Strictly inside [LOGF_MIN, LOGF_MAX] = [-12.0, 0.0] across the entire domain.
            let base = -5.5 - 0.12 * (ion_idx as f64);
            (base - 0.25 * z + 0.15 * lnh + 0.20 * lz - 0.18 * (lt - 5.0)).clamp(LOGF_MIN, LOGF_MAX)
        };

        let mut payload = Vec::with_capacity(
            NUM_IONS * redshifts.len() * log_nh.len() * log_z.len() * log_t.len(),
        );
        for ion_idx in 0..NUM_IONS {
            for &z in &redshifts {
                for &lnh in &log_nh {
                    for &lz in &log_z {
                        for &lt in &log_t {
                            payload.push(exact_fn(ion_idx, z, lnh, lz, lt));
                        }
                    }
                }
            }
        }

        let table = ExternalCloudyGridTable::from_axes_and_log10_fractions(
            redshifts,
            log_nh,
            log_z,
            log_t,
            payload,
            CloudyGridProvenance {
                table_source: TABLE_SOURCE_EXTERNAL_C23_FG20.to_string(),
                source_path: None,
                cloudy_version: "c23.01".to_string(),
                uvb_model: "FG20".to_string(),
                is_external: true,
            },
        )
        .expect("construct analytical ExternalCloudyGridTable");

        // Round-trip through disk via CGSC23G1 binary format and load_external_cloudy_grid_table.
        let tmp_path = std::env::temp_dir().join(format!(
            "cgs_wave87a_test_grid_{}.cgs-cloudy",
            std::process::id()
        ));
        std::fs::write(&tmp_path, table.to_binary_bytes()).expect("write CGSC23G1 grid");
        let loaded = load_external_cloudy_grid_table(&tmp_path)
            .expect("load_external_cloudy_grid_table CGSC23G1");
        let _ = std::fs::remove_file(&tmp_path);

        assert_eq!(loaded.table_source(), TABLE_SOURCE_EXTERNAL_C23_FG20);
        assert!(loaded.provenance().is_external);
        assert_eq!(loaded.provenance().cloudy_version, "c23.01");
        assert_eq!(loaded.provenance().uvb_model, "FG20");

        // Verify exact quadrilinear interpolation at arbitrary off-grid interior points.
        let query_points = [
            (0.2, -4.75, -1.5, 4.25),
            (0.95, -2.1, 0.0, 5.6),
            (2.25, 0.5, -0.25, 7.1),
        ];
        for &(z, lnh, lz, lt) in &query_points {
            for ion in ALL_IONS {
                let got = loaded.eval_log10_fraction(ion, lnh, lz, lt, z);
                let expected = exact_fn(ion.index(), z, lnh, lz, lt);
                assert!(
                    (got - expected).abs() < 1e-12,
                    "Quadrilinear mismatch for {ion:?} at ({z}, {lnh}, {lz}, {lt}): got {got} vs {expected}"
                );
            }
        }

        // Verify emissivity evaluation carries external table provenance.
        let eval_ext = evaluate_line_emissivity_with_table(
            AtomicEmissionLine::Ovi1032_1038,
            1.0e-3,
            3.0e5,
            1.0,
            0.5,
            10.0,
            None,
            &loaded,
        );
        assert_eq!(eval_ext.table_source, TABLE_SOURCE_EXTERNAL_C23_FG20);
        assert!(eval_ext.emissivity_erg_s_cm3 > 0.0 && eval_ext.emissivity_erg_s_cm3.is_finite());

        // Verify fallback provenance tags when no external file is provided.
        let fb_fg20 = load_cloudy_grid_table_or_fallback(None, IonizationModel::Cloudy23Fg20);
        assert_eq!(
            fb_fg20.table_source(),
            TABLE_SOURCE_EMBEDDED_C17_FG11_WITH_FG20_SHIFT
        );
        assert!(!fb_fg20.provenance().is_external);
        let eval_fb = evaluate_line_emissivity_with_table(
            AtomicEmissionLine::Civ1548_1551,
            1.0e-3,
            1.0e5,
            0.5,
            1.0,
            15.0,
            None,
            &fb_fg20,
        );
        assert_eq!(
            eval_fb.table_source,
            TABLE_SOURCE_EMBEDDED_C17_FG11_WITH_FG20_SHIFT
        );

        let fb_fg11 = load_cloudy_grid_table_or_fallback(None, IonizationModel::Cloudy17Fg11);
        assert_eq!(fb_fg11.table_source(), TABLE_SOURCE_EMBEDDED_C17_FG11);

        // Verify raw u8 LUT loading via load_external_cloudy_grid_table preserves c17.03/FG11 provenance.
        let raw_path = std::env::temp_dir().join(format!(
            "cgs_wave87a_raw_u8_{}.bin",
            std::process::id()
        ));
        std::fs::write(&raw_path, CLOUDY_ION_LUT).expect("write raw u8 LUT");
        let loaded_raw =
            load_external_cloudy_grid_table(&raw_path).expect("load raw u8 LUT");
        let _ = std::fs::remove_file(&raw_path);
        assert_eq!(loaded_raw.table_source(), TABLE_SOURCE_EXTERNAL_C17_FG11);
        assert_eq!(loaded_raw.provenance().cloudy_version, "c17.03");
        assert_eq!(loaded_raw.provenance().uvb_model, "FG11");
        assert!(loaded_raw.provenance().is_external);
        let f_ref = ion_fraction_cloudy(IonId::OVI, 1.0e-3, 3.0e5, 1.0, 0.5);
        let f_raw = loaded_raw.eval_fraction(IonId::OVI, 1.0e-3, 3.0e5, 1.0, 0.5);
        assert!(
            (f_raw - f_ref).abs() < 1e-12,
            "Raw u8 external table mismatch: {f_raw} vs {f_ref}"
        );

        // A modified headerless raw u8 LUT carries explicit unknown provenance, not c23.01/FG20.
        let mut custom_raw = CLOUDY_ION_LUT.to_vec();
        custom_raw[0] = custom_raw[0].wrapping_add(1);
        let custom_raw_path = std::env::temp_dir().join(format!(
            "cgs_wave87a_custom_raw_u8_{}.bin",
            std::process::id()
        ));
        std::fs::write(&custom_raw_path, &custom_raw).expect("write custom raw u8 LUT");
        let loaded_custom_raw =
            load_external_cloudy_grid_table(&custom_raw_path).expect("load custom raw u8 LUT");
        let _ = std::fs::remove_file(&custom_raw_path);
        assert_eq!(loaded_custom_raw.table_source(), TABLE_SOURCE_EXTERNAL_RAW_U8);
        assert_eq!(loaded_custom_raw.provenance().cloudy_version, "unknown");
        assert_eq!(loaded_custom_raw.provenance().uvb_model, "unknown");

        // Verify HDF5 canonical root element dataset layout (Hydrogen/Oxygen/Carbon/... with leading state index)
        // AND rejection of incomplete HDF5 files when python3 + h5py is available.
        let h5_ok = std::process::Command::new("python3")
            .arg("-c")
            .arg("import h5py, numpy")
            .status()
            .is_ok_and(|s| s.success());
        if h5_ok {
            let h5_path = std::env::temp_dir().join(format!(
                "cgs_wave87a_grid_ions_{}.hdf5",
                std::process::id()
            ));
            let h5_missing_path = std::env::temp_dir().join(format!(
                "cgs_wave87a_grid_ions_missing_{}.hdf5",
                std::process::id()
            ));
            let create_script = r#"
import sys, numpy as np, h5py
ok_path, bad_path = sys.argv[1], sys.argv[2]
z = np.array([0.0, 1.0], dtype=np.float64)
nh = np.array([-5.0, -1.0], dtype=np.float64)
met = np.array([-2.0, 0.0], dtype=np.float64)
t = np.array([4.0, 6.0], dtype=np.float64)
elems = {
    "Hydrogen": 2, "Oxygen": 9, "Magnesium": 3, "Iron": 18,
    "Silicon": 5, "Carbon": 5, "Nitrogen": 6, "Neon": 9,
}
with h5py.File(ok_path, "w") as hf:
    hf.attrs["redshift"] = z
    hf.attrs["dens"] = nh
    hf.attrs["metal"] = met
    hf.attrs["temp"] = t
    hf.attrs["cloudy_version"] = "c23.01"
    hf.attrs["uvb"] = "FG20"
    for name, n_states in elems.items():
        arr = np.full((n_states, len(z), len(nh), len(met), len(t)), -2.5, dtype=np.float64)
        if name == "Oxygen":
            arr[5] = -0.75  # O VI
        hf.create_dataset(name, data=arr)
with h5py.File(bad_path, "w") as hf:
    hf.attrs["redshift"] = z
    hf.attrs["dens"] = nh
    hf.attrs["metal"] = met
    hf.attrs["temp"] = t
    hf.create_dataset("Hydrogen", data=np.full((2, len(z), len(nh), len(met), len(t)), -1.0))
"#;
            let status = std::process::Command::new("python3")
                .arg("-c")
                .arg(create_script)
                .arg(&h5_path)
                .arg(&h5_missing_path)
                .status()
                .expect("run python3 h5py fixture generator");
            assert!(status.success(), "h5py fixture generator failed");

            let loaded_h5 = load_external_cloudy_grid_table(&h5_path)
                .expect("load canonical root-element-dataset grid_ions.hdf5");
            assert_eq!(loaded_h5.table_source(), TABLE_SOURCE_EXTERNAL_C23_FG20);
            assert_eq!(loaded_h5.provenance().cloudy_version, "c23.01");
            assert_eq!(loaded_h5.provenance().uvb_model, "FG20");
            let logf_ovi = loaded_h5.eval_log10_fraction(IonId::OVI, -3.0, -1.0, 5.0, 0.5);
            assert!(
                (logf_ovi - (-0.75)).abs() < 1e-12,
                "HDF5 Oxygen[5] (O VI) should read -0.75, got {logf_ovi}"
            );

            let err_missing = load_external_cloudy_grid_table(&h5_missing_path);
            assert!(
                err_missing.is_err(),
                "HDF5 grid missing required ions must be rejected"
            );

            let _ = std::fs::remove_file(&h5_path);
            let _ = std::fs::remove_file(&h5_missing_path);
        }

        // Verify missing file returns a clean error.
        let missing = load_external_cloudy_grid_table(std::path::Path::new(
            "/nonexistent/path/grid_ions.hdf5",
        ));
        assert!(missing.is_err());
    }

    #[test]
    fn test_wave87a_non_finite_input_safety() {
        let fb = load_cloudy_grid_table_or_fallback(None, IonizationModel::Cloudy23Fg20);
        let bad_cases = [
            (f64::NAN, 1.0e5, 1.0, 0.5, 10.0),
            (1.0e-3, f64::NAN, 1.0, 0.5, 10.0),
            (1.0e-3, 1.0e5, f64::NAN, 0.5, 10.0),
            (1.0e-3, 1.0e5, 1.0, f64::NAN, 10.0),
            (1.0e-3, 1.0e5, 1.0, 0.5, f64::NAN),
            (f64::INFINITY, 1.0e5, 1.0, 0.5, 10.0),
            (1.0e-3, f64::NEG_INFINITY, 1.0, 0.5, 10.0),
            (-1.0, 1.0e5, 1.0, 0.5, 10.0),
            (0.0, 0.0, -2.0, -5.0, -10.0),
        ];

        for &(nh, t, z_sun, z_red, path_kpc) in &bad_cases {
            for &line in &ALL_ATOMIC_EMISSION_LINES {
                let ev = evaluate_line_emissivity_with_table(
                    line, nh, t, z_sun, z_red, path_kpc, None, &fb,
                );
                assert!(
                    ev.emissivity_erg_s_cm3.is_finite() && ev.emissivity_erg_s_cm3 >= 0.0,
                    "Non-finite/negative emissivity for {line:?} at ({nh}, {t}, {z_sun}, {z_red}, {path_kpc})"
                );
                assert!(
                    ev.surface_brightness_erg_s_cm2_arcsec2.is_finite()
                        && ev.surface_brightness_erg_s_cm2_arcsec2 >= 0.0,
                    "Non-finite/negative SB for {line:?}"
                );
                assert!(ev.log10_surface_brightness.is_finite());
                assert!(ev.tolman_dimming_factor.is_finite() && ev.tolman_dimming_factor > 0.0);
            }
            let f_ovi = fb.eval_fraction(IonId::OVI, nh, t, z_sun, z_red);
            assert!(f_ovi.is_finite() && (0.0..=1.0).contains(&f_ovi));
        }

        // Direct surface_brightness_from_emissivity non-finite safety.
        assert_eq!(surface_brightness_from_emissivity(f64::NAN, 10.0, 0.0), 0.0);
        assert_eq!(
            surface_brightness_from_emissivity(1.0e-24, f64::INFINITY, 0.0),
            0.0
        );
        assert_eq!(surface_brightness_from_emissivity(-1.0e-24, 10.0, 0.0), 0.0);
    }

    #[test]
    fn test_wave95c_trident_hdf5_parameter1_nh_parameter2_z_axis_order() {
        // A61A-01: Verify Trident Parameter1=log_nH, Parameter2=redshift, Parameter3=log_T
        // with element-attr fallback and (nnh, nz, nt) -> (nz, nnh, nt) transposition even when nnh == nz.
        let has_h5py = std::process::Command::new("python3")
            .args(["-c", "import h5py, numpy"])
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if !has_h5py {
            return;
        }

        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let h5_path = std::env::temp_dir().join(format!("cgs_wave95c_trident_{ts}.h5"));
        let py_gen = r#"
import sys, h5py, numpy as np
out_path = sys.argv[1]
log_nh = np.array([-5.0, -3.0, -1.0], dtype=np.float64)
redshifts = np.array([0.0, 1.0, 2.0], dtype=np.float64)
log_t = np.array([4.0, 5.0], dtype=np.float64)
nnh, nz, nt = len(log_nh), len(redshifts), len(log_t)
# Deliberately square (nnh == nz == 3) so an axis swap silently passes shape checks.
base = np.zeros((nnh, nz, nt), dtype=np.float64)
for inh in range(nnh):
    for iz in range(nz):
        for it in range(nt):
            base[inh, iz, it] = -0.1 - 0.8 * inh - 0.15 * iz - 0.05 * it
elems = [("H", 2), ("C", 7), ("N", 8), ("O", 9), ("Ne", 11), ("Mg", 13), ("Si", 15), ("Fe", 27)]
with h5py.File(out_path, "w") as hf:
    hf.attrs["cloudy_version"] = "c23.01"
    hf.attrs["uvb"] = "FG20"
    for name, nst in elems:
        arr = np.broadcast_to(base[None, :, :, :], (nst, nnh, nz, nt)).copy()
        ds = hf.create_dataset(name, data=arr)
        # Trident stores Parameter1/2/3 on element dataset attrs, not root
        ds.attrs["Parameter1"] = log_nh
        ds.attrs["Parameter2"] = redshifts
        ds.attrs["Parameter3"] = log_t
"#;
        let status = std::process::Command::new("python3")
            .arg("-c")
            .arg(py_gen)
            .arg(&h5_path)
            .status()
            .expect("generate Trident HDF5 fixture");
        assert!(status.success(), "Trident HDF5 fixture generation failed");

        let loaded = load_external_cloudy_grid_table(&h5_path)
            .expect("load Trident Parameter1/2/3 HDF5 table");
        // At log_nH = -1.0 (inh=2), z = 0.0 (iz=0), log_T = 5.0 (it=1):
        // Expected: -0.1 - 0.8*2 - 0.15*0 - 0.05*1 = -1.75
        // Swapped (inh=0, iz=2, it=1) would give: -0.1 - 0.0 - 0.30 - 0.05 = -0.45!
        let got_hi_nh_lo_z = loaded.eval_log10_fraction(IonId::OVI, -1.0, 0.0, 5.0, 0.0);
        assert!(
            (got_hi_nh_lo_z - (-1.75)).abs() < 1e-12,
            "Trident axis order (log_nH=-1, z=0, log_T=5) expected -1.75, got {got_hi_nh_lo_z}"
        );
        // At log_nH = -5.0 (inh=0), z = 2.0 (iz=2), log_T = 4.0 (it=0):
        // Expected: -0.1 - 0.8*0 - 0.15*2 - 0.05*0 = -0.40
        let got_lo_nh_hi_z = loaded.eval_log10_fraction(IonId::OVI, -5.0, 0.0, 4.0, 2.0);
        assert!(
            (got_lo_nh_hi_z - (-0.40)).abs() < 1e-12,
            "Trident axis order (log_nH=-5, z=2, log_T=4) expected -0.40, got {got_lo_nh_hi_z}"
        );

        let _ = std::fs::remove_file(&h5_path);
    }

    #[test]
    fn test_wave95c_halpha_case_b_collisional_branching_ratio_is_unity() {
        // A61A-04: Under Case B, Ly-beta (3p->1s) is trapped and converts to H-alpha + Ly-alpha,
        // so collisional 1s -> n=3 excitation has branching_ratio = 1.0 (not Case A 0.44).
        let spec = AtomicEmissionLine::Ha6563.spec();
        assert!(
            (spec.branching_ratio - 1.0).abs() < 1e-12,
            "Case B H-alpha branching ratio must be 1.0, got {}",
            spec.branching_ratio
        );
        let table = load_cloudy_grid_table_or_fallback(None, IonizationModel::Cloudy23Fg20);
        let nh = 1.0e-2;
        let temp_k = 2.0e4;
        let ev = evaluate_line_emissivity_with_table(
            AtomicEmissionLine::Ha6563,
            nh,
            temp_k,
            1.0,
            0.0,
            10.0,
            None,
            &table,
        );
        let f_hi = table.eval_fraction(IonId::HI, nh, temp_k, 1.0, 0.0).clamp(0.0, 1.0);
        let n_hi = nh * f_hi;
        let q_lu = AtomicEmissionLine::Ha6563.collisional_rate_coeff_cgs(temp_k);
        let h_nu = H_C_ERG_ANG / spec.lambda_a;
        let expected_coll = ev.n_e_cm3 * n_hi * q_lu * h_nu;
        assert!(expected_coll > 0.0);
        let rel_err = (ev.collisional_emissivity_erg_s_cm3 - expected_coll).abs() / expected_coll;
        assert!(
            rel_err < 1e-12,
            "Case B collisional H-alpha emissivity rel_err={rel_err:e} (got {}, expected {})",
            ev.collisional_emissivity_erg_s_cm3,
            expected_coll
        );
    }

    #[test]
    fn test_wave95c_forbidden_line_ncrit_scales_with_upsilon_ratio() {
        // A61A-08: Detailed balance requires n_crit(T) = n_crit(1e4) * sqrt(T/1e4) * (Upsilon_ref / Upsilon(T)).
        let table = load_cloudy_grid_table_or_fallback(None, IonizationModel::Cloudy23Fg20);
        let temp_k = 5.0e4;
        let nh = 5.0e5; // High density where [O II] 3727 is strongly collisionally quenched
        let line = AtomicEmissionLine::Oii3727;
        let spec = line.spec();
        let ev = evaluate_line_emissivity_with_table(line, nh, temp_k, 1.0, 0.0, 10.0, None, &table);

        let upsilon = line.collision_strength(temp_k);
        assert!(
            (upsilon / spec.upsilon_ref - 1.0).abs() > 0.03,
            "T=5e4 K should shift Upsilon(T) away from Upsilon_ref"
        );
        let nc4 = spec.n_crit_1e4_cm3.expect("[O II] has n_crit");
        let n_crit_exact = nc4 * (temp_k / 1.0e4).sqrt() * (spec.upsilon_ref / upsilon);
        let quench_exact = 1.0 / (1.0 + ev.n_e_cm3 / n_crit_exact);
        let q_lu = line.collisional_rate_coeff_cgs(temp_k);
        let h_nu = H_C_ERG_ANG / spec.lambda_a;
        let expected_eps =
            ev.n_e_cm3 * ev.n_ion_cm3 * q_lu * h_nu * spec.branching_ratio * quench_exact;
        let rel_err = (ev.emissivity_erg_s_cm3 - expected_eps).abs() / expected_eps.max(1e-60);
        assert!(
            rel_err < 1e-12,
            "[O II] 3727 emissivity with Upsilon-scaled n_crit(T) rel_err={rel_err:e}"
        );
    }

    #[test]
    fn wave105a_ionization_golden_parity() {
        // Verify exact-redshift fast path (z = 0.0, 1.0, 2.0) and interpolated redshift (z = 0.37, 2.35)
        // across both Cloudy17Fg11 and Cloudy23Fg20, comparing FixedRedshiftCloudyLut batched & single
        // lookups against direct 4D quadrilinear ion_number_density_with_model to <= 1e-12.
        let sample_states = [
            (1e-4_f64, 1.5e4_f64, 0.3_f64),
            (3e-3, 1.8e5, 0.8),
            (5e-2, 1.2e6, 1.0),
            (1e-5, 3.0e5, 0.05),
        ];
        for &model in &[IonizationModel::Cloudy17Fg11, IonizationModel::Cloudy23Fg20] {
            for &z in &[0.0_f64, 0.37, 1.0, 2.35] {
                let lut = FixedRedshiftCloudyLut::new(z, model, &ALL_IONS);
                for &(nh, temp_k, z_sun) in &sample_states {
                    let batch = lut.all_16_ion_densities(nh, temp_k, z_sun);
                    for (idx, &ion) in ALL_IONS.iter().enumerate() {
                        let single = lut.ion_number_density(ion, nh, temp_k, z_sun);
                        let direct = ion_number_density_with_model(ion, nh, temp_k, z_sun, z, model);
                        let scale = direct.abs().max(1e-30);
                        let rel_batch = (batch[idx] - direct).abs() / scale;
                        let rel_single = (single - direct).abs() / scale;
                        assert!(
                            rel_batch <= 1e-12 && rel_single <= 1e-12,
                            "model={model:?} z={z} ion={ion:?}: batch={} single={} direct={} rel=({rel_batch:.3e}, {rel_single:.3e})",
                            batch[idx], single, direct
                        );
                    }
                }
            }
        }
    }
}
