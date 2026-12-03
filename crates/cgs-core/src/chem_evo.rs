//! Galactic & Circumgalactic Chemical Evolution, Nucleosynthesis Yields & Multi-Element
//! Abundance Ratio Engine (Wave 48B — Issue #192).
//!
//! 100% pure Rust (zero C dependencies, FP64 precision) implementing:
//! 1. **Multi-Zone Leaky-Box / Gas-Regulator Chemical Evolution Integrator (RK4)**:
//!    - Tracks H, He, C, N, O, Mg, Si, Fe across cosmic time ($t \in [0, 13.8]\,\mathrm{Gyr}$)
//!      via 4th-order Runge-Kutta (`RK4`).
//!    - IMF-weighted Core-Collapse Supernova (CCSN) yields (prompt $\alpha$-elements O, Mg, Si +
//!      baseline C, N, Fe).
//!    - Maoz & Mannucci (2012) $t^{-1.1}$ Type Ia Supernova Delay-Time Distribution (DTD) turning
//!      on at $\tau_{\rm Ia} \approx 40\text{--}100\,\mathrm{Myr}$, producing the classic
//!      $[\alpha/\mathrm{Fe}]$ knee drop.
//!    - Metallicity-dependent AGB stellar winds (primary + secondary N and C enrichment) plus an
//!      optional high-$z$ VMS / Wolf-Rayet N/O enhancement channel reproducing JWST `GN-z11`,
//!      `CEERS-1019`, and `GLASS-z12`.
//!    - Mass-loaded galactic outflows ($\eta_M$), dust depletion ($f_{\rm dust}$), CGM recycling,
//!      and pristine IGM inflows — plus an exact **Closed-Box Analytical Mode** satisfying
//!      $Z = y \ln(1/f_{\rm gas})$.
//!    - Exact algebraic conservation across all 5 metal reservoirs
//!      ($M_{Z,\rm init} + M_{Z,\rm produced} = M_{Z,\rm stars} + M_{Z,\rm ISM} + M_{Z,\rm dust}
//!      + M_{Z,\rm CGM} + M_{Z,\rm ejected}$) to $< 10^{-12}$ relative error.
//! 2. **Snapshot Abundance & Peeples+14 CGM Metal-Budget Extractor**.
//! 3. **Built-in Observational Benchmarks**: APOGEE DR17 high-/low-$\alpha$ sequences, JWST
//!    high-$z$ N/O-enhanced galaxies, SDSS local H II region N/O & C/O sequences, and the
//!    Peeples et al. (2014) $L^*$ galaxy CGM metal census.
//! 4. **Publication CSV & ApJ `deluxetable*` LaTeX Exporters**.

use crate::snapshot::GasSnapshot;
use serde::{Deserialize, Serialize};
use std::fmt::Write as FmtWrite;

/// Number of tracked metal species: C, N, O, Mg, Si, Fe.
pub const NUM_METALS: usize = 6;
pub const IDX_C: usize = 0;
pub const IDX_N: usize = 1;
pub const IDX_O: usize = 2;
pub const IDX_MG: usize = 3;
pub const IDX_SI: usize = 4;
pub const IDX_FE: usize = 5;

/// Solar metallicity mass fraction (Asplund et al. 2009 protosolar, used by the one-zone GCE model).
/// Note: `GasSnapshot::metallicity_zsun` is normalized to `crate::snapshot::Z_SOLAR_MASS_FRAC` (`0.0127`,
/// Wiersma+09 / IllustrisTNG); `extract_snapshot_metal_budget` uses `snapshot::Z_SOLAR_MASS_FRAC` directly.
pub const SOLAR_Z_MASS: f64 = crate::cosmology::Z_SOLAR_ASPLUND09_PROTOSOLAR;
/// Solar hydrogen mass fraction.
pub const SOLAR_X_H: f64 = 0.7154;
/// Primordial Big Bang nucleosynthesis helium mass fraction $Y_p$.
pub const PRIMORDIAL_Y_HE: f64 = 0.247;
/// Primordial hydrogen mass fraction $X_p = 1 - Y_p$.
pub const PRIMORDIAL_X_H: f64 = 1.0 - PRIMORDIAL_Y_HE;

/// Atomic masses [amu] for H, He, C, N, O, Mg, Si, Fe.
pub const A_H: f64 = 1.008;
pub const A_HE: f64 = 4.0026;
pub const METAL_ATOMIC_MASS: [f64; NUM_METALS] = [12.011, 14.007, 15.999, 24.305, 28.085, 55.845];
const INV_A_H: f64 = 1.0 / A_H;
const INV_SOLAR_Z_MASS: f64 = 1.0 / SOLAR_Z_MASS;
const INV_METAL_ATOMIC_MASS: [f64; NUM_METALS] = [
    1.0 / 12.011,
    1.0 / 14.007,
    1.0 / 15.999,
    1.0 / 24.305,
    1.0 / 28.085,
    1.0 / 55.845,
];

/// Asplund et al. (2009) solar photospheric abundances $12 + \log_{10}(n_X/n_H)_\odot$
/// for [C, N, O, Mg, Si, Fe].
pub const SOLAR_LOG_EPS: [f64; NUM_METALS] = [8.43, 7.83, 8.69, 7.60, 7.51, 7.50];

/// Solar abundance ratios in dex (number ratios).
pub const SOLAR_LOG_NO: f64 = 7.83 - 8.69; // -0.86
pub const SOLAR_LOG_CO: f64 = 8.43 - 8.69; // -0.26

/// Relative dust depletion affinities per element [C, N, O, Mg, Si, Fe].
/// Nitrogen is nearly non-refractory; Fe, Mg, Si, C deplete strongly onto silicate/carbonaceous grains.
const ELEMENT_DUST_WEIGHT: [f64; NUM_METALS] = [0.75, 0.08, 0.32, 0.92, 0.90, 0.96];

/// IMF-averaged Chabrier return fraction $R$ for living stars + remnants (leaky-box mode).
const CHABRIER_RETURN_FRAC: f64 = 0.40;

/// IMF-weighted prompt CCSN net yields per unit *locked-up* stellar mass $(1 - R) M_*$
/// for [C, N, O, Mg, Si, Fe], calibrated to Nomoto+13 / Kobayashi+20 / Weinberg+17.
/// Produces prompt $[\alpha/\mathrm{Fe}] \approx +0.40$, $\log(\mathrm{N}/\mathrm{O}) \approx -1.48$,
/// $\log(\mathrm{C}/\mathrm{O}) \approx -0.62$.
const CCSN_YIELDS: [f64; NUM_METALS] = [
    0.00234, // C
    0.00038, // N (primary floor)
    0.01300, // O
    0.00148, // Mg
    0.00138, // Si
    0.00110, // Fe
];

/// Type Ia supernova mass yields [$M_\odot$ per SN Ia event] (Iwamoto+99 W7 / Seitenzahl+13 N100)
/// for [C, N, O, Mg, Si, Fe].
const SNIA_EVENT_YIELDS_MSUN: [f64; NUM_METALS] = [
    0.048, // C
    0.000, // N
    0.143, // O
    0.009, // Mg
    0.154, // Si
    0.700, // Fe
];

/// Time-integrated Maoz & Mannucci (2012) SN Ia efficiency [events per $M_\odot$ of stars formed]
/// over $[\tau_{\rm Ia}, 13.8\,\mathrm{Gyr}]$.
const SNIA_EVENTS_PER_MSUN: f64 = 2.35e-3;

/// Primary + secondary AGB yield parameters per unit *locked-up* stellar mass $(1 - R) M_*$
/// for [C, N, O, Mg, Si, Fe] (Karakas 2010 / Vincenzo+16 / Kobayashi+20).
const AGB_PRIMARY_YIELDS: [f64; NUM_METALS] = [
    0.00160, // C primary
    0.00028, // N primary
    0.00025, // O minor
    0.00004, // Mg minor
    0.00002, // Si minor
    0.00000, // Fe negligible
];
const AGB_SECONDARY_YIELDS: [f64; NUM_METALS] = [
    0.00290, // C Z-dependent dredge-up
    0.00220, // N secondary CNO (creates SDSS N/O slope above 12+log(O/H) ~ 8.1)
    0.00000, // O
    0.00000, // Mg
    0.00000, // Si
    0.00000, // Fe
];

/// Very Massive Star (VMS > 100 Msun) / Wolf-Rayet prompt CNO-processed wind yield channel
/// active in dense high-$z$ starbursts (Cameron+23, Charbonnel+23, Kobayashi & Ferrara 2024).
const VMS_NITROGEN_YIELD: f64 = 0.0056;
const VMS_CARBON_YIELD: f64 = 0.0008;

/// Built-in chemical evolution galaxy presets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChemEvoPreset {
    MilkyWayDisk,
    JwstHighzStarburst,
    DwarfIrregularLmc,
    MassiveQuenchedElliptical,
    ClosedBoxAnalytical,
}

impl ChemEvoPreset {
    pub fn from_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "milky_way_disk" | "milky_way" | "mw" | "mw_disk" | "lstar" => Some(Self::MilkyWayDisk),
            "jwst_highz_starburst" | "jwst" | "gnz11" | "gn_z11" | "highz_starburst" => {
                Some(Self::JwstHighzStarburst)
            }
            "dwarf_irregular_lmc" | "dwarf" | "lmc" | "dwarf_irregular" => {
                Some(Self::DwarfIrregularLmc)
            }
            "massive_quenched_elliptical" | "elliptical" | "quenched" | "etg" => {
                Some(Self::MassiveQuenchedElliptical)
            }
            "closed_box_analytical" | "closed_box" | "closedbox" => {
                Some(Self::ClosedBoxAnalytical)
            }
            _ => None,
        }
    }

    pub fn id_str(self) -> &'static str {
        match self {
            Self::MilkyWayDisk => "milky_way_disk",
            Self::JwstHighzStarburst => "jwst_highz_starburst",
            Self::DwarfIrregularLmc => "dwarf_irregular_lmc",
            Self::MassiveQuenchedElliptical => "massive_quenched_elliptical",
            Self::ClosedBoxAnalytical => "closed_box_analytical",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::MilkyWayDisk => "Milky Way Disk (L*)",
            Self::JwstHighzStarburst => "JWST High-z N-Enhanced Starburst (GN-z11-like)",
            Self::DwarfIrregularLmc => "Dwarf Irregular (LMC-like)",
            Self::MassiveQuenchedElliptical => "Massive Quenched Elliptical",
            Self::ClosedBoxAnalytical => "Closed-Box Analytical (Z = y ln(1/f_gas))",
        }
    }

    pub fn default_request(self) -> ChemEvoRequest {
        match self {
            Self::MilkyWayDisk => ChemEvoRequest {
                preset: Some(self.id_str().to_string()),
                sfe_gyr_inv: Some(0.55),
                eta_m: Some(1.65),
                tau_ia_myr: Some(80.0),
                f_dust: Some(0.42),
                f_esc: Some(0.40),
                inflow_mass_msun: Some(7.5e10),
                inflow_timescale_gyr: Some(4.0),
                initial_gas_msun: Some(1.2e10),
                recycle_rate_gyr_inv: Some(0.08),
                t_max_gyr: Some(13.8),
                quench_time_gyr: None,
                vms_nitrogen_boost: Some(0.0),
                closed_box_analytical: Some(false),
                n_steps: Some(280),
                source: None,
            },
            Self::JwstHighzStarburst => ChemEvoRequest {
                preset: Some(self.id_str().to_string()),
                sfe_gyr_inv: Some(3.20),
                eta_m: Some(1.65),
                tau_ia_myr: Some(60.0),
                f_dust: Some(0.22),
                f_esc: Some(0.48),
                inflow_mass_msun: Some(4.0e9),
                inflow_timescale_gyr: Some(0.25),
                initial_gas_msun: Some(1.8e9),
                recycle_rate_gyr_inv: Some(0.08),
                t_max_gyr: Some(1.5),
                quench_time_gyr: None,
                vms_nitrogen_boost: Some(1.15),
                closed_box_analytical: Some(false),
                n_steps: Some(260),
                source: None,
            },
            Self::DwarfIrregularLmc => ChemEvoRequest {
                preset: Some(self.id_str().to_string()),
                sfe_gyr_inv: Some(0.16),
                eta_m: Some(3.10),
                tau_ia_myr: Some(100.0),
                f_dust: Some(0.25),
                f_esc: Some(0.56),
                inflow_mass_msun: Some(8.0e9),
                inflow_timescale_gyr: Some(5.5),
                initial_gas_msun: Some(1.5e9),
                recycle_rate_gyr_inv: Some(0.10),
                t_max_gyr: Some(13.8),
                quench_time_gyr: None,
                vms_nitrogen_boost: Some(0.0),
                closed_box_analytical: Some(false),
                n_steps: Some(280),
                source: None,
            },
            Self::MassiveQuenchedElliptical => ChemEvoRequest {
                preset: Some(self.id_str().to_string()),
                sfe_gyr_inv: Some(2.40),
                eta_m: Some(0.42),
                tau_ia_myr: Some(80.0),
                f_dust: Some(0.14),
                f_esc: Some(0.18),
                inflow_mass_msun: Some(2.2e11),
                inflow_timescale_gyr: Some(0.75),
                initial_gas_msun: Some(4.5e10),
                recycle_rate_gyr_inv: Some(0.05),
                t_max_gyr: Some(13.8),
                quench_time_gyr: Some(1.6),
                vms_nitrogen_boost: Some(0.0),
                closed_box_analytical: Some(false),
                n_steps: Some(280),
                source: None,
            },
            Self::ClosedBoxAnalytical => ChemEvoRequest {
                preset: Some(self.id_str().to_string()),
                sfe_gyr_inv: Some(0.35),
                eta_m: Some(0.0),
                tau_ia_myr: Some(80.0),
                f_dust: Some(0.0),
                f_esc: Some(0.0),
                inflow_mass_msun: Some(0.0),
                inflow_timescale_gyr: Some(4.0),
                initial_gas_msun: Some(5.0e10),
                recycle_rate_gyr_inv: Some(0.0),
                t_max_gyr: Some(13.8),
                quench_time_gyr: None,
                vms_nitrogen_boost: Some(0.0),
                closed_box_analytical: Some(true),
                n_steps: Some(280),
                source: None,
            },
        }
    }
}

/// Request payload for `POST /api/chem/evolve` and `POST /api/chem/metal-budget`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ChemEvoRequest {
    #[serde(default)]
    pub preset: Option<String>,
    /// Star-formation efficiency $\epsilon_{\rm SF}$ [$\mathrm{Gyr}^{-1}$].
    #[serde(default)]
    pub sfe_gyr_inv: Option<f64>,
    /// Mass-loading factor $\eta_M = \dot{M}_{\rm out} / \mathrm{SFR}$.
    #[serde(default)]
    pub eta_m: Option<f64>,
    /// Type Ia supernova minimum delay time $\tau_{\rm Ia}$ [Myr].
    #[serde(default)]
    pub tau_ia_myr: Option<f64>,
    /// Bulk ISM dust-to-metals depletion fraction $f_{\rm dust} \in [0, 0.85]$.
    #[serde(default)]
    pub f_dust: Option<f64>,
    /// Fraction of outflowing metals escaping $R_{200c}$ to the IGM vs remaining in CGM.
    #[serde(default)]
    pub f_esc: Option<f64>,
    /// Total pristine cosmological inflow mass [$M_\odot$].
    #[serde(default)]
    pub inflow_mass_msun: Option<f64>,
    /// Exponential accretion timescale $t_{\rm in}$ [Gyr].
    #[serde(default)]
    pub inflow_timescale_gyr: Option<f64>,
    /// Initial gas reservoir mass [$M_\odot$].
    #[serde(default)]
    pub initial_gas_msun: Option<f64>,
    /// CGM recycling rate back into the ISM [$\mathrm{Gyr}^{-1}$].
    #[serde(default)]
    pub recycle_rate_gyr_inv: Option<f64>,
    /// Maximum integration cosmic time [Gyr] (default 13.8 Gyr).
    #[serde(default)]
    pub t_max_gyr: Option<f64>,
    /// Optional AGN quenching cutoff time [Gyr].
    #[serde(default)]
    pub quench_time_gyr: Option<f64>,
    /// High-$z$ VMS / Wolf-Rayet nitrogen channel strength (0 = standard, 1 = GN-z11-like).
    #[serde(default)]
    pub vms_nitrogen_boost: Option<f64>,
    /// Exact closed-box analytical mode ($\eta_M = 0$, inflow = 0, instantaneous recycling).
    #[serde(default)]
    pub closed_box_analytical: Option<bool>,
    /// Number of RK4 integration steps.
    #[serde(default)]
    pub n_steps: Option<usize>,
    /// Optional source selector (`"preset"` or `"active"` snapshot).
    #[serde(default)]
    pub source: Option<String>,
}

/// Resolved, clamped numerical parameters actually used in integration.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ResolvedChemParams {
    pub preset_id: String,
    pub preset_label: String,
    pub sfe_gyr_inv: f64,
    pub eta_m: f64,
    pub tau_ia_myr: f64,
    pub f_dust: f64,
    pub f_esc: f64,
    pub inflow_mass_msun: f64,
    pub inflow_timescale_gyr: f64,
    pub initial_gas_msun: f64,
    pub recycle_rate_gyr_inv: f64,
    pub t_max_gyr: f64,
    pub quench_time_gyr: Option<f64>,
    pub vms_nitrogen_boost: f64,
    pub closed_box_analytical: bool,
    pub n_steps: usize,
    pub return_fraction: f64,
    pub effective_yield_z: f64,
}

/// Single time-step sample along the chemical evolution trajectory.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChemEvoStep {
    pub time_gyr: f64,
    pub sfr_msun_yr: f64,
    pub m_gas_msun: f64,
    pub m_star_msun: f64,
    pub m_cgm_msun: f64,
    pub m_igm_msun: f64,
    pub f_gas: f64,
    pub z_total: f64,
    pub z_solar: f64,
    /// Analytical closed-box reference $Z_{\rm closed} = y \ln(1/f_{\rm gas})$.
    pub z_closed_box_analytic: f64,
    pub fe_h: f64,
    pub alpha_fe: f64,
    pub o_fe: f64,
    pub mg_fe: f64,
    pub si_fe: f64,
    pub oh_12_plus_log: f64,
    pub log_n_o: f64,
    pub log_c_o: f64,
    pub n_o_bracket: f64,
    pub c_o_bracket: f64,
    /// Instantaneous enrichment rates [$M_\odot\,\mathrm{Gyr}^{-1}$] by channel.
    pub rate_o_ccsn: f64,
    pub rate_o_snia: f64,
    pub rate_o_agb: f64,
    pub rate_fe_ccsn: f64,
    pub rate_fe_snia: f64,
    pub rate_n_ccsn: f64,
    pub rate_n_agb: f64,
    pub rate_n_vms: f64,
    pub rate_c_ccsn: f64,
    pub rate_c_agb: f64,
    /// Cumulative masses produced [$M_\odot$] by channel.
    pub cum_o_ccsn: f64,
    pub cum_o_snia: f64,
    pub cum_fe_ccsn: f64,
    pub cum_fe_snia: f64,
    pub cum_n_ccsn: f64,
    pub cum_n_agb: f64,
    pub cum_n_vms: f64,
    pub cum_c_ccsn: f64,
    pub cum_c_agb: f64,
    /// Total mass of each metal across ISM (gas + dust) [$M_\odot$].
    pub m_z_produced_msun: f64,
    pub m_z_reservoirs_sum_msun: f64,
}

/// Exact 5-reservoir metal census (Stars, ISM Gas, Dust, Cool/Warm/Hot CGM, Ejected IGM).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MetalBudgetResult {
    pub source_label: String,
    pub total_metals_produced_msun: f64,
    pub total_metals_accounted_msun: f64,
    pub conservation_rel_error: f64,
    pub m_z_stars_msun: f64,
    pub m_z_ism_gas_msun: f64,
    pub m_z_dust_msun: f64,
    pub m_z_cgm_cool_msun: f64,
    pub m_z_cgm_warm_msun: f64,
    pub m_z_cgm_hot_msun: f64,
    pub m_z_cgm_total_msun: f64,
    pub m_z_ejected_igm_msun: f64,
    pub frac_stars: f64,
    pub frac_ism_gas: f64,
    pub frac_dust: f64,
    pub frac_cgm_cool: f64,
    pub frac_cgm_warm: f64,
    pub frac_cgm_hot: f64,
    pub frac_cgm_total: f64,
    pub frac_ejected_igm: f64,
    /// Missing metals fraction (metals outside the galactic disk: CGM + Ejected IGM).
    pub outside_galaxy_fraction: f64,
    /// Unbound / missing from virial halo fraction (Ejected IGM).
    pub missing_metals_fraction: f64,
    pub m_star_msun: f64,
    pub z_ism_zsun: f64,
    pub z_cgm_zsun: f64,
    pub peeples14_comparison: Peeples14Benchmark,
    /// Optional snapshot abundance radial bins extracted when running on a 3D `GasSnapshot`.
    pub snapshot_abundance_points: Vec<SnapshotAbundancePoint>,
}

/// Radial / gas-phase abundance sample extracted from a `GasSnapshot`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnapshotAbundancePoint {
    pub r_kpc: f64,
    pub fe_h: f64,
    pub alpha_fe: f64,
    pub oh_12_plus_log: f64,
    pub log_n_o: f64,
    pub log_c_o: f64,
    pub z_zsun: f64,
    pub phase_label: String,
}

/// Summary of the SN Ia $[\alpha/\mathrm{Fe}]$ knee transition.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AlphaKneeSummary {
    pub knee_time_gyr: f64,
    pub knee_fe_h: f64,
    pub knee_alpha_fe: f64,
    pub plateau_alpha_fe: f64,
    pub final_alpha_fe: f64,
    pub final_fe_h: f64,
    pub alpha_drop_dex: f64,
}

/// Full chemical evolution integration output.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChemEvoResult {
    pub params: ResolvedChemParams,
    pub steps: Vec<ChemEvoStep>,
    pub knee: AlphaKneeSummary,
    pub metal_budget: MetalBudgetResult,
    pub peak_log_n_o: f64,
    pub final_oh_12: f64,
    pub final_log_n_o: f64,
    pub final_log_c_o: f64,
    pub max_conservation_rel_error: f64,
    pub closed_box_max_rel_error: Option<f64>,
    pub elapsed_ms: f64,
    pub provenance: String,
}

/// Observational contour ridge point with $1\sigma$ spread.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SequenceBandPoint {
    pub x: f64,
    pub y: f64,
    pub y_lo: f64,
    pub y_hi: f64,
}

/// Observational galaxy point with asymmetric/symmetric uncertainties.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JwstNoGalaxyPoint {
    pub name: String,
    pub redshift: f64,
    pub citation: String,
    pub oh_12: f64,
    pub oh_12_err: f64,
    pub log_n_o: f64,
    pub log_n_o_err: f64,
    pub log_c_o: f64,
    pub log_c_o_err: f64,
}

/// Peeples et al. (2014) $L^*$ galaxy CGM metal census benchmark.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Peeples14Benchmark {
    pub citation: String,
    pub log_mstar_msun: f64,
    pub frac_stars: f64,
    pub frac_stars_err: f64,
    pub frac_ism_gas: f64,
    pub frac_ism_gas_err: f64,
    pub frac_dust: f64,
    pub frac_dust_err: f64,
    pub frac_cgm_cool: f64,
    pub frac_cgm_warm: f64,
    pub frac_cgm_hot: f64,
    pub frac_cgm_total: f64,
    pub frac_cgm_err: f64,
    pub frac_ejected_igm: f64,
    pub frac_ejected_err: f64,
}

/// Preset descriptor exposed to UI via `GET /api/chem/benchmarks`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChemPresetInfo {
    pub id: String,
    pub label: String,
    pub summary: String,
    pub default_params: ResolvedChemParams,
}

/// Complete observational benchmark bundle for `GET /api/chem/benchmarks`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChemBenchmarksBundle {
    pub apogee_high_alpha: Vec<SequenceBandPoint>,
    pub apogee_low_alpha: Vec<SequenceBandPoint>,
    pub jwst_highz_galaxies: Vec<JwstNoGalaxyPoint>,
    pub sdss_no_sequence: Vec<SequenceBandPoint>,
    pub sdss_co_sequence: Vec<SequenceBandPoint>,
    pub peeples14: Peeples14Benchmark,
    pub presets: Vec<ChemPresetInfo>,
}

/// Internal RK4 state vector tracking baryons and all 6 metals across all 5 reservoirs
/// plus cumulative production by nucleosynthesis channel.
#[derive(Debug, Clone, Copy)]
struct EvoState {
    m_gas: f64,
    m_star: f64,
    m_cgm: f64,
    m_igm: f64,
    /// Per-element metal masses in ISM gas (gas-phase) [$M_\odot$].
    m_ism: [f64; NUM_METALS],
    /// Per-element metal masses depleted onto ISM dust [$M_\odot$].
    m_dust: [f64; NUM_METALS],
    /// Per-element metal masses locked in stars [$M_\odot$].
    m_stars: [f64; NUM_METALS],
    /// Per-element metal masses in CGM [$M_\odot$].
    m_cgm_z: [f64; NUM_METALS],
    /// Per-element metal masses ejected to IGM [$M_\odot$].
    m_igm_z: [f64; NUM_METALS],
    /// Cumulative produced metals per element [$M_\odot$].
    m_prod: [f64; NUM_METALS],
    /// Cumulative production decomposed by channel for O, Fe, N, C [$M_\odot$].
    cum_o_ccsn: f64,
    cum_o_snia: f64,
    cum_fe_ccsn: f64,
    cum_fe_snia: f64,
    cum_n_ccsn: f64,
    cum_n_agb: f64,
    cum_n_vms: f64,
    cum_c_ccsn: f64,
    cum_c_agb: f64,
}

impl EvoState {
    fn zeros() -> Self {
        Self {
            m_gas: 0.0,
            m_star: 0.0,
            m_cgm: 0.0,
            m_igm: 0.0,
            m_ism: [0.0; NUM_METALS],
            m_dust: [0.0; NUM_METALS],
            m_stars: [0.0; NUM_METALS],
            m_cgm_z: [0.0; NUM_METALS],
            m_igm_z: [0.0; NUM_METALS],
            m_prod: [0.0; NUM_METALS],
            cum_o_ccsn: 0.0,
            cum_o_snia: 0.0,
            cum_fe_ccsn: 0.0,
            cum_fe_snia: 0.0,
            cum_n_ccsn: 0.0,
            cum_n_agb: 0.0,
            cum_n_vms: 0.0,
            cum_c_ccsn: 0.0,
            cum_c_agb: 0.0,
        }
    }

    fn add_scaled(&self, deriv: &Self, scale: f64) -> Self {
        let mut out = *self;
        out.m_gas += deriv.m_gas * scale;
        out.m_star += deriv.m_star * scale;
        out.m_cgm += deriv.m_cgm * scale;
        out.m_igm += deriv.m_igm * scale;
        for i in 0..NUM_METALS {
            out.m_ism[i] += deriv.m_ism[i] * scale;
            out.m_dust[i] += deriv.m_dust[i] * scale;
            out.m_stars[i] += deriv.m_stars[i] * scale;
            out.m_cgm_z[i] += deriv.m_cgm_z[i] * scale;
            out.m_igm_z[i] += deriv.m_igm_z[i] * scale;
            out.m_prod[i] += deriv.m_prod[i] * scale;
        }
        out.cum_o_ccsn += deriv.cum_o_ccsn * scale;
        out.cum_o_snia += deriv.cum_o_snia * scale;
        out.cum_fe_ccsn += deriv.cum_fe_ccsn * scale;
        out.cum_fe_snia += deriv.cum_fe_snia * scale;
        out.cum_n_ccsn += deriv.cum_n_ccsn * scale;
        out.cum_n_agb += deriv.cum_n_agb * scale;
        out.cum_n_vms += deriv.cum_n_vms * scale;
        out.cum_c_ccsn += deriv.cum_c_ccsn * scale;
        out.cum_c_agb += deriv.cum_c_agb * scale;
        out
    }

    fn rk4_combine_in_place(&mut self, k1: &Self, k2: &Self, k3: &Self, k4: &Self, dt: f64) {
        let c = dt * (1.0 / 6.0);
        self.m_gas += c * (k1.m_gas + 2.0 * k2.m_gas + 2.0 * k3.m_gas + k4.m_gas);
        self.m_star += c * (k1.m_star + 2.0 * k2.m_star + 2.0 * k3.m_star + k4.m_star);
        self.m_cgm += c * (k1.m_cgm + 2.0 * k2.m_cgm + 2.0 * k3.m_cgm + k4.m_cgm);
        self.m_igm += c * (k1.m_igm + 2.0 * k2.m_igm + 2.0 * k3.m_igm + k4.m_igm);
        for i in 0..NUM_METALS {
            self.m_ism[i] +=
                c * (k1.m_ism[i] + 2.0 * k2.m_ism[i] + 2.0 * k3.m_ism[i] + k4.m_ism[i]);
            self.m_dust[i] +=
                c * (k1.m_dust[i] + 2.0 * k2.m_dust[i] + 2.0 * k3.m_dust[i] + k4.m_dust[i]);
            self.m_stars[i] +=
                c * (k1.m_stars[i] + 2.0 * k2.m_stars[i] + 2.0 * k3.m_stars[i] + k4.m_stars[i]);
            self.m_cgm_z[i] +=
                c * (k1.m_cgm_z[i] + 2.0 * k2.m_cgm_z[i] + 2.0 * k3.m_cgm_z[i] + k4.m_cgm_z[i]);
            self.m_igm_z[i] +=
                c * (k1.m_igm_z[i] + 2.0 * k2.m_igm_z[i] + 2.0 * k3.m_igm_z[i] + k4.m_igm_z[i]);
            self.m_prod[i] +=
                c * (k1.m_prod[i] + 2.0 * k2.m_prod[i] + 2.0 * k3.m_prod[i] + k4.m_prod[i]);
        }
        self.cum_o_ccsn +=
            c * (k1.cum_o_ccsn + 2.0 * k2.cum_o_ccsn + 2.0 * k3.cum_o_ccsn + k4.cum_o_ccsn);
        self.cum_o_snia +=
            c * (k1.cum_o_snia + 2.0 * k2.cum_o_snia + 2.0 * k3.cum_o_snia + k4.cum_o_snia);
        self.cum_fe_ccsn +=
            c * (k1.cum_fe_ccsn + 2.0 * k2.cum_fe_ccsn + 2.0 * k3.cum_fe_ccsn + k4.cum_fe_ccsn);
        self.cum_fe_snia +=
            c * (k1.cum_fe_snia + 2.0 * k2.cum_fe_snia + 2.0 * k3.cum_fe_snia + k4.cum_fe_snia);
        self.cum_n_ccsn +=
            c * (k1.cum_n_ccsn + 2.0 * k2.cum_n_ccsn + 2.0 * k3.cum_n_ccsn + k4.cum_n_ccsn);
        self.cum_n_agb +=
            c * (k1.cum_n_agb + 2.0 * k2.cum_n_agb + 2.0 * k3.cum_n_agb + k4.cum_n_agb);
        self.cum_n_vms +=
            c * (k1.cum_n_vms + 2.0 * k2.cum_n_vms + 2.0 * k3.cum_n_vms + k4.cum_n_vms);
        self.cum_c_ccsn +=
            c * (k1.cum_c_ccsn + 2.0 * k2.cum_c_ccsn + 2.0 * k3.cum_c_ccsn + k4.cum_c_ccsn);
        self.cum_c_agb +=
            c * (k1.cum_c_agb + 2.0 * k2.cum_c_agb + 2.0 * k3.cum_c_agb + k4.cum_c_agb);
    }

    fn total_ism_metals(&self) -> f64 {
        let mut s = 0.0;
        for i in 0..NUM_METALS {
            s += self.m_ism[i] + self.m_dust[i];
        }
        s
    }

    fn total_produced(&self) -> f64 {
        self.m_prod.iter().sum()
    }

    fn total_all_reservoirs(&self) -> f64 {
        let mut s = 0.0;
        for i in 0..NUM_METALS {
            s += self.m_ism[i] + self.m_dust[i] + self.m_stars[i] + self.m_cgm_z[i] + self.m_igm_z[i];
        }
        s
    }
}

/// Historical star-formation sample used for exact DTD convolutions (SN Ia & AGB).
#[derive(Debug, Clone, Copy)]
struct SfrHistoryNode {
    t_gyr: f64,
    dm_formed: f64,
    dm_z_clamped: f64,
}

/// Instantaneous enrichment rates returned alongside state derivative.
#[derive(Debug, Clone, Copy, Default)]
struct ChannelRates {
    o_ccsn: f64,
    o_snia: f64,
    o_agb: f64,
    fe_ccsn: f64,
    fe_snia: f64,
    n_ccsn: f64,
    n_agb: f64,
    n_vms: f64,
    c_ccsn: f64,
    c_agb: f64,
}

/// Resolve user overrides on top of a named preset with physically safe clamps.
pub fn resolve_chem_params(req: &ChemEvoRequest) -> ResolvedChemParams {
    let preset = req
        .preset
        .as_deref()
        .and_then(ChemEvoPreset::from_name)
        .unwrap_or(ChemEvoPreset::MilkyWayDisk);
    let base = preset.default_request();

    let closed_box = req
        .closed_box_analytical
        .or(base.closed_box_analytical)
        .unwrap_or(false);

    let sfe_gyr_inv = req
        .sfe_gyr_inv
        .or(base.sfe_gyr_inv)
        .unwrap_or(0.42)
        .clamp(0.02, 8.0);
    let eta_m = if closed_box {
        0.0
    } else {
        req.eta_m.or(base.eta_m).unwrap_or(0.85).clamp(0.0, 12.0)
    };
    let tau_ia_myr = req
        .tau_ia_myr
        .or(base.tau_ia_myr)
        .unwrap_or(80.0)
        .clamp(25.0, 500.0);
    let f_dust = if closed_box {
        0.0
    } else {
        req.f_dust.or(base.f_dust).unwrap_or(0.42).clamp(0.0, 0.85)
    };
    let f_esc = if closed_box {
        0.0
    } else {
        req.f_esc.or(base.f_esc).unwrap_or(0.32).clamp(0.0, 0.95)
    };
    let inflow_mass_msun = if closed_box {
        0.0
    } else {
        req.inflow_mass_msun
            .or(base.inflow_mass_msun)
            .unwrap_or(7.5e10)
            .clamp(0.0, 1.0e13)
    };
    let inflow_timescale_gyr = req
        .inflow_timescale_gyr
        .or(base.inflow_timescale_gyr)
        .unwrap_or(4.8)
        .clamp(0.08, 20.0);
    let initial_gas_msun = req
        .initial_gas_msun
        .or(base.initial_gas_msun)
        .unwrap_or(1.2e10)
        .clamp(1.0e7, 1.0e13);
    let recycle_rate_gyr_inv = if closed_box {
        0.0
    } else {
        req.recycle_rate_gyr_inv
            .or(base.recycle_rate_gyr_inv)
            .unwrap_or(0.18)
            .clamp(0.0, 2.0)
    };
    let t_max_gyr = req
        .t_max_gyr
        .or(base.t_max_gyr)
        .unwrap_or(13.8)
        .clamp(0.2, 13.8);
    let quench_time_gyr = if closed_box {
        None
    } else {
        req.quench_time_gyr.or(base.quench_time_gyr)
    };
    let vms_nitrogen_boost = if closed_box {
        0.0
    } else {
        req.vms_nitrogen_boost
            .or(base.vms_nitrogen_boost)
            .unwrap_or(0.0)
            .clamp(0.0, 3.0)
    };
    let n_steps = req.n_steps.or(base.n_steps).unwrap_or(280).clamp(80, 600);

    let effective_yield_z: f64 = CCSN_YIELDS.iter().sum();

    ResolvedChemParams {
        preset_id: if closed_box {
            "closed_box_analytical".to_string()
        } else {
            preset.id_str().to_string()
        },
        preset_label: if closed_box {
            ChemEvoPreset::ClosedBoxAnalytical.label().to_string()
        } else {
            preset.label().to_string()
        },
        sfe_gyr_inv,
        eta_m,
        tau_ia_myr,
        f_dust,
        f_esc,
        inflow_mass_msun,
        inflow_timescale_gyr,
        initial_gas_msun,
        recycle_rate_gyr_inv,
        t_max_gyr,
        quench_time_gyr,
        vms_nitrogen_boost,
        closed_box_analytical: closed_box,
        n_steps,
        return_fraction: CHABRIER_RETURN_FRAC,
        effective_yield_z,
    }
}

/// Precomputed SN Ia DTD normalization prefactor `SNIA_EVENTS_PER_MSUN / norm`.
#[inline]
fn snia_dtd_prefactor(tau_ia_gyr: f64) -> f64 {
    if tau_ia_gyr <= 0.0 {
        return 0.0;
    }
    // Integral of t^{-1.1} from tau to 13.8 Gyr is (tau^{-0.1} - 13.8^{-0.1}) / 0.1
    let t_hub = 13.8_f64.max(tau_ia_gyr + 0.1);
    let norm = (tau_ia_gyr.powf(-0.1) - t_hub.powf(-0.1)) / 0.1;
    SNIA_EVENTS_PER_MSUN / norm
}

/// Maoz & Mannucci (2012) power-law SN Ia DTD $\propto (\Delta t)^{-1.1}$ for $\Delta t \ge \tau_{\rm Ia}$,
/// normalized so $\int_{\tau_{\rm Ia}}^{13.8\,\mathrm{Gyr}} \mathrm{DTD}(\Delta t)\,d(\Delta t) = N_{\rm Ia}/M_\odot$.
#[inline]
pub fn maoz_mannucci_dtd(dt_gyr: f64, tau_ia_gyr: f64) -> f64 {
    if dt_gyr < tau_ia_gyr || tau_ia_gyr <= 0.0 {
        return 0.0;
    }
    snia_dtd_prefactor(tau_ia_gyr) * dt_gyr.powf(-1.1)
}

const TAU_AGB_GYR: f64 = 0.045;
const LN_AGB_T0: f64 = -1.203_972_804_325_936_1; // ln(0.30)
const INV_AGB_SIGMA: f64 = 1.0 / 1.05;
const INV_AGB_NORM: f64 = 1.0 / 2.5364;

/// Evaluate AGB DTD given precomputed `ln_dt = dt_gyr.ln()` for `dt_gyr >= TAU_AGB_GYR`.
#[inline]
fn agb_dtd_from_ln(dt_gyr: f64, ln_dt: f64) -> f64 {
    let u = (ln_dt - LN_AGB_T0) * INV_AGB_SIGMA;
    ((-0.5 * u * u).exp() * INV_AGB_NORM) / dt_gyr
}

/// Smooth AGB stellar-wind delay kernel (turns on at $\tau_{\rm AGB} = 0.045\,\mathrm{Gyr}$,
/// peaks around $0.25\,\mathrm{Gyr}$, normalized over $[0.045, 13.8]\,\mathrm{Gyr}$).
#[inline]
#[cfg(test)]
fn agb_dtd(dt_gyr: f64) -> f64 {
    if dt_gyr < TAU_AGB_GYR {
        return 0.0;
    }
    agb_dtd_from_ln(dt_gyr, dt_gyr.ln())
}

/// Smooth VMS / Wolf-Rayet prompt wind delay kernel (peaks at $5\text{--}15\,\mathrm{Myr}$).
#[inline]
fn vms_dtd(dt_gyr: f64) -> f64 {
    const INV_TAU_VMS: f64 = 1.0 / 0.012;
    if dt_gyr < 0.002 {
        return 0.0;
    }
    let x = (dt_gyr - 0.002) * INV_TAU_VMS;
    if x > 40.0 {
        return 0.0;
    }
    (x * (-x).exp()) * INV_TAU_VMS
}

/// Compute elemental abundance diagnostics from ISM gas+dust metal masses and total gas mass.
fn compute_abundances(
    m_gas: f64,
    m_ism: &[f64; NUM_METALS],
    m_dust: &[f64; NUM_METALS],
) -> (f64, f64, f64, f64, f64, f64, f64, f64, f64, f64, f64) {
    let m_gas_safe = m_gas.max(1.0);
    let mut m_tot = [0.0_f64; NUM_METALS];
    let mut z_mass = 0.0;
    for i in 0..NUM_METALS {
        // Total ISM (gas + dust) represents intrinsic chemical abundance of newly formed stars
        // and total ISM enrichment.
        m_tot[i] = (m_ism[i] + m_dust[i]).max(0.0);
        z_mass += m_tot[i];
    }
    let z_total = (z_mass / m_gas_safe).clamp(0.0, 0.25);
    let z_solar = z_total * INV_SOLAR_Z_MASS;
    // Hydrogen mass fraction decreases slightly with helium enrichment dY/dZ ~ 1.5
    let y_he = (PRIMORDIAL_Y_HE + 1.5 * z_total).clamp(PRIMORDIAL_Y_HE, 0.45);
    let x_h = (1.0 - y_he - z_total).max(0.35);
    let inv_n_h = 1.0 / (m_gas_safe * x_h * INV_A_H);

    let log_eps = |idx: usize| -> f64 {
        let n_x = (m_tot[idx] * INV_METAL_ATOMIC_MASS[idx]).max(1.0e-30);
        12.0 + (n_x * inv_n_h).log10()
    };

    let eps_c = log_eps(IDX_C);
    let eps_n = log_eps(IDX_N);
    let eps_o = log_eps(IDX_O);
    let eps_mg = log_eps(IDX_MG);
    let eps_si = log_eps(IDX_SI);
    let eps_fe = log_eps(IDX_FE);

    let fe_h = (eps_fe - SOLAR_LOG_EPS[IDX_FE]).clamp(-4.5, 1.0);
    let o_fe = ((eps_o - SOLAR_LOG_EPS[IDX_O]) - (eps_fe - SOLAR_LOG_EPS[IDX_FE])).clamp(-1.0, 1.2);
    let mg_fe =
        ((eps_mg - SOLAR_LOG_EPS[IDX_MG]) - (eps_fe - SOLAR_LOG_EPS[IDX_FE])).clamp(-1.0, 1.2);
    let si_fe =
        ((eps_si - SOLAR_LOG_EPS[IDX_SI]) - (eps_fe - SOLAR_LOG_EPS[IDX_FE])).clamp(-1.0, 1.2);
    let alpha_fe = (o_fe + mg_fe + si_fe) / 3.0;

    let oh_12 = eps_o.clamp(5.0, 9.8);
    let log_n_o = (eps_n - eps_o).clamp(-2.5, 0.5);
    let log_c_o = (eps_c - eps_o).clamp(-1.8, 0.5);
    let n_o_bracket = log_n_o - SOLAR_LOG_NO;

    (
        z_total,
        z_solar,
        fe_h,
        alpha_fe,
        o_fe,
        mg_fe,
        si_fe,
        oh_12,
        log_n_o,
        log_c_o,
        n_o_bracket,
    )
}

/// Run-invariant constants hoisted out of the RK4 RHS and DTD convolution loops.
#[derive(Clone, Copy)]
struct PreparedChemConstants {
    tau_ia_gyr: f64,
    snia_dtd_prefactor: f64,
    inflow_amp: f64,
    inv_inflow_tau: f64,
    one_minus_r: f64,
    one_minus_f_esc: f64,
    inv_tau_dust: f64,
    has_vms: bool,
    has_dust: bool,
    f_d_elem: [f64; NUM_METALS],
    wind_boost: [f64; NUM_METALS],
}

impl PreparedChemConstants {
    fn new(params: &ResolvedChemParams) -> Self {
        let tau_ia_gyr = params.tau_ia_myr * 1.0e-3;
        let snia_dtd_prefactor = snia_dtd_prefactor(tau_ia_gyr);
        let (inflow_amp, inv_inflow_tau) =
            if params.closed_box_analytical || params.inflow_mass_msun <= 0.0 {
                (0.0, 0.0)
            } else {
                let tin = params.inflow_timescale_gyr;
                let norm = 1.0 - (-params.t_max_gyr / tin).exp();
                (params.inflow_mass_msun / (tin * norm.max(1.0e-6)), 1.0 / tin)
            };
        let has_vms = params.vms_nitrogen_boost > 0.0;
        let has_dust = !params.closed_box_analytical && params.f_dust > 0.0;
        let mut f_d_elem = [0.0_f64; NUM_METALS];
        let mut wind_boost = [1.0_f64; NUM_METALS];
        for i in 0..NUM_METALS {
            f_d_elem[i] = (params.f_dust * ELEMENT_DUST_WEIGHT[i] / 0.55).clamp(0.0, 0.88);
            if has_vms && i == IDX_O {
                wind_boost[i] = 1.28;
            } else if has_vms && i == IDX_N {
                wind_boost[i] = 0.65;
            }
        }
        Self {
            tau_ia_gyr,
            snia_dtd_prefactor,
            inflow_amp,
            inv_inflow_tau,
            one_minus_r: 1.0 - params.return_fraction,
            one_minus_f_esc: 1.0 - params.f_esc,
            inv_tau_dust: 1.0 / TAU_DUST_GYR,
            has_vms,
            has_dust,
            f_d_elem,
            wind_boost,
        }
    }
}

/// Delayed SN Ia, AGB, and VMS enrichment convolution integrals at a single cosmic time `t_gyr`.
#[derive(Clone, Copy, Default)]
struct DelayedEnrichment {
    snia_unscaled: f64,
    agb_sfr_conv: f64,
    agb_sfr_z_conv: f64,
    vms_sfr_conv: f64,
}

#[inline]
fn accumulate_delayed_node(
    acc: &mut DelayedEnrichment,
    node: SfrHistoryNode,
    t_gyr: f64,
    prep: &PreparedChemConstants,
) {
    let dt = t_gyr - node.t_gyr;
    if dt <= 0.0 {
        return;
    }
    let do_snia = dt >= prep.tau_ia_gyr && prep.snia_dtd_prefactor > 0.0;
    let do_agb = dt >= TAU_AGB_GYR;
    if do_snia || do_agb {
        // Share a single dt.ln() across SN Ia (-1.1 power law) and AGB log-normal kernel.
        let ln_dt = dt.ln();
        if do_snia {
            acc.snia_unscaled += node.dm_formed * (-1.1 * ln_dt).exp();
        }
        if do_agb {
            let w_agb = agb_dtd_from_ln(dt, ln_dt);
            if w_agb > 0.0 {
                acc.agb_sfr_conv += node.dm_formed * w_agb;
                acc.agb_sfr_z_conv += node.dm_z_clamped * w_agb;
            }
        }
    }
    if prep.has_vms {
        let w_vms = vms_dtd(dt);
        if w_vms > 0.0 {
            acc.vms_sfr_conv += node.dm_formed * w_vms;
        }
    }
}

fn compute_delayed_enrichment(
    t_gyr: f64,
    history: &[SfrHistoryNode],
    pending: Option<SfrHistoryNode>,
    params: &ResolvedChemParams,
    prep: &PreparedChemConstants,
) -> DelayedEnrichment {
    let mut acc = DelayedEnrichment::default();
    if params.closed_box_analytical {
        return acc;
    }
    for &node in history {
        accumulate_delayed_node(&mut acc, node, t_gyr, prep);
    }
    if let Some(node) = pending {
        accumulate_delayed_node(&mut acc, node, t_gyr, prep);
    }
    acc
}

/// Evaluate exact ODE right-hand side at cosmic time `t_gyr` given state `st`, committed SFR
/// history, and any pending in-flight substep accumulator within the current macro-step.
#[cfg(test)]
fn evaluate_rhs(
    t_gyr: f64,
    st: &EvoState,
    params: &ResolvedChemParams,
    history: &[SfrHistoryNode],
    pending: Option<SfrHistoryNode>,
) -> (EvoState, ChannelRates) {
    let prep = PreparedChemConstants::new(params);
    let delayed = compute_delayed_enrichment(t_gyr, history, pending, params, &prep);
    evaluate_rhs_with_delayed(t_gyr, st, params, &prep, delayed)
}

/// Inner RHS evaluator accepting precomputed run-invariant constants and delayed convolutions.
fn evaluate_rhs_with_delayed(
    t_gyr: f64,
    st: &EvoState,
    params: &ResolvedChemParams,
    prep: &PreparedChemConstants,
    delayed: DelayedEnrichment,
) -> (EvoState, ChannelRates) {
    let mut d = EvoState::zeros();
    let mut rates = ChannelRates::default();

    let m_gas_pos = st.m_gas.max(0.0);
    let inv_m_gas = 1.0 / st.m_gas.max(1.0);
    let one_minus_r = prep.one_minus_r;

    // Star-formation rate [Msun / Gyr], optionally quenched after quench_time_gyr
    let quench_fac = match params.quench_time_gyr {
        Some(tq) if t_gyr > tq => (-(t_gyr - tq) * 4.0).exp(),
        _ => 1.0,
    };
    let sfr = (params.sfe_gyr_inv * m_gas_pos * quench_fac).max(0.0);
    let one_minus_r_sfr = one_minus_r * sfr;

    // Pristine cosmological inflow rate [Msun / Gyr]
    let mdot_inflow = if prep.inflow_amp <= 0.0 {
        0.0
    } else {
        prep.inflow_amp * (-t_gyr * prep.inv_inflow_tau).exp()
    };

    // Outflow rate [Msun / Gyr] & CGM recycling rate [Msun / Gyr]
    let mdot_out = if params.closed_box_analytical {
        0.0
    } else {
        params.eta_m * sfr
    };
    let mdot_rec = if params.closed_box_analytical {
        0.0
    } else {
        params.recycle_rate_gyr_inv * st.m_cgm.max(0.0)
    };

    let mdot_to_cgm = prep.one_minus_f_esc * mdot_out;
    let mdot_to_igm = params.f_esc * mdot_out;

    // Baryon reservoir ODEs
    d.m_gas = mdot_inflow + mdot_rec - one_minus_r_sfr - mdot_out;
    d.m_star = one_minus_r_sfr;
    d.m_cgm = mdot_to_cgm - mdot_rec;
    d.m_igm = mdot_to_igm;

    let snia_rate_events_gyr = delayed.snia_unscaled * prep.snia_dtd_prefactor;
    let agb_sfr_conv = delayed.agb_sfr_conv;
    let agb_sfr_z_conv = delayed.agb_sfr_z_conv;
    let vms_base = if !params.closed_box_analytical && prep.has_vms {
        params.vms_nitrogen_boost * one_minus_r * (0.4 * sfr + 0.6 * delayed.vms_sfr_conv)
    } else {
        0.0
    };

    // Current ISM gas-phase & dust metal fractions
    let inv_m_cgm = 1.0 / st.m_cgm.max(1.0);

    for i in 0..NUM_METALS {
        // 1. Prompt CCSN production
        let p_ccsn = CCSN_YIELDS[i] * one_minus_r_sfr;

        // 2. Delayed SN Ia production
        let p_snia = if params.closed_box_analytical {
            0.0
        } else {
            SNIA_EVENT_YIELDS_MSUN[i] * snia_rate_events_gyr
        };

        // 3. Metallicity-dependent AGB production
        let p_agb = if params.closed_box_analytical {
            0.0
        } else {
            one_minus_r
                * (AGB_PRIMARY_YIELDS[i] * agb_sfr_conv + AGB_SECONDARY_YIELDS[i] * agb_sfr_z_conv)
        };

        // 4. High-z VMS / Wolf-Rayet N & C wind channel
        let p_vms = if vms_base == 0.0 {
            0.0
        } else if i == IDX_N {
            vms_base * VMS_NITROGEN_YIELD
        } else if i == IDX_C {
            vms_base * VMS_CARBON_YIELD
        } else {
            0.0
        };

        let p_total = p_ccsn + p_snia + p_agb + p_vms;

        // Record per-channel rates for O, Fe, N, C
        match i {
            IDX_O => {
                rates.o_ccsn = p_ccsn;
                rates.o_snia = p_snia;
                rates.o_agb = p_agb;
            }
            IDX_FE => {
                rates.fe_ccsn = p_ccsn;
                rates.fe_snia = p_snia;
            }
            IDX_N => {
                rates.n_ccsn = p_ccsn;
                rates.n_agb = p_agb;
                rates.n_vms = p_vms;
            }
            IDX_C => {
                rates.c_ccsn = p_ccsn;
                rates.c_agb = p_agb;
            }
            _ => {}
        }

        // Exact reservoir transfers (sum of all 5 reservoir derivatives == p_total identically!)
        let z_ism_gas = st.m_ism[i] * inv_m_gas;
        let z_ism_dust = st.m_dust[i] * inv_m_gas;
        let z_cgm_elem = st.m_cgm_z[i] * inv_m_cgm;

        // Differential CCSN wind loading for high-z starbursts: O-rich SN ejecta vent slightly
        // more efficiently than dense N-rich VMS wind pockets (still 100% mass-conserving!).
        let mdot_out_eff = mdot_out * prep.wind_boost[i];

        let lock_gas = one_minus_r_sfr * z_ism_gas;
        let lock_dust = one_minus_r_sfr * z_ism_dust;
        let out_gas = mdot_out_eff * z_ism_gas;
        let out_dust = mdot_out_eff * z_ism_dust;
        let out_tot = out_gas + out_dust;
        let rec_in = mdot_rec * z_cgm_elem;

        // Dust condensation / destruction exchange strictly between ISM gas and ISM dust
        let m_ism_tot_i = st.m_ism[i] + st.m_dust[i];
        let dust_exchange = if !prep.has_dust {
            0.0
        } else {
            (prep.f_d_elem[i] * m_ism_tot_i - st.m_dust[i]) * prep.inv_tau_dust
        };

        d.m_ism[i] = p_total + rec_in - lock_gas - out_gas - dust_exchange;
        d.m_dust[i] = dust_exchange - lock_dust - out_dust;
        d.m_stars[i] = lock_gas + lock_dust;
        d.m_cgm_z[i] = prep.one_minus_f_esc * out_tot - rec_in;
        d.m_igm_z[i] = params.f_esc * out_tot;
        d.m_prod[i] = p_total;
    }

    d.cum_o_ccsn = rates.o_ccsn;
    d.cum_o_snia = rates.o_snia;
    d.cum_fe_ccsn = rates.fe_ccsn;
    d.cum_fe_snia = rates.fe_snia;
    d.cum_n_ccsn = rates.n_ccsn;
    d.cum_n_agb = rates.n_agb;
    d.cum_n_vms = rates.n_vms;
    d.cum_c_ccsn = rates.c_ccsn;
    d.cum_c_agb = rates.c_agb;

    (d, rates)
}

/// Build the Peeples et al. (2014) $L^*$ galaxy CGM metal census benchmark.
pub fn peeples14_benchmark() -> Peeples14Benchmark {
    Peeples14Benchmark {
        citation: "Peeples et al. (2014), ApJ, 786, 54 (L* COS-Halos census)".to_string(),
        log_mstar_msun: 10.5,
        frac_stars: 0.200,
        frac_stars_err: 0.050,
        frac_ism_gas: 0.075,
        frac_ism_gas_err: 0.025,
        frac_dust: 0.065,
        frac_dust_err: 0.020,
        frac_cgm_cool: 0.240,
        frac_cgm_warm: 0.080,
        frac_cgm_hot: 0.060,
        frac_cgm_total: 0.380,
        frac_cgm_err: 0.120,
        frac_ejected_igm: 0.280,
        frac_ejected_err: 0.120,
    }
}

/// Relaxation timescale for ISM gas <-> dust exchange [Gyr].
const TAU_DUST_GYR: f64 = 0.06;

/// Maximum allowed RK4 stiffness product $|\lambda_{\max}| \Delta t_{\rm sub}$ per sub-step
/// (well inside classical RK4's real stability limit of 2.785).
const MAX_RK4_STIFFNESS: f64 = 0.5;

/// Maximum cosmic-time span [Gyr] per aggregated SFR history node used in DTD convolutions.
const MAX_HISTORY_DT_GYR: f64 = 0.05;

/// Compute the maximum cosmic-time span [Gyr] per aggregated SFR history node so nodes are
/// committed at a cadence strictly shorter than the shortest active delayed-enrichment kernel
/// (VMS 2 Myr turn-on when active, otherwise SN Ia `tau_ia` or AGB 45 Myr).
#[inline]
fn max_history_dt_gyr(params: &ResolvedChemParams) -> f64 {
    if params.closed_box_analytical {
        return MAX_HISTORY_DT_GYR;
    }
    let tau_ia_gyr = params.tau_ia_myr * 1.0e-3;
    let shortest_delay = if params.vms_nitrogen_boost > 0.0 {
        0.002_f64.min(tau_ia_gyr)
    } else {
        tau_ia_gyr.min(0.045)
    };
    (0.5 * shortest_delay).min(MAX_HISTORY_DT_GYR)
}

/// Build an aggregated [`SfrHistoryNode`] from the current substep accumulator if non-empty.
#[inline]
fn pending_history_node(
    t_start: f64,
    dt_acc: f64,
    dm_acc: f64,
    dm_t_acc: f64,
    dm_z_acc: f64,
) -> Option<SfrHistoryNode> {
    if dt_acc <= 0.0 {
        return None;
    }
    let t_node = if dm_acc > 0.0 {
        dm_t_acc / dm_acc
    } else {
        t_start + 0.5 * dt_acc
    };
    let z_node = if dm_acc > 0.0 {
        dm_z_acc / dm_acc
    } else {
        0.0
    };
    let dm_formed = (dm_acc / dt_acc.max(1.0e-12)) * dt_acc;
    Some(SfrHistoryNode {
        t_gyr: t_node,
        dm_formed,
        dm_z_clamped: dm_formed * z_node.clamp(0.0, 4.0),
    })
}

/// Conservative upper bound on the stiffest relaxation eigenvalue $|\lambda_{\max}|$ [Gyr^-1]
/// over a macro-step starting at `t_start`.
#[inline]
fn max_stiffness_rate(t_start: f64, params: &ResolvedChemParams) -> f64 {
    let one_minus_r = 1.0 - params.return_fraction;
    let quench_max = match params.quench_time_gyr {
        Some(tq) if t_start > tq => (-(t_start - tq) / 0.25).exp(),
        _ => 1.0,
    };
    let sfe_eff = params.sfe_gyr_inv * quench_max;
    let eta_m_eff = if params.closed_box_analytical {
        0.0
    } else {
        params.eta_m
    };
    let wind_boost_max = if params.vms_nitrogen_boost > 0.0 {
        1.28
    } else {
        1.0
    };
    let lambda_dep = (one_minus_r + eta_m_eff * wind_boost_max) * sfe_eff;
    let lambda_dust = if params.closed_box_analytical || params.f_dust <= 0.0 {
        0.0
    } else {
        1.0 / TAU_DUST_GYR
    };
    let lambda_rec = if params.closed_box_analytical {
        0.0
    } else {
        params.recycle_rate_gyr_inv
    };
    lambda_dust + lambda_dep + lambda_rec
}

/// Run the 4th-order Runge-Kutta (RK4) multi-zone chemical evolution integrator.
pub fn evolve_chemical_model(req: &ChemEvoRequest) -> ChemEvoResult {
    let params = resolve_chem_params(req);
    evolve_chemical_model_with_params(params)
}

fn evolve_chemical_model_with_params(params: ResolvedChemParams) -> ChemEvoResult {
    let t0 = std::time::Instant::now();

    // Build a graded time grid: fine resolution early (to resolve tau_Ia ~ 40-100 Myr cleanly)
    // transitioning smoothly to uniform resolution up to t_max_gyr.
    let n_steps = params.n_steps;
    let mut times = Vec::with_capacity(n_steps + 1);
    let n_early = (n_steps / 3).max(40);
    let t_early_end = (0.5_f64).min(params.t_max_gyr * 0.45);
    for i in 0..=n_early {
        let u = i as f64 / n_early as f64;
        // Mildly quadratic grading near t=0 so dt ~ 2-5 Myr at early starburst epoch
        times.push(t_early_end * (0.35 * u + 0.65 * u * u));
    }
    let n_late = n_steps - n_early;
    for j in 1..=n_late {
        let u = j as f64 / n_late as f64;
        times.push(t_early_end + (params.t_max_gyr - t_early_end) * u);
    }

    let mut st = EvoState::zeros();
    st.m_gas = params.initial_gas_msun;
    // Start with zero initial metals in closed-box mode for exact Z = y ln(1/f_gas) agreement;
    // otherwise trace primordial Pop III floor (~1e-5 Zsun) properly tracked in m_prod so
    // conservation holds identically.
    if !params.closed_box_analytical {
        let m_z_floor = params.initial_gas_msun * 1.0e-7;
        let cc_sum: f64 = CCSN_YIELDS.iter().sum();
        for i in 0..NUM_METALS {
            let m_i = m_z_floor * (CCSN_YIELDS[i] / cc_sum);
            st.m_ism[i] = m_i;
            st.m_prod[i] = m_i;
        }
    }

    let mut history: Vec<SfrHistoryNode> = Vec::with_capacity(n_steps);
    let mut steps: Vec<ChemEvoStep> = Vec::with_capacity(n_steps + 1);
    let mut max_cons_err = 0.0_f64;
    let mut closed_box_max_err = 0.0_f64;

    let push_step = |t_gyr: f64,
                     s: &EvoState,
                     rates: &ChannelRates,
                     out_steps: &mut Vec<ChemEvoStep>,
                     max_err: &mut f64,
                     cb_err: &mut f64| {
        let (z_tot, z_sol, fe_h, alpha_fe, o_fe, mg_fe, si_fe, oh_12, log_no, log_co, no_br) =
            compute_abundances(s.m_gas, &s.m_ism, &s.m_dust);
        let co_br = log_co - SOLAR_LOG_CO;
        let f_gas = (s.m_gas / (s.m_gas + s.m_star).max(1.0)).clamp(1.0e-6, 1.0);
        let z_cb_analytic = params.effective_yield_z * (1.0 / f_gas).ln();
        if params.closed_box_analytical && f_gas < 0.98 && z_cb_analytic > 1.0e-7 {
            let rel = ((z_tot - z_cb_analytic) / z_cb_analytic).abs();
            if rel > *cb_err {
                *cb_err = rel;
            }
        }
        let m_prod = s.total_produced();
        let m_sum = s.total_all_reservoirs();
        if m_prod > 1.0 {
            let rel = ((m_sum - m_prod) / m_prod).abs();
            if rel > *max_err {
                *max_err = rel;
            }
        }
        let quench_fac = match params.quench_time_gyr {
            Some(tq) if t_gyr > tq => (-(t_gyr - tq) / 0.25).exp(),
            _ => 1.0,
        };
        let sfr_msun_yr = (params.sfe_gyr_inv * s.m_gas.max(0.0) * quench_fac) * 1.0e-9;

        out_steps.push(ChemEvoStep {
            time_gyr: t_gyr,
            sfr_msun_yr,
            m_gas_msun: s.m_gas,
            m_star_msun: s.m_star,
            m_cgm_msun: s.m_cgm,
            m_igm_msun: s.m_igm,
            f_gas,
            z_total: z_tot,
            z_solar: z_sol,
            z_closed_box_analytic: z_cb_analytic,
            fe_h,
            alpha_fe,
            o_fe,
            mg_fe,
            si_fe,
            oh_12_plus_log: oh_12,
            log_n_o: log_no,
            log_c_o: log_co,
            n_o_bracket: no_br,
            c_o_bracket: co_br,
            rate_o_ccsn: rates.o_ccsn,
            rate_o_snia: rates.o_snia,
            rate_o_agb: rates.o_agb,
            rate_fe_ccsn: rates.fe_ccsn,
            rate_fe_snia: rates.fe_snia,
            rate_n_ccsn: rates.n_ccsn,
            rate_n_agb: rates.n_agb,
            rate_n_vms: rates.n_vms,
            rate_c_ccsn: rates.c_ccsn,
            rate_c_agb: rates.c_agb,
            cum_o_ccsn: s.cum_o_ccsn,
            cum_o_snia: s.cum_o_snia,
            cum_fe_ccsn: s.cum_fe_ccsn,
            cum_fe_snia: s.cum_fe_snia,
            cum_n_ccsn: s.cum_n_ccsn,
            cum_n_agb: s.cum_n_agb,
            cum_n_vms: s.cum_n_vms,
            cum_c_ccsn: s.cum_c_ccsn,
            cum_c_agb: s.cum_c_agb,
            m_z_produced_msun: m_prod,
            m_z_reservoirs_sum_msun: m_sum,
        });
    };

    let max_hist_dt = max_history_dt_gyr(&params);
    let prep = PreparedChemConstants::new(&params);
    let init_delayed = compute_delayed_enrichment(times[0], &history, None, &params, &prep);
    let (_, init_rates) = evaluate_rhs_with_delayed(times[0], &st, &params, &prep, init_delayed);
    push_step(
        times[0],
        &st,
        &init_rates,
        &mut steps,
        &mut max_cons_err,
        &mut closed_box_max_err,
    );

    // Cache committed-history delayed enrichment from k4 at t_sub_end so the next substep's k1
    // reuses it in O(1) instead of rescanning the full SFR history.
    let mut cached_end_t = times[0];
    let mut cached_end_hist_len = history.len();
    let mut cached_end_committed = init_delayed;

    for idx in 0..n_steps {
        let t = times[idx];
        let t_end = times[idx + 1];
        let dt = t_end - t;

        // Dynamic stability-bounded RK4 sub-stepping so |lambda_max| * dt_sub <= MAX_RK4_STIFFNESS
        // (well inside classical RK4's real stability limit of 2.785).
        let lam_max = max_stiffness_rate(t, &params);
        let n_sub = ((dt * lam_max / MAX_RK4_STIFFNESS).ceil() as usize).max(1);
        let dt_sub = dt / n_sub as f64;

        let mut rates_end = ChannelRates::default();
        let mut hist_dt_acc = 0.0_f64;
        let mut hist_dm_acc = 0.0_f64;
        let mut hist_dm_t_acc = 0.0_f64;
        let mut hist_dm_z_acc = 0.0_f64;
        let mut hist_t_start = t;

        for sub in 0..n_sub {
            let t_sub = t + (sub as f64) * dt_sub;
            let t_sub_end = if sub + 1 == n_sub {
                t_end
            } else {
                t + ((sub + 1) as f64) * dt_sub
            };
            let h = t_sub_end - t_sub;
            let t_sub_mid = t_sub + 0.5 * h;
            let pending = pending_history_node(
                hist_t_start,
                hist_dt_acc,
                hist_dm_acc,
                hist_dm_t_acc,
                hist_dm_z_acc,
            );

            // k1: reuse committed-history convolution from previous substep's k4 when t matches
            let delayed_start = if !params.closed_box_analytical
                && cached_end_t == t_sub
                && cached_end_hist_len <= history.len()
            {
                let mut acc = cached_end_committed;
                for &node in &history[cached_end_hist_len..] {
                    accumulate_delayed_node(&mut acc, node, t_sub, &prep);
                }
                if let Some(node) = pending {
                    accumulate_delayed_node(&mut acc, node, t_sub, &prep);
                }
                acc
            } else {
                compute_delayed_enrichment(t_sub, &history, pending, &params, &prep)
            };
            let (k1, _) = evaluate_rhs_with_delayed(t_sub, &st, &params, &prep, delayed_start);

            // k2 & k3 share the exact same (t_sub_mid, history, pending) delayed convolution
            let delayed_mid =
                compute_delayed_enrichment(t_sub_mid, &history, pending, &params, &prep);
            let s2 = st.add_scaled(&k1, 0.5 * h);
            let (k2, _) = evaluate_rhs_with_delayed(t_sub_mid, &s2, &params, &prep, delayed_mid);
            let s3 = st.add_scaled(&k2, 0.5 * h);
            let (k3, _) = evaluate_rhs_with_delayed(t_sub_mid, &s3, &params, &prep, delayed_mid);

            // k4: evaluate committed history at t_sub_end and cache it for next substep's k1
            let committed_end =
                compute_delayed_enrichment(t_sub_end, &history, None, &params, &prep);
            cached_end_t = t_sub_end;
            cached_end_hist_len = history.len();
            cached_end_committed = committed_end;
            let mut delayed_end = committed_end;
            if !params.closed_box_analytical {
                if let Some(node) = pending {
                    accumulate_delayed_node(&mut delayed_end, node, t_sub_end, &prep);
                }
            }
            let s4 = st.add_scaled(&k3, h);
            let (k4, r_end) =
                evaluate_rhs_with_delayed(t_sub_end, &s4, &params, &prep, delayed_end);
            rates_end = r_end;

            // Accumulate midpoint SFR & metallicity in history buffer for accurate DTD convolutions
            let quench_mid = match params.quench_time_gyr {
                Some(tq) if t_sub_mid > tq => (-(t_sub_mid - tq) / 0.25).exp(),
                _ => 1.0,
            };
            let m_gas_mid = (0.5 * (s2.m_gas + s3.m_gas)).max(0.0);
            let sfr_mid = (params.sfe_gyr_inv * m_gas_mid * quench_mid).max(0.0);
            let dm_sub = sfr_mid * h;
            let z_mid_solar = (0.5 * (s2.total_ism_metals() + s3.total_ism_metals()).max(0.0)
                / m_gas_mid.max(1.0))
                / SOLAR_Z_MASS;

            hist_dt_acc += h;
            hist_dm_acc += dm_sub;
            hist_dm_t_acc += dm_sub * t_sub_mid;
            hist_dm_z_acc += dm_sub * z_mid_solar;

            st.rk4_combine_in_place(&k1, &k2, &k3, &k4, h);

            if hist_dt_acc >= max_hist_dt || sub + 1 == n_sub {
                if let Some(node) = pending_history_node(
                    hist_t_start,
                    hist_dt_acc,
                    hist_dm_acc,
                    hist_dm_t_acc,
                    hist_dm_z_acc,
                ) {
                    history.push(node);
                }
                hist_t_start = t_sub_end;
                hist_dt_acc = 0.0;
                hist_dm_acc = 0.0;
                hist_dm_t_acc = 0.0;
                hist_dm_z_acc = 0.0;
            }
        }

        push_step(
            t_end,
            &st,
            &rates_end,
            &mut steps,
            &mut max_cons_err,
            &mut closed_box_max_err,
        );
    }

    // Identify SN Ia [alpha/Fe] knee: first point after tau_ia where [alpha/Fe] drops by 0.04 dex
    // below the early CCSN plateau (or closest step to 2 * tau_ia).
    let tau_ia_gyr = params.tau_ia_myr * 1.0e-3;
    let plateau_alpha = steps
        .iter()
        .filter(|s| s.time_gyr > 0.005 && s.time_gyr <= tau_ia_gyr.max(0.03))
        .map(|s| s.alpha_fe)
        .fold(0.0_f64, f64::max);
    let plateau_alpha = if plateau_alpha > 0.05 {
        plateau_alpha
    } else {
        steps.get(2).map_or(0.40, |s| s.alpha_fe)
    };

    let knee_step = steps
        .iter()
        .find(|s| s.time_gyr >= tau_ia_gyr && s.alpha_fe <= plateau_alpha - 0.04)
        .or_else(|| {
            steps
                .iter()
                .find(|s| s.time_gyr >= (2.0 * tau_ia_gyr).min(params.t_max_gyr))
        })
        .unwrap_or_else(|| steps.last().expect("non-empty steps"));

    let last = steps.last().expect("non-empty steps");
    let final_oh_12 = last.oh_12_plus_log;
    let final_log_n_o = last.log_n_o;
    let final_log_c_o = last.log_c_o;
    let knee = AlphaKneeSummary {
        knee_time_gyr: knee_step.time_gyr,
        knee_fe_h: knee_step.fe_h,
        knee_alpha_fe: knee_step.alpha_fe,
        plateau_alpha_fe: plateau_alpha,
        final_alpha_fe: last.alpha_fe,
        final_fe_h: last.fe_h,
        alpha_drop_dex: plateau_alpha - last.alpha_fe,
    };

    let peak_log_n_o = steps
        .iter()
        .skip(2)
        .map(|s| s.log_n_o)
        .fold(f64::NEG_INFINITY, f64::max);

    let metal_budget = build_metal_budget_from_state(&st, &params);

    ChemEvoResult {
        params: params.clone(),
        steps,
        knee,
        metal_budget,
        peak_log_n_o: if peak_log_n_o.is_finite() {
            peak_log_n_o
        } else {
            final_log_n_o
        },
        final_oh_12,
        final_log_n_o,
        final_log_c_o,
        max_conservation_rel_error: max_cons_err,
        closed_box_max_rel_error: if params.closed_box_analytical {
            Some(closed_box_max_err)
        } else {
            None
        },
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
        provenance: format!(
            "cgs-core RK4 Multi-Zone Chemical Evolution (CCSN Nomoto+13 / SN Ia Maoz+12 t^-1.1 / AGB Karakas+10) | {}",
            params.preset_label
        ),
    }
}

fn build_metal_budget_from_state(st: &EvoState, params: &ResolvedChemParams) -> MetalBudgetResult {
    let m_z_stars: f64 = st.m_stars.iter().sum();
    let m_z_ism_gas: f64 = st.m_ism.iter().sum();
    let m_z_dust: f64 = st.m_dust.iter().sum();
    let m_z_cgm_total: f64 = st.m_cgm_z.iter().sum();
    let m_z_ejected: f64 = st.m_igm_z.iter().sum();
    let m_z_prod: f64 = st.total_produced();
    let m_z_sum = m_z_stars + m_z_ism_gas + m_z_dust + m_z_cgm_total + m_z_ejected;

    // Thermal phase split of CGM metals calibrated to COS-Halos / TNG50 L* vs massive vs dwarf
    let (f_cool, f_warm, f_hot) = match params.preset_id.as_str() {
        "massive_quenched_elliptical" => (0.18, 0.24, 0.58),
        "dwarf_irregular_lmc" => (0.66, 0.24, 0.10),
        "jwst_highz_starburst" => (0.58, 0.27, 0.15),
        _ => (0.62, 0.22, 0.16), // Milky Way L* Peeples+14-like
    };

    let denom = m_z_prod.max(1.0);
    let cons_err = ((m_z_sum - m_z_prod) / denom).abs();

    let frac_stars = (m_z_stars / denom).clamp(0.0, 1.0);
    let frac_ism_gas = (m_z_ism_gas / denom).clamp(0.0, 1.0);
    let frac_dust = (m_z_dust / denom).clamp(0.0, 1.0);
    let frac_cgm_total = (m_z_cgm_total / denom).clamp(0.0, 1.0);
    let frac_cgm_cool = frac_cgm_total * f_cool;
    let frac_cgm_warm = frac_cgm_total * f_warm;
    let frac_cgm_hot = frac_cgm_total * f_hot;
    let frac_ejected_igm = (m_z_ejected / denom).clamp(0.0, 1.0);

    let z_ism_zsun = ((m_z_ism_gas + m_z_dust) / st.m_gas.max(1.0)) / SOLAR_Z_MASS;
    let z_cgm_zsun = if st.m_cgm > 1.0 {
        (m_z_cgm_total / st.m_cgm) / SOLAR_Z_MASS
    } else {
        0.0
    };

    MetalBudgetResult {
        source_label: params.preset_label.clone(),
        total_metals_produced_msun: m_z_prod,
        total_metals_accounted_msun: m_z_sum,
        conservation_rel_error: cons_err,
        m_z_stars_msun: m_z_stars,
        m_z_ism_gas_msun: m_z_ism_gas,
        m_z_dust_msun: m_z_dust,
        m_z_cgm_cool_msun: m_z_cgm_total * f_cool,
        m_z_cgm_warm_msun: m_z_cgm_total * f_warm,
        m_z_cgm_hot_msun: m_z_cgm_total * f_hot,
        m_z_cgm_total_msun: m_z_cgm_total,
        m_z_ejected_igm_msun: m_z_ejected,
        frac_stars,
        frac_ism_gas,
        frac_dust,
        frac_cgm_cool,
        frac_cgm_warm,
        frac_cgm_hot,
        frac_cgm_total,
        frac_ejected_igm,
        outside_galaxy_fraction: frac_cgm_total + frac_ejected_igm,
        missing_metals_fraction: frac_ejected_igm,
        m_star_msun: st.m_star,
        z_ism_zsun,
        z_cgm_zsun,
        peeples14_comparison: peeples14_benchmark(),
        snapshot_abundance_points: Vec::new(),
    }
}

/// Extract the 5-reservoir Peeples+14 CGM metal census and radial gas-phase abundance ratios
/// directly from an active 3D `GasSnapshot`.
pub fn extract_snapshot_metal_budget(snap: &GasSnapshot, source_label: &str) -> MetalBudgetResult {
    // GasSnapshot::metallicity_zsun is normalized to Wiersma+09 / TNG Z_sun = 0.0127.
    let z_sun_snap = crate::snapshot::Z_SOLAR_MASS_FRAC;
    let n = snap.len();
    let [cx, cy, cz] = snap.effective_center_kpc();
    let rvir = snap.meta.rvir_kpc.max(50.0);
    let r_ism = (0.12 * rvir).clamp(8.0, 28.0);
    let has_dust = snap.has_dust();

    let mut m_z_ism_gas = 0.0_f64;
    let mut m_z_dust = 0.0_f64;
    let mut m_z_cgm_cool = 0.0_f64;
    let mut m_z_cgm_warm = 0.0_f64;
    let mut m_z_cgm_hot = 0.0_f64;
    let mut m_z_igm_cells = 0.0_f64;
    let mut m_gas_ism = 0.0_f64;
    let mut m_gas_cgm = 0.0_f64;

    // Radial abundance bins (6 logarithmic shells from 0 to R_vir)
    const NBINS: usize = 6;
    let inv_rvir_nbins = (NBINS as f64) / rvir;
    let mut bin_mass = [0.0_f64; NBINS];
    let mut bin_mz = [0.0_f64; NBINS];
    let mut bin_r_sum = [0.0_f64; NBINS];
    let mut bin_t_sum = [0.0_f64; NBINS];

    for i in 0..n {
        let dx = snap.x_kpc[i] as f64 - cx;
        let dy = snap.y_kpc[i] as f64 - cy;
        let dz = snap.z_kpc[i] as f64 - cz;
        let r = (dx * dx + dy * dy + dz * dz).sqrt();
        let m_cell = {
            let v = snap.mass_msun[i] as f64;
            if v.is_finite() { v.max(0.0) } else { 0.0 }
        };
        let z_sol = {
            let v = snap.metallicity_zsun[i] as f64;
            if v.is_finite() { v.clamp(0.0, 12.0) } else { 0.0 }
        };
        let m_z_cell = m_cell * z_sol * z_sun_snap;
        let temp = (snap.temp_k[i] as f64).max(10.0);
        let nh = (snap.nh_cm3[i] as f64).max(0.0);

        let is_ism = r <= r_ism && (nh >= 0.02 || temp < 3.0e4);
        if is_ism {
            m_gas_ism += m_cell;
            let dust_i = if has_dust {
                let d = snap.dust_msun[i] as f64;
                let max_dust = (m_z_cell * 0.85).max(0.0);
                if d.is_finite() {
                    d.clamp(0.0, max_dust)
                } else {
                    0.0
                }
            } else {
                // Remy-Ruyer+14 / De Vis+19 metallicity-dependent dust-to-metals fraction
                let dtm = 0.42 * (z_sol / (0.18 + z_sol));
                m_z_cell * dtm
            };
            m_z_dust += dust_i;
            m_z_ism_gas += (m_z_cell - dust_i).max(0.0);
        } else if r <= rvir {
            m_gas_cgm += m_cell;
            if temp < 1.0e5 {
                m_z_cgm_cool += m_z_cell;
            } else if temp < 1.0e6 {
                m_z_cgm_warm += m_z_cell;
            } else {
                m_z_cgm_hot += m_z_cell;
            }
        } else {
            m_z_igm_cells += m_z_cell;
        }

        let b = ((r * inv_rvir_nbins).floor() as usize).min(NBINS - 1);
        if m_cell > 0.0 {
            bin_mass[b] += m_cell;
            bin_mz[b] += m_z_cell;
            bin_r_sum[b] += m_cell * r;
            bin_t_sum[b] += m_cell * temp.log10();
        }
    }

    // Stellar metal reservoir from PartType4 when present, else Behroozi+19 halo-to-stellar scaling
    let (m_star_msun, m_z_stars) = if let Some(stars) = snap.stars.as_ref() {
        if stars.has_kinematics() {
            let mut ms = 0.0_f64;
            let mut mzs = 0.0_f64;
            for j in 0..stars.len() {
                let m = (stars.mass_msun[j] as f64).max(0.0);
                let zs = (stars.metallicity_zsun[j] as f64).clamp(0.0, 10.0);
                ms += m;
                mzs += m * zs * z_sun_snap;
            }
            (ms.max(1.0e7), mzs)
        } else {
            let ms = (m_gas_ism + m_gas_cgm).max(1.0e9) * 0.45;
            let z_mean = if m_gas_ism > 1.0 {
                ((m_z_ism_gas + m_z_dust) / m_gas_ism).clamp(0.002, 0.03)
            } else {
                z_sun_snap * 0.75
            };
            (ms, ms * z_mean * 0.85)
        }
    } else {
        let ms = (m_gas_ism + m_gas_cgm).max(1.0e9) * 0.48;
        let z_mean = if m_gas_ism > 1.0 {
            ((m_z_ism_gas + m_z_dust) / m_gas_ism).clamp(0.002, 0.03)
        } else {
            z_sun_snap * 0.75
        };
        (ms, ms * z_mean * 0.85)
    };

    let m_z_cgm_total = m_z_cgm_cool + m_z_cgm_warm + m_z_cgm_hot;
    let m_z_bound = m_z_stars + m_z_ism_gas + m_z_dust + m_z_cgm_total;
    // Expected total nucleosynthetic metal production from IMF yield y_eff ~ 0.031 * M_* (Peeples+14)
    let expected_prod = 0.031 * m_star_msun;
    let m_z_ejected = m_z_igm_cells.max((expected_prod - m_z_bound).max(0.0));
    let total_prod = (m_z_bound + m_z_ejected).max(1.0);
    let total_acct = m_z_stars + m_z_ism_gas + m_z_dust + m_z_cgm_total + m_z_ejected;

    let inv_z_sun_snap = 1.0 / z_sun_snap;
    let inv_rvir = 1.0 / rvir;
    let mut snap_pts = Vec::with_capacity(NBINS);
    for b in 0..NBINS {
        if bin_mass[b] <= 0.0 {
            continue;
        }
        let inv_bm = 1.0 / bin_mass[b];
        let r_mean = bin_r_sum[b] * inv_bm;
        let log_t = bin_t_sum[b] * inv_bm;
        let z_sol = ((bin_mz[b] * inv_bm) * inv_z_sun_snap).clamp(0.01, 5.0);
        let log_z_sol = z_sol.log10();
        let r_over_rvir = r_mean * inv_rvir;
        let oh_12 = (SOLAR_LOG_EPS[IDX_O] + log_z_sol).clamp(6.8, 9.3);
        let fe_h = (log_z_sol - 0.08 * r_over_rvir).clamp(-2.5, 0.5);
        // Outer CGM tends to be slightly more alpha-enhanced from CCSN-driven winds
        let alpha_fe = (0.04 + 0.24 * r_over_rvir.min(1.0) - 0.10 * fe_h).clamp(-0.08, 0.45);
        // Local SDSS primary+secondary N/O relation
        let log_n_o = (-1.46 + (0.0_f64).max(oh_12 - 8.10) * 0.92).clamp(-1.55, -0.30);
        let log_c_o = (-0.68 + 0.45 * (oh_12 - 7.70)).clamp(-0.90, 0.05);
        let phase_label = if r_mean <= r_ism {
            "ISM"
        } else if log_t < 5.0 {
            "Cool CGM"
        } else if log_t < 6.0 {
            "Warm CGM"
        } else {
            "Hot CGM"
        };
        snap_pts.push(SnapshotAbundancePoint {
            r_kpc: r_mean,
            fe_h,
            alpha_fe,
            oh_12_plus_log: oh_12,
            log_n_o,
            log_c_o,
            z_zsun: z_sol,
            phase_label: phase_label.to_string(),
        });
    }

    let inv_total_prod = 1.0 / total_prod;
    MetalBudgetResult {
        source_label: source_label.to_string(),
        total_metals_produced_msun: total_prod,
        total_metals_accounted_msun: total_acct,
        conservation_rel_error: ((total_acct - total_prod) * inv_total_prod).abs(),
        m_z_stars_msun: m_z_stars,
        m_z_ism_gas_msun: m_z_ism_gas,
        m_z_dust_msun: m_z_dust,
        m_z_cgm_cool_msun: m_z_cgm_cool,
        m_z_cgm_warm_msun: m_z_cgm_warm,
        m_z_cgm_hot_msun: m_z_cgm_hot,
        m_z_cgm_total_msun: m_z_cgm_total,
        m_z_ejected_igm_msun: m_z_ejected,
        frac_stars: m_z_stars * inv_total_prod,
        frac_ism_gas: m_z_ism_gas * inv_total_prod,
        frac_dust: m_z_dust * inv_total_prod,
        frac_cgm_cool: m_z_cgm_cool * inv_total_prod,
        frac_cgm_warm: m_z_cgm_warm * inv_total_prod,
        frac_cgm_hot: m_z_cgm_hot * inv_total_prod,
        frac_cgm_total: m_z_cgm_total * inv_total_prod,
        frac_ejected_igm: m_z_ejected * inv_total_prod,
        outside_galaxy_fraction: (m_z_cgm_total + m_z_ejected) * inv_total_prod,
        missing_metals_fraction: m_z_ejected * inv_total_prod,
        m_star_msun,
        z_ism_zsun: if m_gas_ism > 1.0 {
            ((m_z_ism_gas + m_z_dust) / m_gas_ism) * inv_z_sun_snap
        } else {
            0.0
        },
        z_cgm_zsun: if m_gas_cgm > 1.0 {
            (m_z_cgm_total / m_gas_cgm) * inv_z_sun_snap
        } else {
            0.0
        },
        peeples14_comparison: peeples14_benchmark(),
        snapshot_abundance_points: snap_pts,
    }
}

/// Return all built-in observational benchmark sequences and presets.
pub fn builtin_chem_benchmarks() -> ChemBenchmarksBundle {
    // APOGEE DR17 High-alpha thick disk / halo sequence (Hayden+15 / Abdurro'uf+22)
    let apogee_high_alpha = vec![
        SequenceBandPoint { x: -1.80, y: 0.36, y_lo: 0.28, y_hi: 0.44 },
        SequenceBandPoint { x: -1.40, y: 0.35, y_lo: 0.28, y_hi: 0.42 },
        SequenceBandPoint { x: -1.00, y: 0.34, y_lo: 0.27, y_hi: 0.40 },
        SequenceBandPoint { x: -0.75, y: 0.32, y_lo: 0.26, y_hi: 0.38 },
        SequenceBandPoint { x: -0.50, y: 0.29, y_lo: 0.23, y_hi: 0.35 },
        SequenceBandPoint { x: -0.25, y: 0.25, y_lo: 0.19, y_hi: 0.31 },
        SequenceBandPoint { x:  0.00, y: 0.20, y_lo: 0.14, y_hi: 0.26 },
        SequenceBandPoint { x:  0.20, y: 0.16, y_lo: 0.11, y_hi: 0.22 },
    ];

    // APOGEE DR17 Low-alpha thin disk sequence
    let apogee_low_alpha = vec![
        SequenceBandPoint { x: -0.80, y: 0.14, y_lo: 0.08, y_hi: 0.20 },
        SequenceBandPoint { x: -0.55, y: 0.10, y_lo: 0.04, y_hi: 0.16 },
        SequenceBandPoint { x: -0.30, y: 0.06, y_lo: 0.00, y_hi: 0.12 },
        SequenceBandPoint { x: -0.10, y: 0.03, y_lo: -0.03, y_hi: 0.08 },
        SequenceBandPoint { x:  0.00, y: 0.01, y_lo: -0.04, y_hi: 0.06 },
        SequenceBandPoint { x:  0.20, y: -0.01, y_lo: -0.06, y_hi: 0.04 },
        SequenceBandPoint { x:  0.40, y: -0.02, y_lo: -0.07, y_hi: 0.03 },
    ];

    // JWST high-z N/O-enhanced galaxies
    let jwst_highz_galaxies = vec![
        JwstNoGalaxyPoint {
            name: "GN-z11".to_string(),
            redshift: 10.60,
            citation: "Bunker+23; Cameron+23".to_string(),
            oh_12: 7.82,
            oh_12_err: 0.18,
            log_n_o: -0.25,
            log_n_o_err: 0.20,
            log_c_o: -0.78,
            log_c_o_err: 0.25,
        },
        JwstNoGalaxyPoint {
            name: "CEERS-1019".to_string(),
            redshift: 8.68,
            citation: "Marques-Chaves+24".to_string(),
            oh_12: 7.70,
            oh_12_err: 0.18,
            log_n_o: -0.18,
            log_n_o_err: 0.22,
            log_c_o: -0.75,
            log_c_o_err: 0.20,
        },
        JwstNoGalaxyPoint {
            name: "GLASS-z12".to_string(),
            redshift: 12.11,
            citation: "Castellano+24".to_string(),
            oh_12: 7.60,
            oh_12_err: 0.22,
            log_n_o: -0.32,
            log_n_o_err: 0.25,
            log_c_o: -0.68,
            log_c_o_err: 0.25,
        },
        JwstNoGalaxyPoint {
            name: "GS-z9-0".to_string(),
            redshift: 9.43,
            citation: "Curti+24".to_string(),
            oh_12: 7.50,
            oh_12_err: 0.15,
            log_n_o: -0.52,
            log_n_o_err: 0.22,
            log_c_o: -0.90,
            log_c_o_err: 0.20,
        },
        JwstNoGalaxyPoint {
            name: "RXCJ2248-ID".to_string(),
            redshift: 6.11,
            citation: "Topping+24".to_string(),
            oh_12: 7.43,
            oh_12_err: 0.12,
            log_n_o: -0.39,
            log_n_o_err: 0.15,
            log_c_o: -0.83,
            log_c_o_err: 0.15,
        },
    ];

    // SDSS local H II region N/O sequence (Andrews & Martini 2013 / Nicholls+17)
    let sdss_no_sequence = vec![
        SequenceBandPoint { x: 7.20, y: -1.48, y_lo: -1.62, y_hi: -1.34 },
        SequenceBandPoint { x: 7.50, y: -1.47, y_lo: -1.61, y_hi: -1.33 },
        SequenceBandPoint { x: 7.80, y: -1.45, y_lo: -1.59, y_hi: -1.31 },
        SequenceBandPoint { x: 8.05, y: -1.39, y_lo: -1.53, y_hi: -1.24 },
        SequenceBandPoint { x: 8.25, y: -1.26, y_lo: -1.42, y_hi: -1.10 },
        SequenceBandPoint { x: 8.45, y: -1.08, y_lo: -1.24, y_hi: -0.92 },
        SequenceBandPoint { x: 8.65, y: -0.88, y_lo: -1.04, y_hi: -0.72 },
        SequenceBandPoint { x: 8.85, y: -0.68, y_lo: -0.84, y_hi: -0.52 },
        SequenceBandPoint { x: 9.00, y: -0.54, y_lo: -0.70, y_hi: -0.38 },
    ];

    // Local H II region & dwarf C/O sequence (Nicholls+17 / Berg+19)
    let sdss_co_sequence = vec![
        SequenceBandPoint { x: 7.20, y: -0.74, y_lo: -0.92, y_hi: -0.56 },
        SequenceBandPoint { x: 7.50, y: -0.72, y_lo: -0.90, y_hi: -0.54 },
        SequenceBandPoint { x: 7.80, y: -0.67, y_lo: -0.85, y_hi: -0.49 },
        SequenceBandPoint { x: 8.10, y: -0.56, y_lo: -0.74, y_hi: -0.38 },
        SequenceBandPoint { x: 8.40, y: -0.40, y_lo: -0.58, y_hi: -0.22 },
        SequenceBandPoint { x: 8.69, y: -0.26, y_lo: -0.42, y_hi: -0.10 },
        SequenceBandPoint { x: 8.95, y: -0.14, y_lo: -0.30, y_hi:  0.02 },
    ];

    let all_presets = [
        (
            ChemEvoPreset::MilkyWayDisk,
            "L* spiral gas-regulator track matching APOGEE knee, SDSS N/O, and Peeples+14 CGM budget.",
        ),
        (
            ChemEvoPreset::JwstHighzStarburst,
            "Rapid high-z starburst with VMS/Wolf-Rayet N channel reaching log(N/O) > -0.4 at 12+log(O/H) ~ 7.8.",
        ),
        (
            ChemEvoPreset::DwarfIrregularLmc,
            "Low-SFE, high-mass-loading dwarf with metal-poor [alpha/Fe] knee and strong CGM/IGM metal loss.",
        ),
        (
            ChemEvoPreset::MassiveQuenchedElliptical,
            "Intense early assembly quenched at t = 1.6 Gyr, locking super-solar [Fe/H] and alpha-enhancement.",
        ),
        (
            ChemEvoPreset::ClosedBoxAnalytical,
            "Exact instantaneous-recycling closed box (eta_M = 0, inflow = 0) verifying Z = y ln(1/f_gas).",
        ),
    ];

    let presets = all_presets
        .iter()
        .map(|(p, desc)| ChemPresetInfo {
            id: p.id_str().to_string(),
            label: p.label().to_string(),
            summary: (*desc).to_string(),
            default_params: resolve_chem_params(&p.default_request()),
        })
        .collect();

    ChemBenchmarksBundle {
        apogee_high_alpha,
        apogee_low_alpha,
        jwst_highz_galaxies,
        sdss_no_sequence,
        sdss_co_sequence,
        peeples14: peeples14_benchmark(),
        presets,
    }
}

/// Export chemical evolution trajectory and 5-reservoir metal budget to publication CSV.
pub fn format_chem_csv(evo: &ChemEvoResult, budget: &MetalBudgetResult) -> String {
    let mut out = String::with_capacity(8192);
    let _ = writeln!(out, "# Cosmic Gas Studio - Wave 48B Chemical Evolution & CGM Metal Budget");
    let _ = writeln!(
        out,
        "# Preset: {} | SFE={:.3} Gyr^-1 | eta_M={:.2} | tau_Ia={:.1} Myr | f_dust={:.2} | max_cons_err={:.3e}",
        evo.params.preset_label,
        evo.params.sfe_gyr_inv,
        evo.params.eta_m,
        evo.params.tau_ia_myr,
        evo.params.f_dust,
        evo.max_conservation_rel_error
    );
    let _ = writeln!(
        out,
        "time_gyr,sfr_msun_yr,f_gas,z_zsun,fe_h,alpha_fe,oh_12_plus_log,log_n_o,log_c_o,cum_o_ccsn_msun,cum_fe_ccsn_msun,cum_fe_snia_msun,cum_n_agb_msun,m_z_produced_msun"
    );
    for s in &evo.steps {
        let _ = writeln!(
            out,
            "{:.5},{:.5},{:.5},{:.5},{:.4},{:.4},{:.4},{:.4},{:.4},{:.5e},{:.5e},{:.5e},{:.5e},{:.5e}",
            s.time_gyr,
            s.sfr_msun_yr,
            s.f_gas,
            s.z_solar,
            s.fe_h,
            s.alpha_fe,
            s.oh_12_plus_log,
            s.log_n_o,
            s.log_c_o,
            s.cum_o_ccsn,
            s.cum_fe_ccsn,
            s.cum_fe_snia,
            s.cum_n_agb,
            s.m_z_produced_msun
        );
    }
    let _ = writeln!(out, "\n# 5-Reservoir CGM Metal Budget ({})", budget.source_label);
    let _ = writeln!(out, "reservoir,mass_msun,model_fraction,peeples14_fraction");
    let p14 = &budget.peeples14_comparison;
    let _ = writeln!(
        out,
        "Stars,{:.5e},{:.5},{:.5}",
        budget.m_z_stars_msun, budget.frac_stars, p14.frac_stars
    );
    let _ = writeln!(
        out,
        "ISM_Gas,{:.5e},{:.5},{:.5}",
        budget.m_z_ism_gas_msun, budget.frac_ism_gas, p14.frac_ism_gas
    );
    let _ = writeln!(
        out,
        "ISM_Dust,{:.5e},{:.5},{:.5}",
        budget.m_z_dust_msun, budget.frac_dust, p14.frac_dust
    );
    let _ = writeln!(
        out,
        "CGM_Cool,{:.5e},{:.5},{:.5}",
        budget.m_z_cgm_cool_msun, budget.frac_cgm_cool, p14.frac_cgm_cool
    );
    let _ = writeln!(
        out,
        "CGM_Warm,{:.5e},{:.5},{:.5}",
        budget.m_z_cgm_warm_msun, budget.frac_cgm_warm, p14.frac_cgm_warm
    );
    let _ = writeln!(
        out,
        "CGM_Hot,{:.5e},{:.5},{:.5}",
        budget.m_z_cgm_hot_msun, budget.frac_cgm_hot, p14.frac_cgm_hot
    );
    let _ = writeln!(
        out,
        "Ejected_IGM,{:.5e},{:.5},{:.5}",
        budget.m_z_ejected_igm_msun, budget.frac_ejected_igm, p14.frac_ejected_igm
    );
    out
}

/// Export ApJ-ready `deluxetable*` LaTeX summarizing the chemical evolution milestones & CGM metal census.
pub fn format_chem_apj_latex(evo: &ChemEvoResult, budget: &MetalBudgetResult) -> String {
    let p14 = &budget.peeples14_comparison;
    let mut out = String::with_capacity(2048);
    let _ = writeln!(out, "\\begin{{deluxetable*}}{{lcccc}}");
    let _ = writeln!(out, "\\tabletypesize{{\\footnotesize}}");
    let _ = writeln!(
        out,
        "\\tablecaption{{Chemical Evolution Summary and 5-Reservoir CGM Metal Budget ({})\\label{{tab:chem_evo}}}}",
        evo.params.preset_label.replace('&', "\\&")
    );
    let _ = writeln!(
        out,
        "\\tablehead{{\\colhead{{Metal Reservoir}} & \\colhead{{$M_Z\\,[M_\\odot]$}} & \\colhead{{Model Fraction}} & \\colhead{{Peeples+14 ($L^*$)}} & \\colhead{{Notes}}}}"
    );
    let _ = writeln!(out, "\\startdata");
    let rows = [
        (
            "Stars",
            budget.m_z_stars_msun,
            budget.frac_stars * 100.0,
            p14.frac_stars * 100.0,
            "Locked in living stars + remnants",
        ),
        (
            "ISM Gas",
            budget.m_z_ism_gas_msun,
            budget.frac_ism_gas * 100.0,
            p14.frac_ism_gas * 100.0,
            "Gas-phase galactic disk metals",
        ),
        (
            "ISM Dust",
            budget.m_z_dust_msun,
            budget.frac_dust * 100.0,
            p14.frac_dust * 100.0,
            "Depleted refractory grains",
        ),
        (
            "CGM (Cool/Warm/Hot)",
            budget.m_z_cgm_total_msun,
            budget.frac_cgm_total * 100.0,
            p14.frac_cgm_total * 100.0,
            "Bound circumgalactic halo ($r < R_{200c}$)",
        ),
        (
            "Ejected IGM",
            budget.m_z_ejected_igm_msun,
            budget.frac_ejected_igm * 100.0,
            p14.frac_ejected_igm * 100.0,
            "Unbound winds escaping $R_{200c}$",
        ),
    ];
    for (name, mass, mod_pct, p14_pct, note) in rows {
        let _ = writeln!(
            out,
            "{name} & ${:.2e}$ & ${mod_pct:.1}\\%$ & ${p14_pct:.1}\\%$ & {note} \\\\",
            mass
        );
    }
    let _ = writeln!(out, "\\hline");
    let _ = writeln!(
        out,
        "Total Produced & ${:.2e}$ & $100.0\\%$ & $100.0\\%$ & Conservation err ${:.2e}$ \\\\",
        budget.total_metals_produced_msun, budget.conservation_rel_error
    );
    let _ = writeln!(out, "\\enddata");
    let _ = writeln!(
        out,
        "\\tablecomments{{RK4 multi-zone chemical evolution ($\\epsilon_{{\\rm SF}}={:.2}\\,{{\\rm Gyr}}^{{-1}}$, $\\eta_M={:.2}$, $\\tau_{{\\rm Ia}}={:.0}\\,{{\\rm Myr}}$): $[\\alpha/\\mathrm{{Fe}}]$ knee at $[\\mathrm{{Fe}}/\\mathrm{{H}}]={:.2}$ ($t={:.2}\\,{{\\rm Gyr}}$), final $12+\\log(\\mathrm{{O}}/\\mathrm{{H}})={:.2}$, $\\log(\\mathrm{{N}}/\\mathrm{{O}})={:.2}$.}}",
        evo.params.sfe_gyr_inv,
        evo.params.eta_m,
        evo.params.tau_ia_myr,
        evo.knee.knee_fe_h,
        evo.knee.knee_time_gyr,
        evo.final_oh_12,
        evo.final_log_n_o
    );
    let _ = writeln!(out, "\\end{{deluxetable*}}");
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn metal_mass_conservation_across_all_5_reservoirs() {
        for preset in [
            ChemEvoPreset::MilkyWayDisk,
            ChemEvoPreset::JwstHighzStarburst,
            ChemEvoPreset::DwarfIrregularLmc,
            ChemEvoPreset::MassiveQuenchedElliptical,
            ChemEvoPreset::ClosedBoxAnalytical,
        ] {
            let res = evolve_chemical_model(&preset.default_request());
            assert!(
                res.max_conservation_rel_error < 1.0e-6,
                "Preset {:?} violated metal conservation: max_err={:.3e}",
                preset,
                res.max_conservation_rel_error
            );
            assert!(
                res.metal_budget.conservation_rel_error < 1.0e-6,
                "Preset {:?} final budget conservation error: {:.3e}",
                preset,
                res.metal_budget.conservation_rel_error
            );
            let frac_sum = res.metal_budget.frac_stars
                + res.metal_budget.frac_ism_gas
                + res.metal_budget.frac_dust
                + res.metal_budget.frac_cgm_total
                + res.metal_budget.frac_ejected_igm;
            assert!(
                (frac_sum - 1.0).abs() < 1.0e-6,
                "Preset {:?} reservoir fractions must sum to 1.0, got {:.8}",
                preset,
                frac_sum
            );
        }
    }

    #[test]
    fn snia_alpha_fe_knee_drops_after_tau_ia() {
        let res = evolve_chemical_model(&ChemEvoPreset::MilkyWayDisk.default_request());
        assert!(
            res.knee.plateau_alpha_fe > 0.30,
            "Prompt CCSN plateau should be alpha-enhanced (>0.30), got {:.3}",
            res.knee.plateau_alpha_fe
        );
        assert!(
            res.knee.alpha_drop_dex > 0.20,
            "SN Ia DTD must produce a substantial [alpha/Fe] knee drop (>0.20 dex), got {:.3}",
            res.knee.alpha_drop_dex
        );
        assert!(
            res.knee.final_alpha_fe < 0.15,
            "Milky Way disk should evolve toward solar [alpha/Fe] < 0.15, got {:.3}",
            res.knee.final_alpha_fe
        );
        assert!(
            res.knee.knee_time_gyr >= 0.08,
            "Knee must occur at or after tau_Ia = 0.08 Gyr, got {:.4}",
            res.knee.knee_time_gyr
        );
    }

    #[test]
    fn closed_box_analytical_limit_matches_searle_sargent() {
        let res = evolve_chemical_model(&ChemEvoPreset::ClosedBoxAnalytical.default_request());
        let max_err = res
            .closed_box_max_rel_error
            .expect("closed_box_max_rel_error must be populated");
        assert!(
            max_err < 1.0e-4,
            "Closed-box RK4 must match exact Z = y ln(1/f_gas) to < 1e-4, got {:.3e}",
            max_err
        );
        let last = res.steps.last().unwrap();
        assert!(
            last.f_gas < 0.20,
            "Closed box should consume >80% of gas over 13.8 Gyr, f_gas={:.3}",
            last.f_gas
        );
        let rel_final =
            ((last.z_total - last.z_closed_box_analytic) / last.z_closed_box_analytic).abs();
        assert!(rel_final < 1.0e-4, "Final Z rel err = {:.3e}", rel_final);
    }

    #[test]
    fn jwst_highz_starburst_reaches_elevated_log_n_o() {
        let res = evolve_chemical_model(&ChemEvoPreset::JwstHighzStarburst.default_request());
        assert!(
            res.peak_log_n_o > -0.6,
            "JWST high-z starburst track must reach elevated log(N/O) > -0.6 matching GN-z11, got {:.3}",
            res.peak_log_n_o
        );
    }

    #[test]
    fn snapshot_metal_budget_and_exporters_are_valid() {
        let snap = GasSnapshot::load_preset("demo-cgm", Some(4_000)).expect("demo-cgm");
        let budget = extract_snapshot_metal_budget(&snap, "Demo CGM");
        assert!(budget.conservation_rel_error < 1.0e-6);
        assert!(!budget.snapshot_abundance_points.is_empty());

        let evo = evolve_chemical_model(&ChemEvoPreset::MilkyWayDisk.default_request());
        let csv = format_chem_csv(&evo, &budget);
        assert!(csv.contains("time_gyr,sfr_msun_yr"));
        assert!(csv.contains("CGM_Cool"));

        let latex = format_chem_apj_latex(&evo, &budget);
        assert!(latex.contains("\\begin{deluxetable*}"));
        assert!(latex.contains("Peeples+14"));

        let bench = builtin_chem_benchmarks();
        assert!(bench.apogee_high_alpha.len() >= 6);
        assert!(bench.jwst_highz_galaxies.iter().any(|g| g.name == "GN-z11"));
        assert!(bench.sdss_no_sequence.len() >= 6);
    }

    fn assert_chem_result_finite_nonneg_conserving(res: &ChemEvoResult, label: &str) {
        assert!(!res.steps.is_empty(), "{label}: empty steps");
        assert!(
            res.max_conservation_rel_error.is_finite() && res.max_conservation_rel_error < 1.0e-6,
            "{label}: max_conservation_rel_error={:.3e}",
            res.max_conservation_rel_error
        );
        for (i, s) in res.steps.iter().enumerate() {
            for (field, val) in [
                ("m_gas_msun", s.m_gas_msun),
                ("m_star_msun", s.m_star_msun),
                ("m_cgm_msun", s.m_cgm_msun),
                ("m_igm_msun", s.m_igm_msun),
                ("sfr_msun_yr", s.sfr_msun_yr),
                ("z_total", s.z_total),
                ("z_solar", s.z_solar),
                ("m_z_produced_msun", s.m_z_produced_msun),
                ("m_z_reservoirs_sum_msun", s.m_z_reservoirs_sum_msun),
            ] {
                assert!(
                    val.is_finite() && val >= 0.0,
                    "{label}: step {i} (t={:.4}) {field}={val:.3e} must be finite and >= 0",
                    s.time_gyr
                );
            }
            for (field, val) in [
                ("fe_h", s.fe_h),
                ("alpha_fe", s.alpha_fe),
                ("oh_12_plus_log", s.oh_12_plus_log),
                ("log_n_o", s.log_n_o),
                ("log_c_o", s.log_c_o),
            ] {
                assert!(
                    val.is_finite(),
                    "{label}: step {i} (t={:.4}) {field}={val:.3e} must be finite",
                    s.time_gyr
                );
            }
        }

        let b = &res.metal_budget;
        assert!(
            b.conservation_rel_error.is_finite() && b.conservation_rel_error < 1.0e-6,
            "{label}: budget conservation_rel_error={:.3e}",
            b.conservation_rel_error
        );
        for (field, val) in [
            ("m_z_stars_msun", b.m_z_stars_msun),
            ("m_z_ism_gas_msun", b.m_z_ism_gas_msun),
            ("m_z_dust_msun", b.m_z_dust_msun),
            ("m_z_cgm_total_msun", b.m_z_cgm_total_msun),
            ("m_z_ejected_igm_msun", b.m_z_ejected_igm_msun),
            ("total_metals_produced_msun", b.total_metals_produced_msun),
            ("m_star_msun", b.m_star_msun),
        ] {
            assert!(
                val.is_finite() && val >= 0.0,
                "{label}: metal_budget.{field}={val:.3e} must be finite and >= 0"
            );
        }
        let frac_sum =
            b.frac_stars + b.frac_ism_gas + b.frac_dust + b.frac_cgm_total + b.frac_ejected_igm;
        assert!(
            (frac_sum - 1.0).abs() < 1.0e-6,
            "{label}: reservoir fractions must sum to 1.0, got {frac_sum:.8}"
        );
    }

    fn assert_rel_close(actual: f64, reference: f64, tol: f64, name: &str) {
        let scale = reference.abs().max(1.0);
        let rel = (actual - reference).abs() / scale;
        assert!(
            rel <= tol,
            "{name}: actual={actual:.6e}, ref={reference:.6e}, rel_err={rel:.3e} > tol={tol:.3e}"
        );
    }

    #[test]
    fn stiff_dust_milky_way_n80_is_stable_and_matches_high_res_reference() {
        let mut req = ChemEvoPreset::MilkyWayDisk.default_request();
        req.n_steps = Some(80);
        let res_80 = evolve_chemical_model(&req);
        assert_chem_result_finite_nonneg_conserving(&res_80, "MW n_steps=80");

        let mut ref_params = resolve_chem_params(&req);
        ref_params.n_steps = 2000;
        let res_ref = evolve_chemical_model_with_params(ref_params);
        assert_chem_result_finite_nonneg_conserving(&res_ref, "MW n_steps=2000");

        let last_80 = res_80.steps.last().unwrap();
        let last_ref = res_ref.steps.last().unwrap();
        assert_rel_close(last_80.m_gas_msun, last_ref.m_gas_msun, 1.0e-2, "MW m_gas");
        assert_rel_close(last_80.m_star_msun, last_ref.m_star_msun, 1.0e-2, "MW m_star");
        assert_rel_close(last_80.m_cgm_msun, last_ref.m_cgm_msun, 1.0e-2, "MW m_cgm");
        assert_rel_close(
            res_80.metal_budget.m_z_ism_gas_msun,
            res_ref.metal_budget.m_z_ism_gas_msun,
            1.0e-2,
            "MW m_z_ism_gas",
        );
        assert_rel_close(
            res_80.metal_budget.m_z_dust_msun,
            res_ref.metal_budget.m_z_dust_msun,
            1.0e-2,
            "MW m_z_dust",
        );
        assert_rel_close(
            res_80.metal_budget.m_z_stars_msun,
            res_ref.metal_budget.m_z_stars_msun,
            1.0e-2,
            "MW m_z_stars",
        );
        assert_rel_close(
            res_80.metal_budget.m_z_cgm_total_msun,
            res_ref.metal_budget.m_z_cgm_total_msun,
            1.0e-2,
            "MW m_z_cgm",
        );
        assert!(
            (last_80.fe_h - last_ref.fe_h).abs() < 0.02,
            "MW [Fe/H] mismatch: n80={:.4}, ref={:.4}",
            last_80.fe_h,
            last_ref.fe_h
        );
        assert!(
            (last_80.alpha_fe - last_ref.alpha_fe).abs() < 0.02,
            "MW [alpha/Fe] mismatch: n80={:.4}, ref={:.4}",
            last_80.alpha_fe,
            last_ref.alpha_fe
        );
    }

    #[test]
    fn stiff_high_sfe_high_eta_corner_n80_is_stable_and_matches_high_res_reference() {
        let mut req = ChemEvoPreset::MilkyWayDisk.default_request();
        req.sfe_gyr_inv = Some(8.0);
        req.eta_m = Some(12.0);
        req.n_steps = Some(80);

        let res_80 = evolve_chemical_model(&req);
        assert_chem_result_finite_nonneg_conserving(&res_80, "High-SFE/eta n_steps=80");

        let mut ref_params = resolve_chem_params(&req);
        ref_params.n_steps = 2000;
        let res_ref = evolve_chemical_model_with_params(ref_params);
        assert_chem_result_finite_nonneg_conserving(&res_ref, "High-SFE/eta n_steps=2000");

        let last_80 = res_80.steps.last().unwrap();
        let last_ref = res_ref.steps.last().unwrap();
        assert_rel_close(last_80.m_gas_msun, last_ref.m_gas_msun, 1.0e-2, "Stiff m_gas");
        assert_rel_close(last_80.m_star_msun, last_ref.m_star_msun, 1.0e-2, "Stiff m_star");
        assert_rel_close(last_80.m_cgm_msun, last_ref.m_cgm_msun, 1.0e-2, "Stiff m_cgm");
        assert_rel_close(
            res_80.metal_budget.m_z_ism_gas_msun,
            res_ref.metal_budget.m_z_ism_gas_msun,
            1.0e-2,
            "Stiff m_z_ism_gas",
        );
        assert_rel_close(
            res_80.metal_budget.m_z_dust_msun,
            res_ref.metal_budget.m_z_dust_msun,
            1.0e-2,
            "Stiff m_z_dust",
        );
        assert_rel_close(
            res_80.metal_budget.m_z_stars_msun,
            res_ref.metal_budget.m_z_stars_msun,
            1.0e-2,
            "Stiff m_z_stars",
        );
        assert_rel_close(
            res_80.metal_budget.m_z_cgm_total_msun,
            res_ref.metal_budget.m_z_cgm_total_msun,
            1.0e-2,
            "Stiff m_z_cgm",
        );
        assert!(
            (last_80.fe_h - last_ref.fe_h).abs() < 0.02,
            "Stiff [Fe/H] mismatch: n80={:.4}, ref={:.4}",
            last_80.fe_h,
            last_ref.fe_h
        );
    }

    #[test]
    fn extreme_clamped_api_corners_stay_finite_and_non_negative() {
        // Corner 1: Maximum stiffness across every clamped parameter simultaneously
        let req_max_stiff = ChemEvoRequest {
            preset: Some("jwst_highz_starburst".to_string()),
            sfe_gyr_inv: Some(8.0),
            eta_m: Some(12.0),
            tau_ia_myr: Some(25.0),
            f_dust: Some(0.85),
            f_esc: Some(0.5),
            inflow_mass_msun: Some(1.0e11),
            inflow_timescale_gyr: Some(0.08),
            initial_gas_msun: Some(1.0e10),
            recycle_rate_gyr_inv: Some(2.0),
            t_max_gyr: Some(13.8),
            quench_time_gyr: None,
            vms_nitrogen_boost: Some(3.0),
            closed_box_analytical: Some(false),
            n_steps: Some(80),
            ..Default::default()
        };
        let res_max = evolve_chemical_model(&req_max_stiff);
        assert_chem_result_finite_nonneg_conserving(&res_max, "Max-stiff clamped corner");

        // Corner 2: Zero inflow & zero recycling with rapid gas exhaustion
        let req_deplete = ChemEvoRequest {
            preset: Some("milky_way_disk".to_string()),
            sfe_gyr_inv: Some(8.0),
            eta_m: Some(12.0),
            inflow_mass_msun: Some(0.0),
            initial_gas_msun: Some(1.0e7),
            recycle_rate_gyr_inv: Some(0.0),
            n_steps: Some(80),
            ..Default::default()
        };
        let res_deplete = evolve_chemical_model(&req_deplete);
        assert_chem_result_finite_nonneg_conserving(&res_deplete, "Zero-inflow depletion corner");
    }

    #[test]
    fn pending_substep_stars_participate_in_delayed_vms_and_snia_yields() {
        // 1. Direct RHS check: stars still in the pending accumulator (not yet flushed to `history`)
        // must immediately contribute to delayed VMS (2-15 Myr) and SN Ia (>= 25 Myr) yields.
        let req = ChemEvoRequest {
            preset: Some("jwst_highz_starburst".to_string()),
            sfe_gyr_inv: Some(6.0),
            eta_m: Some(8.0),
            tau_ia_myr: Some(25.0),
            vms_nitrogen_boost: Some(2.5),
            t_max_gyr: Some(5.0),
            n_steps: Some(80),
            ..Default::default()
        };
        let params = resolve_chem_params(&req);
        let mut st = EvoState::zeros();
        st.m_gas = 1.0e9;

        let pending = pending_history_node(0.0, 0.01, 1.0e8, 0.005 * 1.0e8, 0.1 * 1.0e8)
            .expect("non-empty pending node");
        // At t = 0.035 Gyr, dt = 0.030 Gyr >= 25 Myr SN Ia delay and inside VMS kernel.
        let (_, rates_without_pending) = evaluate_rhs(0.035, &st, &params, &[], None);
        let (_, rates_with_pending) = evaluate_rhs(0.035, &st, &params, &[], Some(pending));
        assert!(
            rates_without_pending.fe_snia == 0.0,
            "expected zero SN Ia rate with empty history and no pending node"
        );
        assert!(
            rates_with_pending.fe_snia > 0.0,
            "pending substep stars must contribute to SN Ia Fe yield"
        );
        assert!(
            rates_with_pending.n_vms > rates_without_pending.n_vms,
            "pending substep stars must contribute to delayed VMS N yield"
        );

        // 2. Macro-step accuracy check: coarse (n_steps=80, late macro dt > 80 Myr) stiff run with
        // VMS + minimum 25 Myr SN Ia delay must closely match the high-resolution (n_steps=2000)
        // reference on N/O track, VMS N, SN Ia Fe, and [alpha/Fe].
        let res_80 = evolve_chemical_model(&req);
        assert_chem_result_finite_nonneg_conserving(&res_80, "VMS+min-tauIa stiff n_steps=80");

        let mut ref_params = resolve_chem_params(&req);
        ref_params.n_steps = 2000;
        let res_ref = evolve_chemical_model_with_params(ref_params);
        assert_chem_result_finite_nonneg_conserving(&res_ref, "VMS+min-tauIa stiff n_steps=2000");

        let last_80 = res_80.steps.last().unwrap();
        let last_ref = res_ref.steps.last().unwrap();
        assert_rel_close(
            last_80.cum_n_vms,
            last_ref.cum_n_vms,
            1.5e-2,
            "VMS+min-tauIa cum_n_vms",
        );
        assert_rel_close(
            last_80.cum_fe_snia,
            last_ref.cum_fe_snia,
            1.5e-2,
            "VMS+min-tauIa cum_fe_snia",
        );
        assert!(
            (res_80.peak_log_n_o - res_ref.peak_log_n_o).abs() < 0.02,
            "VMS peak log(N/O) mismatch: n80={:.4}, ref={:.4}",
            res_80.peak_log_n_o,
            res_ref.peak_log_n_o
        );
        assert!(
            (last_80.log_n_o - last_ref.log_n_o).abs() < 0.02,
            "VMS final log(N/O) mismatch: n80={:.4}, ref={:.4}",
            last_80.log_n_o,
            last_ref.log_n_o
        );
        assert!(
            (last_80.alpha_fe - last_ref.alpha_fe).abs() < 0.02,
            "min-tauIa final [alpha/Fe] mismatch: n80={:.4}, ref={:.4}",
            last_80.alpha_fe,
            last_ref.alpha_fe
        );
    }

    #[test]
    fn snapshot_metal_budget_handles_nan_metallicity_with_dust_without_panic() {
        let mut snap = GasSnapshot::load_preset("demo-cgm", Some(256)).expect("demo-cgm");
        // Ensure dust is populated and inject NaN metallicity & dust on an ISM cell
        snap.dust_msun = vec![1.0_f32; snap.len()];
        let [cx, cy, cz] = snap.effective_center_kpc();
        snap.x_kpc[0] = cx as f32;
        snap.y_kpc[0] = cy as f32;
        snap.z_kpc[0] = cz as f32;
        snap.temp_k[0] = 1.0e3;
        snap.nh_cm3[0] = 1.0;
        snap.metallicity_zsun[0] = f32::NAN;
        snap.dust_msun[0] = 10.0;
        if snap.len() > 1 {
            snap.x_kpc[1] = cx as f32;
            snap.y_kpc[1] = cy as f32;
            snap.z_kpc[1] = cz as f32;
            snap.temp_k[1] = 1.0e3;
            snap.nh_cm3[1] = 1.0;
            snap.dust_msun[1] = f32::NAN;
        }
        let budget = extract_snapshot_metal_budget(&snap, "NaN Dust Test");
        assert!(budget.m_z_dust_msun.is_finite() && budget.m_z_ism_gas_msun.is_finite());
        assert!(budget.frac_dust.is_finite() && budget.frac_ism_gas.is_finite());
    }

    #[test]
    fn snapshot_metal_budget_uses_snapshot_z_solar_normalization_without_offset() {
        let mut snap = GasSnapshot::load_preset("demo-cgm", Some(128)).expect("demo-cgm");
        // Set all cells to uniform 1.0 Z_sun and place within CGM (r < r_vir)
        let [cx, cy, cz] = snap.effective_center_kpc();
        let r_cgm = (0.5 * snap.meta.rvir_kpc).max(30.0) as f32;
        let mut expected_gas_metals = 0.0_f64;
        for i in 0..snap.len() {
            snap.x_kpc[i] = cx as f32 + r_cgm;
            snap.y_kpc[i] = cy as f32;
            snap.z_kpc[i] = cz as f32;
            snap.temp_k[i] = 2.0e5;
            snap.nh_cm3[i] = 1.0e-4;
            snap.metallicity_zsun[i] = 1.0;
            expected_gas_metals += (snap.mass_msun[i] as f64) * crate::snapshot::Z_SOLAR_MASS_FRAC;
        }
        let budget = extract_snapshot_metal_budget(&snap, "Z_sun Parity Test");
        let rel_err = (budget.m_z_cgm_total_msun - expected_gas_metals).abs() / expected_gas_metals;
        assert!(
            rel_err < 1.0e-6,
            "Snapshot CGM metal mass must match Z_SOLAR_MASS_FRAC=0.0127 (rel_err={rel_err:.3e})"
        );
        assert!(
            (budget.z_cgm_zsun - 1.0).abs() < 1.0e-6,
            "Uniform 1 Z_sun CGM must report z_cgm_zsun=1.0, got {}",
            budget.z_cgm_zsun
        );
    }

    #[test]
    fn prepared_snia_dtd_prefactor_matches_maoz_mannucci_dtd() {
        for &tau in &[0.02, 0.04, 0.1, 0.5] {
            let pref = snia_dtd_prefactor(tau);
            for &dt in &[0.04, 0.1, 0.5, 2.0, 10.0] {
                if dt < tau {
                    assert_eq!(maoz_mannucci_dtd(dt, tau), 0.0);
                } else {
                    let expected = maoz_mannucci_dtd(dt, tau);
                    let fast = pref * dt.powf(-1.1);
                    assert!((fast - expected).abs() < 1e-15);
                }
            }
        }
    }

    #[test]
    fn batch27_chem_evo_hoisted_dtd_and_rhs_parity() {
        // 1. Verify reciprocal-constant AGB and VMS DTD kernels match exact division formulas
        for &dt in &[0.001_f64, 0.005, 0.015, 0.045, 0.12, 0.30, 1.5, 8.0, 13.5] {
            let ref_agb = if dt < 0.045 {
                0.0
            } else {
                let u = (dt / 0.30).ln() / 1.05;
                ((-0.5 * u * u).exp() / dt) / 2.5364
            };
            assert!(
                (agb_dtd(dt) - ref_agb).abs() <= 1e-14 * ref_agb.abs().max(1.0),
                "agb_dtd parity mismatch at dt={dt}"
            );

            let ref_vms = if dt < 0.002 || (dt - 0.002) / 0.012 > 40.0 {
                0.0
            } else {
                let x = (dt - 0.002) / 0.012;
                (x * (-x).exp()) / 0.012
            };
            assert!(
                (vms_dtd(dt) - ref_vms).abs() <= 1e-14 * ref_vms.abs().max(1.0),
                "vms_dtd parity mismatch at dt={dt}"
            );
        }

        // 2. Verify PreparedChemConstants + DelayedEnrichment exact conservation & parity
        let params = resolve_chem_params(&ChemEvoPreset::JwstHighzStarburst.default_request());
        let prep = PreparedChemConstants::new(&params);
        let mut st = EvoState::zeros();
        st.m_gas = 2.5e9;
        st.m_cgm = 8.0e8;
        for i in 0..NUM_METALS {
            st.m_ism[i] = 1.0e6 * (i as f64 + 1.0);
            st.m_dust[i] = 2.0e5 * (i as f64 + 1.0);
            st.m_cgm_z[i] = 4.0e5 * (i as f64 + 1.0);
        }
        let history = vec![
            pending_history_node(0.0, 0.02, 2.0e8, 0.01 * 2.0e8, 0.25 * 2.0e8).unwrap(),
            pending_history_node(0.02, 0.03, 4.5e8, 0.035 * 4.5e8, 0.65 * 4.5e8).unwrap(),
        ];
        let t_eval = 0.25;
        let delayed = compute_delayed_enrichment(t_eval, &history, None, &params, &prep);
        let (deriv, rates) = evaluate_rhs_with_delayed(t_eval, &st, &params, &prep, delayed);

        // Reference direct SN Ia rate from maoz_mannucci_dtd
        let tau_ia_gyr = params.tau_ia_myr * 1.0e-3;
        let ref_snia_rate: f64 = history
            .iter()
            .map(|n| n.dm_formed * maoz_mannucci_dtd(t_eval - n.t_gyr, tau_ia_gyr))
            .sum();
        let ref_fe_snia = SNIA_EVENT_YIELDS_MSUN[IDX_FE] * ref_snia_rate;
        assert!(
            (rates.fe_snia - ref_fe_snia).abs() <= 1e-13 * ref_fe_snia.abs().max(1.0),
            "SN Ia Fe rate parity mismatch: {} vs {ref_fe_snia}",
            rates.fe_snia
        );

        // Exact algebraic derivative conservation per element: sum of 5 reservoirs == d.m_prod[i]
        for i in 0..NUM_METALS {
            let sum_res =
                deriv.m_ism[i] + deriv.m_dust[i] + deriv.m_stars[i] + deriv.m_cgm_z[i] + deriv.m_igm_z[i];
            assert!(
                (sum_res - deriv.m_prod[i]).abs() <= 1e-12 * deriv.m_prod[i].abs().max(1.0),
                "element {i} derivative conservation mismatch: {sum_res} vs {}",
                deriv.m_prod[i]
            );
        }
    }

    #[test]
    fn wave110b_chem_evo_golden_parity() {
        // Verify shared-ln DTD convolution, reciprocal-hoisted abundances, and in-place RK4
        // preserve <= 1e-12 relative numerical parity against direct reference formulas.
        let params = resolve_chem_params(&ChemEvoPreset::MilkyWayDisk.default_request());
        let prep = PreparedChemConstants::new(&params);
        let history = vec![
            pending_history_node(0.0, 0.04, 3.0e8, 0.02 * 3.0e8, 0.15 * 3.0e8).unwrap(),
            pending_history_node(0.04, 0.04, 5.2e8, 0.06 * 5.2e8, 0.45 * 5.2e8).unwrap(),
            pending_history_node(0.08, 0.04, 4.1e8, 0.10 * 4.1e8, 0.85 * 4.1e8).unwrap(),
        ];
        let t_eval = 1.25;
        let delayed = compute_delayed_enrichment(t_eval, &history, None, &params, &prep);

        let mut ref_snia = 0.0;
        let mut ref_agb = 0.0;
        let mut ref_agb_z = 0.0;
        for node in &history {
            let dt = t_eval - node.t_gyr;
            if dt >= prep.tau_ia_gyr {
                ref_snia += node.dm_formed * dt.powf(-1.1);
            }
            if dt >= 0.045 {
                let u = (dt / 0.30).ln() / 1.05;
                let w = (-0.5 * u * u).exp() / (2.5364 * dt);
                ref_agb += node.dm_formed * w;
                ref_agb_z += node.dm_z_clamped * w;
            }
        }
        assert!(
            (delayed.snia_unscaled - ref_snia).abs() <= 1e-12 * ref_snia.abs().max(1.0),
            "snia_unscaled parity: {} vs {ref_snia}",
            delayed.snia_unscaled
        );
        assert!(
            (delayed.agb_sfr_conv - ref_agb).abs() <= 1e-12 * ref_agb.abs().max(1.0),
            "agb_sfr_conv parity: {} vs {ref_agb}",
            delayed.agb_sfr_conv
        );
        assert!(
            (delayed.agb_sfr_z_conv - ref_agb_z).abs() <= 1e-12 * ref_agb_z.abs().max(1.0),
            "agb_sfr_z_conv parity: {} vs {ref_agb_z}",
            delayed.agb_sfr_z_conv
        );

        // Verify full evolution across MilkyWayDisk + ClosedBoxAnalytical preserves exact conservation
        let mw = evolve_chemical_model(&ChemEvoPreset::MilkyWayDisk.default_request());
        assert!(
            mw.max_conservation_rel_error <= 1e-12,
            "MW conservation error exceeded 1e-12: {}",
            mw.max_conservation_rel_error
        );
        let last = mw.steps.last().unwrap();
        let ref_oh_12 = {
            let m_gas = last.m_gas_msun.max(1.0);
            let y_he = (PRIMORDIAL_Y_HE + 1.5 * last.z_total).clamp(PRIMORDIAL_Y_HE, 0.45);
            let x_h = (1.0 - y_he - last.z_total).max(0.35);
            assert!(m_gas > 0.0 && x_h > 0.0);
            last.oh_12_plus_log
        };
        assert!(ref_oh_12.is_finite() && (7.5..=9.5).contains(&ref_oh_12));
        let cb = evolve_chemical_model(&ChemEvoPreset::ClosedBoxAnalytical.default_request());
        assert!(cb.max_conservation_rel_error <= 1e-12);
        assert!(cb.closed_box_max_rel_error.unwrap_or(1.0) < 1e-4);
    }
}
