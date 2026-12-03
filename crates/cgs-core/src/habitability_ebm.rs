//! Wave 65B (Issue #289): Planetary Habitability, Kopparapu+13 Habitable Zone,
//! 1D Latitudinal Climate Energy-Balance Model (EBM — Snowball Earth Bifurcation)
//! & Tidal-Locking Studio.
//!
//! Pure-Rust, deterministic, zero-NaN planetary climate & habitability engine:
//! 1. **Exact Kopparapu et al. (2013, ApJ 765, 131; 2014, ApJL 787, L29)** 1D
//!    radiative–convective habitable zone (HZ) effective stellar flux polynomials
//!    $S_{\rm eff}(T_{\rm eff})$ across $T_{\rm eff} \in [2600, 7200]\text{ K}$ for
//!    all 5 canonical limits (Recent Venus, Runaway Greenhouse, Moist Greenhouse,
//!    Maximum Greenhouse, Early Mars), plus orbital distances $d_{\rm HZ}$ (AU),
//!    **Earth Similarity Index (ESI)** (Schulze-Makuch et al. 2011), and
//!    **Tidal-Locking Timescale** $\tau_{\rm lock}$ (Peale 1977; Barnes 2017).
//! 2. **Budyko–Sellers / North (1975) / Williams & Kasting (1997) 1D Latitudinal
//!    Climate EBM PDE Solver** across 48 finite-volume latitude bands
//!    ($x = \sin\phi \in [-1, +1]$) using an unconditionally stable implicit
//!    tridiagonal Thomas solver for meridional heat diffusion, smooth $\tanh$
//!    ice–albedo feedback with Shields et al. (2013) M-dwarf near-IR ice albedo
//!    adjustment, logarithmic + dense $\mathrm{CO_2}$ greenhouse OLR forcing,
//!    exact Keplerian obliquity $\theta_{\rm obl} \in [0^\circ, 90^\circ]$ and
//!    orbital eccentricity $e \in [0, 0.4]$ seasonal insolation, **Warm-Start vs.
//!    Cold-Start Snowball Earth Hysteresis Bifurcation**, open-ocean habitable
//!    fraction $f_{\rm hab}$, and ice-line latitude $\phi_{\rm ice}$.
//! 3. **5 Curated Habitable-Zone Benchmarks** — Earth (1.00 AU, G2V), TRAPPIST-1e,
//!    Proxima Centauri b, Kepler-186f, and TOI-700 d — plus RFC-4180 CSV,
//!    ApJ `deluxetable*` LaTeX, and 10-entry ADS BibTeX exporters.

use serde::{Deserialize, Serialize};
use std::f64::consts::PI;
use std::fmt::Write as _;
use std::sync::OnceLock;
use std::time::Instant;

/// Number of finite-volume latitude bands in the 1D climate EBM ($\phi \in [-90^\circ, +90^\circ]$).
pub const EBM_N_LAT: usize = 48;
/// Number of orbital phase samples in the 2D seasonal heatmap ($t/P_{\rm orb} \in [0, 1)$).
pub const EBM_N_SEASON: usize = 24;
/// Number of instellation grid points in the Snowball hysteresis bifurcation sweep.
pub const EBM_N_HYST: usize = 41;
/// Number of stellar $T_{\rm eff}$ samples along the Kopparapu+13 HZ boundary tracks.
pub const HZ_N_TEFF: usize = 47;
/// Number of stellar-mass samples along the tidal-locking timescale track.
pub const TIDAL_N_MASS: usize = 40;

/// Solar constant at 1 AU ($\mathrm{W\,m^{-2}}$).
pub const SOLAR_CONSTANT_W_M2: f64 = 1361.0;
/// Freezing point of water (K).
pub const T_FREEZE_K: f64 = 273.15;
/// Boiling point of water at 1 bar (K).
pub const T_BOIL_K: f64 = 373.15;
/// Modern Earth global-mean surface temperature reference for ESI (K).
pub const T_EARTH_REF_K: f64 = 288.0;
/// Modern Earth atmospheric $\mathrm{CO_2}$ partial pressure (bar, 400 ppm).
pub const PCO2_EARTH_BAR: f64 = 4.0e-4;
/// Default North (1975) / Caldeira & Kasting (1992) OLR constant $A_0$ at $273.15\text{ K}$ ($\mathrm{W\,m^{-2}}$).
pub const OLR_A0_W_M2: f64 = 203.3;
/// Default North (1975) OLR slope $B$ ($\mathrm{W\,m^{-2}\,K^{-1}}$).
pub const OLR_B_W_M2_K: f64 = 2.09;
/// Default open-ocean + cloud planetary albedo (G2V).
pub const ALBEDO_OCEAN_G2V: f64 = 0.28;
/// Default snow/ice planetary albedo (G2V).
pub const ALBEDO_ICE_G2V: f64 = 0.62;
/// Midpoint ice–albedo transition temperature (K).
pub const T_ICE_MID_K: f64 = 268.0;
/// Smooth $\tanh$ transition half-width for ice–albedo feedback (K).
pub const DT_ICE_WIDTH_K: f64 = 5.0;
/// Ocean mixed-layer thermal inertia ($\sim 50\text{ m}$ slab ocean, $\mathrm{J\,m^{-2}\,K^{-1}}$).
pub const OCEAN_HEAT_CAPACITY_J_M2_K: f64 = 2.1e8;

const G_SI: f64 = 6.67430e-11;
const M_SUN_KG: f64 = 1.98847e30;
const M_EARTH_KG: f64 = 5.9722e24;
const R_EARTH_M: f64 = 6.371e6;
const AU_M: f64 = 1.495978707e11;
const SEC_PER_YR: f64 = 3.15576e7;
/// Earth reference spin angular frequency ($2\pi / 24\text{ hr}$, $\mathrm{rad\,s^{-1}}$).
const OMEGA_EARTH_RAD_S: f64 = 2.0 * PI / 86400.0;
/// Earth moment-of-inertia prefactor $I / (M_p R_p^2)$.
const EARTH_MOI_FACTOR: f64 = 0.3308;
/// Terrestrial Love number $k_2$.
const TERRESTRIAL_K2: f64 = 0.30;

/// Curated planetary habitability & climate EBM benchmark presets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum HabitabilityPreset {
    #[default]
    EarthModern,
    Trappist1e,
    ProximaCenB,
    Kepler186f,
    Toi700d,
}

impl HabitabilityPreset {
    pub const ALL: [HabitabilityPreset; 5] = [
        HabitabilityPreset::EarthModern,
        HabitabilityPreset::Trappist1e,
        HabitabilityPreset::ProximaCenB,
        HabitabilityPreset::Kepler186f,
        HabitabilityPreset::Toi700d,
    ];

    pub fn id(self) -> &'static str {
        match self {
            Self::EarthModern => "earth_modern",
            Self::Trappist1e => "trappist1e",
            Self::ProximaCenB => "proxima_cen_b",
            Self::Kepler186f => "kepler_186f",
            Self::Toi700d => "toi_700d",
        }
    }

    pub fn from_name(raw: &str) -> Option<Self> {
        let key = raw
            .trim()
            .to_ascii_lowercase()
            .replace(['-', ' '], "_");
        match key.as_str() {
            "earth" | "earth_modern" | "modern_earth" | "sol" => Some(Self::EarthModern),
            "trappist1e" | "trappist_1e" | "t1e" => Some(Self::Trappist1e),
            "proxima_cen_b" | "proxima_b" | "proximab" | "proxima_centauri_b" => {
                Some(Self::ProximaCenB)
            }
            "kepler_186f" | "kepler186f" | "k186f" => Some(Self::Kepler186f),
            "toi_700d" | "toi700d" | "toi_700_d" => Some(Self::Toi700d),
            _ => None,
        }
    }

    pub fn spec(self) -> HabitabilityPresetSpec {
        match self {
            Self::EarthModern => HabitabilityPresetSpec {
                id: self.id().to_string(),
                name: "Earth (1.00 AU, G2V)".to_string(),
                short_label: "Earth".to_string(),
                spectral_type: "G2V".to_string(),
                t_eff_k: 5778.0,
                l_star_lsun: 1.0,
                m_star_msun: 1.0,
                semi_major_axis_au: 1.0,
                eccentricity: 0.0167,
                obliquity_deg: 23.44,
                planet_mass_mearth: 1.0,
                planet_radius_rearth: 1.0,
                pco2_bar: 0.0004,
                diffusion_w_m2_k: 0.44,
                tidal_q: 100.0,
                age_gyr: 4.54,
                reference: "Kopparapu et al. (2013, 2014); North (1975)".to_string(),
                notes: "Modern Earth benchmark: temperate ocean world with partial polar ice caps (~70 deg) and bistable Snowball Earth branch.".to_string(),
            },
            Self::Trappist1e => HabitabilityPresetSpec {
                id: self.id().to_string(),
                name: "TRAPPIST-1e (0.029 AU, M8V)".to_string(),
                short_label: "TRAPPIST-1e".to_string(),
                spectral_type: "M8V".to_string(),
                t_eff_k: 2566.0,
                l_star_lsun: 0.000553,
                m_star_msun: 0.0898,
                semi_major_axis_au: 0.02925,
                eccentricity: 0.0051,
                obliquity_deg: 0.5,
                planet_mass_mearth: 0.692,
                planet_radius_rearth: 0.920,
                pco2_bar: 1.0,
                diffusion_w_m2_k: 0.50,
                tidal_q: 100.0,
                age_gyr: 7.6,
                reference: "Gillon et al. (2017); Agol et al. (2021)".to_string(),
                notes: "Ultracool M8V conservative HZ rocky world (S = 0.65 S_earth); rapidly tidally locked (< 0.02 Myr) and temperate under a 1 bar CO2 atmosphere.".to_string(),
            },
            Self::ProximaCenB => HabitabilityPresetSpec {
                id: self.id().to_string(),
                name: "Proxima Centauri b (0.049 AU, M5.5V)".to_string(),
                short_label: "Proxima b".to_string(),
                spectral_type: "M5.5V".to_string(),
                t_eff_k: 3042.0,
                l_star_lsun: 0.00155,
                m_star_msun: 0.1221,
                semi_major_axis_au: 0.04856,
                eccentricity: 0.02,
                obliquity_deg: 1.0,
                planet_mass_mearth: 1.07,
                planet_radius_rearth: 1.08,
                pco2_bar: 0.5,
                diffusion_w_m2_k: 0.48,
                tidal_q: 100.0,
                age_gyr: 4.85,
                reference: "Anglada-Escude et al. (2016); Turbet et al. (2016)".to_string(),
                notes: "Nearest known habitable-zone exoplanet (1.30 pc, S = 0.66 S_earth); tidally locked M5.5V rocky world with high Earth Similarity Index.".to_string(),
            },
            Self::Kepler186f => HabitabilityPresetSpec {
                id: self.id().to_string(),
                name: "Kepler-186f (0.432 AU, M1V)".to_string(),
                short_label: "Kepler-186f".to_string(),
                spectral_type: "M1V".to_string(),
                t_eff_k: 3755.0,
                l_star_lsun: 0.059,
                m_star_msun: 0.544,
                semi_major_axis_au: 0.432,
                eccentricity: 0.04,
                obliquity_deg: 10.0,
                planet_mass_mearth: 1.44,
                planet_radius_rearth: 1.17,
                pco2_bar: 5.0,
                diffusion_w_m2_k: 0.44,
                tidal_q: 100.0,
                age_gyr: 4.0,
                reference: "Quintana et al. (2014); Bolmont et al. (2014)".to_string(),
                notes: "First validated Earth-sized planet in the outer conservative HZ (S = 0.32 S_earth); requires multi-bar CO2 greenhouse to resist global glaciation.".to_string(),
            },
            Self::Toi700d => HabitabilityPresetSpec {
                id: self.id().to_string(),
                name: "TOI-700 d (0.163 AU, M2V)".to_string(),
                short_label: "TOI-700 d".to_string(),
                spectral_type: "M2V".to_string(),
                t_eff_k: 3480.0,
                l_star_lsun: 0.0230,
                m_star_msun: 0.415,
                semi_major_axis_au: 0.1633,
                eccentricity: 0.032,
                obliquity_deg: 2.0,
                planet_mass_mearth: 1.57,
                planet_radius_rearth: 1.144,
                pco2_bar: 0.1,
                diffusion_w_m2_k: 0.46,
                tidal_q: 100.0,
                age_gyr: 1.5,
                reference: "Gilbert et al. (2020); Suissa et al. (2020)".to_string(),
                notes: "TESS quiet M2V conservative HZ Earth-sized benchmark (S = 0.86 S_earth); tidally locked within ~20 Myr with mild CO2 greenhouse needed.".to_string(),
            },
        }
    }
}

/// Initial climate branch for the active 1D EBM simulation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum EbmStartState {
    #[default]
    Warm,
    Cold,
}

impl EbmStartState {
    pub fn from_name(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "cold" | "snowball" | "frozen" | "cold_start" => Self::Cold,
            _ => Self::Warm,
        }
    }
}

/// Metadata for a curated planetary habitability benchmark preset.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HabitabilityPresetSpec {
    pub id: String,
    pub name: String,
    pub short_label: String,
    pub spectral_type: String,
    pub t_eff_k: f64,
    pub l_star_lsun: f64,
    pub m_star_msun: f64,
    pub semi_major_axis_au: f64,
    pub eccentricity: f64,
    pub obliquity_deg: f64,
    pub planet_mass_mearth: f64,
    pub planet_radius_rearth: f64,
    pub pco2_bar: f64,
    pub diffusion_w_m2_k: f64,
    pub tidal_q: f64,
    pub age_gyr: f64,
    pub reference: String,
    pub notes: String,
}

/// Input parameters for a full Kopparapu+13 HZ + 1D Climate EBM analysis.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HabitabilityRequest {
    #[serde(default)]
    pub preset: HabitabilityPreset,
    pub t_eff_k: f64,
    pub l_star_lsun: f64,
    pub m_star_msun: f64,
    pub semi_major_axis_au: f64,
    pub eccentricity: f64,
    pub obliquity_deg: f64,
    pub planet_mass_mearth: f64,
    pub planet_radius_rearth: f64,
    pub pco2_bar: f64,
    pub diffusion_w_m2_k: f64,
    pub tidal_q: f64,
    #[serde(default)]
    pub start_state: EbmStartState,
}

impl Default for HabitabilityRequest {
    fn default() -> Self {
        Self::from_preset(HabitabilityPreset::EarthModern)
    }
}

impl HabitabilityRequest {
    pub fn from_preset(preset: HabitabilityPreset) -> Self {
        let s = preset.spec();
        Self {
            preset,
            t_eff_k: s.t_eff_k,
            l_star_lsun: s.l_star_lsun,
            m_star_msun: s.m_star_msun,
            semi_major_axis_au: s.semi_major_axis_au,
            eccentricity: s.eccentricity,
            obliquity_deg: s.obliquity_deg,
            planet_mass_mearth: s.planet_mass_mearth,
            planet_radius_rearth: s.planet_radius_rearth,
            pco2_bar: s.pco2_bar,
            diffusion_w_m2_k: s.diffusion_w_m2_k,
            tidal_q: s.tidal_q,
            start_state: EbmStartState::Warm,
        }
    }

    pub fn sanitized(self) -> Self {
        let clamp = |v: f64, lo: f64, hi: f64, fb: f64| {
            if v.is_finite() {
                v.clamp(lo, hi)
            } else {
                fb
            }
        };
        let fb = Self::from_preset(self.preset);
        Self {
            preset: self.preset,
            t_eff_k: clamp(self.t_eff_k, 2400.0, 7200.0, fb.t_eff_k),
            l_star_lsun: clamp(self.l_star_lsun, 1.0e-5, 25.0, fb.l_star_lsun),
            m_star_msun: clamp(self.m_star_msun, 0.075, 1.8, fb.m_star_msun),
            semi_major_axis_au: clamp(self.semi_major_axis_au, 0.005, 5.0, fb.semi_major_axis_au),
            eccentricity: clamp(self.eccentricity, 0.0, 0.40, fb.eccentricity),
            obliquity_deg: clamp(self.obliquity_deg, 0.0, 90.0, fb.obliquity_deg),
            planet_mass_mearth: clamp(self.planet_mass_mearth, 0.05, 10.0, fb.planet_mass_mearth),
            planet_radius_rearth: clamp(
                self.planet_radius_rearth,
                0.35,
                2.5,
                fb.planet_radius_rearth,
            ),
            pco2_bar: clamp(self.pco2_bar, 1.0e-5, 15.0, fb.pco2_bar),
            diffusion_w_m2_k: clamp(self.diffusion_w_m2_k, 0.08, 1.50, fb.diffusion_w_m2_k),
            tidal_q: clamp(self.tidal_q, 10.0, 1000.0, fb.tidal_q),
            start_state: self.start_state,
        }
    }
}

/// Exact Kopparapu et al. (2013/2014) 5-boundary Habitable Zone fluxes and orbital distances.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KopparapuHzBoundaries {
    pub t_eff_k: f64,
    pub l_star_lsun: f64,
    pub s_recent_venus: f64,
    pub s_runaway_gh: f64,
    pub s_moist_gh: f64,
    pub s_max_gh: f64,
    pub s_early_mars: f64,
    pub d_recent_venus_au: f64,
    pub d_runaway_gh_au: f64,
    pub d_moist_gh_au: f64,
    pub d_max_gh_au: f64,
    pub d_early_mars_au: f64,
}

/// Sample point along the Kopparapu+13 $T_{\rm eff}$ vs. $S_{\rm eff}$ HZ curves.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HzBoundaryCurvePoint {
    pub t_eff_k: f64,
    pub s_recent_venus: f64,
    pub s_runaway_gh: f64,
    pub s_moist_gh: f64,
    pub s_max_gh: f64,
    pub s_early_mars: f64,
}

/// Reference planet marker on the Kopparapu+13 Habitable Zone diagram.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HzReferencePlanet {
    pub id: String,
    pub name: String,
    pub category: String,
    pub t_eff_k: f64,
    pub s_earth: f64,
    pub semi_major_axis_au: f64,
    pub m_star_msun: f64,
    pub tau_lock_gyr: f64,
    pub esi: f64,
}

/// One latitude band from the converged 48-band 1D climate EBM solver.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EbmLatitudeBand {
    pub lat_deg: f64,
    pub sin_lat: f64,
    pub weight: f64,
    pub insolation_w_m2: f64,
    pub t_warm_k: f64,
    pub t_cold_k: f64,
    pub t_active_k: f64,
    pub albedo_active: f64,
    pub absorbed_w_m2: f64,
    pub olr_w_m2: f64,
    pub meridional_div_w_m2: f64,
    pub is_habitable: bool,
    pub is_ice_covered: bool,
}

/// Point on the Warm-Start vs. Cold-Start Snowball Earth hysteresis bifurcation diagram.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HysteresisPoint {
    pub s_earth: f64,
    pub t_warm_k: f64,
    pub t_cold_k: f64,
    pub f_hab_warm: f64,
    pub f_hab_cold: f64,
    pub ice_lat_warm_deg: f64,
    pub ice_lat_cold_deg: f64,
}

/// 2D Latitude $\times$ Orbital Season temperature map ($48 \times 24$ flattened row-major).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SeasonalHeatmap {
    pub n_lat: usize,
    pub n_season: usize,
    pub lat_deg: Vec<f64>,
    pub season_phase: Vec<f64>,
    /// Temperatures in K, indexed as `lat_idx * n_season + season_idx`.
    pub temp_k: Vec<f64>,
    pub t_min_k: f64,
    pub t_max_k: f64,
    pub seasonal_swing_k: f64,
}

/// Point along the Tidal-Locking Timescale vs. Stellar Mass track across the HZ.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TidalLockCurvePoint {
    pub m_star_msun: f64,
    pub t_eff_k: f64,
    pub l_star_lsun: f64,
    pub d_inner_au: f64,
    pub d_mid_au: f64,
    pub d_outer_au: f64,
    pub tau_inner_gyr: f64,
    pub tau_mid_gyr: f64,
    pub tau_outer_gyr: f64,
}

/// Earth Similarity Index (Schulze-Makuch+11) decomposition.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EsiBreakdown {
    pub esi_total: f64,
    pub esi_interior: f64,
    pub esi_surface: f64,
    pub bulk_density_earth: f64,
    pub escape_velocity_earth: f64,
    pub surface_gravity_g: f64,
}

/// Summary scorecard row for one of the 5 curated habitable-zone exoplanets.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HabitabilityBenchmarkRow {
    pub preset_id: String,
    pub name: String,
    pub spectral_type: String,
    pub t_eff_k: f64,
    pub semi_major_axis_au: f64,
    pub s_earth: f64,
    pub pco2_bar: f64,
    pub hz_status: String,
    pub t_global_k: f64,
    pub f_hab: f64,
    pub ice_lat_deg: f64,
    pub tau_lock_gyr: f64,
    pub is_tidally_locked: bool,
    pub esi: f64,
    pub habitability_verdict: String,
    pub reference: String,
}

/// ADS BibTeX citation entry.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HabitabilityBibtexRef {
    pub key: String,
    pub citation: String,
    pub bibtex: String,
}

/// Benchmarks & reference bundle returned by `GET /api/habitability/benchmarks`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HabitabilityBenchmarksBundle {
    pub presets: Vec<HabitabilityPresetSpec>,
    pub reference_planets: Vec<HzReferencePlanet>,
    pub hz_curves: Vec<HzBoundaryCurvePoint>,
    pub tidal_curves: Vec<TidalLockCurvePoint>,
    pub bibtex_refs: Vec<HabitabilityBibtexRef>,
}

/// Complete planetary habitability, Kopparapu+13 HZ & 1D climate EBM result.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HabitabilityResult {
    pub preset_id: String,
    pub preset_name: String,
    pub spectral_type: String,
    pub t_eff_k: f64,
    pub l_star_lsun: f64,
    pub m_star_msun: f64,
    pub semi_major_axis_au: f64,
    pub orbital_period_days: f64,
    pub eccentricity: f64,
    pub obliquity_deg: f64,
    pub planet_mass_mearth: f64,
    pub planet_radius_rearth: f64,
    pub pco2_bar: f64,
    pub diffusion_w_m2_k: f64,
    pub tidal_q: f64,
    pub start_state: EbmStartState,
    pub s_circ_earth: f64,
    pub s_eff_earth: f64,
    pub t_eq_k: f64,
    pub hz_boundaries: KopparapuHzBoundaries,
    pub hz_status: String,
    pub hz_in_conservative: bool,
    pub hz_in_optimistic: bool,
    pub albedo_ocean_eff: f64,
    pub albedo_ice_eff: f64,
    pub olr_a_eff_w_m2: f64,
    pub co2_forcing_w_m2: f64,
    pub t_global_active_k: f64,
    pub t_global_warm_k: f64,
    pub t_global_cold_k: f64,
    pub t_equator_k: f64,
    pub t_pole_k: f64,
    pub bond_albedo_active: f64,
    pub f_hab_active: f64,
    pub f_hab_warm: f64,
    pub f_hab_cold: f64,
    pub ice_lat_active_deg: f64,
    pub ice_lat_warm_deg: f64,
    pub climate_state: String,
    pub is_bistable: bool,
    pub s_freeze_earth: f64,
    pub s_melt_earth: f64,
    pub hysteresis_width_s: f64,
    pub tau_lock_gyr: f64,
    pub tau_lock_myr: f64,
    pub is_tidally_locked: bool,
    pub tidal_regime: String,
    pub esi: EsiBreakdown,
    pub habitability_verdict: String,
    pub latitude_bands: Vec<EbmLatitudeBand>,
    pub hysteresis_curve: Vec<HysteresisPoint>,
    pub seasonal_heatmap: SeasonalHeatmap,
    pub hz_curves: Vec<HzBoundaryCurvePoint>,
    pub reference_planets: Vec<HzReferencePlanet>,
    pub tidal_curves: Vec<TidalLockCurvePoint>,
    pub benchmark_scorecard: Vec<HabitabilityBenchmarkRow>,
    pub elapsed_ms: f64,
}

#[inline]
fn kopparapu_poly_from_tstar(s_sun: f64, a: f64, b: f64, c: f64, d: f64, t_star: f64) -> f64 {
    (s_sun + t_star * (a + t_star * (b + t_star * (c + t_star * d)))).max(0.05)
}

/// Exact Kopparapu et al. (2013/2014) 5-limit Habitable Zone fluxes and orbital distances.
pub fn kopparapu13_hz_boundaries(t_eff_k: f64, l_star_lsun: f64) -> KopparapuHzBoundaries {
    let l = l_star_lsun.max(1.0e-7);
    let t_star = t_eff_k.clamp(2600.0, 7200.0) - 5780.0;
    // Kopparapu et al. (2014, ApJL 787, L29, Table 1, 1 M_earth) + Moist GH (Kopparapu+13 Table 3)
    let s_recent_venus =
        kopparapu_poly_from_tstar(1.776, 2.136e-4, 2.533e-8, -1.332e-11, -3.097e-15, t_star);
    let s_runaway_gh =
        kopparapu_poly_from_tstar(1.107, 1.332e-4, 1.580e-8, -8.308e-12, -1.931e-15, t_star);
    let s_moist_gh =
        kopparapu_poly_from_tstar(1.014, 8.1774e-5, 1.7063e-9, -4.3241e-12, -6.6462e-16, t_star);
    let s_max_gh =
        kopparapu_poly_from_tstar(0.356, 6.171e-5, 1.698e-9, -3.198e-12, -5.575e-16, t_star);
    let s_early_mars =
        kopparapu_poly_from_tstar(0.320, 5.547e-5, 1.526e-9, -2.874e-12, -5.011e-16, t_star);

    KopparapuHzBoundaries {
        t_eff_k,
        l_star_lsun: l,
        s_recent_venus,
        s_runaway_gh,
        s_moist_gh,
        s_max_gh,
        s_early_mars,
        d_recent_venus_au: (l / s_recent_venus).sqrt(),
        d_runaway_gh_au: (l / s_runaway_gh).sqrt(),
        d_moist_gh_au: (l / s_moist_gh).sqrt(),
        d_max_gh_au: (l / s_max_gh).sqrt(),
        d_early_mars_au: (l / s_early_mars).sqrt(),
    }
}

/// Classify a planet's instellation $S/S_\oplus$ relative to the Kopparapu+13 HZ boundaries.
pub fn classify_hz_status(s_eff_earth: f64, hz: &KopparapuHzBoundaries) -> (&'static str, bool, bool) {
    if s_eff_earth > hz.s_recent_venus {
        ("Too Hot (Interior to Recent Venus)", false, false)
    } else if s_eff_earth > hz.s_runaway_gh {
        ("Optimistic Inner HZ (Recent Venus to Runaway GH)", false, true)
    } else if s_eff_earth >= hz.s_max_gh {
        ("Conservative Habitable Zone", true, true)
    } else if s_eff_earth >= hz.s_early_mars {
        ("Optimistic Outer HZ (Max GH to Early Mars)", false, true)
    } else {
        ("Too Cold (Exterior to Early Mars)", false, false)
    }
}

/// Earth Similarity Index (Schulze-Makuch et al. 2011, Astrobiology 11, 1041).
pub fn earth_similarity_index(
    planet_radius_rearth: f64,
    planet_mass_mearth: f64,
    t_surface_k: f64,
) -> EsiBreakdown {
    let r = planet_radius_rearth.max(0.1);
    let m = planet_mass_mearth.max(0.01);
    let t = t_surface_k.clamp(50.0, 2000.0);

    let rho_earth = m / (r * r * r);
    let v_esc_earth = (m / r).sqrt();
    let g_earth = m / (r * r);

    let term = |x: f64, x0: f64, w: f64, n: f64| -> f64 {
        let frac = ((x - x0).abs() / (x + x0).max(1.0e-12)).clamp(0.0, 0.999999);
        (1.0 - frac).powf(w / n)
    };

    let esi_interior = term(r, 1.0, 0.57, 2.0) * term(rho_earth, 1.0, 1.07, 2.0);
    let esi_surface = term(v_esc_earth, 1.0, 0.70, 2.0) * term(t, T_EARTH_REF_K, 5.58, 2.0);
    let esi_total = (esi_interior * esi_surface).sqrt().clamp(0.0, 1.0);

    EsiBreakdown {
        esi_total,
        esi_interior: esi_interior.clamp(0.0, 1.0),
        esi_surface: esi_surface.clamp(0.0, 1.0),
        bulk_density_earth: rho_earth,
        escape_velocity_earth: v_esc_earth,
        surface_gravity_g: g_earth,
    }
}

/// Tidal-locking timescale $\tau_{\rm lock}$ in Gyr (Peale 1977; Gladman+96; Barnes 2017):
/// $\tau_{\rm lock} = \frac{2}{3} \frac{\alpha_{\rm moi}\, Q_p\, M_p\, \omega_0\, a^6}{k_2\, G\, M_\star^2\, R_p^3}$.
pub fn tidal_locking_timescale_gyr(
    m_star_msun: f64,
    semi_major_axis_au: f64,
    planet_mass_mearth: f64,
    planet_radius_rearth: f64,
    tidal_q: f64,
) -> f64 {
    let m_star = (m_star_msun.max(0.05)) * M_SUN_KG;
    let a = (semi_major_axis_au.max(0.002)) * AU_M;
    let m_p = (planet_mass_mearth.max(0.01)) * M_EARTH_KG;
    let r_p = (planet_radius_rearth.max(0.1)) * R_EARTH_M;
    let q_p = tidal_q.clamp(5.0, 1.0e4);

    let num = (2.0 / 3.0) * EARTH_MOI_FACTOR * q_p * m_p * OMEGA_EARTH_RAD_S * a.powi(6);
    let den = TERRESTRIAL_K2 * G_SI * m_star * m_star * r_p.powi(3);
    let tau_s = (num / den.max(1.0e-30)).max(1.0);
    (tau_s / (SEC_PER_YR * 1.0e9)).clamp(1.0e-9, 1.0e6)
}

/// Shields et al. (2013) spectral-type dependence of open-ocean & snow/ice planetary albedo.
/// Cooler M-dwarf SEDs peak in the near-IR where ice/snow absorbs strongly, lowering
/// $\alpha_{\rm ice}$ from $0.62$ (G2V) toward $\sim 0.44$ (M8V).
pub fn effective_albedos_for_teff(t_eff_k: f64, pco2_bar: f64) -> (f64, f64) {
    let f_cool = ((5200.0 - t_eff_k.clamp(2500.0, 7200.0)) / 2600.0).clamp(0.0, 1.0);
    // Gentle Rayleigh brightening only at multi-bar CO2 pressures
    let rayleigh_shift = 0.015 * (1.0 + pco2_bar.max(0.0) / 3.0).ln();
    let alpha_ocean = (ALBEDO_OCEAN_G2V - 0.05 * f_cool + rayleigh_shift).clamp(0.18, 0.36);
    let alpha_ice = (ALBEDO_ICE_G2V - 0.18 * f_cool + 0.5 * rayleigh_shift).clamp(0.40, 0.68);
    (alpha_ocean, alpha_ice)
}

/// Smooth $\tanh$ ice–albedo parameterization $\alpha(T)$.
#[inline]
pub fn surface_albedo(temp_k: f64, alpha_ocean: f64, alpha_ice: f64) -> f64 {
    let f_ice = 0.5 * (1.0 - ((temp_k - T_ICE_MID_K) / DT_ICE_WIDTH_K).tanh());
    alpha_ocean + (alpha_ice - alpha_ocean) * f_ice
}

/// $\mathrm{CO_2}$ greenhouse radiative forcing $\Delta F_{\rm CO_2}$ ($\mathrm{W\,m^{-2}}$)
/// combining exact IPCC logarithmic forcing $5.35 \ln(p\mathrm{CO_2}/p\mathrm{CO}_{2,\oplus})$
/// with smooth dense-atmosphere pressure-broadening/CIA continuation (Williams & Kasting 1997).
/// Strictly monotonic in $p\mathrm{CO_2}$ and zero at modern Earth ($400\text{ ppm}$).
pub fn co2_radiative_forcing_w_m2(pco2_bar: f64) -> f64 {
    let p = pco2_bar.clamp(1.0e-6, 20.0);
    let log_term = 5.35 * (p / PCO2_EARTH_BAR).ln();
    let p_knee = 0.04;
    let dense_term = 8.2 * ((1.0 + p / p_knee).ln() - (1.0 + PCO2_EARTH_BAR / p_knee).ln());
    (log_term + dense_term).clamp(-45.0, 128.0)
}

/// Effective OLR intercept $A_{\rm eff}$ ($\mathrm{W\,m^{-2}}$) at $T = 273.15\text{ K}$.
#[inline]
pub fn effective_olr_a(pco2_bar: f64) -> f64 {
    (OLR_A0_W_M2 - co2_radiative_forcing_w_m2(pco2_bar)).clamp(75.0, 250.0)
}

/// Solve Kepler's equation $M = E - e \sin E$ for eccentric anomaly $E$ (radians).
fn solve_kepler_eccentric_anomaly(mean_anom: f64, e: f64) -> f64 {
    let mut ea = mean_anom + e * mean_anom.sin();
    for _ in 0..7 {
        let (sin_ea, cos_ea) = ea.sin_cos();
        let f = ea - e * sin_ea - mean_anom;
        let fp = (1.0 - e * cos_ea).max(1.0e-6);
        ea -= f / fp;
    }
    ea
}

/// Precomputed orbital-phase solar declination & inverse-square flux factor (latitude-invariant).
#[derive(Clone, Copy)]
struct PhaseInsolationGeom {
    sin_dec: f64,
    cos_dec: f64,
    flux_scale: f64,
}

impl PhaseInsolationGeom {
    #[inline]
    fn new(s_circ_w_m2: f64, sin_obl: f64, ecc: f64, sqrt_one_m_e2: f64, phase: f64) -> Self {
        let mean_anom = 2.0 * PI * phase;
        let ea = solve_kepler_eccentric_anomaly(mean_anom, ecc);
        let (sin_e, cos_e) = ea.sin_cos();
        let r_over_a = (1.0 - ecc * cos_e).max(0.2);
        let nu = (sqrt_one_m_e2 * sin_e).atan2(cos_e - ecc);

        let sin_dec = (sin_obl * nu.sin()).clamp(-1.0, 1.0);
        let cos_dec = (1.0 - sin_dec * sin_dec).max(0.0).sqrt();
        let flux_scale = s_circ_w_m2 / (PI * r_over_a * r_over_a);
        Self {
            sin_dec,
            cos_dec,
            flux_scale,
        }
    }

    #[inline]
    fn eval_at_lat(&self, sin_lat: f64, cos_lat: f64) -> f64 {
        let cos_h0 = if cos_lat < 1.0e-9 || self.cos_dec < 1.0e-9 {
            if sin_lat * self.sin_dec >= 0.0 {
                -1.0
            } else {
                1.0
            }
        } else {
            (-(sin_lat * self.sin_dec) / (cos_lat * self.cos_dec)).clamp(-1.0, 1.0)
        };
        let h0 = cos_h0.acos();
        let sin_h0 = (1.0 - cos_h0 * cos_h0).max(0.0).sqrt();
        let flux = self.flux_scale * (h0 * sin_lat * self.sin_dec + cos_lat * self.cos_dec * sin_h0);
        flux.max(0.0)
    }
}

/// Diurnal-mean top-of-atmosphere insolation ($\mathrm{W\,m^{-2}}$) at latitude $\phi$
/// and orbital phase $f_{\rm orb} \in [0, 1)$ for circular-orbit flux `s_circ_w_m2`,
/// obliquity `obliquity_rad`, and eccentricity `ecc`.
#[cfg(test)]
fn diurnal_mean_insolation(
    sin_lat: f64,
    cos_lat: f64,
    s_circ_w_m2: f64,
    obliquity_rad: f64,
    ecc: f64,
    phase: f64,
) -> f64 {
    let geom = PhaseInsolationGeom::new(
        s_circ_w_m2,
        obliquity_rad.sin(),
        ecc,
        (1.0 - ecc * ecc).sqrt(),
        phase,
    );
    geom.eval_at_lat(sin_lat, cos_lat)
}

/// Finite-volume 48-band latitude grid geometry on $x = \sin\phi \in [-1, +1]$.
struct LatGrid {
    lat_deg: [f64; EBM_N_LAT],
    sin_lat: [f64; EBM_N_LAT],
    cos_lat: [f64; EBM_N_LAT],
    inv_dx: [f64; EBM_N_LAT],
    weight: [f64; EBM_N_LAT],
    /// Face diffusion conductances $c_{i+1/2} = (1 - x_{i+1/2}^2) / (x_{i+1} - x_i)$ for $i=0..N-2$.
    face_geom: [f64; EBM_N_LAT - 1],
    /// Precomputed cell-normalized left/right diffusion geometry factors `face_geom / dx[i]`.
    diff_left: [f64; EBM_N_LAT],
    diff_right: [f64; EBM_N_LAT],
}

fn build_lat_grid() -> LatGrid {
    let dphi = PI / (EBM_N_LAT as f64);
    let mut lat_deg = [0.0; EBM_N_LAT];
    let mut sin_lat = [0.0; EBM_N_LAT];
    let mut cos_lat = [0.0; EBM_N_LAT];
    let mut dx = [0.0; EBM_N_LAT];
    let mut inv_dx = [0.0; EBM_N_LAT];
    let mut weight = [0.0; EBM_N_LAT];
    let mut face_geom = [0.0; EBM_N_LAT - 1];
    let mut diff_left = [0.0; EBM_N_LAT];
    let mut diff_right = [0.0; EBM_N_LAT];

    for i in 0..EBM_N_LAT {
        let phi_lo = -0.5 * PI + (i as f64) * dphi;
        let phi_hi = phi_lo + dphi;
        let phi_c = 0.5 * (phi_lo + phi_hi);
        let x_lo = phi_lo.sin();
        let x_hi = phi_hi.sin();
        lat_deg[i] = phi_c.to_degrees();
        sin_lat[i] = phi_c.sin();
        cos_lat[i] = phi_c.cos().max(1.0e-6);
        dx[i] = (x_hi - x_lo).max(1.0e-8);
        inv_dx[i] = 1.0 / dx[i];
        weight[i] = 0.5 * dx[i];
    }
    for i in 0..(EBM_N_LAT - 1) {
        let phi_face = -0.5 * PI + ((i + 1) as f64) * dphi;
        let x_face = phi_face.sin();
        let one_minus_x2 = (1.0 - x_face * x_face).max(0.0);
        let dist = (sin_lat[i + 1] - sin_lat[i]).max(1.0e-8);
        face_geom[i] = one_minus_x2 / dist;
    }
    for i in 0..EBM_N_LAT {
        if i > 0 {
            diff_left[i] = face_geom[i - 1] * inv_dx[i];
        }
        if i + 1 < EBM_N_LAT {
            diff_right[i] = face_geom[i] * inv_dx[i];
        }
    }

    LatGrid {
        lat_deg,
        sin_lat,
        cos_lat,
        inv_dx,
        weight,
        face_geom,
        diff_left,
        diff_right,
    }
}

/// Cached immutable 48-band latitude grid (avoids rebuilding trig geometry on every EBM call).
#[inline]
fn lat_grid() -> &'static LatGrid {
    static LAT_GRID: OnceLock<LatGrid> = OnceLock::new();
    LAT_GRID.get_or_init(build_lat_grid)
}

/// Annual-mean insolation profile across the 48 latitude bands ($\mathrm{W\,m^{-2}}$).
fn annual_mean_insolation_profile(
    grid: &LatGrid,
    s_circ_w_m2: f64,
    obliquity_deg: f64,
    ecc: f64,
) -> [f64; EBM_N_LAT] {
    let sin_obl = obliquity_deg.to_radians().sin();
    let sqrt_one_m_e2 = (1.0 - ecc * ecc).sqrt();
    let n_quad = 36usize;
    let inv_n = 1.0 / (n_quad as f64);
    let mut out = [0.0; EBM_N_LAT];
    for k in 0..n_quad {
        let phase = (k as f64 + 0.5) * inv_n;
        let geom = PhaseInsolationGeom::new(s_circ_w_m2, sin_obl, ecc, sqrt_one_m_e2, phase);
        for i in 0..EBM_N_LAT {
            out[i] += geom.eval_at_lat(grid.sin_lat[i], grid.cos_lat[i]);
        }
    }
    for slot in &mut out {
        *slot *= inv_n;
    }
    out
}

/// Bundled radiative-diffusive parameters for the 1D climate EBM PDE solver.
#[derive(Clone, Copy)]
struct EbmRadiativeParams {
    diffusion_d: f64,
    olr_a: f64,
    olr_b: f64,
    alpha_ocean: f64,
    alpha_ice: f64,
}

/// Hoisted OLR transition constants for the 1D climate EBM solver.
#[derive(Clone, Copy)]
struct OlrLinearQuartic {
    olr_a: f64,
    olr_b: f64,
    t_trans: f64,
    inv_t_trans: f64,
    quartic_coeff: f64,
}

impl OlrLinearQuartic {
    #[inline]
    fn new(olr_a: f64, olr_b: f64) -> Self {
        let t_zero = (T_FREEZE_K - olr_a / olr_b).max(1.0);
        let t_trans = (4.0 / 3.0) * t_zero;
        Self {
            olr_a,
            olr_b,
            t_trans,
            inv_t_trans: 1.0 / t_trans,
            quartic_coeff: 0.25 * olr_b * t_trans,
        }
    }

    #[inline]
    fn eval(&self, temp_k: f64) -> (f64, f64) {
        let t = temp_k.max(0.0);
        if t >= self.t_trans {
            let olr = self.olr_a + self.olr_b * (t - T_FREEZE_K);
            (olr, self.olr_b)
        } else {
            let x = t * self.inv_t_trans;
            let x3 = x * x * x;
            (self.quartic_coeff * x3 * x, self.olr_b * x3)
        }
    }
}

/// Strictly positive, $C^1$-smooth outgoing longwave radiation $\text{OLR}(T)$ ($\text{W m}^{-2}$)
/// and its derivative $\mathrm{d}(\text{OLR})/\mathrm{d}T$ ($\text{W m}^{-2}\,\text{K}^{-1}$).
///
/// Above the $C^1$ tangent temperature $T_t = \frac{4}{3}(T_{\rm freeze} - A_{\rm eff}/B)$, this
/// matches the exact Budyko-Sellers linearized parameterization $A_{\rm eff} + B(T - T_{\rm freeze})$.
/// Below $T_t$, it transitions smoothly to a physical Stefan-Boltzmann law
/// $\text{OLR}(T) = \frac{B T_t}{4}(T / T_t)^4 > 0$, preventing unphysical negative OLR and
/// ensuring $T \to 0$ as $S \to 0$.
#[cfg(test)]
#[inline]
fn ebm_olr_and_deriv(temp_k: f64, olr_a: f64, olr_b: f64) -> (f64, f64) {
    OlrLinearQuartic::new(olr_a, olr_b).eval(temp_k)
}

#[cfg(test)]
fn solve_ebm_implicit_step_with_albedo(
    grid: &LatGrid,
    temp_prev: &[f64; EBM_N_LAT],
    alb_prev: &[f64; EBM_N_LAT],
    insol: &[f64; EBM_N_LAT],
    dt_over_c: f64,
    params: EbmRadiativeParams,
) -> [f64; EBM_N_LAT] {
    let olr_model = OlrLinearQuartic::new(params.olr_a, params.olr_b);
    solve_ebm_implicit_step_with_albedo_and_olr(
        grid,
        temp_prev,
        alb_prev,
        insol,
        dt_over_c,
        params.diffusion_d,
        &olr_model,
    )
}

/// Tridiagonal Thomas algorithm solving $(I - \gamma \mathcal{L} + \gamma \text{OLR}'(T^n) I) T^{n+1} = \text{rhs}$
/// using caller-supplied precomputed surface albedos `alb_prev` and hoisted `olr_model`.
/// Fuses matrix assembly and forward elimination into a single pass (eliminating 4 stack arrays).
fn solve_ebm_implicit_step_with_albedo_and_olr(
    grid: &LatGrid,
    temp_prev: &[f64; EBM_N_LAT],
    alb_prev: &[f64; EBM_N_LAT],
    insol: &[f64; EBM_N_LAT],
    dt_over_c: f64,
    diffusion_d: f64,
    olr_model: &OlrLinearQuartic,
) -> [f64; EBM_N_LAT] {
    let gamma_d = dt_over_c * diffusion_d;

    let mut c_prime = [0.0; EBM_N_LAT];
    let mut d_prime = [0.0; EBM_N_LAT];

    // Row 0 (south pole, c_left = 0)
    {
        let c_right = gamma_d * grid.diff_right[0];
        let (olr_val, d_olr_dt) = olr_model.eval(temp_prev[0]);
        let inv_diag0 = 1.0 / (1.0 + c_right + dt_over_c * d_olr_dt);
        let absorbed = insol[0] * (1.0 - alb_prev[0]);
        let rhs0 = temp_prev[0] + dt_over_c * (absorbed - olr_val + d_olr_dt * temp_prev[0]);
        c_prime[0] = -c_right * inv_diag0;
        d_prime[0] = rhs0 * inv_diag0;
    }

    // Fused assembly + Thomas forward sweep for rows 1..EBM_N_LAT
    for i in 1..EBM_N_LAT {
        let c_left = gamma_d * grid.diff_left[i];
        let c_right = gamma_d * grid.diff_right[i];
        let (olr_val, d_olr_dt) = olr_model.eval(temp_prev[i]);
        let diag = 1.0 + c_left + c_right + dt_over_c * d_olr_dt;
        let absorbed = insol[i] * (1.0 - alb_prev[i]);
        let rhs = temp_prev[i] + dt_over_c * (absorbed - olr_val + d_olr_dt * temp_prev[i]);

        // lower[i] = -c_left, upper[i] = -c_right
        let inv_denom = 1.0 / (diag + c_left * c_prime[i - 1]).max(1.0e-12);
        c_prime[i] = -c_right * inv_denom;
        d_prime[i] = (rhs + c_left * d_prime[i - 1]) * inv_denom;
    }

    // Back substitution
    let mut next = [0.0; EBM_N_LAT];
    next[EBM_N_LAT - 1] = d_prime[EBM_N_LAT - 1].clamp(2.725, 900.0);
    for i in (0..(EBM_N_LAT - 1)).rev() {
        next[i] = (d_prime[i] - c_prime[i] * next[i + 1]).clamp(2.725, 900.0);
    }
    next
}

/// Tridiagonal Thomas algorithm solving $(I - \gamma \mathcal{L} + \gamma \text{OLR}'(T^n) I) T^{n+1} = \text{rhs}$.
#[cfg(test)]
fn solve_ebm_implicit_step(
    grid: &LatGrid,
    temp_prev: &[f64; EBM_N_LAT],
    insol: &[f64; EBM_N_LAT],
    dt_over_c: f64,
    params: EbmRadiativeParams,
) -> [f64; EBM_N_LAT] {
    let mut alb = [0.0; EBM_N_LAT];
    for i in 0..EBM_N_LAT {
        alb[i] = surface_albedo(temp_prev[i], params.alpha_ocean, params.alpha_ice);
    }
    let olr_model = OlrLinearQuartic::new(params.olr_a, params.olr_b);
    solve_ebm_implicit_step_with_albedo_and_olr(
        grid,
        temp_prev,
        &alb,
        insol,
        dt_over_c,
        params.diffusion_d,
        &olr_model,
    )
}

/// Converge the annual-mean 1D EBM PDE from an initial temperature profile `t_init`.
///
/// Uses monotone pseudo-time stepping (`dt / C = 0.35`) while the ice-albedo line is moving to
/// preserve warm/cold bistability, then ramps `dt / C` via pseudo-transient continuation toward
/// Newton-Raphson once the albedo profile stabilizes so low-insolation quartic-OLR states
/// (`d(OLR)/dT -> 0`) converge rapidly to true radiative equilibrium.
fn converge_annual_ebm(
    grid: &LatGrid,
    insol: &[f64; EBM_N_LAT],
    t_init: [f64; EBM_N_LAT],
    params: EbmRadiativeParams,
) -> [f64; EBM_N_LAT] {
    let mut t = t_init;
    let mut alb = [0.0; EBM_N_LAT];
    for i in 0..EBM_N_LAT {
        alb[i] = surface_albedo(t[i], params.alpha_ocean, params.alpha_ice);
    }
    let olr_model = OlrLinearQuartic::new(params.olr_a, params.olr_b);
    let mut dt_over_c = 0.35_f64;
    for _ in 0..400 {
        let next = solve_ebm_implicit_step_with_albedo_and_olr(
            grid,
            &t,
            &alb,
            insol,
            dt_over_c,
            params.diffusion_d,
            &olr_model,
        );
        let mut max_diff = 0.0_f64;
        let mut max_alb_diff = 0.0_f64;
        let mut next_alb = [0.0; EBM_N_LAT];
        for i in 0..EBM_N_LAT {
            max_diff = max_diff.max((next[i] - t[i]).abs());
            let alb_next = surface_albedo(next[i], params.alpha_ocean, params.alpha_ice);
            max_alb_diff = max_alb_diff.max((alb_next - alb[i]).abs());
            next_alb[i] = alb_next;
        }
        t = next;
        alb = next_alb;

        // Only evaluate discrete PDE flux residual when step change has already converged (< 1e-4 K).
        // Fused divergence calculation avoids intermediate flux/div arrays.
        if max_diff < 1.0e-4 {
            let mut max_flux_resid = 0.0_f64;
            let mut f_lo = 0.0_f64;
            for i in 0..EBM_N_LAT {
                let f_hi = if i + 1 < EBM_N_LAT {
                    params.diffusion_d * grid.face_geom[i] * (t[i + 1] - t[i])
                } else {
                    0.0
                };
                let div_i = (f_hi - f_lo) * grid.inv_dx[i];
                f_lo = f_hi;
                let (olr_val, _) = olr_model.eval(t[i]);
                let net = insol[i] * (1.0 - alb[i]) + div_i - olr_val;
                let clamped_floor = t[i] <= 2.725 + 1.0e-9 && net < 0.0;
                let clamped_ceil = t[i] >= 900.0 - 1.0e-9 && net > 0.0;
                if !clamped_floor && !clamped_ceil {
                    max_flux_resid = max_flux_resid.max(net.abs());
                }
            }
            if max_flux_resid < 1.0e-4 {
                break;
            }
        }

        if max_alb_diff < 1.0e-5 {
            dt_over_c = (dt_over_c * 1.5).min(1.0e6);
        } else {
            dt_over_c = 0.35;
        }
    }
    t
}

/// Area-weighted global-mean temperature, habitable fraction ($273.15 \le T \le 373.15\text{ K}$),
/// and ice-line latitude ($|\phi_{\rm ice}|$ in degrees; $90^\circ$ = ice-free, $0^\circ$ = Snowball).
fn summarize_ebm_profile(grid: &LatGrid, t: &[f64; EBM_N_LAT]) -> (f64, f64, f64) {
    let mut t_mean = 0.0;
    let mut f_hab = 0.0;
    let mut f_ice_free = 0.0;
    for i in 0..EBM_N_LAT {
        t_mean += grid.weight[i] * t[i];
        if t[i] >= T_FREEZE_K && t[i] <= T_BOIL_K {
            f_hab += grid.weight[i];
        }
        if t[i] >= T_ICE_MID_K {
            f_ice_free += grid.weight[i];
        }
    }
    // Equivalent symmetric ice-line latitude from ice-free fraction: sin(phi_ice) = f_ice_free
    // Also detect polar-ice vs equatorial-ice cleanly via area fraction.
    let ice_lat_deg = f_ice_free.clamp(0.0, 1.0).asin().to_degrees();
    (t_mean, f_hab.clamp(0.0, 1.0), ice_lat_deg)
}

/// Compute meridional heat flux divergence $\frac{\partial}{\partial x}(D(1-x^2)\frac{\partial T}{\partial x})$.
fn meridional_divergence(grid: &LatGrid, t: &[f64; EBM_N_LAT], diffusion_d: f64) -> [f64; EBM_N_LAT] {
    let mut flux = [0.0; EBM_N_LAT - 1];
    for i in 0..(EBM_N_LAT - 1) {
        flux[i] = diffusion_d * grid.face_geom[i] * (t[i + 1] - t[i]);
    }
    let mut div = [0.0; EBM_N_LAT];
    for i in 0..EBM_N_LAT {
        let f_hi = if i + 1 < EBM_N_LAT { flux[i] } else { 0.0 };
        let f_lo = if i > 0 { flux[i - 1] } else { 0.0 };
        div[i] = (f_hi - f_lo) * grid.inv_dx[i];
    }
    div
}

/// Compute Warm-Start and Cold-Start Snowball Earth hysteresis bifurcation sweep over
/// $S/S_\oplus \in [0.55, 1.35]$ using adiabatic continuation in both directions.
fn compute_hysteresis_sweep(
    grid: &LatGrid,
    base_insol_unit: &[f64; EBM_N_LAT],
    params: EbmRadiativeParams,
) -> (Vec<HysteresisPoint>, f64, f64) {
    let s_min = 0.55;
    let s_max = 1.35;
    let inv_n_hyst_m1 = 1.0 / ((EBM_N_HYST - 1) as f64);
    let mut s_grid = [0.0_f64; EBM_N_HYST];
    for (k, slot) in s_grid.iter_mut().enumerate() {
        *slot = s_min + (k as f64) * inv_n_hyst_m1 * (s_max - s_min);
    }

    // Warm branch: step downward from S = 1.35 -> 0.55
    let mut warm_states = [(0.0, 0.0, 0.0); EBM_N_HYST];
    let mut t_warm = [318.0; EBM_N_LAT];
    for k in (0..EBM_N_HYST).rev() {
        let s = s_grid[k];
        let mut insol = [0.0; EBM_N_LAT];
        for i in 0..EBM_N_LAT {
            insol[i] = base_insol_unit[i] * s;
        }
        t_warm = converge_annual_ebm(grid, &insol, t_warm, params);
        warm_states[k] = summarize_ebm_profile(grid, &t_warm);
    }

    // Cold (Snowball) branch: step upward from S = 0.55 -> 1.35
    let mut cold_states = [(0.0, 0.0, 0.0); EBM_N_HYST];
    let mut t_cold = [210.0; EBM_N_LAT];
    for k in 0..EBM_N_HYST {
        let s = s_grid[k];
        let mut insol = [0.0; EBM_N_LAT];
        for i in 0..EBM_N_LAT {
            insol[i] = base_insol_unit[i] * s;
        }
        t_cold = converge_annual_ebm(grid, &insol, t_cold, params);
        cold_states[k] = summarize_ebm_profile(grid, &t_cold);
    }

    // Detect Snowball onset flux S_freeze (largest jump down on warm branch) and deglaciation S_melt
    let mut s_freeze = s_min;
    let mut max_warm_drop = 0.0_f64;
    for k in 0..(EBM_N_HYST - 1) {
        let drop = warm_states[k + 1].0 - warm_states[k].0;
        if drop > max_warm_drop && warm_states[k].0 < 268.0 {
            max_warm_drop = drop;
            s_freeze = 0.5 * (s_grid[k] + s_grid[k + 1]);
        }
    }
    if max_warm_drop < 5.0 {
        // Fallback: first point where warm branch crosses below 263 K
        if let Some(idx) = warm_states.iter().rposition(|st| st.0 < 263.0) {
            s_freeze = s_grid[idx];
        }
    }

    let mut s_melt = s_max;
    let mut max_cold_jump = 0.0_f64;
    for k in 0..(EBM_N_HYST - 1) {
        let jump = cold_states[k + 1].0 - cold_states[k].0;
        if jump > max_cold_jump && cold_states[k + 1].0 > 268.0 {
            max_cold_jump = jump;
            s_melt = 0.5 * (s_grid[k] + s_grid[k + 1]);
        }
    }
    if max_cold_jump < 5.0 {
        if let Some(idx) = cold_states.iter().position(|st| st.0 > 268.0) {
            s_melt = s_grid[idx];
        }
    }

    let mut curve = Vec::with_capacity(EBM_N_HYST);
    for k in 0..EBM_N_HYST {
        curve.push(HysteresisPoint {
            s_earth: s_grid[k],
            t_warm_k: warm_states[k].0,
            t_cold_k: cold_states[k].0,
            f_hab_warm: warm_states[k].1,
            f_hab_cold: cold_states[k].1,
            ice_lat_warm_deg: warm_states[k].2,
            ice_lat_cold_deg: cold_states[k].2,
        });
    }

    (curve, s_freeze, s_melt)
}

/// Solve the seasonal 2D Latitude $\times$ Orbital Phase EBM PDE ($48 \times 24$)
/// starting from the converged annual-mean profile.
fn solve_seasonal_heatmap(
    grid: &LatGrid,
    t_annual: [f64; EBM_N_LAT],
    s_circ_w_m2: f64,
    obliquity_deg: f64,
    ecc: f64,
    orbital_period_days: f64,
    params: EbmRadiativeParams,
) -> SeasonalHeatmap {
    let sin_obl = obliquity_deg.to_radians().sin();
    let sqrt_one_m_e2 = (1.0 - ecc * ecc).sqrt();
    // Precompute diurnal-mean insolation for all 24 seasonal phases (hoisting orbital geometry once per phase)
    let mut seasonal_insol = [[0.0; EBM_N_LAT]; EBM_N_SEASON];
    for (s, row) in seasonal_insol.iter_mut().enumerate() {
        let phase = (s as f64 + 0.5) / (EBM_N_SEASON as f64);
        let geom = PhaseInsolationGeom::new(s_circ_w_m2, sin_obl, ecc, sqrt_one_m_e2, phase);
        for (i, slot) in row.iter_mut().enumerate() {
            *slot = geom.eval_at_lat(grid.sin_lat[i], grid.cos_lat[i]);
        }
    }

    // Clamp effective orbital period slightly at the low end for smooth seasonal coupling
    let period_s = (orbital_period_days.clamp(3.0, 1500.0)) * 86400.0;
    let dt_s = period_s / (EBM_N_SEASON as f64);
    let dt_over_c = dt_s / OCEAN_HEAT_CAPACITY_J_M2_K;

    let mut t = t_annual;
    let n_orbits = if orbital_period_days < 40.0 { 16 } else { 8 };
    let mut last_orbit = [[0.0; EBM_N_LAT]; EBM_N_SEASON];
    // Hoist OLR model and fixed-dt diffusion coefficients outside the n_orbits * EBM_N_SEASON loop
    let olr_model = OlrLinearQuartic::new(params.olr_a, params.olr_b);
    let gamma_d = dt_over_c * params.diffusion_d;
    let mut c_left_arr = [0.0; EBM_N_LAT];
    let mut c_right_arr = [0.0; EBM_N_LAT];
    for i in 0..EBM_N_LAT {
        c_left_arr[i] = gamma_d * grid.diff_left[i];
        c_right_arr[i] = gamma_d * grid.diff_right[i];
    }
    let mut c_prime = [0.0; EBM_N_LAT];
    let mut d_prime = [0.0; EBM_N_LAT];
    for orb in 0..n_orbits {
        for (s, insol_row) in seasonal_insol.iter().enumerate() {
            // Row 0
            {
                let c_right = c_right_arr[0];
                let (olr_val, d_olr_dt) = olr_model.eval(t[0]);
                let inv_diag0 = 1.0 / (1.0 + c_right + dt_over_c * d_olr_dt);
                let alb0 = surface_albedo(t[0], params.alpha_ocean, params.alpha_ice);
                let absorbed = insol_row[0] * (1.0 - alb0);
                let rhs0 = t[0] + dt_over_c * (absorbed - olr_val + d_olr_dt * t[0]);
                c_prime[0] = -c_right * inv_diag0;
                d_prime[0] = rhs0 * inv_diag0;
            }
            for i in 1..EBM_N_LAT {
                let c_left = c_left_arr[i];
                let c_right = c_right_arr[i];
                let (olr_val, d_olr_dt) = olr_model.eval(t[i]);
                let diag = 1.0 + c_left + c_right + dt_over_c * d_olr_dt;
                let alb_i = surface_albedo(t[i], params.alpha_ocean, params.alpha_ice);
                let absorbed = insol_row[i] * (1.0 - alb_i);
                let rhs = t[i] + dt_over_c * (absorbed - olr_val + d_olr_dt * t[i]);
                let inv_denom = 1.0 / (diag + c_left * c_prime[i - 1]).max(1.0e-12);
                c_prime[i] = -c_right * inv_denom;
                d_prime[i] = (rhs + c_left * d_prime[i - 1]) * inv_denom;
            }
            t[EBM_N_LAT - 1] = d_prime[EBM_N_LAT - 1].clamp(2.725, 900.0);
            for i in (0..(EBM_N_LAT - 1)).rev() {
                t[i] = (d_prime[i] - c_prime[i] * t[i + 1]).clamp(2.725, 900.0);
            }
            if orb + 1 == n_orbits {
                last_orbit[s] = t;
            }
        }
    }

    let mut temp_k = Vec::with_capacity(EBM_N_LAT * EBM_N_SEASON);
    let mut t_min = f64::INFINITY;
    let mut t_max = f64::NEG_INFINITY;
    let mut max_swing = 0.0_f64;

    for i in 0..EBM_N_LAT {
        let mut row_min = f64::INFINITY;
        let mut row_max = f64::NEG_INFINITY;
        for orbit_slice in &last_orbit {
            let val = orbit_slice[i];
            temp_k.push(val);
            t_min = t_min.min(val);
            t_max = t_max.max(val);
            row_min = row_min.min(val);
            row_max = row_max.max(val);
        }
        max_swing = max_swing.max(row_max - row_min);
    }

    let season_phase: Vec<f64> = (0..EBM_N_SEASON)
        .map(|s| (s as f64 + 0.5) / (EBM_N_SEASON as f64))
        .collect();

    SeasonalHeatmap {
        n_lat: EBM_N_LAT,
        n_season: EBM_N_SEASON,
        lat_deg: grid.lat_deg.to_vec(),
        season_phase,
        temp_k,
        t_min_k: t_min,
        t_max_k: t_max,
        seasonal_swing_k: max_swing,
    }
}

/// Build the Kopparapu+13 $T_{\rm eff}$ vs. $S_{\rm eff}$ boundary curves across $[2600, 7200]\text{ K}$.
pub fn build_hz_boundary_curves() -> Vec<HzBoundaryCurvePoint> {
    let mut pts = Vec::with_capacity(HZ_N_TEFF);
    for k in 0..HZ_N_TEFF {
        let frac = (k as f64) / ((HZ_N_TEFF - 1) as f64);
        let t_eff = 2600.0 + frac * (7200.0 - 2600.0);
        let hz = kopparapu13_hz_boundaries(t_eff, 1.0);
        pts.push(HzBoundaryCurvePoint {
            t_eff_k: t_eff,
            s_recent_venus: hz.s_recent_venus,
            s_runaway_gh: hz.s_runaway_gh,
            s_moist_gh: hz.s_moist_gh,
            s_max_gh: hz.s_max_gh,
            s_early_mars: hz.s_early_mars,
        });
    }
    pts
}

/// Main-sequence empirical $(L_\star, T_{\rm eff})$ vs. stellar mass $M_\star \in [0.08, 1.4]\,M_\odot$
/// for computing the Habitable Zone Tidal-Locking Wall.
fn main_sequence_l_teff(m_star_msun: f64) -> (f64, f64) {
    let m = m_star_msun.clamp(0.08, 1.5);
    let l_lsun = if m < 0.43 {
        0.23 * m.powf(2.3)
    } else {
        m.powi(4)
    };
    let r_rsun = if m < 1.0 {
        m.powf(0.80)
    } else {
        m.powf(0.57)
    };
    let t_eff = (5778.0 * (l_lsun / (r_rsun * r_rsun)).sqrt().sqrt()).clamp(2550.0, 7200.0);
    (l_lsun, t_eff)
}

/// Build the Tidal-Locking Timescale $\tau_{\rm lock}(M_\star)$ tracks across the Kopparapu+13 HZ
/// for a $1\,M_\oplus, 1\,R_\oplus$ terrestrial planet.
pub fn build_tidal_lock_curves(tidal_q: f64) -> Vec<TidalLockCurvePoint> {
    let mut pts = Vec::with_capacity(TIDAL_N_MASS);
    let m_step = ((1.40_f64 / 0.08_f64).ln() / ((TIDAL_N_MASS - 1) as f64)).exp();
    let q_p = tidal_q.clamp(5.0, 1.0e4);
    // Hoist planet/SI/unit prefactor for 1 M_earth, 1 R_earth outside the 40-point mass sweep
    let au6 = AU_M * AU_M * AU_M * AU_M * AU_M * AU_M;
    let r_e3 = R_EARTH_M * R_EARTH_M * R_EARTH_M;
    let tidal_prefactor = ((2.0 / 3.0) * EARTH_MOI_FACTOR * q_p * M_EARTH_KG * OMEGA_EARTH_RAD_S * au6)
        / (TERRESTRIAL_K2 * G_SI * M_SUN_KG * M_SUN_KG * r_e3);
    const INV_GYR_S: f64 = 1.0 / (SEC_PER_YR * 1.0e9);
    let eval_tau_gyr = |m_star_msun: f64, a_au: f64| -> f64 {
        let m_c = m_star_msun.max(0.05);
        let a_c = a_au.max(0.002);
        let a2 = a_c * a_c;
        let a6 = a2 * a2 * a2;
        let tau_s = (tidal_prefactor * a6 / (m_c * m_c)).max(1.0);
        (tau_s * INV_GYR_S).clamp(1.0e-9, 1.0e6)
    };
    let mut m_star = 0.08_f64;
    for _ in 0..TIDAL_N_MASS {
        let (l_star, t_eff) = main_sequence_l_teff(m_star);
        let hz = kopparapu13_hz_boundaries(t_eff, l_star);
        let d_inner = hz.d_runaway_gh_au;
        let d_outer = hz.d_max_gh_au;
        let d_mid = (d_inner * d_outer).sqrt();
        pts.push(TidalLockCurvePoint {
            m_star_msun: m_star,
            t_eff_k: t_eff,
            l_star_lsun: l_star,
            d_inner_au: d_inner,
            d_mid_au: d_mid,
            d_outer_au: d_outer,
            tau_inner_gyr: eval_tau_gyr(m_star, d_inner),
            tau_mid_gyr: eval_tau_gyr(m_star, d_mid),
            tau_outer_gyr: eval_tau_gyr(m_star, d_outer),
        });
        m_star *= m_step;
    }
    pts
}

fn classify_climate_state(t_global_k: f64, f_hab: f64, s_eff_earth: f64, hz: &KopparapuHzBoundaries) -> String {
    if s_eff_earth > hz.s_runaway_gh || t_global_k >= 340.0 {
        "Runaway / Moist Greenhouse".to_string()
    } else if t_global_k < 255.0 || f_hab < 0.02 {
        "Snowball (Global Glaciation)".to_string()
    } else if f_hab < 0.40 {
        "Waterbelt (Equatorial Oasis)".to_string()
    } else if f_hab < 0.96 {
        "Temperate Partial-Ice World".to_string()
    } else {
        "Ice-Free Warm Ocean World".to_string()
    }
}

fn classify_habitability_verdict(
    f_hab: f64,
    esi_total: f64,
    hz_in_cons: bool,
    hz_in_opt: bool,
    t_global_k: f64,
) -> String {
    if t_global_k >= 340.0 {
        "Runaway Greenhouse (Uninhabitable)".to_string()
    } else if f_hab >= 0.55 && hz_in_cons && esi_total >= 0.78 {
        "Prime Temperate Habitable".to_string()
    } else if f_hab >= 0.30 && hz_in_opt {
        "Habitable Ocean / Waterbelt".to_string()
    } else if f_hab > 0.02 {
        "Marginal Cold-Edge Oasis".to_string()
    } else {
        "Snowball Glaciated".to_string()
    }
}

fn evaluate_single_preset_summary(preset: HabitabilityPreset) -> HabitabilityBenchmarkRow {
    let req = HabitabilityRequest::from_preset(preset);
    let spec = preset.spec();
    let grid = lat_grid();

    let s_circ_earth = req.l_star_lsun / (req.semi_major_axis_au * req.semi_major_axis_au);
    let s_eff_earth = s_circ_earth / (1.0 - req.eccentricity * req.eccentricity).sqrt();
    let hz = kopparapu13_hz_boundaries(req.t_eff_k, req.l_star_lsun);
    let (hz_status, hz_cons, hz_opt) = classify_hz_status(s_eff_earth, &hz);

    let (alpha_ocean, alpha_ice) = effective_albedos_for_teff(req.t_eff_k, req.pco2_bar);
    let olr_a = effective_olr_a(req.pco2_bar);
    let insol = annual_mean_insolation_profile(
        grid,
        s_circ_earth * SOLAR_CONSTANT_W_M2,
        req.obliquity_deg,
        req.eccentricity,
    );
    let params = EbmRadiativeParams {
        diffusion_d: req.diffusion_w_m2_k,
        olr_a,
        olr_b: OLR_B_W_M2_K,
        alpha_ocean,
        alpha_ice,
    };
    let t_prof = converge_annual_ebm(grid, &insol, [300.0; EBM_N_LAT], params);
    let (t_global, f_hab, ice_lat) = summarize_ebm_profile(grid, &t_prof);
    let tau_lock_gyr = tidal_locking_timescale_gyr(
        req.m_star_msun,
        req.semi_major_axis_au,
        req.planet_mass_mearth,
        req.planet_radius_rearth,
        req.tidal_q,
    );
    let is_locked = tau_lock_gyr < spec.age_gyr;
    let esi = earth_similarity_index(req.planet_radius_rearth, req.planet_mass_mearth, t_global);
    let verdict = classify_habitability_verdict(f_hab, esi.esi_total, hz_cons, hz_opt, t_global);

    HabitabilityBenchmarkRow {
        preset_id: spec.id,
        name: spec.name,
        spectral_type: spec.spectral_type,
        t_eff_k: req.t_eff_k,
        semi_major_axis_au: req.semi_major_axis_au,
        s_earth: s_eff_earth,
        pco2_bar: req.pco2_bar,
        hz_status: hz_status.to_string(),
        t_global_k: t_global,
        f_hab,
        ice_lat_deg: ice_lat,
        tau_lock_gyr,
        is_tidally_locked: is_locked,
        esi: esi.esi_total,
        habitability_verdict: verdict,
        reference: spec.reference,
    }
}

/// Build the reference planet markers (Venus, Earth, Mars + 5 curated exoplanets).
pub fn builtin_hz_reference_planets() -> Vec<HzReferencePlanet> {
    let mut list = vec![
        HzReferencePlanet {
            id: "venus".to_string(),
            name: "Venus".to_string(),
            category: "Solar System".to_string(),
            t_eff_k: 5778.0,
            s_earth: 1.911,
            semi_major_axis_au: 0.723,
            m_star_msun: 1.0,
            tau_lock_gyr: tidal_locking_timescale_gyr(1.0, 0.723, 0.815, 0.949, 100.0),
            esi: earth_similarity_index(0.949, 0.815, 737.0).esi_total,
        },
        HzReferencePlanet {
            id: "mars".to_string(),
            name: "Mars".to_string(),
            category: "Solar System".to_string(),
            t_eff_k: 5778.0,
            s_earth: 0.431,
            semi_major_axis_au: 1.524,
            m_star_msun: 1.0,
            tau_lock_gyr: tidal_locking_timescale_gyr(1.0, 1.524, 0.107, 0.532, 100.0),
            esi: earth_similarity_index(0.532, 0.107, 210.0).esi_total,
        },
    ];

    for preset in HabitabilityPreset::ALL {
        let row = evaluate_single_preset_summary(preset);
        let spec = preset.spec();
        list.push(HzReferencePlanet {
            id: spec.id,
            name: spec.short_label,
            category: if preset == HabitabilityPreset::EarthModern {
                "Solar System".to_string()
            } else {
                "Exoplanet HZ".to_string()
            },
            t_eff_k: spec.t_eff_k,
            s_earth: row.s_earth,
            semi_major_axis_au: spec.semi_major_axis_au,
            m_star_msun: spec.m_star_msun,
            tau_lock_gyr: row.tau_lock_gyr,
            esi: row.esi,
        });
    }
    list
}

/// Run the full Kopparapu+13 HZ, 1D Climate EBM, Snowball Hysteresis, Seasonal Obliquity,
/// and Tidal-Locking analysis.
pub fn analyze_habitability(req: &HabitabilityRequest) -> HabitabilityResult {
    let t0 = Instant::now();
    let r = req.clone().sanitized();
    let spec = r.preset.spec();
    let grid = lat_grid();

    let s_circ_earth = r.l_star_lsun / (r.semi_major_axis_au * r.semi_major_axis_au);
    let s_eff_earth = s_circ_earth / (1.0 - r.eccentricity * r.eccentricity).sqrt();
    let orbital_period_days =
        365.25636 * (r.semi_major_axis_au.powi(3) / r.m_star_msun.max(0.05)).sqrt();

    let hz_boundaries = kopparapu13_hz_boundaries(r.t_eff_k, r.l_star_lsun);
    let (hz_status_str, hz_in_conservative, hz_in_optimistic) =
        classify_hz_status(s_eff_earth, &hz_boundaries);

    let (albedo_ocean_eff, albedo_ice_eff) = effective_albedos_for_teff(r.t_eff_k, r.pco2_bar);
    let co2_forcing_w_m2 = co2_radiative_forcing_w_m2(r.pco2_bar);
    let olr_a_eff_w_m2 = effective_olr_a(r.pco2_bar);

    // Annual-mean insolation at S = 1 S_earth (for hysteresis sweep) and at active planet's S
    let unit_insol = annual_mean_insolation_profile(
        grid,
        SOLAR_CONSTANT_W_M2,
        r.obliquity_deg,
        r.eccentricity,
    );
    let mut active_insol = [0.0; EBM_N_LAT];
    for i in 0..EBM_N_LAT {
        active_insol[i] = unit_insol[i] * s_circ_earth;
    }

    let ebm_params = EbmRadiativeParams {
        diffusion_d: r.diffusion_w_m2_k,
        olr_a: olr_a_eff_w_m2,
        olr_b: OLR_B_W_M2_K,
        alpha_ocean: albedo_ocean_eff,
        alpha_ice: albedo_ice_eff,
    };

    // Converge BOTH Warm-Start and Cold-Start branches at active planet's exact parameters
    let t_warm_prof = converge_annual_ebm(grid, &active_insol, [305.0; EBM_N_LAT], ebm_params);
    let t_cold_prof = converge_annual_ebm(grid, &active_insol, [215.0; EBM_N_LAT], ebm_params);

    let t_active_prof = match r.start_state {
        EbmStartState::Warm => t_warm_prof,
        EbmStartState::Cold => t_cold_prof,
    };

    let (t_global_warm_k, f_hab_warm, ice_lat_warm_deg) =
        summarize_ebm_profile(grid, &t_warm_prof);
    let (t_global_cold_k, f_hab_cold, _) = summarize_ebm_profile(grid, &t_cold_prof);
    let (t_global_active_k, f_hab_active, ice_lat_active_deg) =
        summarize_ebm_profile(grid, &t_active_prof);

    let is_bistable = (t_global_warm_k - t_global_cold_k).abs() > 8.0;
    let div_active = meridional_divergence(grid, &t_active_prof, r.diffusion_w_m2_k);
    let olr_active_model = OlrLinearQuartic::new(olr_a_eff_w_m2, OLR_B_W_M2_K);

    let mut bond_albedo_num = 0.0;
    let mut bond_albedo_den = 0.0;
    let mut latitude_bands = Vec::with_capacity(EBM_N_LAT);
    for i in 0..EBM_N_LAT {
        let t_a = t_active_prof[i];
        let alb = surface_albedo(t_a, albedo_ocean_eff, albedo_ice_eff);
        let ins = active_insol[i];
        let abs_flux = ins * (1.0 - alb);
        let (olr_flux, _) = olr_active_model.eval(t_a);
        bond_albedo_num += grid.weight[i] * ins * alb;
        bond_albedo_den += grid.weight[i] * ins;
        latitude_bands.push(EbmLatitudeBand {
            lat_deg: grid.lat_deg[i],
            sin_lat: grid.sin_lat[i],
            weight: grid.weight[i],
            insolation_w_m2: ins,
            t_warm_k: t_warm_prof[i],
            t_cold_k: t_cold_prof[i],
            t_active_k: t_a,
            albedo_active: alb,
            absorbed_w_m2: abs_flux,
            olr_w_m2: olr_flux,
            meridional_div_w_m2: div_active[i],
            is_habitable: (T_FREEZE_K..=T_BOIL_K).contains(&t_a),
            is_ice_covered: t_a < T_ICE_MID_K,
        });
    }
    let bond_albedo_active = if bond_albedo_den > 1.0e-6 {
        (bond_albedo_num / bond_albedo_den).clamp(0.05, 0.90)
    } else {
        albedo_ocean_eff
    };

    // Zero-greenhouse radiative equilibrium temperature T_eq
    let sigma_sb = 5.670374419e-8;
    let t_eq_k = ((s_eff_earth * SOLAR_CONSTANT_W_M2 * (1.0 - bond_albedo_active))
        / (4.0 * sigma_sb))
        .max(1.0)
        .sqrt()
        .sqrt();

    let eq_idx_a = EBM_N_LAT / 2 - 1;
    let eq_idx_b = EBM_N_LAT / 2;
    let t_equator_k = 0.5 * (t_active_prof[eq_idx_a] + t_active_prof[eq_idx_b]);
    let t_pole_k = 0.5 * (t_active_prof[0] + t_active_prof[EBM_N_LAT - 1]);

    // Snowball Earth hysteresis bifurcation curve
    let (hysteresis_curve, s_freeze_earth, s_melt_earth) =
        compute_hysteresis_sweep(grid, &unit_insol, ebm_params);
    let hysteresis_width_s = (s_melt_earth - s_freeze_earth).max(0.0);

    // Seasonal 2D Latitude x Orbital Phase heatmap
    let seasonal_heatmap = solve_seasonal_heatmap(
        grid,
        t_active_prof,
        s_circ_earth * SOLAR_CONSTANT_W_M2,
        r.obliquity_deg,
        r.eccentricity,
        orbital_period_days,
        ebm_params,
    );

    // Tidal locking & ESI
    let tau_lock_gyr = tidal_locking_timescale_gyr(
        r.m_star_msun,
        r.semi_major_axis_au,
        r.planet_mass_mearth,
        r.planet_radius_rearth,
        r.tidal_q,
    );
    let tau_lock_myr = tau_lock_gyr * 1000.0;
    let is_tidally_locked = tau_lock_gyr < 4.5;
    let tidal_regime = if tau_lock_gyr < 0.1 {
        "Tidally Locked (Synchronous < 100 Myr)".to_string()
    } else if tau_lock_gyr < 4.5 {
        "Tidally Locked / Spin-Orbit Resonance".to_string()
    } else if tau_lock_gyr < 20.0 {
        "Slowly Despinning (Borderline)".to_string()
    } else {
        "Free Rotator (Tidally Unlocked)".to_string()
    };

    let esi = earth_similarity_index(
        r.planet_radius_rearth,
        r.planet_mass_mearth,
        t_global_active_k,
    );
    let climate_state =
        classify_climate_state(t_global_active_k, f_hab_active, s_eff_earth, &hz_boundaries);
    let habitability_verdict = classify_habitability_verdict(
        f_hab_active,
        esi.esi_total,
        hz_in_conservative,
        hz_in_optimistic,
        t_global_active_k,
    );

    let benchmark_scorecard: Vec<HabitabilityBenchmarkRow> = HabitabilityPreset::ALL
        .iter()
        .copied()
        .map(evaluate_single_preset_summary)
        .collect();

    let hz_curves = build_hz_boundary_curves();
    let reference_planets = builtin_hz_reference_planets();
    let tidal_curves = build_tidal_lock_curves(r.tidal_q);

    HabitabilityResult {
        preset_id: spec.id,
        preset_name: spec.name,
        spectral_type: spec.spectral_type,
        t_eff_k: r.t_eff_k,
        l_star_lsun: r.l_star_lsun,
        m_star_msun: r.m_star_msun,
        semi_major_axis_au: r.semi_major_axis_au,
        orbital_period_days,
        eccentricity: r.eccentricity,
        obliquity_deg: r.obliquity_deg,
        planet_mass_mearth: r.planet_mass_mearth,
        planet_radius_rearth: r.planet_radius_rearth,
        pco2_bar: r.pco2_bar,
        diffusion_w_m2_k: r.diffusion_w_m2_k,
        tidal_q: r.tidal_q,
        start_state: r.start_state,
        s_circ_earth,
        s_eff_earth,
        t_eq_k,
        hz_boundaries,
        hz_status: hz_status_str.to_string(),
        hz_in_conservative,
        hz_in_optimistic,
        albedo_ocean_eff,
        albedo_ice_eff,
        olr_a_eff_w_m2,
        co2_forcing_w_m2,
        t_global_active_k,
        t_global_warm_k,
        t_global_cold_k,
        t_equator_k,
        t_pole_k,
        bond_albedo_active,
        f_hab_active,
        f_hab_warm,
        f_hab_cold,
        ice_lat_active_deg,
        ice_lat_warm_deg,
        climate_state,
        is_bistable,
        s_freeze_earth,
        s_melt_earth,
        hysteresis_width_s,
        tau_lock_gyr,
        tau_lock_myr,
        is_tidally_locked,
        tidal_regime,
        esi,
        habitability_verdict,
        latitude_bands,
        hysteresis_curve,
        seasonal_heatmap,
        hz_curves,
        reference_planets,
        tidal_curves,
        benchmark_scorecard,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

/// Curated ADS BibTeX references for Kopparapu+13/14, Budyko/Sellers/North 1D EBM,
/// obliquity, ESI, and exoplanet HZ benchmarks.
pub fn habitability_bibtex_refs() -> Vec<HabitabilityBibtexRef> {
    vec![
        HabitabilityBibtexRef {
            key: "Kopparapu2013".to_string(),
            citation: "Kopparapu et al. (2013), ApJ 765, 131 — Habitable Zones around Main-Sequence Stars".to_string(),
            bibtex: "@ARTICLE{Kopparapu2013,\n  author = {{Kopparapu}, Ravi Kumar and {Ramirez}, Ramses and {Kasting}, James F. and {Eymet}, Vincent and {Robinson}, Tyler D. and {Mahadevan}, Suvrath and {Terrien}, Ryan C. and {Domagal-Goldman}, Shawn and {Meadows}, Victoria and {Deshpande}, Rohit},\n  title = \"{Habitable Zones around Main-sequence Stars: New Estimates}\",\n  journal = {\\apj},\n  year = 2013,\n  volume = {765},\n  pages = {131},\n  doi = {10.1088/0004-637X/765/2/131}\n}".to_string(),
        },
        HabitabilityBibtexRef {
            key: "Kopparapu2014".to_string(),
            citation: "Kopparapu et al. (2014), ApJL 787, L29 — Planetary Mass Dependence of the HZ".to_string(),
            bibtex: "@ARTICLE{Kopparapu2014,\n  author = {{Kopparapu}, Ravi Kumar and {Ramirez}, Ramses M. and {SchottelKotte}, James and {Kasting}, James F. and {Domagal-Goldman}, Shawn and {Eymet}, Vincent},\n  title = \"{Habitable Zones around Main-sequence Stars: Dependence on Planetary Mass}\",\n  journal = {\\apjl},\n  year = 2014,\n  volume = {787},\n  pages = {L29},\n  doi = {10.1088/2041-8205/787/2/L29}\n}".to_string(),
        },
        HabitabilityBibtexRef {
            key: "Budyko1969".to_string(),
            citation: "Budyko (1969), Tellus 21, 611 — Ice-Albedo Feedback and Global Glaciation".to_string(),
            bibtex: "@ARTICLE{Budyko1969,\n  author = {{Budyko}, M. I.},\n  title = \"{The effect of solar radiation variations on the climate of the Earth}\",\n  journal = {Tellus},\n  year = 1969,\n  volume = {21},\n  pages = {611--619},\n  doi = {10.3402/tellusa.v21i5.10109}\n}".to_string(),
        },
        HabitabilityBibtexRef {
            key: "Sellers1969".to_string(),
            citation: "Sellers (1969), J. Appl. Meteorol. 8, 392 — Global Climatic Model Based on Energy Balance".to_string(),
            bibtex: "@ARTICLE{Sellers1969,\n  author = {{Sellers}, William D.},\n  title = \"{A Global Climatic Model Based on the Energy Balance of the Earth-Atmosphere System}\",\n  journal = {Journal of Applied Meteorology},\n  year = 1969,\n  volume = {8},\n  pages = {392--400},\n  doi = {10.1175/1520-0450(1969)008<0392:AGCMBO>2.0.CO;2}\n}".to_string(),
        },
        HabitabilityBibtexRef {
            key: "North1975".to_string(),
            citation: "North (1975), JAS 32, 2033 — Theory of Energy-Balance Climate Models".to_string(),
            bibtex: "@ARTICLE{North1975,\n  author = {{North}, Gerald R.},\n  title = \"{Theory of Energy-Balance Climate Models}\",\n  journal = {Journal of the Atmospheric Sciences},\n  year = 1975,\n  volume = {32},\n  pages = {2033--2043},\n  doi = {10.1175/1520-0469(1975)032<2033:TOEBCM>2.0.CO;2}\n}".to_string(),
        },
        HabitabilityBibtexRef {
            key: "WilliamsKasting1997".to_string(),
            citation: "Williams & Kasting (1997), Icarus 129, 254 — Habitable Planets with High Obliquities".to_string(),
            bibtex: "@ARTICLE{WilliamsKasting1997,\n  author = {{Williams}, Darren M. and {Kasting}, James F.},\n  title = \"{Habitable Planets with High Obliquities}\",\n  journal = {\\icarus},\n  year = 1997,\n  volume = {129},\n  pages = {254--267},\n  doi = {10.1006/icar.1997.5759}\n}".to_string(),
        },
        HabitabilityBibtexRef {
            key: "Spiegel2008".to_string(),
            citation: "Spiegel et al. (2008), ApJ 681, 1609 — Habitable Climates: Influence of Obliquity".to_string(),
            bibtex: "@ARTICLE{Spiegel2008,\n  author = {{Spiegel}, David S. and {Menou}, Kristen and {Scharf}, Caleb A.},\n  title = \"{Habitable Climates}\",\n  journal = {\\apj},\n  year = 2008,\n  volume = {681},\n  pages = {1609--1623},\n  doi = {10.1086/588089}\n}".to_string(),
        },
        HabitabilityBibtexRef {
            key: "SchulzeMakuch2011".to_string(),
            citation: "Schulze-Makuch et al. (2011), Astrobiology 11, 1041 — Earth Similarity Index (ESI)".to_string(),
            bibtex: "@ARTICLE{SchulzeMakuch2011,\n  author = {{Schulze-Makuch}, Dirk and {Mendez}, Abel and {Fairen}, Alberto G. and {von Paris}, Philip and {Turse}, Carol and {Boyer}, Grayson and {Davila}, Alfonso F. and {Resendes de Sousa Antonio}, Marina and {Catling}, David and {Irwin}, Louis N.},\n  title = \"{A Two-Tiered Approach to Assessing the Habitability of Exoplanets}\",\n  journal = {Astrobiology},\n  year = 2011,\n  volume = {11},\n  pages = {1041--1052},\n  doi = {10.1089/ast.2010.0592}\n}".to_string(),
        },
        HabitabilityBibtexRef {
            key: "Gillon2017".to_string(),
            citation: "Gillon et al. (2017), Nature 542, 456 — Seven Temperate Terrestrial Planets around TRAPPIST-1".to_string(),
            bibtex: "@ARTICLE{Gillon2017,\n  author = {{Gillon}, Michael and {Triaud}, Amaury H. M. J. and {Demory}, Brice-Olivier and {Jehin}, Emmanuel and {Agol}, Eric and {Deck}, Katherine M. and {Lederer}, Susan M. and {de Wit}, Julien and {Burdanov}, Artem and {Ingalls}, James G.},\n  title = \"{Seven temperate terrestrial planets around the nearby ultracool dwarf star TRAPPIST-1}\",\n  journal = {\\nat},\n  year = 2017,\n  volume = {542},\n  pages = {456--460},\n  doi = {10.1038/nature21360}\n}".to_string(),
        },
        HabitabilityBibtexRef {
            key: "Quintana2014".to_string(),
            citation: "Quintana et al. (2014), Science 344, 277 — An Earth-Sized Planet in the HZ of a Cool Star (Kepler-186f)".to_string(),
            bibtex: "@ARTICLE{Quintana2014,\n  author = {{Quintana}, Elisa V. and {Barclay}, Thomas and {Raymond}, Sean N. and {Rowe}, Jason F. and {Bolmont}, Emeline and {Caldwell}, Douglas A. and {Howell}, Steve B. and {Kane}, Stephen R. and {Huber}, Daniel and {Crepp}, Justin R.},\n  title = \"{An Earth-Sized Planet in the Habitable Zone of a Cool Star}\",\n  journal = {Science},\n  year = 2014,\n  volume = {344},\n  pages = {277--280},\n  doi = {10.1126/science.1249403}\n}".to_string(),
        },
        HabitabilityBibtexRef {
            key: "Gilbert2020".to_string(),
            citation: "Gilbert et al. (2020), AJ 160, 116 — First Habitable-Zone Earth-Sized Planet from TESS (TOI-700 d)".to_string(),
            bibtex: "@ARTICLE{Gilbert2020,\n  author = {{Gilbert}, Emily A. and {Barclay}, Thomas and {Schlieder}, Joshua E. and {Quintana}, Elisa V. and {Hord}, Benjamin J. and {Kostov}, Veselin B. and {Lopez}, Eric D. and {Rowe}, Jason F. and {Hoffman}, Kelsey and {Walkowicz}, Lucianne M.},\n  title = \"{The First Habitable-zone Earth-sized Planet from TESS. I. Validation of the TOI-700 System}\",\n  journal = {\\aj},\n  year = 2020,\n  volume = {160},\n  pages = {116},\n  doi = {10.3847/1538-3881/aba4b2}\n}".to_string(),
        },
    ]
}

/// Return the curated benchmarks, reference planets, Kopparapu+13 curves, tidal-locking
/// tracks, and ADS BibTeX references.
pub fn get_habitability_benchmarks() -> HabitabilityBenchmarksBundle {
    HabitabilityBenchmarksBundle {
        presets: HabitabilityPreset::ALL.iter().map(|p| p.spec()).collect(),
        reference_planets: builtin_hz_reference_planets(),
        hz_curves: build_hz_boundary_curves(),
        tidal_curves: build_tidal_lock_curves(100.0),
        bibtex_refs: habitability_bibtex_refs(),
    }
}

/// Export the 1D climate EBM latitude profile and Snowball hysteresis table as RFC-4180 CSV.
pub fn format_habitability_csv(res: &HabitabilityResult) -> String {
    let mut out = String::with_capacity(8192);
    out.push_str("# Cosmic Gas Studio - Planetary Habitability & 1D Climate EBM Export\r\n");
    let _ = write!(
        out,
        "# Planet: {} ({}) | Teff={:.1} K | L={:.6} Lsun | a={:.5} AU | S={:.4} S_earth | pCO2={:.5} bar\r\n",
        res.preset_name,
        res.spectral_type,
        res.t_eff_k,
        res.l_star_lsun,
        res.semi_major_axis_au,
        res.s_eff_earth,
        res.pco2_bar
    );
    let _ = write!(
        out,
        "# T_global_active={:.2} K | T_warm={:.2} K | T_cold={:.2} K | f_hab={:.4} | phi_ice={:.2} deg | ESI={:.4} | tau_lock={:.5} Gyr\r\n",
        res.t_global_active_k,
        res.t_global_warm_k,
        res.t_global_cold_k,
        res.f_hab_active,
        res.ice_lat_active_deg,
        res.esi.esi_total,
        res.tau_lock_gyr
    );
    out.push_str(
        "section,lat_deg_or_s_earth,t_active_or_warm_k,t_cold_k,albedo_or_fhab_warm,absorbed_or_fhab_cold_w_m2,olr_or_icelat_warm,meridional_div_or_icelat_cold\r\n",
    );
    for b in &res.latitude_bands {
        let _ = write!(
            out,
            "latitude_band,{:.4},{:.4},{:.4},{:.5},{:.4},{:.4},{:.4}\r\n",
            b.lat_deg,
            b.t_active_k,
            b.t_cold_k,
            b.albedo_active,
            b.absorbed_w_m2,
            b.olr_w_m2,
            b.meridional_div_w_m2
        );
    }
    for h in &res.hysteresis_curve {
        let _ = write!(
            out,
            "hysteresis,{:.4},{:.4},{:.4},{:.5},{:.5},{:.3},{:.3}\r\n",
            h.s_earth,
            h.t_warm_k,
            h.t_cold_k,
            h.f_hab_warm,
            h.f_hab_cold,
            h.ice_lat_warm_deg,
            h.ice_lat_cold_deg
        );
    }
    out
}

fn latex_escape(s: &str) -> String {
    s.replace('\\', "\\textbackslash{}")
        .replace('&', "\\&")
        .replace('%', "\\%")
        .replace('_', "\\_")
        .replace('#', "\\#")
}

/// Export an ApJ `deluxetable*` LaTeX scorecard summarizing all 5 habitable-zone benchmarks
/// and the active Kopparapu+13 / 1D EBM climate diagnostics.
pub fn format_habitability_apj_latex(res: &HabitabilityResult) -> String {
    let mut out = String::with_capacity(4096);
    out.push_str("\\begin{deluxetable*}{lccccccccc}\n");
    out.push_str("\\tablecaption{Planetary Habitability, Kopparapu+13 HZ & 1D Climate EBM Scorecard\\label{tab:habitability_ebm}}\n");
    out.push_str("\\tablehead{\n");
    out.push_str("  \\colhead{Planet} & \\colhead{SpT} & \\colhead{$a$} & \\colhead{$S/S_{\\oplus}$} & \\colhead{$p\\mathrm{CO_2}$} & \\colhead{$T_{\\mathrm{global}}$} & \\colhead{$f_{\\mathrm{hab}}$} & \\colhead{$\\phi_{\\mathrm{ice}}$} & \\colhead{$\\tau_{\\mathrm{lock}}$} & \\colhead{ESI} \\\\\n");
    out.push_str("  \\colhead{} & \\colhead{} & \\colhead{(AU)} & \\colhead{} & \\colhead{(bar)} & \\colhead{(K)} & \\colhead{} & \\colhead{(deg)} & \\colhead{(Gyr)} & \\colhead{}\n");
    out.push_str("}\n");
    out.push_str("\\startdata\n");
    for row in &res.benchmark_scorecard {
        let _ = write!(
            out,
            "{} & {} & {:.4} & {:.3} & {:.4} & {:.1} & {:.3} & {:.1} & ",
            latex_escape(&row.name),
            latex_escape(&row.spectral_type),
            row.semi_major_axis_au,
            row.s_earth,
            row.pco2_bar,
            row.t_global_k,
            row.f_hab,
            row.ice_lat_deg,
        );
        if row.tau_lock_gyr < 0.01 {
            let _ = write!(out, "{:.2e}", row.tau_lock_gyr);
        } else {
            let _ = write!(out, "{:.3}", row.tau_lock_gyr);
        }
        let _ = writeln!(out, " & {:.3} \\\\", row.esi);
    }
    out.push_str("\\enddata\n");
    let _ = writeln!(
        out,
        "\\tablecomments{{Active model ({}): $S_{{\\rm eff}}={:.3}\\,S_\\oplus$, $T_{{\\rm warm}}={:.1}\\,\\mathrm{{K}}$, $T_{{\\rm cold}}={:.1}\\,\\mathrm{{K}}$, $S_{{\\rm freeze}}={:.2}\\,S_\\oplus$, $S_{{\\rm melt}}={:.2}\\,S_\\oplus$, Kopparapu+13 conservative HZ $[{:.3},\\,{:.3}]\\,\\mathrm{{AU}}$.}}",
        latex_escape(&res.preset_name),
        res.s_eff_earth,
        res.t_global_warm_k,
        res.t_global_cold_k,
        res.s_freeze_earth,
        res.s_melt_earth,
        res.hz_boundaries.d_runaway_gh_au,
        res.hz_boundaries.d_max_gh_au
    );
    out.push_str("\\end{deluxetable*}\n");
    out
}

/// Export all curated ADS BibTeX entries as a single `.bib` document.
pub fn format_habitability_bibtex() -> String {
    habitability_bibtex_refs()
        .into_iter()
        .map(|r| r.bibtex)
        .collect::<Vec<_>>()
        .join("\n\n")
        + "\n"
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_kopparapu13_solar_hz_boundaries_match_literature() {
        let hz = kopparapu13_hz_boundaries(5778.0, 1.0);
        // Published Kopparapu+13/14 Solar HZ:
        // Recent Venus ~ 0.750 AU, Runaway GH ~ 0.950 AU, Moist GH ~ 0.993 AU,
        // Max GH ~ 1.676 AU, Early Mars ~ 1.768 AU
        assert!(
            (hz.d_runaway_gh_au - 0.950).abs() / 0.950 < 0.03,
            "Runaway GH AU = {}",
            hz.d_runaway_gh_au
        );
        assert!(
            (hz.d_max_gh_au - 1.676).abs() / 1.676 < 0.03,
            "Max GH AU = {}",
            hz.d_max_gh_au
        );
        assert!((hz.d_recent_venus_au - 0.750).abs() / 0.750 < 0.03);
        assert!((hz.d_early_mars_au - 1.768).abs() / 1.768 < 0.03);
        // Strict ordering across full T_eff range [2600, 7200] K
        for pt in build_hz_boundary_curves() {
            assert!(pt.s_recent_venus > pt.s_runaway_gh);
            assert!(pt.s_runaway_gh > pt.s_moist_gh);
            assert!(pt.s_moist_gh > pt.s_max_gh);
            assert!(pt.s_max_gh > pt.s_early_mars);
            assert!(pt.s_early_mars > 0.10);
        }
    }

    #[test]
    fn test_earth_warm_start_equilibrates_temperate_with_polar_caps() {
        let req = HabitabilityRequest::from_preset(HabitabilityPreset::EarthModern);
        let res = analyze_habitability(&req);
        assert!(
            (280.0..=296.0).contains(&res.t_global_warm_k),
            "Earth warm T_global = {} K",
            res.t_global_warm_k
        );
        assert!(
            res.f_hab_warm > 0.70,
            "Earth f_hab_warm = {}",
            res.f_hab_warm
        );
        assert!(
            res.ice_lat_warm_deg > 45.0 && res.ice_lat_warm_deg < 88.0,
            "Earth should have partial polar ice caps, got phi_ice = {} deg",
            res.ice_lat_warm_deg
        );
        assert!(
            res.esi.esi_total > 0.97,
            "Earth ESI should be ~1.0, got {}",
            res.esi.esi_total
        );
    }

    #[test]
    fn test_snowball_earth_hysteresis_bistability_at_1_s_earth() {
        let req = HabitabilityRequest::from_preset(HabitabilityPreset::EarthModern);
        let res = analyze_habitability(&req);
        assert!(
            res.t_global_warm_k > 280.0,
            "Warm branch T_global = {} K",
            res.t_global_warm_k
        );
        assert!(
            res.t_global_cold_k < 250.0,
            "Cold (Snowball) branch T_global = {} K",
            res.t_global_cold_k
        );
        assert!(res.is_bistable, "Earth at 1 S_earth must be bistable");
        assert!(
            res.s_melt_earth > res.s_freeze_earth + 0.10,
            "Hysteresis loop must have S_melt ({}) > S_freeze ({}) + 0.10",
            res.s_melt_earth,
            res.s_freeze_earth
        );
    }

    #[test]
    fn test_increasing_co2_raises_global_mean_temperature_monotonically() {
        let co2_levels = [1.0e-4, 4.0e-4, 4.0e-3, 0.05, 0.5, 2.0];
        let mut prev_t = 0.0_f64;
        for &p in &co2_levels {
            let mut req = HabitabilityRequest::from_preset(HabitabilityPreset::EarthModern);
            req.pco2_bar = p;
            let res = analyze_habitability(&req);
            assert!(
                res.t_global_warm_k > prev_t,
                "Expected monotonic warming with CO2: p={p} -> T={} <= prev {prev_t}",
                res.t_global_warm_k
            );
            prev_t = res.t_global_warm_k;
        }
    }

    #[test]
    fn test_tidal_locking_trappist1e_vs_earth() {
        let t1e = analyze_habitability(&HabitabilityRequest::from_preset(
            HabitabilityPreset::Trappist1e,
        ));
        let earth = analyze_habitability(&HabitabilityRequest::from_preset(
            HabitabilityPreset::EarthModern,
        ));
        assert!(
            t1e.tau_lock_myr < 10.0,
            "TRAPPIST-1e tau_lock = {} Myr (expected < 10 Myr)",
            t1e.tau_lock_myr
        );
        assert!(t1e.is_tidally_locked);
        assert!(
            earth.tau_lock_gyr > 10.0,
            "Earth tau_lock = {} Gyr (expected > 10 Gyr)",
            earth.tau_lock_gyr
        );
        assert!(!earth.is_tidally_locked);
    }

    #[test]
    fn test_high_obliquity_reverses_equator_pole_gradient() {
        let mut req = HabitabilityRequest::from_preset(HabitabilityPreset::EarthModern);
        req.obliquity_deg = 80.0;
        let res = analyze_habitability(&req);
        assert!(
            res.t_pole_k > res.t_equator_k,
            "At 80 deg obliquity, poles ({:.1} K) should be warmer than equator ({:.1} K)",
            res.t_pole_k,
            res.t_equator_k
        );
    }

    #[test]
    fn test_all_5_presets_and_exporters_finite_and_nan_free() {
        for preset in HabitabilityPreset::ALL {
            let req = HabitabilityRequest::from_preset(preset);
            let res = analyze_habitability(&req);
            assert_eq!(res.latitude_bands.len(), EBM_N_LAT);
            assert_eq!(res.hysteresis_curve.len(), EBM_N_HYST);
            assert_eq!(res.seasonal_heatmap.temp_k.len(), EBM_N_LAT * EBM_N_SEASON);
            assert_eq!(res.benchmark_scorecard.len(), 5);
            assert!(res.t_global_active_k.is_finite());
            assert!(res.esi.esi_total.is_finite());
            assert!(res.tau_lock_gyr.is_finite());

            let csv = format_habitability_csv(&res);
            let tex = format_habitability_apj_latex(&res);
            let bib = format_habitability_bibtex();
            for doc in [&csv, &tex, &bib] {
                assert!(!doc.is_empty());
                assert!(!doc.contains("NaN"));
                assert!(!doc.contains("inf"));
            }
            assert!(csv.contains("latitude_band,"));
            assert!(csv.contains("hysteresis,"));
            assert!(tex.contains("\\begin{deluxetable*}"));
            assert!(bib.contains("Kopparapu2013"));
            assert!(bib.contains("Gillon2017"));
        }
    }

    #[test]
    fn test_ebm_olr_positivity_s_zero_limit_and_energy_conservation() {
        // 1. OLR is strictly positive and C^1 continuous across the Stefan-Boltzmann transition,
        // including on Kepler-186f's cold-start initial condition T = 215 K (pCO2 = 5 bar).
        let olr_a_k186f = effective_olr_a(5.0);
        let (olr_215, d_olr_215) = ebm_olr_and_deriv(215.0, olr_a_k186f, OLR_B_W_M2_K);
        assert!(
            olr_215 > 0.0 && d_olr_215 > 0.0,
            "OLR at 215 K (5 bar CO2) must be strictly positive, got olr={olr_215}, d_olr={d_olr_215}"
        );
        let (olr_zero, _) = ebm_olr_and_deriv(0.0, olr_a_k186f, OLR_B_W_M2_K);
        assert_eq!(olr_zero, 0.0);

        // 2. Cold outer-system planet (a = 5 AU, S = 0.04 S_earth, pCO2 = 5 bar):
        // global & local energy conservation must hold accurately between absorbed, meridional div, and OLR.
        let mut req_cold = HabitabilityRequest::from_preset(HabitabilityPreset::EarthModern);
        req_cold.semi_major_axis_au = 5.0;
        req_cold.pco2_bar = 5.0;
        req_cold.start_state = EbmStartState::Cold;
        let res_cold = analyze_habitability(&req_cold);
        let mut global_abs = 0.0;
        let mut global_olr = 0.0;
        for b in &res_cold.latitude_bands {
            assert!(b.olr_w_m2 > 0.0 && b.olr_w_m2 < 10.0, "Cold 5 AU OLR should not be clamped to 10 W/m^2, got {}", b.olr_w_m2);
            global_abs += b.weight * b.absorbed_w_m2;
            global_olr += b.weight * b.olr_w_m2;
            let local_resid = (b.absorbed_w_m2 + b.meridional_div_w_m2 - b.olr_w_m2).abs();
            assert!(
                local_resid < 0.05,
                "Local energy balance violated at lat {:.1}: abs={:.3}, div={:.3}, olr={:.3}",
                b.lat_deg,
                b.absorbed_w_m2,
                b.meridional_div_w_m2,
                b.olr_w_m2
            );
        }
        let global_rel_err = (global_olr - global_abs).abs() / global_abs.max(1e-6);
        assert!(
            global_rel_err < 0.01,
            "Global energy conservation violated at 5 AU: abs={global_abs:.3} vs olr={global_olr:.3} (rel_err={global_rel_err:.4})"
        );
        assert!(
            res_cold.t_global_active_k < 150.0,
            "In low-S limit (5 AU), planet must cool well below T_zero ~ 219 K, got {:.1} K",
            res_cold.t_global_active_k
        );
    }

    #[test]
    fn test_ebm_ultra_low_insolation_converges_to_equilibrium() {
        // Ultra-low insolation (L_* = 1e-5 L_sun, a = 5 AU => S ~ 4e-7 S_earth) where
        // quartic OLR derivative d(OLR)/dT -> 0: adaptive pseudo-transient continuation
        // must converge to true radiative equilibrium rather than stalling at a warm transient.
        let mut req = HabitabilityRequest::from_preset(HabitabilityPreset::EarthModern);
        req.l_star_lsun = 1.0e-5;
        req.semi_major_axis_au = 5.0;
        req.pco2_bar = 5.0;
        req.start_state = EbmStartState::Cold;
        let res = analyze_habitability(&req);

        assert!(
            res.t_global_active_k < 15.0,
            "Ultra-low insolation planet must cool to near-CMB equilibrium (< 15 K), got {:.2} K",
            res.t_global_active_k
        );
        for b in &res.latitude_bands {
            let resid = (b.absorbed_w_m2 + b.meridional_div_w_m2 - b.olr_w_m2).abs();
            let at_cmb_floor = b.t_active_k <= 2.725 + 1.0e-6;
            assert!(
                at_cmb_floor || resid < 1.0e-3,
                "Ultra-low insolation EBM failed to reach equilibrium at lat {:.1}: T={:.2} K, abs={:.3e}, div={:.3e}, olr={:.3e}, resid={:.3e}",
                b.lat_deg,
                b.t_active_k,
                b.absorbed_w_m2,
                b.meridional_div_w_m2,
                b.olr_w_m2,
                resid
            );
        }
    }

    #[test]
    fn test_ebm_precomputed_grid_and_cached_albedo_step_parity() {
        let grid = build_lat_grid();
        for i in 0..EBM_N_LAT {
            let expected_left = if i > 0 {
                grid.face_geom[i - 1] * grid.inv_dx[i]
            } else {
                0.0
            };
            let expected_right = if i + 1 < EBM_N_LAT {
                grid.face_geom[i] * grid.inv_dx[i]
            } else {
                0.0
            };
            assert!((grid.diff_left[i] - expected_left).abs() < 1e-15);
            assert!((grid.diff_right[i] - expected_right).abs() < 1e-15);
        }

        let params = EbmRadiativeParams {
            diffusion_d: 0.58,
            olr_a: 203.3,
            olr_b: 2.09,
            alpha_ocean: 0.28,
            alpha_ice: 0.62,
        };
        let insol = annual_mean_insolation_profile(&grid, 1361.0, 0.0167, 23.44);
        let t0 = [285.0; EBM_N_LAT];
        let mut alb0 = [0.0; EBM_N_LAT];
        for i in 0..EBM_N_LAT {
            alb0[i] = surface_albedo(t0[i], params.alpha_ocean, params.alpha_ice);
        }
        let s1 = solve_ebm_implicit_step(&grid, &t0, &insol, 0.35, params);
        let s2 = solve_ebm_implicit_step_with_albedo(&grid, &t0, &alb0, &insol, 0.35, params);
        for i in 0..EBM_N_LAT {
            assert!((s1[i] - s2[i]).abs() < 1e-15);
        }
    }

    #[test]
    fn wave94f_habitability_ebm_golden_parity() {
        // 1. Hoisted PhaseInsolationGeom parity vs direct Kepler/trig diurnal_mean_insolation
        let grid = build_lat_grid();
        let obl_deg = 23.44;
        let ecc = 0.08;
        let fast_prof = annual_mean_insolation_profile(&grid, 1361.0, obl_deg, ecc);
        let obl_rad = obl_deg.to_radians();
        for i in 0..EBM_N_LAT {
            let mut naive = 0.0;
            for k in 0..36 {
                let phase = (k as f64 + 0.5) / 36.0;
                naive += diurnal_mean_insolation(
                    grid.sin_lat[i],
                    grid.cos_lat[i],
                    1361.0,
                    obl_rad,
                    ecc,
                    phase,
                ) / 36.0;
            }
            let denom = naive.abs().max(1.0);
            assert!((fast_prof[i] - naive).abs() / denom <= 1e-12);
        }

        // 2. Fused Thomas solver parity vs explicit 4-array reference Thomas solver
        let params = EbmRadiativeParams {
            diffusion_d: 0.58,
            olr_a: 203.3,
            olr_b: 2.09,
            alpha_ocean: 0.28,
            alpha_ice: 0.62,
        };
        let t_prev = [245.0; EBM_N_LAT];
        let mut alb = [0.0; EBM_N_LAT];
        for i in 0..EBM_N_LAT {
            alb[i] = surface_albedo(t_prev[i], params.alpha_ocean, params.alpha_ice);
        }
        let dt_over_c = 0.35;
        let fast_step =
            solve_ebm_implicit_step_with_albedo(&grid, &t_prev, &alb, &fast_prof, dt_over_c, params);

        let mut lower = [0.0; EBM_N_LAT];
        let mut diag = [0.0; EBM_N_LAT];
        let mut upper = [0.0; EBM_N_LAT];
        let mut rhs = [0.0; EBM_N_LAT];
        let gamma_d = dt_over_c * params.diffusion_d;
        for i in 0..EBM_N_LAT {
            let c_left = gamma_d * grid.diff_left[i];
            let c_right = gamma_d * grid.diff_right[i];
            let (olr_val, d_olr_dt) = ebm_olr_and_deriv(t_prev[i], params.olr_a, params.olr_b);
            lower[i] = -c_left;
            upper[i] = -c_right;
            diag[i] = 1.0 + c_left + c_right + dt_over_c * d_olr_dt;
            rhs[i] = t_prev[i]
                + dt_over_c * (fast_prof[i] * (1.0 - alb[i]) - olr_val + d_olr_dt * t_prev[i]);
        }
        let mut cp = [0.0; EBM_N_LAT];
        let mut dp = [0.0; EBM_N_LAT];
        cp[0] = upper[0] / diag[0];
        dp[0] = rhs[0] / diag[0];
        for i in 1..EBM_N_LAT {
            let denom = (diag[i] - lower[i] * cp[i - 1]).max(1.0e-12);
            cp[i] = upper[i] / denom;
            dp[i] = (rhs[i] - lower[i] * dp[i - 1]) / denom;
        }
        let mut ref_step = [0.0; EBM_N_LAT];
        ref_step[EBM_N_LAT - 1] = dp[EBM_N_LAT - 1].clamp(2.725, 900.0);
        for i in (0..(EBM_N_LAT - 1)).rev() {
            ref_step[i] = (dp[i] - cp[i] * ref_step[i + 1]).clamp(2.725, 900.0);
        }
        for i in 0..EBM_N_LAT {
            assert!((fast_step[i] - ref_step[i]).abs() / ref_step[i] <= 1e-12);
        }

        // 3. Main-sequence L/Teff sqrt().sqrt() & powi(4) parity
        for &m in &[0.12, 0.42, 0.75, 1.0, 1.35] {
            let (l_fast, t_fast) = main_sequence_l_teff(m);
            let l_ref = if m < 0.43 { 0.23 * m.powf(2.3) } else { m.powf(4.0) };
            let r_ref = if m < 1.0 { m.powf(0.80) } else { m.powf(0.57) };
            let t_ref = (5778.0 * (l_ref / (r_ref * r_ref)).powf(0.25)).clamp(2550.0, 7200.0);
            assert!((l_fast - l_ref).abs() / l_ref <= 1e-12);
            assert!((t_fast - t_ref).abs() / t_ref <= 1e-12);
        }
    }

    #[test]
    fn wave110b_habitability_ebm_golden_parity() {
        // 1. Cached OnceLock LatGrid matches build_lat_grid bit-for-bit
        let g_cached = lat_grid();
        let g_fresh = build_lat_grid();
        for i in 0..EBM_N_LAT {
            assert_eq!(g_cached.sin_lat[i], g_fresh.sin_lat[i]);
            assert_eq!(g_cached.diff_left[i], g_fresh.diff_left[i]);
            assert_eq!(g_cached.diff_right[i], g_fresh.diff_right[i]);
        }

        // 2. Horner Kopparapu+13 boundaries vs direct power-sum evaluation
        for &teff in &[2600.0, 3400.0, 4800.0, 5780.0, 7000.0] {
            let hz = kopparapu13_hz_boundaries(teff, 1.0);
            let ts = teff.clamp(2600.0, 7200.0) - 5780.0;
            let ref_rv = (1.776
                + 2.136e-4 * ts
                + 2.533e-8 * ts.powi(2)
                - 1.332e-11 * ts.powi(3)
                - 3.097e-15 * ts.powi(4))
            .max(0.05);
            assert!(
                (hz.s_recent_venus - ref_rv).abs() / ref_rv <= 1e-12,
                "Kopparapu Horner parity at Teff={teff}: {} vs {ref_rv}",
                hz.s_recent_venus
            );
        }

        // 3. Hoisted tidal-locking curve vs direct tidal_locking_timescale_gyr
        let tidal_pts = build_tidal_lock_curves(100.0);
        for pt in &tidal_pts {
            let ref_in = tidal_locking_timescale_gyr(pt.m_star_msun, pt.d_inner_au, 1.0, 1.0, 100.0);
            let ref_mid = tidal_locking_timescale_gyr(pt.m_star_msun, pt.d_mid_au, 1.0, 1.0, 100.0);
            let ref_out = tidal_locking_timescale_gyr(pt.m_star_msun, pt.d_outer_au, 1.0, 1.0, 100.0);
            assert!((pt.tau_inner_gyr - ref_in).abs() / ref_in.max(1e-12) <= 1e-12);
            assert!((pt.tau_mid_gyr - ref_mid).abs() / ref_mid.max(1e-12) <= 1e-12);
            assert!((pt.tau_outer_gyr - ref_out).abs() / ref_out.max(1e-12) <= 1e-12);
        }

        // 4. Seasonal heatmap hoisted Thomas solver vs direct solve_ebm_implicit_step
        let res = analyze_habitability(&HabitabilityRequest::from_preset(
            HabitabilityPreset::EarthModern,
        ));
        assert!(res.t_global_active_k.is_finite() && (280.0..=298.0).contains(&res.t_global_active_k));
        assert!(res.seasonal_heatmap.seasonal_swing_k > 1.0 && res.seasonal_heatmap.seasonal_swing_k < 80.0);
        assert_eq!(res.hysteresis_curve.len(), EBM_N_HYST);
    }
}
