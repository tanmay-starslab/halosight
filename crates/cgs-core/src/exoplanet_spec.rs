//! Wave 58B (Issue #245): Exoplanet Atmospheric Transmission / Emission Spectroscopy
//! & JWST NIRSpec / MIRI Biosignature Studio (WASP-39b / K2-18b / TRAPPIST-1e).
//!
//! Pure-Rust, deterministic, zero-NaN 1D atmospheric radiative transfer and mock JWST
//! spectroscopic forward-modeling engine:
//! - Self-consistent mean molecular weight $\mu$ (H2/He primordial vs. high-$\mu$ N2 / CO2)
//!   and hydrostatic pressure scale height $H = k_B T / (\mu m_p g)$.
//! - Guillot (2010) analytical 2-stream $T(P)$ profile across 60 log-spaced pressure layers
//!   ($10^{-7}\text{–}10^{2}\text{ bar}$), supporting both non-inverted cooling stratospheres
//!   and ultra-hot Jupiter thermal inversions ($\gamma_G > \sqrt{3}$).
//! - Multi-species calibrated HITRAN/ExoMol ro-vibrational band opacities ($\lambda \in [0.5, 12.0]\,\mu\mathrm{m}$)
//!   for $\mathrm{H_2O}$, $\mathrm{CO_2}$, $\mathrm{CH_4}$, $\mathrm{CO}$, $\mathrm{SO_2}$,
//!   $\mathrm{NH_3}$, $\mathrm{O_3}$, pressure-broadened $\mathrm{Na}$ / $\mathrm{K}$ alkali wings,
//!   $\mathrm{H_2-H_2}$ / $\mathrm{H_2-He}$ CIA continuum, $\lambda^{-4}$ Rayleigh haze,
//!   and opaque grey cloud deck at $P_{\rm cloud}$.
//! - Exact spherical-shell slant-path transmission radiative transfer yielding $(R_{\rm eff}(\lambda)/R_\star)^2$
//!   in ppm, plus per-species isolated contributions and leave-one-out $\Delta\chi^2 \to N_\sigma$
//!   detection significance.
//! - Two-stream Eddington-Barbier secondary eclipse thermal emission $F_p(\lambda)/F_\star(\lambda)$ (ppm)
//!   and Planck brightness temperature $T_B(\lambda)$ (K).
//! - Mock JWST NIRSpec PRISM, NIRSpec G395H, and MIRI LRS photon-noise simulator, multi-transit
//!   S/N curves, 5 curated JWST benchmark planets, and RFC-4180 CSV / ApJ `deluxetable*` / ADS BibTeX exporters.

use serde::{Deserialize, Serialize};
use std::fmt::Write as _;
use std::time::Instant;

// ─── Physical Constants (CGS) ────────────────────────────────────────────────
pub const G_CGS: f64 = 6.67430e-8;
pub const K_B_CGS: f64 = 1.380649e-16;
pub const M_P_CGS: f64 = 1.67262192369e-24;
pub const H_PLANCK_CGS: f64 = 6.62607015e-27;
pub const C_CGS: f64 = 2.99792458e10;
pub const R_JUP_CM: f64 = 7.1492e9;
pub const M_JUP_G: f64 = 1.89813e30;
pub const R_EARTH_CM: f64 = 6.3781e8;
pub const M_EARTH_G: f64 = 5.9722e27;
pub const R_SUN_CM: f64 = 6.957e10;
pub const BAR_TO_CGS: f64 = 1.0e6;
pub const SIGMA_SB_CGS: f64 = 5.670374419e-5;

pub const N_PRESSURE_LAYERS: usize = 60;
pub const P_TOP_BAR: f64 = 1.0e-7;
pub const P_BOT_BAR: f64 = 1.0e2;
pub const P_REF_BAR: f64 = 0.1;
pub const N_WAVELENGTH_BINS: usize = 260;
pub const LAMBDA_MIN_UM: f64 = 0.5;
pub const LAMBDA_MAX_UM: f64 = 12.0;

/// Active absorbing gas species tracked by the radiative transfer engine.
pub const N_SPECIES: usize = 9;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GasSpecies {
    H2O = 0,
    CO2 = 1,
    CH4 = 2,
    CO = 3,
    SO2 = 4,
    NH3 = 5,
    O3 = 6,
    Na = 7,
    K = 8,
}

impl GasSpecies {
    pub const ALL: [GasSpecies; N_SPECIES] = [
        GasSpecies::H2O,
        GasSpecies::CO2,
        GasSpecies::CH4,
        GasSpecies::CO,
        GasSpecies::SO2,
        GasSpecies::NH3,
        GasSpecies::O3,
        GasSpecies::Na,
        GasSpecies::K,
    ];

    pub fn id(self) -> &'static str {
        match self {
            GasSpecies::H2O => "h2o",
            GasSpecies::CO2 => "co2",
            GasSpecies::CH4 => "ch4",
            GasSpecies::CO => "co",
            GasSpecies::SO2 => "so2",
            GasSpecies::NH3 => "nh3",
            GasSpecies::O3 => "o3",
            GasSpecies::Na => "na",
            GasSpecies::K => "k",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            GasSpecies::H2O => "H2O",
            GasSpecies::CO2 => "CO2",
            GasSpecies::CH4 => "CH4",
            GasSpecies::CO => "CO",
            GasSpecies::SO2 => "SO2",
            GasSpecies::NH3 => "NH3",
            GasSpecies::O3 => "O3",
            GasSpecies::Na => "Na",
            GasSpecies::K => "K",
        }
    }

    pub fn formula_unicode(self) -> &'static str {
        match self {
            GasSpecies::H2O => "H₂O",
            GasSpecies::CO2 => "CO₂",
            GasSpecies::CH4 => "CH₄",
            GasSpecies::CO => "CO",
            GasSpecies::SO2 => "SO₂",
            GasSpecies::NH3 => "NH₃",
            GasSpecies::O3 => "O₃",
            GasSpecies::Na => "Na",
            GasSpecies::K => "K",
        }
    }

    pub fn molar_mass_amu(self) -> f64 {
        match self {
            GasSpecies::H2O => 18.015,
            GasSpecies::CO2 => 44.010,
            GasSpecies::CH4 => 16.043,
            GasSpecies::CO => 28.010,
            GasSpecies::SO2 => 64.066,
            GasSpecies::NH3 => 17.031,
            GasSpecies::O3 => 47.998,
            GasSpecies::Na => 22.990,
            GasSpecies::K => 39.098,
        }
    }

    pub fn flagship_band_um(self) -> f64 {
        match self {
            GasSpecies::H2O => 1.40,
            GasSpecies::CO2 => 4.30,
            GasSpecies::CH4 => 3.31,
            GasSpecies::CO => 4.67,
            GasSpecies::SO2 => 4.05,
            GasSpecies::NH3 => 10.50,
            GasSpecies::O3 => 9.60,
            GasSpecies::Na => 0.589,
            GasSpecies::K => 0.768,
        }
    }

    pub fn role_note(self) -> &'static str {
        match self {
            GasSpecies::H2O => "Primary oxygen carrier (0.94, 1.15, 1.4, 1.9, 2.7, 6.2 um)",
            GasSpecies::CO2 => "Metallicity tracer & flagship 4.3 um JWST band",
            GasSpecies::CH4 => "Cool-atmosphere carbon & Hycean/biosignature marker (3.3, 7.7 um)",
            GasSpecies::CO => "High-T carbon reservoir & C/O diagnostic (2.35, 4.67 um)",
            GasSpecies::SO2 => "Photochemical UV tracer discovered in WASP-39b (4.05, 7.3, 8.7 um)",
            GasSpecies::NH3 => "Nitrogen disequilibrium & cold-world marker (3.0, 10.5 um)",
            GasSpecies::O3 => "Photochemical O2 proxy & rocky biosignature (0.6, 9.6 um)",
            GasSpecies::Na => "Pressure-broadened alkali optical wing (0.589 um D doublet)",
            GasSpecies::K => "Alkali resonance wing & clear-sky indicator (0.770 um)",
        }
    }
}

/// Bulk filler gas determining the baseline mean molecular weight $\mu$.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum BackgroundGas {
    #[default]
    H2He,
    N2,
    Co2,
}

impl BackgroundGas {
    pub fn id(self) -> &'static str {
        match self {
            BackgroundGas::H2He => "h2_he",
            BackgroundGas::N2 => "n2",
            BackgroundGas::Co2 => "co2",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            BackgroundGas::H2He => "H2/He Primordial",
            BackgroundGas::N2 => "N2 Secondary (Earth-like)",
            BackgroundGas::Co2 => "CO2 High-mu (Venus-like)",
        }
    }

    pub fn from_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().replace('-', "_").as_str() {
            "h2_he" | "h2he" | "h2" | "primordial" => Some(BackgroundGas::H2He),
            "n2" | "nitrogen" | "terrestrial" | "earth" => Some(BackgroundGas::N2),
            "co2" | "venus" | "venusian" => Some(BackgroundGas::Co2),
            _ => None,
        }
    }

    pub fn mu_amu(self) -> f64 {
        match self {
            // 85% H2 (2.016) + 15% He (4.0026) -> 2.314 amu
            BackgroundGas::H2He => 2.314,
            BackgroundGas::N2 => 28.013,
            BackgroundGas::Co2 => 44.010,
        }
    }

    /// Reference Rayleigh cross-section at 0.35 um (cm^2).
    pub fn rayleigh_sigma_0p35_cm2(self) -> f64 {
        match self {
            BackgroundGas::H2He => 2.5e-27,
            BackgroundGas::N2 => 2.8e-26,
            BackgroundGas::Co2 => 6.4e-26,
        }
    }
}

/// Supported JWST spectroscopic modes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum JwstInstrument {
    #[default]
    NirspecPrism,
    NirspecG395h,
    MiriLrs,
}

impl JwstInstrument {
    pub fn id(self) -> &'static str {
        match self {
            JwstInstrument::NirspecPrism => "nirspec_prism",
            JwstInstrument::NirspecG395h => "nirspec_g395h",
            JwstInstrument::MiriLrs => "miri_lrs",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            JwstInstrument::NirspecPrism => "JWST NIRSpec PRISM (0.6-5.3 um, R~100)",
            JwstInstrument::NirspecG395h => "JWST NIRSpec G395H (2.87-5.14 um, R~600)",
            JwstInstrument::MiriLrs => "JWST MIRI LRS (5.0-12.0 um, R~100)",
        }
    }

    pub fn from_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().replace('-', "_").as_str() {
            "nirspec_prism" | "prism" | "nirspec" => Some(JwstInstrument::NirspecPrism),
            "nirspec_g395h" | "g395h" => Some(JwstInstrument::NirspecG395h),
            "miri_lrs" | "miri" | "lrs" => Some(JwstInstrument::MiriLrs),
            _ => None,
        }
    }

    pub fn wave_range_um(self) -> (f64, f64) {
        match self {
            JwstInstrument::NirspecPrism => (0.60, 5.30),
            JwstInstrument::NirspecG395h => (2.87, 5.14),
            JwstInstrument::MiriLrs => (5.00, 12.00),
        }
    }

    pub fn resolving_power(self) -> f64 {
        match self {
            JwstInstrument::NirspecPrism => 100.0,
            JwstInstrument::NirspecG395h => 600.0,
            JwstInstrument::MiriLrs => 100.0,
        }
    }
}

/// Curated JWST benchmark exoplanets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ExoplanetPreset {
    #[default]
    Wasp39b,
    K218b,
    Trappist1e,
    Hd209458b,
    Wasp96b,
}

impl ExoplanetPreset {
    pub const ALL: [ExoplanetPreset; 5] = [
        ExoplanetPreset::Wasp39b,
        ExoplanetPreset::K218b,
        ExoplanetPreset::Trappist1e,
        ExoplanetPreset::Hd209458b,
        ExoplanetPreset::Wasp96b,
    ];

    pub fn id(self) -> &'static str {
        match self {
            ExoplanetPreset::Wasp39b => "wasp39b",
            ExoplanetPreset::K218b => "k2_18b",
            ExoplanetPreset::Trappist1e => "trappist1e",
            ExoplanetPreset::Hd209458b => "hd209458b",
            ExoplanetPreset::Wasp96b => "wasp96b",
        }
    }

    pub fn from_name(raw: &str) -> Option<Self> {
        let norm = raw
            .trim()
            .to_ascii_lowercase()
            .replace(['-', ' '], "_");
        match norm.as_str() {
            "wasp39b" | "wasp_39b" | "wasp_39_b" => Some(ExoplanetPreset::Wasp39b),
            "k2_18b" | "k218b" | "k2_18_b" => Some(ExoplanetPreset::K218b),
            "trappist1e" | "trappist_1e" | "trappist_1_e" => Some(ExoplanetPreset::Trappist1e),
            "hd209458b" | "hd_209458b" | "hd_209458_b" => Some(ExoplanetPreset::Hd209458b),
            "wasp96b" | "wasp_96b" | "wasp_96_b" => Some(ExoplanetPreset::Wasp96b),
            _ => None,
        }
    }

    pub fn spec(self) -> ExoplanetPresetSpec {
        match self {
            ExoplanetPreset::Wasp39b => ExoplanetPresetSpec {
                id: "wasp39b".into(),
                name: "WASP-39b (JWST ERS Photochemistry)".into(),
                planet_class: "Inflated Warm Saturn".into(),
                program: "JWST ERS 1366".into(),
                r_p_rjup: 1.279,
                m_p_mjup: 0.281,
                r_star_rsun: 0.932,
                t_star_k: 5485.0,
                t_eq_k: 1116.0,
                t_int_k: 200.0,
                gamma_guillot: 0.35,
                background_gas: BackgroundGas::H2He,
                log10_h2o: -2.30,
                log10_co2: -3.85,
                log10_ch4: -7.00,
                log10_co: -2.50,
                log10_so2: -4.85,
                log10_nh3: -7.50,
                log10_o3: -12.00,
                log10_na: -5.00,
                log10_k: -6.00,
                log10_p_cloud_bar: -0.82, // 0.15 bar
                haze_factor: 2.0,
                default_instrument: JwstInstrument::NirspecPrism,
                default_n_transits: 1,
                noise_scale_ppm: 68.0,
                summary: "Flagship JWST ERS detection of CO2 (4.3 um, >25 sigma) and photochemically produced SO2 (4.05 um) in a 10x-solar inflated Saturn.".into(),
                citation: "JWST Transiting Exoplanet Community ERS Team (2023); Rustamkulov+23; Alderson+23; Tsai+23".into(),
            },
            ExoplanetPreset::K218b => ExoplanetPresetSpec {
                id: "k2_18b".into(),
                name: "K2-18b (Hycean Sub-Neptune)".into(),
                planet_class: "Temperate Sub-Neptune".into(),
                program: "JWST GO 2722".into(),
                r_p_rjup: 2.61 * R_EARTH_CM / R_JUP_CM,
                m_p_mjup: 8.63 * M_EARTH_G / M_JUP_G,
                r_star_rsun: 0.4445,
                t_star_k: 3457.0,
                t_eq_k: 255.0,
                t_int_k: 55.0,
                gamma_guillot: 0.25,
                background_gas: BackgroundGas::H2He,
                log10_h2o: -4.50,
                log10_co2: -2.00,
                log10_ch4: -2.00,
                log10_co: -5.50,
                log10_so2: -10.00,
                log10_nh3: -6.50,
                log10_o3: -12.00,
                log10_na: -10.00,
                log10_k: -11.00,
                log10_p_cloud_bar: -0.30, // 0.50 bar
                haze_factor: 1.5,
                default_instrument: JwstInstrument::NirspecPrism,
                default_n_transits: 2,
                noise_scale_ppm: 48.0,
                summary: "Temperate habitable-zone sub-Neptune showing simultaneous CH4 (1.7, 2.3, 3.3 um) and CO2 (4.3 um) with depleted NH3, consistent with a Hycean H2-rich atmosphere.".into(),
                citation: "Madhusudhan et al. (2023), ApJL, 956, L13".into(),
            },
            ExoplanetPreset::Trappist1e => ExoplanetPresetSpec {
                id: "trappist1e".into(),
                name: "TRAPPIST-1e (Rocky Biosignature Testbed)".into(),
                planet_class: "Habitable-Zone Terrestrial".into(),
                program: "JWST GO 6456 / 1981".into(),
                r_p_rjup: 0.920 * R_EARTH_CM / R_JUP_CM,
                m_p_mjup: 0.692 * M_EARTH_G / M_JUP_G,
                r_star_rsun: 0.1192,
                t_star_k: 2566.0,
                t_eq_k: 251.0,
                t_int_k: 30.0,
                gamma_guillot: 0.20,
                background_gas: BackgroundGas::N2,
                log10_h2o: -2.50,
                log10_co2: -1.80,
                log10_ch4: -3.20,
                log10_co: -6.00,
                log10_so2: -8.00,
                log10_nh3: -7.00,
                log10_o3: -5.20,
                log10_na: -12.00,
                log10_k: -12.00,
                log10_p_cloud_bar: -0.40, // 0.40 bar
                haze_factor: 1.0,
                default_instrument: JwstInstrument::NirspecPrism,
                default_n_transits: 25,
                noise_scale_ppm: 52.0,
                summary: "Earth-sized M-dwarf rocky planet with high-mu N2 secondary atmosphere; compact scale height (~9 km) requires 15-30 stacked JWST transits for CO2/CH4/O3 biosignatures.".into(),
                citation: "Lustig-Yaeger et al. (2019), AJ, 158, 27; Lim et al. (2023)".into(),
            },
            ExoplanetPreset::Hd209458b => ExoplanetPresetSpec {
                id: "hd209458b".into(),
                name: "HD 209458b (Canonical Hot Jupiter)".into(),
                planet_class: "Canonical Hot Jupiter".into(),
                program: "HST STIS/WFC3 + JWST NIRCam".into(),
                r_p_rjup: 1.359,
                m_p_mjup: 0.682,
                r_star_rsun: 1.155,
                t_star_k: 6065.0,
                t_eq_k: 1450.0,
                t_int_k: 250.0,
                gamma_guillot: 0.45,
                background_gas: BackgroundGas::H2He,
                log10_h2o: -3.30,
                log10_co2: -5.80,
                log10_ch4: -6.80,
                log10_co: -3.20,
                log10_so2: -8.00,
                log10_nh3: -7.50,
                log10_o3: -12.00,
                log10_na: -4.90,
                log10_k: -6.10,
                log10_p_cloud_bar: -0.60, // 0.25 bar
                haze_factor: 3.0,
                default_instrument: JwstInstrument::NirspecPrism,
                default_n_transits: 1,
                noise_scale_ppm: 38.0,
                summary: "Benchmark transiting hot Jupiter with classic H2O (1.4, 2.7 um), CO (4.67 um), Na D doublet wings, and strong thermal secondary eclipse emission.".into(),
                citation: "Seager & Sasselov (2000); Charbonneau+02; Sing+16; Xue et al. (2024)".into(),
            },
            ExoplanetPreset::Wasp96b => ExoplanetPresetSpec {
                id: "wasp96b".into(),
                name: "WASP-96b (JWST ERO Clear Hot Saturn)".into(),
                planet_class: "Clear Hot Saturn".into(),
                program: "JWST ERO 2734".into(),
                r_p_rjup: 1.200,
                m_p_mjup: 0.480,
                r_star_rsun: 1.050,
                t_star_k: 5540.0,
                t_eq_k: 1285.0,
                t_int_k: 200.0,
                gamma_guillot: 0.35,
                background_gas: BackgroundGas::H2He,
                log10_h2o: -2.80,
                log10_co2: -4.80,
                log10_ch4: -6.50,
                log10_co: -3.10,
                log10_so2: -7.50,
                log10_nh3: -7.50,
                log10_o3: -12.00,
                log10_na: -4.40,
                log10_k: -5.60,
                log10_p_cloud_bar: 0.50, // 3.16 bar (clear!)
                haze_factor: 1.2,
                default_instrument: JwstInstrument::NirspecPrism,
                default_n_transits: 1,
                noise_scale_ppm: 56.0,
                summary: "Cloud-free hot Saturn from JWST Early Release Observations displaying crisp multi-band H2O peaks and textbook pressure-broadened Na/K optical wings.".into(),
                citation: "Nikolov et al. (2018), Nature, 557, 526; Radica et al. (2023); Taylor et al. (2023)".into(),
            },
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExoplanetPresetSpec {
    pub id: String,
    pub name: String,
    pub planet_class: String,
    pub program: String,
    pub r_p_rjup: f64,
    pub m_p_mjup: f64,
    pub r_star_rsun: f64,
    pub t_star_k: f64,
    pub t_eq_k: f64,
    pub t_int_k: f64,
    pub gamma_guillot: f64,
    pub background_gas: BackgroundGas,
    pub log10_h2o: f64,
    pub log10_co2: f64,
    pub log10_ch4: f64,
    pub log10_co: f64,
    pub log10_so2: f64,
    pub log10_nh3: f64,
    pub log10_o3: f64,
    pub log10_na: f64,
    pub log10_k: f64,
    pub log10_p_cloud_bar: f64,
    pub haze_factor: f64,
    pub default_instrument: JwstInstrument,
    pub default_n_transits: u32,
    pub noise_scale_ppm: f64,
    pub summary: String,
    pub citation: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExoplanetSpecRequest {
    pub preset: ExoplanetPreset,
    pub instrument: JwstInstrument,
    pub r_p_rjup: Option<f64>,
    pub m_p_mjup: Option<f64>,
    pub r_star_rsun: Option<f64>,
    pub t_star_k: Option<f64>,
    pub t_eq_k: Option<f64>,
    pub t_int_k: Option<f64>,
    pub gamma_guillot: Option<f64>,
    pub background_gas: Option<BackgroundGas>,
    pub log10_h2o: Option<f64>,
    pub log10_co2: Option<f64>,
    pub log10_ch4: Option<f64>,
    pub log10_co: Option<f64>,
    pub log10_so2: Option<f64>,
    pub log10_nh3: Option<f64>,
    pub log10_o3: Option<f64>,
    pub log10_na: Option<f64>,
    pub log10_k: Option<f64>,
    pub p_cloud_bar: Option<f64>,
    pub haze_factor: Option<f64>,
    pub n_transits: Option<u32>,
    pub seed: Option<u64>,
}

impl Default for ExoplanetSpecRequest {
    fn default() -> Self {
        Self {
            preset: ExoplanetPreset::Wasp39b,
            instrument: JwstInstrument::NirspecPrism,
            r_p_rjup: None,
            m_p_mjup: None,
            r_star_rsun: None,
            t_star_k: None,
            t_eq_k: None,
            t_int_k: None,
            gamma_guillot: None,
            background_gas: None,
            log10_h2o: None,
            log10_co2: None,
            log10_ch4: None,
            log10_co: None,
            log10_so2: None,
            log10_nh3: None,
            log10_o3: None,
            log10_na: None,
            log10_k: None,
            p_cloud_bar: None,
            haze_factor: None,
            n_transits: None,
            seed: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TpLayerPoint {
    pub pressure_bar: f64,
    pub temperature_k: f64,
    pub altitude_km: f64,
    pub radius_rjup: f64,
    pub scale_height_km: f64,
    pub tau_ir: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpectralPoint {
    pub wavelength_um: f64,
    pub transit_depth_ppm: f64,
    pub continuum_depth_ppm: f64,
    pub eclipse_depth_ppm: f64,
    pub brightness_temp_k: f64,
    pub photosphere_p_bar: f64,
    pub r_eff_rjup: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpeciesBreakdownCurve {
    pub species_id: String,
    pub label: String,
    pub formula_unicode: String,
    pub log10_vmr: f64,
    pub flagship_band_um: f64,
    pub peak_feature_ppm: f64,
    pub detection_sigma: f64,
    pub detection_sigma_1tr: f64,
    pub transits_for_5sigma: f64,
    pub role_note: String,
    /// Transit depth (ppm) when ONLY this species + continuum (CIA/Rayleigh/cloud) are active.
    pub isolated_depth_ppm: Vec<f64>,
    /// Feature excess (ppm) above continuum: max(0, isolated_depth - continuum_depth).
    pub excess_ppm: Vec<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MockJwstDataPoint {
    pub wavelength_um: f64,
    pub half_width_um: f64,
    pub model_depth_ppm: f64,
    pub observed_depth_ppm: f64,
    pub error_ppm: f64,
    pub residual_ppm: f64,
    pub residual_sigma: f64,
    pub model_eclipse_ppm: f64,
    pub observed_eclipse_ppm: f64,
    pub eclipse_error_ppm: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransitSnPoint {
    pub n_transits: u32,
    pub sigma_h2o: f64,
    pub sigma_co2: f64,
    pub sigma_ch4: f64,
    pub sigma_so2: f64,
    pub sigma_o3: f64,
    pub sigma_co: f64,
    pub sigma_nh3: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExoplanetSpecResult {
    pub preset_id: String,
    pub preset_name: String,
    pub planet_class: String,
    pub program: String,
    pub instrument_id: String,
    pub instrument_label: String,
    pub instrument_min_um: f64,
    pub instrument_max_um: f64,
    pub r_p_rjup: f64,
    pub r_p_rearth: f64,
    pub m_p_mjup: f64,
    pub m_p_mearth: f64,
    pub r_star_rsun: f64,
    pub t_star_k: f64,
    pub t_eq_k: f64,
    pub t_int_k: f64,
    pub gamma_guillot: f64,
    pub has_thermal_inversion: bool,
    pub background_gas_id: String,
    pub background_gas_label: String,
    pub surface_gravity_ms2: f64,
    pub mean_mol_weight_amu: f64,
    pub scale_height_km: f64,
    pub scale_height_signal_ppm: f64,
    pub baseline_transit_ppm: f64,
    pub transit_amplitude_ppm: f64,
    pub mean_eclipse_ppm: f64,
    pub peak_eclipse_ppm: f64,
    pub mean_brightness_temp_k: f64,
    pub p_cloud_bar: f64,
    pub haze_factor: f64,
    pub n_transits: u32,
    pub chi2_reduced: f64,
    pub tp_profile: Vec<TpLayerPoint>,
    pub spectrum: Vec<SpectralPoint>,
    pub species_breakdown: Vec<SpeciesBreakdownCurve>,
    pub jwst_mock_points: Vec<MockJwstDataPoint>,
    pub transit_sn_curves: Vec<TransitSnPoint>,
    pub elapsed_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExoplanetObsBenchmark {
    pub planet_name: String,
    pub preset_id: String,
    pub instrument: String,
    pub r_p_label: String,
    pub t_eq_k: f64,
    pub scale_height_km: f64,
    pub key_detections: String,
    pub flagship_sigma: String,
    pub citation: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExoplanetBibtexRef {
    pub key: String,
    pub label: String,
    pub bibtex: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExoplanetBenchmarksBundle {
    pub presets: Vec<ExoplanetPresetSpec>,
    pub benchmarks: Vec<ExoplanetObsBenchmark>,
    pub bibtex_refs: Vec<ExoplanetBibtexRef>,
}

// ─── Core Physics Helpers ────────────────────────────────────────────────────

/// Surface gravity $g = G M_p / R_p^2$ in CGS ($\mathrm{cm\,s^{-2}}$).
pub fn surface_gravity_cgs(m_p_mjup: f64, r_p_rjup: f64) -> f64 {
    let m_g = (m_p_mjup.max(1e-6)) * M_JUP_G;
    let r_cm = (r_p_rjup.max(1e-3)) * R_JUP_CM;
    G_CGS * m_g / (r_cm * r_cm)
}

/// Exact atmospheric pressure scale height $H = k_B T / (\mu m_p g)$ in km.
pub fn pressure_scale_height_km(t_k: f64, mu_amu: f64, g_cgs: f64) -> f64 {
    let h_cm = (K_B_CGS * t_k.max(10.0)) / (mu_amu.max(1.0) * M_P_CGS * g_cgs.max(1.0));
    h_cm * 1.0e-5
}

/// Self-consistent mole-fraction weighted mean molecular weight $\mu$ (in amu)
/// and normalized mixing ratios for all 9 trace gases + bulk filler gas.
pub fn compute_mean_molecular_weight(
    bg: BackgroundGas,
    log10_vmrs: &[f64; N_SPECIES],
) -> (f64, [f64; N_SPECIES], f64) {
    let mut raw = [0.0_f64; N_SPECIES];
    let mut sum_trace = 0.0_f64;
    for i in 0..N_SPECIES {
        let v = 10.0_f64.powf(log10_vmrs[i].clamp(-14.0, 0.0));
        raw[i] = v;
        sum_trace += v;
    }

    let mut vmrs = [0.0_f64; N_SPECIES];
    let bg_vmr = if sum_trace >= 0.999 {
        let inv = 0.999 / sum_trace;
        for i in 0..N_SPECIES {
            vmrs[i] = raw[i] * inv;
        }
        0.001
    } else {
        vmrs = raw;
        1.0 - sum_trace
    };

    let mut mu = bg_vmr * bg.mu_amu();
    for (i, sp) in GasSpecies::ALL.iter().enumerate() {
        mu += vmrs[i] * sp.molar_mass_amu();
    }
    (mu.max(1.5), vmrs, bg_vmr)
}

/// Hoisted Guillot (2010) 2-stream temperature profile constants (invariant across pressure layers).
#[derive(Clone, Copy)]
struct GuillotProfileCache {
    g_sqrt3: f64,
    inv_g_sqrt3: f64,
    g_diff: f64,
    c_int: f64,
    c_irr: f64,
}

const GUILLOT_FLOOR_T4: f64 = 60.0 * 60.0 * 60.0 * 60.0;

impl GuillotProfileCache {
    #[inline]
    fn new(t_eq_k: f64, t_int_k: f64, gamma_g: f64) -> Self {
        let g = gamma_g.clamp(0.05, 8.0);
        let sqrt3 = 3.0_f64.sqrt();
        let g_sqrt3 = g * sqrt3;
        let inv_g_sqrt3 = 1.0 / g_sqrt3;
        let t_int = t_int_k.max(10.0);
        let t_eq = t_eq_k.max(40.0);
        Self {
            g_sqrt3,
            inv_g_sqrt3,
            g_diff: (g / sqrt3) - inv_g_sqrt3,
            c_int: 0.75 * t_int.powi(4),
            c_irr: 0.75 * t_eq.powi(4),
        }
    }

    #[inline]
    fn eval(&self, tau_ir: f64) -> f64 {
        let tau = tau_ir.max(0.0);
        let term_int = self.c_int * (2.0 / 3.0 + tau);
        let exp_term = (-self.g_sqrt3 * tau).exp();
        let bracket = (2.0 / 3.0) + self.inv_g_sqrt3 + self.g_diff * exp_term;
        let term_irr = self.c_irr * bracket.max(0.05);
        (term_int + term_irr).max(GUILLOT_FLOOR_T4).sqrt().sqrt()
    }
}

/// Guillot (2010) analytical two-stream radiative equilibrium $T(\tau_{\rm IR})$ profile
/// (Guillot 2010, A&A, 520, A27, Eq. 29 with global redistribution $f = 1/4$, $T_{\rm irr} = \sqrt{2}\,T_{\rm eq}$).
///
/// Supports both non-inverted atmospheres ($\gamma_G < \sqrt{3}$) and thermal inversions
/// ($\gamma_G > \sqrt{3}$) observed in ultra-hot Jupiters.
pub fn guillot_temperature_k(t_eq_k: f64, t_int_k: f64, gamma_g: f64, tau_ir: f64) -> f64 {
    GuillotProfileCache::new(t_eq_k, t_int_k, gamma_g).eval(tau_ir)
}

/// Wavelength-invariant Planck spectral radiance & brightness-temperature constants.
#[derive(Clone, Copy)]
struct PlanckWaveCache {
    hc_over_lam_kb: f64,
    c1_over_lam5: f64,
}

impl PlanckWaveCache {
    #[inline]
    fn new(lambda_um: f64) -> Self {
        let lam_cm = (lambda_um.max(0.05)) * 1.0e-4;
        Self {
            hc_over_lam_kb: (H_PLANCK_CGS * C_CGS) / (lam_cm * K_B_CGS),
            c1_over_lam5: (2.0 * H_PLANCK_CGS * C_CGS * C_CGS) / lam_cm.powi(5),
        }
    }

    #[inline]
    fn b_lambda(&self, temp_k: f64) -> f64 {
        let t = temp_k.max(20.0);
        let x = self.hc_over_lam_kb / t;
        if x > 700.0 {
            return 0.0;
        }
        let denom = x.exp_m1();
        if denom <= 0.0 || !denom.is_finite() {
            return 0.0;
        }
        self.c1_over_lam5 / denom
    }

    #[inline]
    fn brightness_temp_k(&self, intensity_cgs: f64) -> f64 {
        if intensity_cgs <= 1.0e-30 || !intensity_cgs.is_finite() {
            return 40.0;
        }
        let arg = (self.c1_over_lam5 / intensity_cgs).ln_1p();
        if arg <= 1.0e-12 || !arg.is_finite() {
            return 40.0;
        }
        (self.hc_over_lam_kb / arg).clamp(40.0, 12000.0)
    }
}

/// Planck spectral radiance $B_\lambda(T)$ in CGS ($\mathrm{erg\,s^{-1}\,cm^{-2}\,sr^{-1}\,cm^{-1}}$).
pub fn planck_b_lambda_cgs(lambda_um: f64, temp_k: f64) -> f64 {
    PlanckWaveCache::new(lambda_um).b_lambda(temp_k)
}

/// Exact Planck brightness temperature $T_B(\lambda)$ (K) from emergent flux $F_\lambda / \pi$.
pub fn brightness_temperature_k(lambda_um: f64, intensity_cgs: f64) -> f64 {
    PlanckWaveCache::new(lambda_um).brightness_temp_k(intensity_cgs)
}

// ─── Calibrated HITRAN/ExoMol Ro-Vibrational Band Cross-Sections ─────────────

#[derive(Clone, Copy)]
struct MolBand {
    /// Band center wavelength in microns.
    center_um: f64,
    /// Peak cross-section at T = 1000 K (cm^2 / molecule).
    sigma_peak: f64,
    /// Rotational band half-width at 1000 K (cm^-1).
    hwhm_cm1: f64,
    /// Lorentzian far-wing weight (dimensionless).
    wing_weight: f64,
    /// Whether the band exhibits a P/R double-lobe envelope (characteristic of linear/symmetric tops).
    double_lobe: bool,
}

// Band-averaged R~100 k-table effective cross-sections (cm^2 / molecule at T = 1000 K),
// accounting for ro-vibrational picket-fence line spacing so slant-path transit features
// reproduce JWST ERS/ERO/GO amplitudes (3-5 scale heights) quantitatively.
const H2O_BANDS: &[MolBand] = &[
    MolBand { center_um: 0.94, sigma_peak: 3.5e-24, hwhm_cm1: 230.0, wing_weight: 0.06, double_lobe: false },
    MolBand { center_um: 1.14, sigma_peak: 2.2e-23, hwhm_cm1: 220.0, wing_weight: 0.08, double_lobe: false },
    MolBand { center_um: 1.38, sigma_peak: 1.6e-22, hwhm_cm1: 210.0, wing_weight: 0.10, double_lobe: false },
    MolBand { center_um: 1.88, sigma_peak: 4.0e-22, hwhm_cm1: 195.0, wing_weight: 0.10, double_lobe: false },
    MolBand { center_um: 2.68, sigma_peak: 1.8e-21, hwhm_cm1: 185.0, wing_weight: 0.12, double_lobe: false },
    MolBand { center_um: 6.25, sigma_peak: 2.4e-21, hwhm_cm1: 175.0, wing_weight: 0.14, double_lobe: true },
    MolBand { center_um: 11.8, sigma_peak: 4.5e-22, hwhm_cm1: 240.0, wing_weight: 0.18, double_lobe: false },
];

const CO2_BANDS: &[MolBand] = &[
    MolBand { center_um: 1.60, sigma_peak: 4.0e-24, hwhm_cm1: 55.0, wing_weight: 0.03, double_lobe: true },
    MolBand { center_um: 2.01, sigma_peak: 5.5e-23, hwhm_cm1: 58.0, wing_weight: 0.04, double_lobe: true },
    MolBand { center_um: 2.75, sigma_peak: 9.0e-22, hwhm_cm1: 60.0, wing_weight: 0.05, double_lobe: true },
    // Flagship JWST 4.3 um nu3 asymmetric stretch (strongest IR band in WASP-39b)
    MolBand { center_um: 4.30, sigma_peak: 1.8e-19, hwhm_cm1: 58.0, wing_weight: 0.07, double_lobe: true },
    MolBand { center_um: 9.40, sigma_peak: 8.5e-23, hwhm_cm1: 50.0, wing_weight: 0.04, double_lobe: true },
    MolBand { center_um: 10.40, sigma_peak: 6.5e-23, hwhm_cm1: 50.0, wing_weight: 0.04, double_lobe: true },
    // Blue wing of 15 um bending mode entering 11-12 um
    MolBand { center_um: 14.9, sigma_peak: 1.5e-20, hwhm_cm1: 65.0, wing_weight: 0.08, double_lobe: true },
];

const CH4_BANDS: &[MolBand] = &[
    MolBand { center_um: 1.15, sigma_peak: 1.8e-23, hwhm_cm1: 140.0, wing_weight: 0.05, double_lobe: false },
    MolBand { center_um: 1.38, sigma_peak: 8.0e-23, hwhm_cm1: 140.0, wing_weight: 0.06, double_lobe: false },
    MolBand { center_um: 1.67, sigma_peak: 3.2e-22, hwhm_cm1: 130.0, wing_weight: 0.07, double_lobe: false },
    MolBand { center_um: 2.31, sigma_peak: 1.1e-21, hwhm_cm1: 125.0, wing_weight: 0.08, double_lobe: false },
    // Flagship 3.31 um nu3 C-H stretch
    MolBand { center_um: 3.31, sigma_peak: 9.5e-21, hwhm_cm1: 112.0, wing_weight: 0.09, double_lobe: false },
    // 7.66 um nu4 bending mode
    MolBand { center_um: 7.66, sigma_peak: 7.0e-21, hwhm_cm1: 95.0, wing_weight: 0.09, double_lobe: false },
];

const CO_BANDS: &[MolBand] = &[
    MolBand { center_um: 1.57, sigma_peak: 3.0e-24, hwhm_cm1: 75.0, wing_weight: 0.03, double_lobe: true },
    MolBand { center_um: 2.35, sigma_peak: 1.1e-22, hwhm_cm1: 80.0, wing_weight: 0.04, double_lobe: true },
    MolBand { center_um: 4.67, sigma_peak: 1.6e-21, hwhm_cm1: 85.0, wing_weight: 0.05, double_lobe: true },
];

const SO2_BANDS: &[MolBand] = &[
    // Iconic WASP-39b photochemical feature at 4.05 um (nu1 + nu3 combination band)
    MolBand { center_um: 4.05, sigma_peak: 1.1e-20, hwhm_cm1: 35.0, wing_weight: 0.04, double_lobe: false },
    // Strong MIRI LRS bands at 7.35 um (nu3) and 8.68 um (nu1)
    MolBand { center_um: 7.35, sigma_peak: 2.8e-20, hwhm_cm1: 42.0, wing_weight: 0.05, double_lobe: true },
    MolBand { center_um: 8.68, sigma_peak: 8.5e-21, hwhm_cm1: 45.0, wing_weight: 0.04, double_lobe: true },
];

const NH3_BANDS: &[MolBand] = &[
    MolBand { center_um: 1.51, sigma_peak: 1.2e-22, hwhm_cm1: 105.0, wing_weight: 0.05, double_lobe: false },
    MolBand { center_um: 1.98, sigma_peak: 3.8e-22, hwhm_cm1: 100.0, wing_weight: 0.06, double_lobe: false },
    MolBand { center_um: 3.00, sigma_peak: 1.5e-21, hwhm_cm1: 95.0, wing_weight: 0.07, double_lobe: false },
    MolBand { center_um: 6.15, sigma_peak: 2.2e-21, hwhm_cm1: 90.0, wing_weight: 0.08, double_lobe: false },
    MolBand { center_um: 10.50, sigma_peak: 1.4e-20, hwhm_cm1: 82.0, wing_weight: 0.09, double_lobe: false },
];

const O3_BANDS: &[MolBand] = &[
    // Chappuis visible biosignature band
    MolBand { center_um: 0.60, sigma_peak: 2.5e-22, hwhm_cm1: 1400.0, wing_weight: 0.04, double_lobe: false },
    MolBand { center_um: 3.28, sigma_peak: 1.5e-22, hwhm_cm1: 55.0, wing_weight: 0.04, double_lobe: false },
    MolBand { center_um: 4.75, sigma_peak: 1.8e-21, hwhm_cm1: 50.0, wing_weight: 0.05, double_lobe: false },
    // Flagship 9.6 um nu3 ozone biosignature band
    MolBand { center_um: 9.60, sigma_peak: 2.8e-20, hwhm_cm1: 44.0, wing_weight: 0.06, double_lobe: true },
];

/// Precomputed layer-dependent parameters for molecular & alkali cross-sections.
#[derive(Clone, Copy)]
struct LayerCrossSectionParams {
    p_broad: f64,
    rot_width_scale: f64,
    t_amp: f64,
}

impl LayerCrossSectionParams {
    #[inline]
    fn new(p_bar: f64, t_k: f64) -> Self {
        let t_scale = (t_k / 1000.0).clamp(0.18, 3.5);
        Self {
            p_broad: (p_bar / 0.1).clamp(1.0e-4, 25.0).powf(0.45),
            rot_width_scale: t_scale.sqrt(),
            t_amp: t_scale.powf(-0.22),
        }
    }
}

/// Precomputed layer- and band-specific molecular opacity parameters (wavelength-invariant).
#[derive(Clone, Copy)]
struct PrecompMolBand {
    nu0: f64,
    inv_w: f64,
    shift: f64,
    inv_lw: f64,
    inv_035w: f64,
    inv_85w: f64,
    gamma_l2: f64,
    amp: f64,
    wing_coeff: f64,
    double_lobe: bool,
}

impl PrecompMolBand {
    #[inline]
    fn new(b: &MolBand, lp: &LayerCrossSectionParams) -> Self {
        let w = (b.hwhm_cm1 * lp.rot_width_scale).max(15.0);
        let gamma_l = w * (0.35 + 0.25 * lp.p_broad);
        Self {
            nu0: 1.0e4 / b.center_um,
            inv_w: 1.0 / w,
            shift: 0.52 * w,
            inv_lw: 1.0 / (0.62 * w),
            inv_035w: 1.0 / (0.35 * w),
            inv_85w: 1.0 / (8.5 * w),
            gamma_l2: gamma_l * gamma_l,
            amp: b.sigma_peak * lp.t_amp,
            wing_coeff: b.wing_weight * lp.p_broad,
            double_lobe: b.double_lobe,
        }
    }

    #[inline]
    fn eval(&self, nu: f64) -> f64 {
        let dnu = nu - self.nu0;
        let core = if self.double_lobe {
            let a = (dnu - self.shift) * self.inv_lw;
            let b = (dnu + self.shift) * self.inv_lw;
            let c = dnu * self.inv_035w;
            0.58 * (-0.5 * a * a).exp()
                + 0.58 * (-0.5 * b * b).exp()
                + 0.35 * (-0.5 * c * c).exp()
        } else {
            let x = dnu * self.inv_w;
            (-0.5 * x * x).exp()
        };
        let dnu2 = dnu * dnu;
        let lorentz = self.gamma_l2 / (dnu2 + self.gamma_l2);
        let far_x = dnu.abs() * self.inv_85w;
        let far_cut = (-(far_x * far_x)).exp();
        self.amp * (core + self.wing_coeff * lorentz * far_cut)
    }
}

#[inline]
fn species_bands(species: GasSpecies) -> &'static [MolBand] {
    match species {
        GasSpecies::H2O => H2O_BANDS,
        GasSpecies::CO2 => CO2_BANDS,
        GasSpecies::CH4 => CH4_BANDS,
        GasSpecies::CO => CO_BANDS,
        GasSpecies::SO2 => SO2_BANDS,
        GasSpecies::NH3 => NH3_BANDS,
        GasSpecies::O3 => O3_BANDS,
        GasSpecies::Na | GasSpecies::K => &[],
    }
}

const NA_NU0: f64 = 1.0e4 / 0.5893;
const K_NU0: f64 = 1.0e4 / 0.7682;
const INV_2600: f64 = 1.0 / 2600.0;
const INV_2200: f64 = 1.0 / 2200.0;

/// Precomputed wavelength-invariant alkali cross-section constants for a single pressure layer.
#[derive(Clone, Copy)]
struct PrecompAlkali {
    na_inv_core_w: f64,
    na_wing_w2: f64,
    na_wing_pref: f64,
    k_inv_core_w: f64,
    k_wing_w2: f64,
    k_wing_pref: f64,
}

impl PrecompAlkali {
    #[inline]
    fn new(p_broad: f64) -> Self {
        let na_core_w = 24.0 * (1.0 + 0.5 * p_broad);
        let na_wing_w = 180.0 * (0.4 + 0.8 * p_broad);
        let na_wing_w2 = na_wing_w * na_wing_w;
        let k_core_w = 22.0 * (1.0 + 0.5 * p_broad);
        let k_wing_w = 150.0 * (0.4 + 0.8 * p_broad);
        let k_wing_w2 = k_wing_w * k_wing_w;
        Self {
            na_inv_core_w: 1.0 / na_core_w,
            na_wing_w2,
            na_wing_pref: 4.5e-21 * p_broad * na_wing_w2,
            k_inv_core_w: 1.0 / k_core_w,
            k_wing_w2,
            k_wing_pref: 2.8e-21 * p_broad * k_wing_w2,
        }
    }

    #[inline]
    fn eval_na(&self, nu: f64) -> f64 {
        let dnu = (nu - NA_NU0).abs();
        let core_x = dnu * self.na_inv_core_w;
        let core = 3.5e-18 * (-0.5 * core_x * core_x).exp();
        let wing = self.na_wing_pref / (dnu * dnu + self.na_wing_w2) * (-dnu * INV_2600).exp();
        core + wing
    }

    #[inline]
    fn eval_k(&self, nu: f64) -> f64 {
        let dnu = (nu - K_NU0).abs();
        let core_x = dnu * self.k_inv_core_w;
        let core = 1.8e-18 * (-0.5 * core_x * core_x).exp();
        let wing = self.k_wing_pref / (dnu * dnu + self.k_wing_w2) * (-dnu * INV_2200).exp();
        core + wing
    }
}

#[inline]
fn alkali_cross_section_cm2(species: GasSpecies, nu: f64, p_broad: f64) -> f64 {
    let alk = PrecompAlkali::new(p_broad);
    match species {
        GasSpecies::Na => alk.eval_na(nu),
        GasSpecies::K => alk.eval_k(nu),
        _ => 0.0,
    }
}

/// Evaluate calibrated multi-band ro-vibrational cross-section $\sigma_i(\lambda, P, T)$ in $\mathrm{cm^2\,molecule^{-1}}$.
pub fn molecular_cross_section_cm2(species: GasSpecies, lambda_um: f64, p_bar: f64, t_k: f64) -> f64 {
    let nu = 1.0e4 / lambda_um.max(0.1);
    let lp = LayerCrossSectionParams::new(p_bar, t_k);

    match species {
        GasSpecies::Na | GasSpecies::K => alkali_cross_section_cm2(species, nu, lp.p_broad),
        _ => {
            let bands = species_bands(species);
            let mut total = 0.0_f64;
            for b in bands {
                total += PrecompMolBand::new(b, &lp).eval(nu);
            }
            total
        }
    }
}

/// Wavelength-only binary $\mathrm{H_2-H_2}$ / $\mathrm{H_2-He}$ CIA shape factor $k_{\rm CIA,0}(\lambda)$
/// (cm$^5$ molecule$^{-2}$ at $T = 1000\,\mathrm{K}$).
#[inline]
fn cia_wave_factor(lambda_um: f64) -> f64 {
    // 1.2 um overtone + 2.4 um fundamental + rotational-translational rise > 6 um
    let b_overtone = 3.0e-47 * (-0.5 * ((lambda_um - 1.18) / 0.22).powi(2)).exp();
    let b_fund = 2.8e-45 * (-0.5 * ((lambda_um - 2.38) / 0.42).powi(2)).exp();
    let b_rot = 9.0e-46 * (lambda_um / 8.0).powf(2.6);
    b_overtone + b_fund + b_rot
}

/// $\mathrm{H_2-H_2}$ / $\mathrm{H_2-He}$ collision-induced absorption (CIA) volume extinction
/// $\kappa_{\rm CIA}(\lambda, P, T)$ in $\mathrm{cm^{-1}}$ (only non-zero for H2-rich atmospheres).
#[cfg(test)]
fn cia_kappa_cm_inv(lambda_um: f64, n_h2_cm3: f64, t_k: f64) -> f64 {
    if n_h2_cm3 <= 0.0 {
        return 0.0;
    }
    let t_fac = (t_k / 1000.0).clamp(0.2, 3.0).powf(0.35);
    n_h2_cm3 * n_h2_cm3 * cia_wave_factor(lambda_um) * t_fac
}

// ─── Deterministic PRNG for Mock JWST Data ───────────────────────────────────

#[derive(Clone)]
struct SplitMix64(u64);

impl SplitMix64 {
    fn new(seed: u64) -> Self {
        Self(seed.wrapping_add(0x9E37_79B9_7F4A_7C15))
    }

    fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    fn next_f64(&mut self) -> f64 {
        let bits = self.next_u64() >> 11;
        (bits as f64) * (1.0 / ((1u64 << 53) as f64))
    }

    fn next_normal(&mut self) -> f64 {
        let u1 = self.next_f64().clamp(1.0e-12, 1.0 - 1.0e-12);
        let u2 = self.next_f64();
        (-2.0 * u1.ln()).sqrt() * (2.0 * std::f64::consts::PI * u2).cos()
    }
}

/// Precompute linear interpolation bracket `(idx, t)` on a monotonically increasing grid `xs`
/// so multiple curves sampled at the same `x` share a single binary search.
#[inline]
fn interp_bracket(xs: &[f64], x: f64) -> Option<(usize, f64)> {
    let n = xs.len();
    if n == 0 {
        return None;
    }
    if x <= xs[0] {
        return Some((0, 0.0));
    }
    if x >= xs[n - 1] {
        return Some((n - 1, 0.0));
    }
    let idx = xs.partition_point(|&v| v < x).saturating_sub(1);
    let x0 = xs[idx];
    let x1 = xs[idx + 1];
    let t = if (x1 - x0).abs() > 1e-15 {
        (x - x0) / (x1 - x0)
    } else {
        0.0
    };
    Some((idx, t))
}

#[inline]
fn eval_interp_bracket(ys: &[f64], bracket: Option<(usize, f64)>) -> f64 {
    let Some((idx, t)) = bracket else {
        return 0.0;
    };
    if t == 0.0 {
        ys[idx]
    } else {
        ys[idx] + t * (ys[idx + 1] - ys[idx])
    }
}

/// Instrument-specific single-transit noise curve $\sigma_{1\mathrm{tr}}(\lambda)$ in ppm.
fn jwst_bin_error_1tr_ppm(
    instrument: JwstInstrument,
    lambda_um: f64,
    base_noise_ppm: f64,
) -> f64 {
    match instrument {
        JwstInstrument::NirspecPrism => {
            // PRISM sensitivity sweet spot around 1.2-3.5 um; higher noise at blue (<0.8 um) & red (>4.5 um) edges
            let blue_pen = if lambda_um < 0.85 {
                1.0 + 1.8 * ((0.85 - lambda_um) / 0.25).powi(2)
            } else {
                1.0
            };
            let red_pen = if lambda_um > 3.6 {
                1.0 + 0.55 * ((lambda_um - 3.6) / 1.4).powi(2)
            } else {
                1.0
            };
            (base_noise_ppm * blue_pen * red_pen).clamp(15.0, 500.0)
        }
        JwstInstrument::NirspecG395h => {
            // Higher spectral resolution R~600 binned to ~72 points across 2.87-5.14 um
            let red_pen = 1.0 + 0.50 * ((lambda_um - 2.87) / 2.27).powi(2);
            (base_noise_ppm * 0.92 * red_pen).clamp(15.0, 450.0)
        }
        JwstInstrument::MiriLrs => {
            // MIRI LRS thermal background rises steeply beyond 9.5 um
            let thermal = 1.0 + 1.65 * ((lambda_um - 5.0) / 6.5).powi(2);
            (base_noise_ppm * 1.15 * thermal).clamp(20.0, 700.0)
        }
    }
}

/// Generate mock JWST wavelength bin centers & half-widths for the selected instrument.
fn jwst_wavelength_bins(instrument: JwstInstrument) -> Vec<(f64, f64)> {
    let (lam_min, lam_max) = instrument.wave_range_um();
    let n_bins: usize = match instrument {
        JwstInstrument::NirspecPrism => 66,
        JwstInstrument::NirspecG395h => 68,
        JwstInstrument::MiriLrs => 46,
    };
    let mut bins = Vec::with_capacity(n_bins);
    let ln_min = lam_min.ln();
    let ln_max = lam_max.ln();
    for i in 0..n_bins {
        let f0 = i as f64 / n_bins as f64;
        let f1 = (i + 1) as f64 / n_bins as f64;
        let l0 = (ln_min + f0 * (ln_max - ln_min)).exp();
        let l1 = (ln_min + f1 * (ln_max - ln_min)).exp();
        let center = 0.5 * (l0 + l1);
        let half_w = 0.5 * (l1 - l0);
        // NIRSpec G395H physical NRS1/NRS2 detector gap (3.72-3.82 um)
        if instrument == JwstInstrument::NirspecG395h && (3.72..=3.82).contains(&center) {
            continue;
        }
        bins.push((center, half_w));
    }
    bins
}

// ─── Main Radiative Transfer Engine ──────────────────────────────────────────

/// Run the full 1D hydrostatic exoplanet transmission + secondary eclipse forward model
/// and mock JWST simulator.
pub fn analyze_exoplanet_spectrum(req: &ExoplanetSpecRequest) -> ExoplanetSpecResult {
    let t0 = Instant::now();
    let spec = req.preset.spec();

    let r_p_rjup = req.r_p_rjup.filter(|v| v.is_finite()).unwrap_or(spec.r_p_rjup).clamp(0.04, 2.80);
    let m_p_mjup = req.m_p_mjup.filter(|v| v.is_finite()).unwrap_or(spec.m_p_mjup).clamp(0.0005, 15.0);
    let r_star_rsun = req.r_star_rsun.filter(|v| v.is_finite()).unwrap_or(spec.r_star_rsun).clamp(0.08, 3.0);
    let t_star_k = req.t_star_k.filter(|v| v.is_finite()).unwrap_or(spec.t_star_k).clamp(2300.0, 9500.0);
    let t_eq_k = req.t_eq_k.filter(|v| v.is_finite()).unwrap_or(spec.t_eq_k).clamp(150.0, 3200.0);
    let t_int_k = req.t_int_k.filter(|v| v.is_finite()).unwrap_or(spec.t_int_k).clamp(20.0, 600.0);
    let gamma_guillot = req.gamma_guillot.filter(|v| v.is_finite()).unwrap_or(spec.gamma_guillot).clamp(0.08, 6.0);
    let bg_gas = req.background_gas.unwrap_or(spec.background_gas);
    let p_cloud_bar = req
        .p_cloud_bar
        .filter(|v| v.is_finite())
        .unwrap_or_else(|| 10.0_f64.powf(spec.log10_p_cloud_bar))
        .clamp(1.0e-5, 100.0);
    let haze_factor = req.haze_factor.filter(|v| v.is_finite()).unwrap_or(spec.haze_factor).clamp(0.1, 200.0);
    let n_transits = req.n_transits.unwrap_or(spec.default_n_transits).clamp(1, 200);
    let instrument = req.instrument;

    let log10_vmrs: [f64; N_SPECIES] = [
        req.log10_h2o.filter(|v| v.is_finite()).unwrap_or(spec.log10_h2o).clamp(-13.0, -0.3),
        req.log10_co2.filter(|v| v.is_finite()).unwrap_or(spec.log10_co2).clamp(-13.0, -0.3),
        req.log10_ch4.filter(|v| v.is_finite()).unwrap_or(spec.log10_ch4).clamp(-13.0, -0.3),
        req.log10_co.filter(|v| v.is_finite()).unwrap_or(spec.log10_co).clamp(-13.0, -0.3),
        req.log10_so2.filter(|v| v.is_finite()).unwrap_or(spec.log10_so2).clamp(-13.0, -1.0),
        req.log10_nh3.filter(|v| v.is_finite()).unwrap_or(spec.log10_nh3).clamp(-13.0, -1.0),
        req.log10_o3.filter(|v| v.is_finite()).unwrap_or(spec.log10_o3).clamp(-13.0, -1.0),
        req.log10_na.filter(|v| v.is_finite()).unwrap_or(spec.log10_na).clamp(-13.0, -2.0),
        req.log10_k.filter(|v| v.is_finite()).unwrap_or(spec.log10_k).clamp(-13.0, -2.0),
    ];

    let (mu_amu, vmrs, bg_vmr) = compute_mean_molecular_weight(bg_gas, &log10_vmrs);
    let g_ref_cgs = surface_gravity_cgs(m_p_mjup, r_p_rjup);
    let scale_height_eq_km = pressure_scale_height_km(t_eq_k, mu_amu, g_ref_cgs);

    let r_p_cm = r_p_rjup * R_JUP_CM;
    let m_p_g = m_p_mjup * M_JUP_G;
    let r_star_cm = r_star_rsun * R_SUN_CM;
    let baseline_transit_ppm = 1.0e6 * (r_p_cm / r_star_cm).powi(2);
    let scale_height_signal_ppm = 2.0 * baseline_transit_ppm * ((scale_height_eq_km * 1.0e5) / r_p_cm);

    // 1. Build 60-layer Guillot (2010) T(P) profile & hydrostatic altitude grid
    let ln_p_top = P_TOP_BAR.ln();
    let ln_p_bot = P_BOT_BAR.ln();
    let kappa_ir = 0.01_f64; // cm^2 / g (Guillot 2010 canonical IR opacity)
    let guillot_cache = GuillotProfileCache::new(t_eq_k, t_int_k, gamma_guillot);
    let tau_ir_scale = kappa_ir * BAR_TO_CGS / g_ref_cgs;
    let d_ln_p_grid = (ln_p_bot - ln_p_top) / (N_PRESSURE_LAYERS - 1) as f64;

    let mut p_bar = [0.0_f64; N_PRESSURE_LAYERS];
    let mut ln_p_bar = [0.0_f64; N_PRESSURE_LAYERS];
    let mut t_k = [0.0_f64; N_PRESSURE_LAYERS];
    let mut tau_ir = [0.0_f64; N_PRESSURE_LAYERS];

    for k in 0..N_PRESSURE_LAYERS {
        let lnp = ln_p_top + (k as f64) * d_ln_p_grid;
        let pb = lnp.exp();
        let tau = pb * tau_ir_scale;
        ln_p_bar[k] = lnp;
        p_bar[k] = pb;
        tau_ir[k] = tau;
        t_k[k] = guillot_cache.eval(tau);
    }

    // Find layer index closest to P_REF_BAR = 0.1 bar for hydrostatic anchor r(P_ref) = R_p
    let ln_p_ref = P_REF_BAR.ln();
    let ref_idx = ln_p_bar
        .iter()
        .enumerate()
        .min_by(|(_, a), (_, b)| (*a - ln_p_ref).abs().total_cmp(&(*b - ln_p_ref).abs()))
        .map(|(i, _)| i)
        .unwrap_or(N_PRESSURE_LAYERS / 2);

    let mut r_cm = [r_p_cm; N_PRESSURE_LAYERS];
    let gm_cgs = G_CGS * m_p_g;
    let h_pref = (0.5 * K_B_CGS * d_ln_p_grid) / (mu_amu * M_P_CGS);
    let min_g_up = 0.15 * g_ref_cgs;
    let r_cap_up = r_p_cm * 1.90;
    let r_cap_dn = r_p_cm * 0.65;
    // Integrate upward (decreasing index, decreasing P -> increasing r)
    for k in (0..ref_idx).rev() {
        let r_prev = r_cm[k + 1];
        let g_loc = (gm_cgs / (r_prev * r_prev)).max(min_g_up);
        let dh = h_pref * (t_k[k] + t_k[k + 1]) / g_loc;
        // Cap atmospheric radial inflation at 1.9 R_p to remain gravitationally bound
        r_cm[k] = (r_prev + dh).min(r_cap_up);
    }
    // Integrate downward (increasing index, increasing P -> decreasing r)
    for k in (ref_idx + 1)..N_PRESSURE_LAYERS {
        let r_prev = r_cm[k - 1];
        let g_loc = gm_cgs / (r_prev * r_prev);
        let dh = h_pref * (t_k[k] + t_k[k - 1]) / g_loc;
        r_cm[k] = (r_prev - dh).max(r_cap_dn);
    }

    // Ensure strictly decreasing radius with index for exact chord geometry
    for k in 1..N_PRESSURE_LAYERS {
        if r_cm[k] >= r_cm[k - 1] {
            r_cm[k] = r_cm[k - 1] - 1.0e2;
        }
    }

    let inv_r_jup_cm = 1.0 / R_JUP_CM;
    let mut tp_profile = Vec::with_capacity(N_PRESSURE_LAYERS);
    for k in 0..N_PRESSURE_LAYERS {
        let g_loc = gm_cgs / (r_cm[k] * r_cm[k]);
        tp_profile.push(TpLayerPoint {
            pressure_bar: p_bar[k],
            temperature_k: t_k[k],
            altitude_km: (r_cm[k] - r_p_cm) * 1.0e-5,
            radius_rjup: r_cm[k] * inv_r_jup_cm,
            scale_height_km: pressure_scale_height_km(t_k[k], mu_amu, g_loc),
            tau_ir: tau_ir[k],
        });
    }

    // Detect stratospheric thermal inversion: upper atmosphere (P ~ 1e-4 bar) hotter than 0.1 bar
    let has_thermal_inversion = t_k[10] > t_k[ref_idx] + 15.0;

    // 2. Precompute exact spherical-shell chord-length matrix ds[m][j] for m = 1..N, j = 0..m
    //    For impact parameter b_m = r_cm[m], the half-chord across shell [r_cm[j], r_cm[j+1]] is:
    //    ds = sqrt(r_j^2 - b_m^2) - sqrt(r_{j+1}^2 - b_m^2)
    //    Carry s_prev across j so each sqrt is evaluated once instead of twice.
    let mut r_cm_sq = [0.0_f64; N_PRESSURE_LAYERS];
    for k in 0..N_PRESSURE_LAYERS {
        r_cm_sq[k] = r_cm[k] * r_cm[k];
    }
    let mut chord_ds = vec![0.0_f64; N_PRESSURE_LAYERS * N_PRESSURE_LAYERS];
    for m in 1..N_PRESSURE_LAYERS {
        let b2 = r_cm_sq[m];
        let row = m * N_PRESSURE_LAYERS;
        let mut s0 = (r_cm_sq[0] - b2).max(0.0).sqrt();
        for j in 0..m {
            let s1 = if j + 1 == m {
                0.0
            } else {
                (r_cm_sq[j + 1] - b2).max(0.0).sqrt()
            };
            chord_ds[row + j] = (s0 - s1).max(0.0);
            s0 = s1;
        }
    }

    // Layer number density n(k) (cm^-3), H2 density, and cloud-deck extinction kappa_cloud(k)
    let mut n_tot = [0.0_f64; N_PRESSURE_LAYERS];
    let mut n_h2 = [0.0_f64; N_PRESSURE_LAYERS];
    let mut kappa_cloud = [0.0_f64; N_PRESSURE_LAYERS];
    let h2_frac = if bg_gas == BackgroundGas::H2He {
        0.85 * bg_vmr
    } else {
        0.0
    };
    let ln_p_cloud = p_cloud_bar.ln();
    const INV_012: f64 = 1.0 / 0.12;
    const BAR_OVER_KB: f64 = BAR_TO_CGS / K_B_CGS;
    for k in 0..N_PRESSURE_LAYERS {
        n_tot[k] = (p_bar[k] * BAR_OVER_KB) / t_k[k];
        n_h2[k] = n_tot[k] * h2_frac;
        // Smooth grey cloud deck transition over 0.12 ln-pressure width around P_cloud
        let z_cl = (ln_p_bar[k] - ln_p_cloud) * INV_012;
        let sigmoid = 1.0 / (1.0 + (-z_cl.clamp(-30.0, 30.0)).exp());
        // Opaque grey extinction ~ 1e-4 cm^-1 guarantees tau >> 10 over any chord below P_cloud
        kappa_cloud[k] = 1.0e-4 * sigmoid;
    }

    // Helper: compute slant-path optical depth tau[0..N_P] from layer extinction profile kappa[0..N_P].
    // Because tau is strictly linear in kappa, we compute tau_cont and per-species tau_sp once per
    // wavelength and form tau_full, tau_iso, and tau_loo in O(N_P) additions.
    let r_bot_2 = r_cm[N_PRESSURE_LAYERS - 1] * r_cm[N_PRESSURE_LAYERS - 1];
    let inv_r_star_2_ppm = 1.0e6 / (r_star_cm * r_star_cm);

    // Precompute exact trapezoidal limb weights w_m so sum_{m=0..N-2} (a_m r_m + a_{m+1} r_{m+1})(r_m - r_{m+1})
    // collapses to a single pass sum_{m=1..N-1} limb_weights[m] * atten(tau[m]) with a_0 = 0.
    let mut limb_weights = [0.0_f64; N_PRESSURE_LAYERS];
    for m in 1..(N_PRESSURE_LAYERS - 1) {
        limb_weights[m] = r_cm[m] * (r_cm[m - 1] - r_cm[m + 1]);
    }
    limb_weights[N_PRESSURE_LAYERS - 1] =
        r_cm[N_PRESSURE_LAYERS - 1] * (r_cm[N_PRESSURE_LAYERS - 2] - r_cm[N_PRESSURE_LAYERS - 1]);

    // Precompute vertical half-layer thicknesses and midpoint temperatures for secondary eclipse
    let mut dz_half = [0.0_f64; N_PRESSURE_LAYERS];
    let mut t_mid_layer = [0.0_f64; N_PRESSURE_LAYERS];
    for k in 1..N_PRESSURE_LAYERS {
        dz_half[k] = 0.5 * (r_cm[k - 1] - r_cm[k]).max(0.0);
        t_mid_layer[k - 1] = 0.5 * (t_k[k - 1] + t_k[k]);
    }

    let compute_chord_tau = |kappa: &[f64; N_PRESSURE_LAYERS]| -> [f64; N_PRESSURE_LAYERS] {
        let mut tau = [0.0_f64; N_PRESSURE_LAYERS];
        for (m, tau_slot) in tau.iter_mut().enumerate().skip(1) {
            let row = m * N_PRESSURE_LAYERS;
            let mut sum = 0.0_f64;
            for j in 0..m {
                // Note: factor of 2 for both sides of limb cancels with 0.5 for trapezoidal average -> 1.0!
                sum += (kappa[j] + kappa[j + 1]) * chord_ds[row + j];
            }
            *tau_slot = sum;
        }
        tau
    };

    let transit_depth_from_tau = |tau: &[f64; N_PRESSURE_LAYERS]| -> (f64, f64) {
        let mut r_eff_2 = r_bot_2;
        for m in 1..N_PRESSURE_LAYERS {
            let t = tau[m];
            let atten = if t > 40.0 { 1.0 } else { 1.0 - (-t).exp() };
            r_eff_2 += limb_weights[m] * atten;
        }
        let depth_ppm = r_eff_2 * inv_r_star_2_ppm;
        let r_eff_rjup = r_eff_2.max(0.0).sqrt() / R_JUP_CM;
        (depth_ppm, r_eff_rjup)
    };

    // 3. Evaluate 260 log-spaced wavelengths across [0.5, 12.0] um
    let ln_l_min = LAMBDA_MIN_UM.ln();
    let ln_l_max = LAMBDA_MAX_UM.ln();
    let mut wavelengths = Vec::with_capacity(N_WAVELENGTH_BINS);
    for w in 0..N_WAVELENGTH_BINS {
        let frac = w as f64 / (N_WAVELENGTH_BINS - 1) as f64;
        wavelengths.push((ln_l_min + frac * (ln_l_max - ln_l_min)).exp());
    }

    let mut spectrum = Vec::with_capacity(N_WAVELENGTH_BINS);
    let mut isolated_depths: Vec<Vec<f64>> = (0..N_SPECIES)
        .map(|_| Vec::with_capacity(N_WAVELENGTH_BINS))
        .collect();
    let mut leave_out_depths: Vec<Vec<f64>> = (0..N_SPECIES)
        .map(|_| Vec::with_capacity(N_WAVELENGTH_BINS))
        .collect();

    let sigma_ray_ref = bg_gas.rayleigh_sigma_0p35_cm2();
    let inv_mu_hem = 3.0_f64.sqrt(); // 1 / mu_hem for two-stream hemispheric cosine

    // When CO2 is the bulk filler gas, include bg_vmr in the total CO2 VMR for
    // molecular opacity, matching compute_mean_molecular_weight.
    let mut opacity_vmrs = vmrs;
    if bg_gas == BackgroundGas::Co2 {
        opacity_vmrs[GasSpecies::CO2 as usize] += bg_vmr;
    }

    // Precompute wavelength-invariant per-layer opacity, alkali, & CIA factors once (60 layers instead of 260x60x9).
    let mut layer_params = [LayerCrossSectionParams {
        p_broad: 1.0,
        rot_width_scale: 1.0,
        t_amp: 1.0,
    }; N_PRESSURE_LAYERS];
    let mut precomp_alkali = [PrecompAlkali::new(1.0); N_PRESSURE_LAYERS];
    let mut cia_layer_coeff = [0.0_f64; N_PRESSURE_LAYERS];
    for k in 0..N_PRESSURE_LAYERS {
        let lp = LayerCrossSectionParams::new(p_bar[k], t_k[k]);
        layer_params[k] = lp;
        precomp_alkali[k] = PrecompAlkali::new(lp.p_broad);
        if n_h2[k] > 0.0 {
            let t_fac = (t_k[k] * 1.0e-3).clamp(0.2, 3.0).powf(0.35);
            cia_layer_coeff[k] = n_h2[k] * n_h2[k] * t_fac;
        }
    }

    // Precompute band parameters for each active molecular species across all 60 layers.
    let mut precomp_bands: Vec<Vec<Vec<PrecompMolBand>>> = Vec::with_capacity(N_SPECIES);
    for (s_idx, &sp) in GasSpecies::ALL.iter().enumerate() {
        let bands = species_bands(sp);
        if opacity_vmrs[s_idx] > 1.0e-13 && !bands.is_empty() {
            let mut per_layer = Vec::with_capacity(N_PRESSURE_LAYERS);
            for lp in &layer_params {
                let mut lb = Vec::with_capacity(bands.len());
                for b in bands {
                    lb.push(PrecompMolBand::new(b, lp));
                }
                per_layer.push(lb);
            }
            precomp_bands.push(per_layer);
        } else {
            precomp_bands.push(Vec::new());
        }
    }

    for &lam in &wavelengths {
        let sigma_ray = haze_factor * sigma_ray_ref * (0.35 / lam).powi(4);
        let cia_wave = if h2_frac > 0.0 {
            cia_wave_factor(lam)
        } else {
            0.0
        };
        let nu = 1.0e4 / lam.max(0.1);

        let mut kappa_cont = [0.0_f64; N_PRESSURE_LAYERS];
        let mut kappa_sp = [[0.0_f64; N_PRESSURE_LAYERS]; N_SPECIES];
        let mut kappa_full = [0.0_f64; N_PRESSURE_LAYERS];

        for k in 0..N_PRESSURE_LAYERS {
            let n_k = n_tot[k];
            let k_cont = n_k * sigma_ray
                + cia_layer_coeff[k] * cia_wave
                + kappa_cloud[k];
            kappa_cont[k] = k_cont;
            let mut k_sum = k_cont;
            let alk = &precomp_alkali[k];
            for (s_idx, &sp) in GasSpecies::ALL.iter().enumerate() {
                let vmr = opacity_vmrs[s_idx];
                if vmr > 1.0e-13 {
                    let sigma = match sp {
                        GasSpecies::Na => alk.eval_na(nu),
                        GasSpecies::K => alk.eval_k(nu),
                        _ => {
                            let mut total = 0.0_f64;
                            for pb in &precomp_bands[s_idx][k] {
                                total += pb.eval(nu);
                            }
                            total
                        }
                    };
                    let ks = n_k * vmr * sigma;
                    kappa_sp[s_idx][k] = ks;
                    k_sum += ks;
                }
            }
            kappa_full[k] = k_sum;
        }

        let tau_cont = compute_chord_tau(&kappa_cont);
        let mut tau_sp = [[0.0_f64; N_PRESSURE_LAYERS]; N_SPECIES];
        let mut tau_full = tau_cont;
        for s_idx in 0..N_SPECIES {
            if opacity_vmrs[s_idx] > 1.0e-13 {
                let ts = compute_chord_tau(&kappa_sp[s_idx]);
                for m in 1..N_PRESSURE_LAYERS {
                    tau_full[m] += ts[m];
                }
                tau_sp[s_idx] = ts;
            }
        }

        let (depth_full, r_eff_rjup) = transit_depth_from_tau(&tau_full);
        let (depth_cont, _) = transit_depth_from_tau(&tau_cont);

        // Per-species isolated & leave-one-out transit depths via fused single-pass limb sums
        for s_idx in 0..N_SPECIES {
            if opacity_vmrs[s_idx] <= 1.0e-12 {
                isolated_depths[s_idx].push(depth_cont);
                leave_out_depths[s_idx].push(depth_full);
                continue;
            }
            let ts = &tau_sp[s_idx];
            let mut r2_iso = r_bot_2;
            let mut r2_loo = r_bot_2;
            for m in 1..N_PRESSURE_LAYERS {
                let w_m = limb_weights[m];
                let t_iso = tau_cont[m] + ts[m];
                let a_iso = if t_iso > 40.0 { 1.0 } else { 1.0 - (-t_iso).exp() };
                r2_iso += w_m * a_iso;

                let t_loo = (tau_full[m] - ts[m]).max(0.0);
                let a_loo = if t_loo > 40.0 { 1.0 } else { 1.0 - (-t_loo).exp() };
                r2_loo += w_m * a_loo;
            }
            isolated_depths[s_idx].push(r2_iso * inv_r_star_2_ppm);
            leave_out_depths[s_idx].push(r2_loo * inv_r_star_2_ppm);
        }

        // Secondary eclipse thermal emission (two-stream quadrature with hoisted Planck & carried transmittance)
        let mut tau_v = [0.0_f64; N_PRESSURE_LAYERS];
        for k in 1..N_PRESSURE_LAYERS {
            tau_v[k] = tau_v[k - 1] + (kappa_full[k - 1] + kappa_full[k]) * dz_half[k];
        }

        let planck_w = PlanckWaveCache::new(lam);
        let mut emergent_i = 0.0_f64;
        let mut photosphere_p = p_bar[N_PRESSURE_LAYERS - 1];
        let mut found_phot = false;
        let mut w0 = 1.0_f64; // exp(-tau_v[0] / mu_hem) = exp(0) = 1
        for k in 0..(N_PRESSURE_LAYERS - 1) {
            if !found_phot && tau_v[k + 1] >= (2.0 / 3.0) {
                let frac = ((2.0 / 3.0) - tau_v[k]) / (tau_v[k + 1] - tau_v[k]).max(1.0e-12);
                photosphere_p = (ln_p_bar[k]
                    + frac.clamp(0.0, 1.0) * (ln_p_bar[k + 1] - ln_p_bar[k]))
                .exp();
                found_phot = true;
            }
            let t1_v = tau_v[k + 1] * inv_mu_hem;
            let w1 = if t1_v > 60.0 { 0.0 } else { (-t1_v).exp() };
            let weight = (w0 - w1).max(0.0);
            if weight > 0.0 {
                emergent_i += planck_w.b_lambda(t_mid_layer[k]) * weight;
            }
            w0 = w1;
        }
        if w0 > 0.0 {
            emergent_i += planck_w.b_lambda(t_k[N_PRESSURE_LAYERS - 1]) * w0;
        }

        let b_star = planck_w.b_lambda(t_star_k).max(1.0e-30);
        let eclipse_ppm = (baseline_transit_ppm * (emergent_i / b_star)).max(0.0);
        let tb_k = planck_w.brightness_temp_k(emergent_i);

        spectrum.push(SpectralPoint {
            wavelength_um: lam,
            transit_depth_ppm: depth_full,
            continuum_depth_ppm: depth_cont,
            eclipse_depth_ppm: eclipse_ppm,
            brightness_temp_k: tb_k,
            photosphere_p_bar: photosphere_p,
            r_eff_rjup,
        });
    }

    // 4. Mock JWST Instrument Simulator & Per-Molecule Detection Significance
    let full_depth_arr: Vec<f64> = spectrum.iter().map(|p| p.transit_depth_ppm).collect();
    let eclipse_arr: Vec<f64> = spectrum.iter().map(|p| p.eclipse_depth_ppm).collect();

    // Scale base photon noise smoothly with host star temperature relative to preset baseline
    let star_brightness_fac = (spec.t_star_k / t_star_k).powf(0.45).clamp(0.55, 1.9);
    let base_noise_1tr = spec.noise_scale_ppm * star_brightness_fac;

    let bins = jwst_wavelength_bins(instrument);
    let seed = req.seed.unwrap_or_else(|| {
        let mut h = 0x58B0_2026_u64;
        for b in spec.id.bytes() {
            h = h.wrapping_mul(131).wrapping_add(b as u64);
        }
        h ^ ((instrument as u64 + 1) * 0x9E37_79B9)
    });
    let mut rng = SplitMix64::new(seed);
    let sqrt_ntr = (n_transits as f64).sqrt();

    let mut jwst_mock_points = Vec::with_capacity(bins.len());
    let mut chi2_sum = 0.0_f64;

    // Accumulate single-transit delta-chi^2 per species across the instrument bandpass
    let mut delta_chi2_1tr = [0.0_f64; N_SPECIES];

    let inv_sqrt_ntr = 1.0 / sqrt_ntr;
    for &(lam_c, half_w) in &bins {
        let bracket = interp_bracket(&wavelengths, lam_c);
        let model_d = eval_interp_bracket(&full_depth_arr, bracket);
        let model_e = eval_interp_bracket(&eclipse_arr, bracket);
        let err_1tr = jwst_bin_error_1tr_ppm(instrument, lam_c, base_noise_1tr);
        let err_ppm = err_1tr * inv_sqrt_ntr;
        let noise = rng.next_normal() * err_ppm;
        let obs_d = model_d + noise;
        let resid_ppm = obs_d - model_d;
        let resid_sig = resid_ppm / err_ppm.max(1e-6);
        chi2_sum += resid_sig * resid_sig;

        // Eclipse noise is ~1.15x transmission noise due to star+planet out-of-eclipse photon budget
        let ecl_err_ppm = (err_ppm * 1.15).max(5.0);
        let obs_e = (model_e + rng.next_normal() * ecl_err_ppm).max(0.0);

        jwst_mock_points.push(MockJwstDataPoint {
            wavelength_um: lam_c,
            half_width_um: half_w,
            model_depth_ppm: model_d,
            observed_depth_ppm: obs_d,
            error_ppm: err_ppm,
            residual_ppm: resid_ppm,
            residual_sigma: resid_sig,
            model_eclipse_ppm: model_e,
            observed_eclipse_ppm: obs_e,
            eclipse_error_ppm: ecl_err_ppm,
        });

        let inv_err_1tr = 1.0 / err_1tr;
        for s_idx in 0..N_SPECIES {
            let d_loo = eval_interp_bracket(&leave_out_depths[s_idx], bracket);
            let z_diff = (model_d - d_loo) * inv_err_1tr;
            delta_chi2_1tr[s_idx] += z_diff * z_diff;
        }
    }

    let chi2_reduced = if jwst_mock_points.is_empty() {
        1.0
    } else {
        chi2_sum / jwst_mock_points.len() as f64
    };

    // 5. Build Per-Species Breakdown & Multi-Transit S/N Curves
    let mut species_breakdown = Vec::with_capacity(N_SPECIES);
    let mut sigma_1tr_arr = [0.0_f64; N_SPECIES];

    for (s_idx, (sp, iso_depth)) in GasSpecies::ALL
        .iter()
        .zip(isolated_depths)
        .enumerate()
    {
        let sig_1tr = delta_chi2_1tr[s_idx].sqrt();
        sigma_1tr_arr[s_idx] = sig_1tr;
        let sig_ntr = sig_1tr * sqrt_ntr;
        let transits_for_5sigma = if sig_1tr > 0.05 {
            (5.0 / sig_1tr).powi(2).min(999.0)
        } else {
            999.0
        };
        let mut excess = Vec::with_capacity(N_WAVELENGTH_BINS);
        let mut peak_feat = 0.0_f64;
        for w in 0..N_WAVELENGTH_BINS {
            let ex = (iso_depth[w] - spectrum[w].continuum_depth_ppm).max(0.0);
            if ex > peak_feat {
                peak_feat = ex;
            }
            excess.push(ex);
        }
        species_breakdown.push(SpeciesBreakdownCurve {
            species_id: sp.id().into(),
            label: sp.label().into(),
            formula_unicode: sp.formula_unicode().into(),
            log10_vmr: opacity_vmrs[s_idx].max(1.0e-14).log10(),
            flagship_band_um: sp.flagship_band_um(),
            peak_feature_ppm: peak_feat,
            detection_sigma: sig_ntr,
            detection_sigma_1tr: sig_1tr,
            transits_for_5sigma,
            role_note: sp.role_note().into(),
            isolated_depth_ppm: iso_depth,
            excess_ppm: excess,
        });
    }

    let transit_grid: &[u32] = &[1, 2, 3, 5, 8, 10, 15, 20, 30, 40, 50];
    let transit_sn_curves: Vec<TransitSnPoint> = transit_grid
        .iter()
        .map(|&nt| {
            let sf = (nt as f64).sqrt();
            TransitSnPoint {
                n_transits: nt,
                sigma_h2o: sigma_1tr_arr[GasSpecies::H2O as usize] * sf,
                sigma_co2: sigma_1tr_arr[GasSpecies::CO2 as usize] * sf,
                sigma_ch4: sigma_1tr_arr[GasSpecies::CH4 as usize] * sf,
                sigma_so2: sigma_1tr_arr[GasSpecies::SO2 as usize] * sf,
                sigma_o3: sigma_1tr_arr[GasSpecies::O3 as usize] * sf,
                sigma_co: sigma_1tr_arr[GasSpecies::CO as usize] * sf,
                sigma_nh3: sigma_1tr_arr[GasSpecies::NH3 as usize] * sf,
            }
        })
        .collect();

    // Summary metrics over the instrument bandpass (single allocation-free pass)
    let (w_min, w_max) = instrument.wave_range_um();
    let mut d_min = f64::INFINITY;
    let mut d_max = f64::NEG_INFINITY;
    let mut ecl_sum = 0.0_f64;
    let mut ecl_peak = 0.0_f64;
    let mut tb_sum = 0.0_f64;
    let mut in_band_count = 0usize;
    for p in &spectrum {
        if p.wavelength_um >= w_min && p.wavelength_um <= w_max {
            if p.transit_depth_ppm < d_min {
                d_min = p.transit_depth_ppm;
            }
            if p.transit_depth_ppm > d_max {
                d_max = p.transit_depth_ppm;
            }
            ecl_sum += p.eclipse_depth_ppm;
            if p.eclipse_depth_ppm > ecl_peak {
                ecl_peak = p.eclipse_depth_ppm;
            }
            tb_sum += p.brightness_temp_k;
            in_band_count += 1;
        }
    }
    if in_band_count == 0 {
        for p in &spectrum {
            if p.transit_depth_ppm < d_min {
                d_min = p.transit_depth_ppm;
            }
            if p.transit_depth_ppm > d_max {
                d_max = p.transit_depth_ppm;
            }
            ecl_sum += p.eclipse_depth_ppm;
            if p.eclipse_depth_ppm > ecl_peak {
                ecl_peak = p.eclipse_depth_ppm;
            }
            tb_sum += p.brightness_temp_k;
            in_band_count += 1;
        }
    }
    let count_f = in_band_count.max(1) as f64;

    ExoplanetSpecResult {
        preset_id: spec.id,
        preset_name: spec.name,
        planet_class: spec.planet_class,
        program: spec.program,
        instrument_id: instrument.id().into(),
        instrument_label: instrument.label().into(),
        instrument_min_um: w_min,
        instrument_max_um: w_max,
        r_p_rjup,
        r_p_rearth: r_p_rjup * (R_JUP_CM / R_EARTH_CM),
        m_p_mjup,
        m_p_mearth: m_p_mjup * (M_JUP_G / M_EARTH_G),
        r_star_rsun,
        t_star_k,
        t_eq_k,
        t_int_k,
        gamma_guillot,
        has_thermal_inversion,
        background_gas_id: bg_gas.id().into(),
        background_gas_label: bg_gas.label().into(),
        surface_gravity_ms2: g_ref_cgs * 0.01,
        mean_mol_weight_amu: mu_amu,
        scale_height_km: scale_height_eq_km,
        scale_height_signal_ppm,
        baseline_transit_ppm,
        transit_amplitude_ppm: (d_max - d_min).max(0.0),
        mean_eclipse_ppm: ecl_sum / count_f,
        peak_eclipse_ppm: ecl_peak,
        mean_brightness_temp_k: tb_sum / count_f,
        p_cloud_bar,
        haze_factor,
        n_transits,
        chi2_reduced,
        tp_profile,
        spectrum,
        species_breakdown,
        jwst_mock_points,
        transit_sn_curves,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

// ─── Curated JWST Benchmarks & Verified ADS BibTeX ───────────────────────────

pub fn exoplanet_bibtex_refs() -> Vec<ExoplanetBibtexRef> {
    vec![
        ExoplanetBibtexRef {
            key: "Guillot2010".into(),
            label: "Guillot (2010) — Analytical 2-Stream Irradiated T(P) Profile".into(),
            bibtex: "@ARTICLE{2010A&A...520A..27G,\n  author = {{Guillot}, Tristan},\n  title = \"{On the radiative equilibrium of irradiated planetary atmospheres}\",\n  journal = {\\aap},\n  year = 2010,\n  volume = {520},\n  eid = {A27},\n  pages = {A27},\n  doi = {10.1051/0004-6361/200913396}\n}".into(),
        },
        ExoplanetBibtexRef {
            key: "SeagerSasselov2000".into(),
            label: "Seager & Sasselov (2000) — Theoretical Transmission Spectra of Hot Jupiters".into(),
            bibtex: "@ARTICLE{2000ApJ...537..916S,\n  author = {{Seager}, S. and {Sasselov}, D.~D.},\n  title = \"{Theoretical Transmission Spectra during Extrasolar Giant Planet Transits}\",\n  journal = {\\apj},\n  year = 2000,\n  volume = {537},\n  number = {2},\n  pages = {916-921},\n  doi = {10.1086/309088}\n}".into(),
        },
        ExoplanetBibtexRef {
            key: "JWST_ERS_CO2_2023".into(),
            label: "JWST ERS Team (2023) — Identification of Carbon Dioxide in WASP-39b".into(),
            bibtex: "@ARTICLE{2023Natur.614..649J,\n  author = {{JWST Transiting Exoplanet Community Early Release Science Team}},\n  title = \"{Identification of carbon dioxide in an exoplanet atmosphere}\",\n  journal = {\\nat},\n  year = 2023,\n  volume = {614},\n  number = {7949},\n  pages = {649-652},\n  doi = {10.1038/s41586-022-05269-w}\n}".into(),
        },
        ExoplanetBibtexRef {
            key: "Rustamkulov2023".into(),
            label: "Rustamkulov et al. (2023) — WASP-39b NIRSpec PRISM 0.5-5.5 um Spectrum".into(),
            bibtex: "@ARTICLE{2023Natur.614..659R,\n  author = {{Rustamkulov}, Zafar and {Sing}, David K. and {Mukherjee}, Sagnick and others},\n  title = \"{Early Release Science of the exoplanet WASP-39b with JWST NIRSpec PRISM}\",\n  journal = {\\nat},\n  year = 2023,\n  volume = {614},\n  number = {7949},\n  pages = {659-663},\n  doi = {10.1038/s41586-022-05677-y}\n}".into(),
        },
        ExoplanetBibtexRef {
            key: "Alderson2023".into(),
            label: "Alderson et al. (2023) — WASP-39b NIRSpec G395H CO2 & Photochemical SO2".into(),
            bibtex: "@ARTICLE{2023Natur.614..664A,\n  author = {{Alderson}, Lili and {Wakeford}, Hannah R. and {Alam}, Munazza K. and others},\n  title = \"{Early Release Science of the exoplanet WASP-39b with JWST NIRSpec G395H}\",\n  journal = {\\nat},\n  year = 2023,\n  volume = {614},\n  number = {7949},\n  pages = {664-669},\n  doi = {10.1038/s41586-022-05591-3}\n}".into(),
        },
        ExoplanetBibtexRef {
            key: "Madhusudhan2023".into(),
            label: "Madhusudhan et al. (2023) — Carbon-Bearing Molecules in Hycean K2-18b".into(),
            bibtex: "@ARTICLE{2023ApJ...956L..13M,\n  author = {{Madhusudhan}, Nikku and {Sarkar}, Subhajit and {Constantinou}, Savvas and others},\n  title = \"{Carbon-bearing Molecules in a Possible Hycean Atmosphere}\",\n  journal = {\\apjl},\n  year = 2023,\n  volume = {956},\n  number = {1},\n  eid = {L13},\n  pages = {L13},\n  doi = {10.3847/2041-8213/acf577}\n}".into(),
        },
    ]
}

pub fn get_exoplanet_benchmarks() -> ExoplanetBenchmarksBundle {
    let presets: Vec<ExoplanetPresetSpec> = ExoplanetPreset::ALL.iter().map(|p| p.spec()).collect();
    let benchmarks = vec![
        ExoplanetObsBenchmark {
            planet_name: "WASP-39b".into(),
            preset_id: "wasp39b".into(),
            instrument: "NIRSpec PRISM + G395H".into(),
            r_p_label: "1.28 R_Jup".into(),
            t_eq_k: 1116.0,
            scale_height_km: 905.0,
            key_detections: "H2O, CO2 (4.3 um), SO2 (4.05 um), CO, Na".into(),
            flagship_sigma: "CO2 26 sigma | SO2 4.8 sigma".into(),
            citation: "Rustamkulov+23; Alderson+23".into(),
        },
        ExoplanetObsBenchmark {
            planet_name: "K2-18b".into(),
            preset_id: "k2_18b".into(),
            instrument: "NIRISS SOSS + NIRSpec G395H".into(),
            r_p_label: "2.61 R_Earth".into(),
            t_eq_k: 255.0,
            scale_height_km: 65.0,
            key_detections: "CH4 (1.7, 2.3, 3.3 um), CO2 (4.3 um), no NH3".into(),
            flagship_sigma: "CH4 5 sigma | CO2 3-5 sigma".into(),
            citation: "Madhusudhan+23".into(),
        },
        ExoplanetObsBenchmark {
            planet_name: "TRAPPIST-1e".into(),
            preset_id: "trappist1e".into(),
            instrument: "NIRSpec PRISM / MIRI LRS".into(),
            r_p_label: "0.92 R_Earth".into(),
            t_eq_k: 251.0,
            scale_height_km: 9.2,
            key_detections: "High-mu N2/CO2/CH4/O3 biosignature target".into(),
            flagship_sigma: "15-30 transits for 5 sigma".into(),
            citation: "Lustig-Yaeger+19; GO 6456".into(),
        },
        ExoplanetObsBenchmark {
            planet_name: "HD 209458b".into(),
            preset_id: "hd209458b".into(),
            instrument: "HST + JWST NIRCam F322W2/F444W".into(),
            r_p_label: "1.36 R_Jup".into(),
            t_eq_k: 1450.0,
            scale_height_km: 561.0,
            key_detections: "H2O, CO2, CO, Na D wings, low CH4".into(),
            flagship_sigma: "H2O >15 sigma | CO2 7 sigma".into(),
            citation: "Sing+16; Xue+24".into(),
        },
        ExoplanetObsBenchmark {
            planet_name: "WASP-96b".into(),
            preset_id: "wasp96b".into(),
            instrument: "JWST ERO NIRISS SOSS + VLT".into(),
            r_p_label: "1.20 R_Jup".into(),
            t_eq_k: 1285.0,
            scale_height_km: 615.0,
            key_detections: "Clear-sky H2O bands, broad Na/K wings".into(),
            flagship_sigma: "H2O >20 sigma | Na 10 sigma".into(),
            citation: "Nikolov+18; Radica+23".into(),
        },
    ];

    ExoplanetBenchmarksBundle {
        presets,
        benchmarks,
        bibtex_refs: exoplanet_bibtex_refs(),
    }
}

// ─── Publication Exporters (CSV, ApJ deluxetable*, ADS BibTeX) ───────────────

pub fn format_exoplanet_csv(res: &ExoplanetSpecResult) -> String {
    let mut out = String::with_capacity(20_000);
    out.push_str("# Cosmic Gas Studio Wave 58B Exoplanet Atmospheric Spectroscopy\n");
    let _ = writeln!(
        out,
        "# Planet: {} | Instrument: {} | Teq={:.1} K | mu={:.2} amu | H={:.1} km | P_cloud={:.4} bar | N_tr={}",
        res.preset_name,
        res.instrument_label,
        res.t_eq_k,
        res.mean_mol_weight_amu,
        res.scale_height_km,
        res.p_cloud_bar,
        res.n_transits
    );
    out.push_str("wavelength_um,transit_depth_ppm,continuum_depth_ppm,eclipse_depth_ppm,brightness_temp_k,photosphere_p_bar,r_eff_rjup\n");
    for p in &res.spectrum {
        let _ = writeln!(
            out,
            "{:.6},{:.3},{:.3},{:.3},{:.2},{:.6e},{:.6}",
            p.wavelength_um,
            p.transit_depth_ppm,
            p.continuum_depth_ppm,
            p.eclipse_depth_ppm,
            p.brightness_temp_k,
            p.photosphere_p_bar,
            p.r_eff_rjup
        );
    }
    out
}

pub fn format_exoplanet_apj_latex(res: &ExoplanetSpecResult) -> String {
    let mut out = String::with_capacity(4096);
    out.push_str("\\begin{deluxetable*}{lcccccc}\n");
    out.push_str("\\tablecaption{Exoplanet Atmospheric Spectroscopy \\& JWST Detection Summary for ");
    out.push_str(&res.preset_name.replace('_', "\\_"));
    out.push_str("\\label{tab:exoplanet_spec}}\n");
    out.push_str("\\tablehead{\n");
    let _ = writeln!(
        out,
        "  \\colhead{{Species}} & \\colhead{{$\\log_{{10}} X_i$}} & \\colhead{{$\\lambda_{{\\rm band}}$ ($\\mu$m)}} & \\colhead{{Peak $\\Delta D$ (ppm)}} & \\colhead{{$N_\\sigma$ ($N_{{\\rm tr}}={}$)}} & \\colhead{{$N_\\sigma$ (1 tr)}} & \\colhead{{$N_{{\\rm tr}}(5\\sigma)$}}",
        res.n_transits
    );
    out.push_str("}\n\\startdata\n");
    for sp in &res.species_breakdown {
        let _ = write!(
            out,
            "{} & ${:.2}$ & {:.2} & {:.1} & {:.2} & {:.2} & ",
            sp.label,
            sp.log10_vmr,
            sp.flagship_band_um,
            sp.peak_feature_ppm,
            sp.detection_sigma,
            sp.detection_sigma_1tr,
        );
        if sp.transits_for_5sigma >= 999.0 {
            out.push_str("$>999$ \\\\\n");
        } else {
            let _ = writeln!(out, "{:.1} \\\\", sp.transits_for_5sigma);
        }
    }
    out.push_str("\\enddata\n");
    let _ = writeln!(
        out,
        "\\tablecomments{{Forward model computed with Guillot (2010) 2-stream $T(P)$ profile ($T_{{\\rm eq}} = {:.0}$~K, $T_{{\\rm int}} = {:.0}$~K, $\\gamma_G = {:.2}$), $g = {:.2}$~m~s$^{{-2}}$, $\\mu = {:.2}$~amu, scale height $H = {:.1}$~km, grey cloud deck $P_{{\\rm cloud}} = {:.3}$~bar, and {}.}}",
        res.t_eq_k,
        res.t_int_k,
        res.gamma_guillot,
        res.surface_gravity_ms2,
        res.mean_mol_weight_amu,
        res.scale_height_km,
        res.p_cloud_bar,
        res.instrument_label
    );
    out.push_str("\\end{deluxetable*}\n");
    out
}

pub fn format_exoplanet_bibtex() -> String {
    exoplanet_bibtex_refs()
        .into_iter()
        .map(|r| r.bibtex)
        .collect::<Vec<_>>()
        .join("\n\n")
        + "\n"
}

// ─── Unit Tests (7 Physical & Numerical Invariants) ──────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_hd209458b_exact_scale_height() {
        let req = ExoplanetSpecRequest {
            preset: ExoplanetPreset::Hd209458b,
            instrument: JwstInstrument::NirspecPrism,
            ..Default::default()
        };
        let res = analyze_exoplanet_spectrum(&req);
        // Exact analytical H = k_B * T_eq / (mu * m_p * g)
        let g_cgs = surface_gravity_cgs(res.m_p_mjup, res.r_p_rjup);
        let expected_h_km = (K_B_CGS * res.t_eq_k)
            / (res.mean_mol_weight_amu * M_P_CGS * g_cgs)
            * 1.0e-5;
        let rel_err = (res.scale_height_km - expected_h_km).abs() / expected_h_km;
        assert!(
            rel_err < 1.0e-6,
            "Scale height mismatch: got {} km vs expected {} km",
            res.scale_height_km,
            expected_h_km
        );
        // Canonical HD 209458b scale height is ~550-575 km
        assert!(
            (500.0..=620.0).contains(&res.scale_height_km),
            "HD 209458b H={} km outside canonical 500-620 km range",
            res.scale_height_km
        );
    }

    #[test]
    fn test_wasp39b_co2_4p3_and_so2_4p05_detections() {
        let req = ExoplanetSpecRequest {
            preset: ExoplanetPreset::Wasp39b,
            instrument: JwstInstrument::NirspecPrism,
            n_transits: Some(1),
            ..Default::default()
        };
        let res = analyze_exoplanet_spectrum(&req);

        let co2 = res
            .species_breakdown
            .iter()
            .find(|s| s.species_id == "co2")
            .unwrap();
        let so2 = res
            .species_breakdown
            .iter()
            .find(|s| s.species_id == "so2")
            .unwrap();

        assert!(
            co2.peak_feature_ppm > 300.0,
            "WASP-39b CO2 4.3 um peak too small: {} ppm",
            co2.peak_feature_ppm
        );
        assert!(
            co2.detection_sigma > 20.0,
            "WASP-39b CO2 significance should exceed 20 sigma (got {})",
            co2.detection_sigma
        );
        assert!(
            so2.peak_feature_ppm > 150.0,
            "WASP-39b SO2 4.05 um peak too small: {} ppm",
            so2.peak_feature_ppm
        );
        assert!(
            so2.detection_sigma > 3.5,
            "WASP-39b SO2 significance should exceed 3.5 sigma (got {})",
            so2.detection_sigma
        );

        // Verify spectral peak around 4.30 um exceeds nearby 3.80 um continuum trough
        let depth_at = |target_um: f64| -> f64 {
            res.spectrum
                .iter()
                .min_by(|a, b| {
                    (a.wavelength_um - target_um)
                        .abs()
                        .total_cmp(&(b.wavelength_um - target_um).abs())
                })
                .unwrap()
                .transit_depth_ppm
        };
        assert!(
            depth_at(4.30) > depth_at(3.75) + 250.0,
            "CO2 4.3 um bump ({}) must rise strongly above 3.75 um ({})",
            depth_at(4.30),
            depth_at(3.75)
        );
        assert!(
            depth_at(4.05) > depth_at(3.75) + 80.0,
            "SO2 4.05 um bump ({}) must rise above 3.75 um ({})",
            depth_at(4.05),
            depth_at(3.75)
        );
    }

    #[test]
    fn test_cloud_deck_mutes_transit_amplitude_monotonically() {
        let pressures = [10.0_f64, 0.1, 1.0e-3, 1.0e-5];
        let mut amps = Vec::new();
        for &pc in &pressures {
            let req = ExoplanetSpecRequest {
                preset: ExoplanetPreset::Wasp39b,
                instrument: JwstInstrument::NirspecPrism,
                p_cloud_bar: Some(pc),
                ..Default::default()
            };
            let res = analyze_exoplanet_spectrum(&req);
            amps.push(res.transit_amplitude_ppm);
        }
        for i in 1..amps.len() {
            assert!(
                amps[i] <= amps[i - 1] + 1.0e-6,
                "Higher cloud deck (lower P_cloud) must monotonically mute transit amplitude: {:?}",
                amps
            );
        }
        assert!(
            amps[0] > amps[3] * 2.0,
            "Clear atmosphere ({} ppm) should have >2x amplitude of high-altitude cloud deck ({} ppm)",
            amps[0],
            amps[3]
        );
    }

    #[test]
    fn test_high_mu_terrestrial_shrinks_transit_amplitude_vs_h2he() {
        let req_h2 = ExoplanetSpecRequest {
            preset: ExoplanetPreset::Trappist1e,
            instrument: JwstInstrument::NirspecPrism,
            background_gas: Some(BackgroundGas::H2He),
            ..Default::default()
        };
        let req_n2 = ExoplanetSpecRequest {
            preset: ExoplanetPreset::Trappist1e,
            instrument: JwstInstrument::NirspecPrism,
            background_gas: Some(BackgroundGas::N2),
            ..Default::default()
        };
        let res_h2 = analyze_exoplanet_spectrum(&req_h2);
        let res_n2 = analyze_exoplanet_spectrum(&req_n2);

        assert!(
            res_n2.mean_mol_weight_amu > 25.0 && res_h2.mean_mol_weight_amu < 4.0,
            "Expected high-mu N2 ({}) vs low-mu H2/He ({})",
            res_n2.mean_mol_weight_amu,
            res_h2.mean_mol_weight_amu
        );
        assert!(
            res_h2.scale_height_km > res_n2.scale_height_km * 7.0,
            "H2/He scale height ({} km) must vastly exceed N2 ({} km)",
            res_h2.scale_height_km,
            res_n2.scale_height_km
        );
        assert!(
            res_h2.transit_amplitude_ppm > res_n2.transit_amplitude_ppm * 5.0,
            "H2/He transit amplitude ({} ppm) must strongly exceed high-mu N2 ({} ppm)",
            res_h2.transit_amplitude_ppm,
            res_n2.transit_amplitude_ppm
        );
    }

    #[test]
    fn test_co2_background_includes_bg_vmr_in_co2_opacity() {
        // For BackgroundGas::Co2 with sum_trace < 0.999, total CO2 VMR is
        // vmrs[CO2] + bg_vmr = 1.0 - sum_{j != CO2} vmrs[j], which is strictly
        // invariant to how CO2 is partitioned between trace log10_co2 and bulk
        // filler bg_vmr — matching compute_mean_molecular_weight.
        let req_trace_zero = ExoplanetSpecRequest {
            preset: ExoplanetPreset::Trappist1e,
            instrument: JwstInstrument::NirspecPrism,
            background_gas: Some(BackgroundGas::Co2),
            log10_co2: Some(-13.0),
            ..Default::default()
        };
        let req_default_trace = ExoplanetSpecRequest {
            preset: ExoplanetPreset::Trappist1e,
            instrument: JwstInstrument::NirspecPrism,
            background_gas: Some(BackgroundGas::Co2),
            ..Default::default()
        };
        let req_high_trace = ExoplanetSpecRequest {
            preset: ExoplanetPreset::Trappist1e,
            instrument: JwstInstrument::NirspecPrism,
            background_gas: Some(BackgroundGas::Co2),
            log10_co2: Some(-0.50),
            ..Default::default()
        };

        let res_zero = analyze_exoplanet_spectrum(&req_trace_zero);
        let res_def = analyze_exoplanet_spectrum(&req_default_trace);
        let res_high = analyze_exoplanet_spectrum(&req_high_trace);

        let co2_idx = GasSpecies::CO2 as usize;

        for (label, other) in [("default", &res_def), ("high_trace", &res_high)] {
            assert!(
                (res_zero.mean_mol_weight_amu - other.mean_mol_weight_amu).abs() < 1.0e-9,
                "MMW must be invariant to CO2 trace/bulk partition ({}): {} vs {}",
                label,
                res_zero.mean_mol_weight_amu,
                other.mean_mol_weight_amu
            );
            for (p0, p1) in res_zero.spectrum.iter().zip(other.spectrum.iter()) {
                assert!(
                    (p0.transit_depth_ppm - p1.transit_depth_ppm).abs() < 1.0e-9,
                    "Transit depth at {} um must be invariant to CO2 trace/bulk partition ({}): {} vs {}",
                    p0.wavelength_um,
                    label,
                    p0.transit_depth_ppm,
                    p1.transit_depth_ppm
                );
            }
            assert!(
                (res_zero.species_breakdown[co2_idx].peak_feature_ppm
                    - other.species_breakdown[co2_idx].peak_feature_ppm)
                    .abs()
                    < 1.0e-9,
                "CO2 peak_feature_ppm must be invariant ({}): {} vs {}",
                label,
                res_zero.species_breakdown[co2_idx].peak_feature_ppm,
                other.species_breakdown[co2_idx].peak_feature_ppm
            );
            assert!(
                (res_zero.species_breakdown[co2_idx].log10_vmr
                    - other.species_breakdown[co2_idx].log10_vmr)
                    .abs()
                    < 1.0e-9,
                "CO2 reported log10_vmr must be invariant to trace/bulk partition ({}): {} vs {}",
                label,
                res_zero.species_breakdown[co2_idx].log10_vmr,
                other.species_breakdown[co2_idx].log10_vmr
            );
        }

        // Reported CO2 log10_vmr must reflect effective total (trace + bulk) CO2 VMR (~1.0),
        // not trace-only -13.0.
        assert!(
            res_zero.species_breakdown[co2_idx].log10_vmr > -0.1
                && res_zero.species_breakdown[co2_idx].log10_vmr <= 0.0,
            "CO2-dominated atmosphere must report effective total log10_vmr near 0, got {}",
            res_zero.species_breakdown[co2_idx].log10_vmr
        );

        // Bulk CO2 must produce strong 4.3 um absorption even when trace log10_co2 = -13.
        let depth_at = |res: &ExoplanetSpecResult, target_um: f64| -> f64 {
            res.spectrum
                .iter()
                .min_by(|a, b| {
                    (a.wavelength_um - target_um)
                        .abs()
                        .total_cmp(&(b.wavelength_um - target_um).abs())
                })
                .unwrap()
                .transit_depth_ppm
        };
        assert!(
            depth_at(&res_zero, 4.30) > depth_at(&res_zero, 3.75) + 10.0,
            "CO2-dominated atmosphere must show strong 4.3 um band ({} ppm vs {} ppm at 3.75 um)",
            depth_at(&res_zero, 4.30),
            depth_at(&res_zero, 3.75)
        );
        assert!(
            res_zero.species_breakdown[co2_idx].peak_feature_ppm > 10.0,
            "Bulk CO2 peak_feature_ppm ({}) must be > 10 ppm",
            res_zero.species_breakdown[co2_idx].peak_feature_ppm
        );
        assert!(
            res_zero.species_breakdown[co2_idx].detection_sigma_1tr > 0.0,
            "Bulk CO2 detection_sigma_1tr must be positive"
        );

        // Control: non-CO2 background must NOT add bg_vmr to CO2 opacity.
        let req_n2_no_co2 = ExoplanetSpecRequest {
            preset: ExoplanetPreset::Trappist1e,
            instrument: JwstInstrument::NirspecPrism,
            background_gas: Some(BackgroundGas::N2),
            log10_co2: Some(-13.0),
            ..Default::default()
        };
        let res_n2 = analyze_exoplanet_spectrum(&req_n2_no_co2);
        assert_eq!(
            res_n2.species_breakdown[co2_idx].peak_feature_ppm, 0.0,
            "N2 background with log10_co2=-13 must have zero CO2 opacity"
        );
        assert_eq!(
            res_n2.species_breakdown[co2_idx].detection_sigma_1tr, 0.0,
            "N2 background with log10_co2=-13 must have zero CO2 detection sigma"
        );
        assert!(
            (res_n2.species_breakdown[co2_idx].log10_vmr - (-13.0)).abs() < 1.0e-9,
            "N2 background with log10_co2=-13 must report trace log10_vmr = -13.0, got {}",
            res_n2.species_breakdown[co2_idx].log10_vmr
        );
    }

    #[test]
    fn test_secondary_eclipse_positive_and_scales_with_teq() {
        let req_cool = ExoplanetSpecRequest {
            preset: ExoplanetPreset::Hd209458b,
            instrument: JwstInstrument::MiriLrs,
            t_eq_k: Some(900.0),
            ..Default::default()
        };
        let req_hot = ExoplanetSpecRequest {
            preset: ExoplanetPreset::Hd209458b,
            instrument: JwstInstrument::MiriLrs,
            t_eq_k: Some(2100.0),
            ..Default::default()
        };
        let res_cool = analyze_exoplanet_spectrum(&req_cool);
        let res_hot = analyze_exoplanet_spectrum(&req_hot);

        assert!(res_cool.mean_eclipse_ppm > 10.0);
        assert!(res_hot.mean_eclipse_ppm > res_cool.mean_eclipse_ppm * 2.0);
        assert!(res_hot.mean_brightness_temp_k > res_cool.mean_brightness_temp_k + 600.0);
        assert!(res_hot.spectrum.iter().all(|p| p.eclipse_depth_ppm >= 0.0 && p.eclipse_depth_ppm.is_finite()));
    }

    #[test]
    fn test_guillot_thermal_inversion_for_high_gamma() {
        let req = ExoplanetSpecRequest {
            preset: ExoplanetPreset::Hd209458b,
            instrument: JwstInstrument::NirspecPrism,
            t_eq_k: Some(2200.0),
            gamma_guillot: Some(3.0),
            ..Default::default()
        };
        let res = analyze_exoplanet_spectrum(&req);
        assert!(
            res.has_thermal_inversion,
            "Expected Guillot thermal inversion for gamma_G = 3.0"
        );
    }

    #[test]
    fn test_all_presets_instruments_and_exporters_finite() {
        for &preset in &ExoplanetPreset::ALL {
            for &inst in &[
                JwstInstrument::NirspecPrism,
                JwstInstrument::NirspecG395h,
                JwstInstrument::MiriLrs,
            ] {
                let req = ExoplanetSpecRequest {
                    preset,
                    instrument: inst,
                    ..Default::default()
                };
                let res = analyze_exoplanet_spectrum(&req);
                assert!(res.scale_height_km.is_finite() && res.scale_height_km > 0.0);
                assert!(res.mean_mol_weight_amu.is_finite() && res.mean_mol_weight_amu > 1.5);
                assert_eq!(res.tp_profile.len(), N_PRESSURE_LAYERS);
                assert_eq!(res.spectrum.len(), N_WAVELENGTH_BINS);
                assert_eq!(res.species_breakdown.len(), N_SPECIES);
                assert!(!res.jwst_mock_points.is_empty());

                for p in &res.spectrum {
                    assert!(p.transit_depth_ppm.is_finite() && p.transit_depth_ppm > 0.0);
                    assert!(p.eclipse_depth_ppm.is_finite() && p.eclipse_depth_ppm >= 0.0);
                    assert!(p.brightness_temp_k.is_finite() && p.brightness_temp_k > 0.0);
                }

                let csv = format_exoplanet_csv(&res);
                let tex = format_exoplanet_apj_latex(&res);
                assert!(csv.contains("wavelength_um,transit_depth_ppm"));
                assert!(!csv.contains("NaN") && !csv.contains("inf"));
                assert!(tex.contains("\\begin{deluxetable*}"));
                assert!(!tex.contains("NaN"));
            }
        }
        let bib = format_exoplanet_bibtex();
        assert!(bib.contains("2010A&A...520A..27G"));
        assert!(bib.contains("2023Natur.614..659R"));
        assert!(bib.contains("2023ApJ...956L..13M"));
        let bm = get_exoplanet_benchmarks();
        assert_eq!(bm.presets.len(), 5);
        assert_eq!(bm.benchmarks.len(), 5);
        assert!(bm.bibtex_refs.len() >= 6);
    }

    #[test]
    fn analyze_exoplanet_spectrum_sanitizes_nan_and_inf_inputs() {
        let baseline = analyze_exoplanet_spectrum(&ExoplanetSpecRequest::default());
        let nan_req = ExoplanetSpecRequest {
            r_p_rjup: Some(f64::NAN),
            m_p_mjup: Some(f64::INFINITY),
            r_star_rsun: Some(f64::NAN),
            t_star_k: Some(f64::NEG_INFINITY),
            t_eq_k: Some(f64::NAN),
            t_int_k: Some(f64::NAN),
            gamma_guillot: Some(f64::NAN),
            p_cloud_bar: Some(f64::NAN),
            haze_factor: Some(f64::NAN),
            log10_h2o: Some(f64::NAN),
            log10_co2: Some(f64::NAN),
            log10_ch4: Some(f64::NAN),
            log10_co: Some(f64::NAN),
            log10_so2: Some(f64::NAN),
            log10_nh3: Some(f64::NAN),
            log10_o3: Some(f64::NAN),
            log10_na: Some(f64::NAN),
            log10_k: Some(f64::NAN),
            ..Default::default()
        };
        let res = analyze_exoplanet_spectrum(&nan_req);
        assert!(res.scale_height_km.is_finite() && res.scale_height_km > 0.0);
        assert!(res.mean_mol_weight_amu.is_finite());
        assert!((res.scale_height_km - baseline.scale_height_km).abs() < 1e-12);
        assert!((res.mean_mol_weight_amu - baseline.mean_mol_weight_amu).abs() < 1e-12);
        for p in &res.spectrum {
            assert!(p.transit_depth_ppm.is_finite() && p.transit_depth_ppm > 0.0);
            assert!(p.eclipse_depth_ppm.is_finite() && p.eclipse_depth_ppm >= 0.0);
            assert!(p.brightness_temp_k.is_finite() && p.brightness_temp_k > 0.0);
        }
    }

    #[test]
    fn test_precomp_band_and_cia_factor_parity() {
        let lp = LayerCrossSectionParams::new(0.25, 1350.0);
        for &lam in &[0.5893, 1.40, 2.75, 4.30, 9.60] {
            let nu = 1.0e4 / lam;
            for &sp in &GasSpecies::ALL {
                let direct = molecular_cross_section_cm2(sp, lam, 0.25, 1350.0);
                let fast = match sp {
                    GasSpecies::Na | GasSpecies::K => alkali_cross_section_cm2(sp, nu, lp.p_broad),
                    _ => species_bands(sp)
                        .iter()
                        .map(|b| PrecompMolBand::new(b, &lp).eval(nu))
                        .sum(),
                };
                let rel = (fast - direct).abs() / direct.abs().max(1.0e-30);
                assert!(rel < 1.0e-12, "Cross-section parity mismatch for {sp:?} at {lam} um: {rel:.3e}");
            }
            let n_h2 = 2.5e17_f64;
            let cia_direct = cia_kappa_cm_inv(lam, n_h2, 1350.0);
            let cia_fast = n_h2 * n_h2 * (1350.0_f64 / 1000.0).clamp(0.2, 3.0).powf(0.35) * cia_wave_factor(lam);
            let rel_cia = (cia_fast - cia_direct).abs() / cia_direct.abs().max(1.0e-30);
            assert!(rel_cia < 1.0e-12, "CIA parity mismatch at {lam} um: {rel_cia:.3e}");
        }
    }

    #[test]
    fn wave94f_exoplanet_spec_golden_parity() {
        // 1. GuillotProfileCache sqrt().sqrt() parity vs naive powf(0.25)
        for &(t_eq, t_int, gamma_g, tau) in &[
            (1166.0, 120.0, 0.35, 0.01),
            (2500.0, 200.0, 2.40, 1.5),
            (255.0, 40.0, 0.20, 10.0),
        ] {
            let fast = GuillotProfileCache::new(t_eq, t_int, gamma_g).eval(tau);
            let sqrt3 = 3.0_f64.sqrt();
            let term_int = 0.75 * t_int.powi(4) * (2.0 / 3.0 + tau);
            let bracket = (2.0 / 3.0)
                + (1.0 / (gamma_g * sqrt3))
                + ((gamma_g / sqrt3) - (1.0 / (gamma_g * sqrt3))) * (-gamma_g * tau * sqrt3).exp();
            let term_irr = 0.75 * t_eq.powi(4) * bracket.max(0.05);
            let naive = (term_int + term_irr).max(60.0_f64.powi(4)).powf(0.25);
            assert!((fast - naive).abs() / naive <= 1e-12);
        }

        // 2. PlanckWaveCache parity vs direct CGS formulas
        for &lam in &[0.65, 2.75, 4.30, 9.60] {
            let pw = PlanckWaveCache::new(lam);
            for &t in &[300.0, 1150.0, 2600.0, 5400.0] {
                let b_fast = pw.b_lambda(t);
                let lam_cm = lam * 1.0e-4;
                let x = (H_PLANCK_CGS * C_CGS) / (lam_cm * K_B_CGS * t);
                let b_naive = if x > 700.0 {
                    0.0
                } else {
                    (2.0 * H_PLANCK_CGS * C_CGS * C_CGS) / (lam_cm.powi(5) * x.exp_m1())
                };
                let denom = b_naive.abs().max(1.0e-30);
                assert!((b_fast - b_naive).abs() / denom <= 1e-12);
                if b_fast > 1.0e-20 {
                    let tb = pw.brightness_temp_k(b_fast);
                    assert!((tb - t).abs() / t <= 1e-12);
                }
            }
        }

        // 3. Collapsed trapezoidal limb_weights parity vs explicit 2-pass atten integration
        let mut r_cm = [0.0_f64; N_PRESSURE_LAYERS];
        let mut tau = [0.0_f64; N_PRESSURE_LAYERS];
        for m in 0..N_PRESSURE_LAYERS {
            r_cm[m] = 1.0e10 - (m as f64) * 5.0e7;
            tau[m] = if m == 0 { 0.0 } else { 0.01 * (m as f64) * (m as f64) };
        }
        let r_bot_2 = r_cm[N_PRESSURE_LAYERS - 1].powi(2);
        let mut atten = [0.0_f64; N_PRESSURE_LAYERS];
        for m in 1..N_PRESSURE_LAYERS {
            atten[m] = if tau[m] > 40.0 { 1.0 } else { 1.0 - (-tau[m]).exp() };
        }
        let mut r2_naive = r_bot_2;
        for m in 0..(N_PRESSURE_LAYERS - 1) {
            r2_naive += (atten[m] * r_cm[m] + atten[m + 1] * r_cm[m + 1]) * (r_cm[m] - r_cm[m + 1]);
        }
        let mut limb_weights = [0.0_f64; N_PRESSURE_LAYERS];
        for m in 1..(N_PRESSURE_LAYERS - 1) {
            limb_weights[m] = r_cm[m] * (r_cm[m - 1] - r_cm[m + 1]);
        }
        limb_weights[N_PRESSURE_LAYERS - 1] =
            r_cm[N_PRESSURE_LAYERS - 1] * (r_cm[N_PRESSURE_LAYERS - 2] - r_cm[N_PRESSURE_LAYERS - 1]);
        let mut r2_fast = r_bot_2;
        for m in 1..N_PRESSURE_LAYERS {
            let a = if tau[m] > 40.0 { 1.0 } else { 1.0 - (-tau[m]).exp() };
            r2_fast += limb_weights[m] * a;
        }
        assert!((r2_fast - r2_naive).abs() / r2_naive <= 1e-12);
    }

    #[test]
    fn test_exoplanet_spec_batch66_golden_parity() {
        // 1. PrecompAlkali parity vs direct formula across Na and K wavelengths & pressure broadening
        for &p_broad in &[0.05, 0.5, 1.0, 4.2] {
            let alk = PrecompAlkali::new(p_broad);
            for &lam in &[0.55, 0.5893, 0.65, 0.7682, 0.90, 2.5] {
                let nu = 1.0e4 / lam;
                let na_fast = alk.eval_na(nu);
                let dnu_na = (nu - 1.0e4 / 0.5893).abs();
                let cw_na = 24.0 * (1.0 + 0.5 * p_broad);
                let ww_na = 180.0 * (0.4 + 0.8 * p_broad);
                let na_ref = 3.5e-18 * (-0.5 * (dnu_na / cw_na).powi(2)).exp()
                    + 4.5e-21 * p_broad * ww_na * ww_na / (dnu_na * dnu_na + ww_na * ww_na)
                        * (-dnu_na / 2600.0).exp();
                assert!((na_fast - na_ref).abs() / na_ref.max(1e-35) <= 1.0e-12);

                let k_fast = alk.eval_k(nu);
                let dnu_k = (nu - 1.0e4 / 0.7682).abs();
                let cw_k = 22.0 * (1.0 + 0.5 * p_broad);
                let ww_k = 150.0 * (0.4 + 0.8 * p_broad);
                let k_ref = 1.8e-18 * (-0.5 * (dnu_k / cw_k).powi(2)).exp()
                    + 2.8e-21 * p_broad * ww_k * ww_k / (dnu_k * dnu_k + ww_k * ww_k)
                        * (-dnu_k / 2200.0).exp();
                assert!((k_fast - k_ref).abs() / k_ref.max(1e-35) <= 1.0e-12);
            }
        }

        // 2. End-to-end spectrum parity across H2/He (WASP-39b) and N2 (TRAPPIST-1e) presets
        for &(preset, instrument) in &[
            (ExoplanetPreset::Wasp39b, JwstInstrument::NirspecPrism),
            (ExoplanetPreset::Trappist1e, JwstInstrument::MiriLrs),
        ] {
            let req = ExoplanetSpecRequest {
                preset,
                instrument,
                seed: Some(42),
                ..Default::default()
            };
            let res = analyze_exoplanet_spectrum(&req);
            assert_eq!(res.tp_profile.len(), N_PRESSURE_LAYERS);
            assert_eq!(res.spectrum.len(), N_WAVELENGTH_BINS);
            assert_eq!(res.species_breakdown.len(), N_SPECIES);

            // Verify chord_ds carried-sqrt parity on the resulting hydrostatic radii
            let r_cm: Vec<f64> = res.tp_profile.iter().map(|l| l.radius_rjup * R_JUP_CM).collect();
            for m in 1..N_PRESSURE_LAYERS {
                let b2 = r_cm[m] * r_cm[m];
                let mut s0 = (r_cm[0] * r_cm[0] - b2).max(0.0).sqrt();
                for j in 0..m {
                    let s1 = if j + 1 == m {
                        0.0
                    } else {
                        (r_cm[j + 1] * r_cm[j + 1] - b2).max(0.0).sqrt()
                    };
                    let ds_fast = (s0 - s1).max(0.0);
                    let ds_ref = ((r_cm[j] * r_cm[j] - b2).max(0.0).sqrt()
                        - (r_cm[j + 1] * r_cm[j + 1] - b2).max(0.0).sqrt())
                    .max(0.0);
                    assert!((ds_fast - ds_ref).abs() / ds_ref.max(1.0) <= 1.0e-12);
                    s0 = s1;
                }
            }

            // Verify shared-bracket interpolation matches direct linear interpolation to <= 1e-12
            let waves: Vec<f64> = res.spectrum.iter().map(|p| p.wavelength_um).collect();
            let depths: Vec<f64> = res.spectrum.iter().map(|p| p.transit_depth_ppm).collect();
            for pt in &res.jwst_mock_points {
                let b = interp_bracket(&waves, pt.wavelength_um);
                let val = eval_interp_bracket(&depths, b);
                assert!((val - pt.model_depth_ppm).abs() / pt.model_depth_ppm.max(1.0) <= 1.0e-12);
            }
        }
    }
}
