//! Direct IllustrisTNG Web API Connector & Atomic Write-Through SSD Cache.
//!
//! Proxies search queries, `cutout.hdf5` streaming downloads, and SubLink
//! `mpb.hdf5` merger-tree fetches for IllustrisTNG simulations (`TNG50-1..4`,
//! `TNG100-1..3`, `TNG300-1..3`, `TNG-Cluster`, and `-Dark` variants).
//!
//! Security & Privacy Invariants (C5):
//! - Strict allowlist of simulation names, snapshot indices (`0..=99`),
//!   subhalo IDs (`<= 100_000_000`), sort keys, and field presets.
//! - Rejects `..`, path separators, query injection, and control characters.
//! - Redirects are followed manually (up to 5 hops) ONLY to allowlisted TNG
//!   hosts (`tng-project.org`, `*.tng-project.org`, `*.mpcdf.mpg.de`) or the
//!   configured mock origin (`CGS_TNG_API_BASE` in tests). `api-key` is NEVER
//!   forwarded to any non-`tng-project.org` host (e.g. `*.mpcdf.mpg.de`).
//! - `TNG_API_KEY` / `X-TNG-API-Key` is NEVER logged, persisted to disk,
//!   printed in `Debug`, or echoed in HTTP responses or error strings.

use axum::{
    extract::{Path as AxumPath, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::io::AsyncWriteExt;

use crate::AppState;

pub const DEFAULT_TNG_API_BASE: &str = "https://www.tng-project.org/api";
pub const TNG_LITTLE_H: f64 = 0.6774;
pub const MAX_SNAPSHOT_INDEX: u32 = 99;
pub const MAX_SUBHALO_ID: u64 = 100_000_000;
const MAX_REDIRECT_HOPS: usize = 5;
const MAX_CUTOUT_BYTES: u64 = 4 * 1024 * 1024 * 1024; // 4 GiB safety cap
const MAX_TREE_BYTES: u64 = 512 * 1024 * 1024; // 512 MiB safety cap
const MAX_BATCH_FETCH_SUBHALOS: usize = 20;
const TNG_API_KEY_HEADER: &str = "x-tng-api-key";

static TNG_TMP_COUNTER: AtomicU64 = AtomicU64::new(1);

/// Smart minimal CGM gas-field cutout query string (default in Wave 53B). Carries native H I
/// (`NeutralHydrogenAbundance`, #2104) and tracked element abundances (`GFM_Metals`, #1628) so default
/// spectra use the snapshot's own H I and metals. Measured on the TNG50-1 snap 99 subhalo 488530
/// `gas=all` cutout: 104 B per gas cell (64 B before `GFM_Metals`, +62.5%), about 2x smaller than
/// `gas=all` (212 B per cell) and 2.8x smaller than the `full` field set on the same file (4.5x before).
pub const CUTOUT_QUERY_CGM_MINIMAL: &str = "gas=Coordinates,Density,InternalEnergy,ElectronAbundance,Masses,Velocities,GFM_Metallicity,StarFormationRate,NeutralHydrogenAbundance,GFM_Metals";

/// `cgm_minimal` retry for TNG mini snapshots (80 of 100 snapshots), which have neither `GFM_Metals`
/// nor `NeutralHydrogenAbundance`: the API answers HTTP 400 "Invalid input." when either is requested
/// (checked live on TNG100-3 snap 98, 2026-12-08). Spectra from these cutouts report the solar x Z and
/// CLOUDY H I fallbacks (`abundance_source`, `hi_source`).
pub const CUTOUT_QUERY_CGM_MINI_SNAPSHOT: &str = "gas=Coordinates,Density,InternalEnergy,ElectronAbundance,Masses,Velocities,GFM_Metallicity,StarFormationRate";

/// Extended MHD + multi-element chemistry gas cutout query string (`cgm_minimal` + `MagneticField`).
pub const CUTOUT_QUERY_MHD_METALS: &str = "gas=Coordinates,Density,InternalEnergy,ElectronAbundance,Masses,Velocities,GFM_Metallicity,StarFormationRate,NeutralHydrogenAbundance,MagneticField,GFM_Metals";

/// Standard IllustrisTNG physical cutout query string (Gas + Stars + BHs).
pub const CUTOUT_QUERY_STANDARD: &str = "gas=Coordinates,Masses,Density,InternalEnergy,ElectronAbundance,GFM_Metallicity,Velocities,MagneticField,NeutralHydrogenAbundance,StarFormationRate&stars=Coordinates,Masses,Velocities,GFM_StellarPhotometrics,GFM_StellarFormationTime&bhs=Coordinates,Masses,BH_Mass,BH_Mdot";

/// Gas-only cutout query string for lightweight CGM/ICM volumetric streaming.
pub const CUTOUT_QUERY_GAS_ONLY: &str = "gas=Coordinates,Masses,Density,InternalEnergy,ElectronAbundance,GFM_Metallicity,Velocities,MagneticField,NeutralHydrogenAbundance,StarFormationRate";

/// Standard star particle fields appended when `len_stars != Some(0)`.
pub const CUTOUT_QUERY_STARS_STANDARD: &str =
    "stars=Coordinates,Masses,Velocities,GFM_StellarPhotometrics,GFM_StellarFormationTime";

/// Standard black hole particle fields appended when `len_bhs != Some(0)`.
pub const CUTOUT_QUERY_BHS_STANDARD: &str = "bhs=Coordinates,Masses,BH_Mass,BH_Mdot";

/// Full cutout query string (all gas/star/BH fields + DM kinematics).
pub const CUTOUT_QUERY_FULL: &str = "gas=all&stars=all&bhs=all&dm=Coordinates,Velocities";

/// Dark-matter-only cutout query string for `-Dark` simulation variants.
pub const CUTOUT_QUERY_DARK: &str = "dm=Coordinates,Velocities";

/// Minimal safe fallback cutout query for mini-snapshots lacking optional MHD/chemistry
/// fields (e.g., `MagneticField`) or subhalos with zero black hole particles.
pub const CUTOUT_QUERY_STANDARD_FALLBACK: &str =
    "gas=Coordinates,Masses,Density,InternalEnergy,Velocities&stars=Coordinates,Masses,Velocities";

pub const CUTOUT_QUERY_GAS_FALLBACK: &str =
    "gas=Coordinates,Masses,Density,InternalEnergy,Velocities";
pub const CUTOUT_QUERY_STARS_FALLBACK: &str = "stars=Coordinates,Masses,Velocities";

/// Maximum number of structured search filters permitted in a single TNG search request.
const MAX_SEARCH_FILTERS: usize = 24;

#[derive(Debug, Clone, Copy, Serialize)]
pub struct TngSearchCategory {
    pub id: &'static str,
    pub label: &'static str,
    pub short_label: &'static str,
}

#[derive(Debug, Clone, Copy, Serialize)]
pub struct TngSearchFieldSpec {
    pub key: &'static str,
    pub category: &'static str,
    pub label: &'static str,
    pub short_label: &'static str,
    pub unit: &'static str,
    /// `"log_mass"` (user inputs `log10(M/Msun)`, converted to TNG `1e10 Msun/h`),
    /// `"float"`, `"int"`, or `"bool"` (`0`/`1`).
    pub value_kind: &'static str,
    pub valid_min: f64,
    pub valid_max: f64,
    pub default_min: Option<f64>,
    pub default_max: Option<f64>,
    pub description: &'static str,
}

pub const TNG_SEARCH_CATEGORIES: &[TngSearchCategory] = &[
    TngSearchCategory {
        id: "masses",
        label: "Masses & Components",
        short_label: "Masses",
    },
    TngSearchCategory {
        id: "bh_agn",
        label: "Black Holes & AGN",
        short_label: "BH & AGN",
    },
    TngSearchCategory {
        id: "sf_metals",
        label: "Star Formation & Metals",
        short_label: "SF & Metals",
    },
    TngSearchCategory {
        id: "sizes_kinematics",
        label: "Sizes & Kinematics",
        short_label: "Sizes & Kin.",
    },
    TngSearchCategory {
        id: "photometry",
        label: "Optical / NIR Photometry",
        short_label: "Photometry",
    },
    TngSearchCategory {
        id: "halo_resolution",
        label: "Halo, Environment & Counts",
        short_label: "Halo & Counts",
    },
];

/// Comprehensive allowlist of official IllustrisTNG Subfind Web API queryable fields.
pub const TNG_SEARCH_FIELDS: &[TngSearchFieldSpec] = &[
    // --- 1. Masses & Components ---
    TngSearchFieldSpec {
        key: "mass",
        category: "masses",
        label: "Total Subhalo Mass (log M_tot)",
        short_label: "log M_tot",
        unit: "log10(M/Msun)",
        value_kind: "log_mass",
        valid_min: 4.0,
        valid_max: 16.0,
        default_min: Some(11.5),
        default_max: Some(13.0),
        description: "Total bound subhalo mass across all particle types",
    },
    TngSearchFieldSpec {
        key: "mass_log_msun",
        category: "masses",
        label: "Total Mass in log10(M/Msun) (mass_log_msun)",
        short_label: "mass_log_msun",
        unit: "log10(M/Msun)",
        value_kind: "log_mass",
        valid_min: 4.0,
        valid_max: 16.0,
        default_min: Some(11.5),
        default_max: Some(13.0),
        description: "Total subhalo mass in log10(M_tot/Msun) (mapped to upstream TNG `mass` in 1e10 Msun/h)",
    },
    TngSearchFieldSpec {
        key: "mass_stars",
        category: "masses",
        label: "Stellar Mass (log M*)",
        short_label: "log M*",
        unit: "log10(M/Msun)",
        value_kind: "log_mass",
        valid_min: 4.0,
        valid_max: 14.0,
        default_min: Some(10.2),
        default_max: Some(11.2),
        description: "Total bound stellar mass (PartType4)",
    },
    TngSearchFieldSpec {
        key: "mass_gas",
        category: "masses",
        label: "Gas Mass (log M_gas)",
        short_label: "log M_gas",
        unit: "log10(M/Msun)",
        value_kind: "log_mass",
        valid_min: 4.0,
        valid_max: 15.0,
        default_min: Some(9.5),
        default_max: Some(11.5),
        description: "Total bound gas mass (PartType0)",
    },
    TngSearchFieldSpec {
        key: "mass_dm",
        category: "masses",
        label: "Dark Matter Mass (log M_DM)",
        short_label: "log M_DM",
        unit: "log10(M/Msun)",
        value_kind: "log_mass",
        valid_min: 5.0,
        valid_max: 16.0,
        default_min: Some(11.5),
        default_max: Some(13.0),
        description: "Total bound dark matter mass (PartType1)",
    },
    TngSearchFieldSpec {
        key: "massinrad_stars",
        category: "masses",
        label: "Stellar Mass within 2 R_1/2,*",
        short_label: "log M*(<2R_1/2)",
        unit: "log10(M/Msun)",
        value_kind: "log_mass",
        valid_min: 4.0,
        valid_max: 14.0,
        default_min: Some(10.0),
        default_max: Some(11.2),
        description: "Stellar mass enclosed within twice the stellar half-mass radius",
    },
    TngSearchFieldSpec {
        key: "massinrad_gas",
        category: "masses",
        label: "Gas Mass within 2 R_1/2,*",
        short_label: "log M_gas(<2R_1/2)",
        unit: "log10(M/Msun)",
        value_kind: "log_mass",
        valid_min: 4.0,
        valid_max: 15.0,
        default_min: Some(9.0),
        default_max: Some(11.0),
        description: "Gas mass enclosed within twice the stellar half-mass radius",
    },
    TngSearchFieldSpec {
        key: "massinhalfrad_stars",
        category: "masses",
        label: "Stellar Mass within R_1/2,*",
        short_label: "log M*(<R_1/2)",
        unit: "log10(M/Msun)",
        value_kind: "log_mass",
        valid_min: 4.0,
        valid_max: 14.0,
        default_min: Some(9.8),
        default_max: Some(11.0),
        description: "Stellar mass enclosed within the stellar half-mass radius",
    },
    TngSearchFieldSpec {
        key: "massinhalfrad_gas",
        category: "masses",
        label: "Gas Mass within R_1/2,*",
        short_label: "log M_gas(<R_1/2)",
        unit: "log10(M/Msun)",
        value_kind: "log_mass",
        valid_min: 4.0,
        valid_max: 15.0,
        default_min: Some(8.5),
        default_max: Some(10.5),
        description: "Gas mass enclosed within the stellar half-mass radius",
    },
    // --- 2. Black Holes & AGN ---
    TngSearchFieldSpec {
        key: "mass_bhs",
        category: "bh_agn",
        label: "Total BH Mass (log M_BH,tot)",
        short_label: "log M_BH",
        unit: "log10(M/Msun)",
        value_kind: "log_mass",
        valid_min: 4.0,
        valid_max: 12.0,
        default_min: Some(8.0),
        default_max: None,
        description: "Total mass of all black hole particles (PartType5)",
    },
    TngSearchFieldSpec {
        key: "bhmdot",
        category: "bh_agn",
        label: "SMBH Accretion Rate (Mdot_BH)",
        short_label: "BH Mdot",
        unit: "(10^10 Msun/h) / (0.978 Gyr/h)",
        value_kind: "float",
        valid_min: 0.0,
        valid_max: 1e4,
        default_min: Some(0.001),
        default_max: None,
        description: "Instantaneous black hole accretion rate in TNG code units (~10.22 Msun/yr per unit)",
    },
    // --- 3. Star Formation & Metals ---
    TngSearchFieldSpec {
        key: "sfr",
        category: "sf_metals",
        label: "Star Formation Rate (SFR)",
        short_label: "SFR",
        unit: "Msun/yr",
        value_kind: "float",
        valid_min: 0.0,
        valid_max: 1e5,
        default_min: Some(0.5),
        default_max: Some(10.0),
        description: "Total instantaneous star formation rate of all gas cells",
    },
    TngSearchFieldSpec {
        key: "sfrinrad",
        category: "sf_metals",
        label: "SFR within 2 R_1/2,*",
        short_label: "SFR(<2R_1/2)",
        unit: "Msun/yr",
        value_kind: "float",
        valid_min: 0.0,
        valid_max: 1e5,
        default_min: Some(0.5),
        default_max: None,
        description: "Star formation rate within twice the stellar half-mass radius",
    },
    TngSearchFieldSpec {
        key: "sfrinhalfrad",
        category: "sf_metals",
        label: "SFR within R_1/2,*",
        short_label: "SFR(<R_1/2)",
        unit: "Msun/yr",
        value_kind: "float",
        valid_min: 0.0,
        valid_max: 1e5,
        default_min: Some(0.2),
        default_max: None,
        description: "Star formation rate within the stellar half-mass radius",
    },
    TngSearchFieldSpec {
        key: "gasmetallicity",
        category: "sf_metals",
        label: "Gas Metallicity (Z_gas)",
        short_label: "Z_gas",
        unit: "mass frac (Z_sun=0.0127)",
        value_kind: "float",
        valid_min: 0.0,
        valid_max: 1.0,
        default_min: Some(0.002),
        default_max: Some(0.04),
        description: "Mass-weighted average metallicity M_Z / M_tot of gas within 2 R_1/2,*",
    },
    TngSearchFieldSpec {
        key: "gasmetallicityhalfrad",
        category: "sf_metals",
        label: "Gas Metallicity (< R_1/2,*)",
        short_label: "Z_gas,half",
        unit: "mass frac",
        value_kind: "float",
        valid_min: 0.0,
        valid_max: 1.0,
        default_min: Some(0.002),
        default_max: Some(0.04),
        description: "Mass-weighted gas metallicity inside the stellar half-mass radius",
    },
    TngSearchFieldSpec {
        key: "gasmetallicitysfr",
        category: "sf_metals",
        label: "Star-Forming Gas Metallicity",
        short_label: "Z_gas,SF",
        unit: "mass frac",
        value_kind: "float",
        valid_min: 0.0,
        valid_max: 1.0,
        default_min: Some(0.005),
        default_max: Some(0.05),
        description: "Mass-weighted metallicity of star-forming gas cells (SFR > 0)",
    },
    TngSearchFieldSpec {
        key: "starmetallicity",
        category: "sf_metals",
        label: "Stellar Metallicity (Z*)",
        short_label: "Z*",
        unit: "mass frac",
        value_kind: "float",
        valid_min: 0.0,
        valid_max: 1.0,
        default_min: Some(0.005),
        default_max: Some(0.04),
        description: "Mass-weighted metallicity of stars within 2 R_1/2,*",
    },
    TngSearchFieldSpec {
        key: "starmetallicityhalfrad",
        category: "sf_metals",
        label: "Stellar Metallicity (< R_1/2,*)",
        short_label: "Z*,half",
        unit: "mass frac",
        value_kind: "float",
        valid_min: 0.0,
        valid_max: 1.0,
        default_min: Some(0.005),
        default_max: Some(0.04),
        description: "Mass-weighted metallicity of stars within R_1/2,*",
    },
    TngSearchFieldSpec {
        key: "windmass",
        category: "sf_metals",
        label: "Galactic Wind Mass",
        short_label: "M_wind",
        unit: "10^10 Msun/h",
        value_kind: "float",
        valid_min: 0.0,
        valid_max: 1e4,
        default_min: Some(0.001),
        default_max: None,
        description: "Sum of masses of decoupled hydrodynamical wind particles",
    },
    // --- 4. Sizes & Kinematics ---
    TngSearchFieldSpec {
        key: "halfmassrad",
        category: "sizes_kinematics",
        label: "Total Half-Mass Radius (R_1/2)",
        short_label: "R_1/2",
        unit: "ckpc/h",
        value_kind: "float",
        valid_min: 0.0,
        valid_max: 1e6,
        default_min: Some(10.0),
        default_max: Some(250.0),
        description: "Comoving radius containing half the total subhalo mass",
    },
    TngSearchFieldSpec {
        key: "halfmassrad_stars",
        category: "sizes_kinematics",
        label: "Stellar Half-Mass Radius (R_1/2,*)",
        short_label: "R_1/2,*",
        unit: "ckpc/h",
        value_kind: "float",
        valid_min: 0.0,
        valid_max: 1e5,
        default_min: Some(1.0),
        default_max: Some(15.0),
        description: "Comoving radius containing half the stellar mass",
    },
    TngSearchFieldSpec {
        key: "halfmassrad_gas",
        category: "sizes_kinematics",
        label: "Gas Half-Mass Radius (R_1/2,gas)",
        short_label: "R_1/2,gas",
        unit: "ckpc/h",
        value_kind: "float",
        valid_min: 0.0,
        valid_max: 1e6,
        default_min: Some(5.0),
        default_max: Some(200.0),
        description: "Comoving radius containing half the gas mass",
    },
    TngSearchFieldSpec {
        key: "halfmassrad_dm",
        category: "sizes_kinematics",
        label: "DM Half-Mass Radius (R_1/2,DM)",
        short_label: "R_1/2,DM",
        unit: "ckpc/h",
        value_kind: "float",
        valid_min: 0.0,
        valid_max: 1e6,
        default_min: Some(10.0),
        default_max: Some(300.0),
        description: "Comoving radius containing half the dark matter mass",
    },
    TngSearchFieldSpec {
        key: "vmax",
        category: "sizes_kinematics",
        label: "Peak Circular Velocity (V_max)",
        short_label: "V_max",
        unit: "km/s",
        value_kind: "float",
        valid_min: 0.0,
        valid_max: 1e5,
        default_min: Some(120.0),
        default_max: Some(300.0),
        description: "Maximum of the spherically-averaged rotation curve",
    },
    TngSearchFieldSpec {
        key: "vmaxrad",
        category: "sizes_kinematics",
        label: "Radius of V_max (R_max)",
        short_label: "R_max",
        unit: "ckpc/h",
        value_kind: "float",
        valid_min: 0.0,
        valid_max: 1e6,
        default_min: Some(5.0),
        default_max: Some(100.0),
        description: "Comoving radius at which V_max is achieved",
    },
    TngSearchFieldSpec {
        key: "veldisp",
        category: "sizes_kinematics",
        label: "1D Velocity Dispersion (sigma_v)",
        short_label: "sigma_v",
        unit: "km/s",
        value_kind: "float",
        valid_min: 0.0,
        valid_max: 1e5,
        default_min: Some(80.0),
        default_max: Some(350.0),
        description: "1D velocity dispersion of all member particles",
    },
    TngSearchFieldSpec {
        key: "spin_x",
        category: "sizes_kinematics",
        label: "Specific Spin X (j_x)",
        short_label: "j_x",
        unit: "(kpc/h) km/s",
        value_kind: "float",
        valid_min: -1e7,
        valid_max: 1e7,
        default_min: None,
        default_max: None,
        description: "X-component of total subhalo specific angular momentum",
    },
    TngSearchFieldSpec {
        key: "spin_y",
        category: "sizes_kinematics",
        label: "Specific Spin Y (j_y)",
        short_label: "j_y",
        unit: "(kpc/h) km/s",
        value_kind: "float",
        valid_min: -1e7,
        valid_max: 1e7,
        default_min: None,
        default_max: None,
        description: "Y-component of total subhalo specific angular momentum",
    },
    TngSearchFieldSpec {
        key: "spin_z",
        category: "sizes_kinematics",
        label: "Specific Spin Z (j_z)",
        short_label: "j_z",
        unit: "(kpc/h) km/s",
        value_kind: "float",
        valid_min: -1e7,
        valid_max: 1e7,
        default_min: None,
        default_max: None,
        description: "Z-component of total subhalo specific angular momentum",
    },
    // --- 5. Optical / NIR Photometry (AB Mag) ---
    TngSearchFieldSpec {
        key: "stellarphotometrics_u",
        category: "photometry",
        label: "U-band Magnitude (M_U)",
        short_label: "M_U",
        unit: "AB mag",
        value_kind: "float",
        valid_min: -35.0,
        valid_max: 10.0,
        default_min: Some(-23.0),
        default_max: Some(-18.0),
        description: "Buser U-band intrinsic rest-frame AB magnitude",
    },
    TngSearchFieldSpec {
        key: "stellarphotometrics_b",
        category: "photometry",
        label: "B-band Magnitude (M_B)",
        short_label: "M_B",
        unit: "AB mag",
        value_kind: "float",
        valid_min: -35.0,
        valid_max: 10.0,
        default_min: Some(-23.0),
        default_max: Some(-18.0),
        description: "Buser B-band intrinsic rest-frame AB magnitude",
    },
    TngSearchFieldSpec {
        key: "stellarphotometrics_v",
        category: "photometry",
        label: "V-band Magnitude (M_V)",
        short_label: "M_V",
        unit: "AB mag",
        value_kind: "float",
        valid_min: -35.0,
        valid_max: 10.0,
        default_min: Some(-23.0),
        default_max: Some(-19.0),
        description: "Buser V-band intrinsic rest-frame AB magnitude",
    },
    TngSearchFieldSpec {
        key: "stellarphotometrics_k",
        category: "photometry",
        label: "K-band Magnitude (M_K)",
        short_label: "M_K",
        unit: "AB mag",
        value_kind: "float",
        valid_min: -35.0,
        valid_max: 10.0,
        default_min: Some(-25.0),
        default_max: Some(-20.0),
        description: "IR K-band intrinsic rest-frame AB magnitude",
    },
    TngSearchFieldSpec {
        key: "stellarphotometrics_g",
        category: "photometry",
        label: "SDSS g-band Magnitude (M_g)",
        short_label: "M_g",
        unit: "AB mag",
        value_kind: "float",
        valid_min: -35.0,
        valid_max: 10.0,
        default_min: Some(-23.0),
        default_max: Some(-19.0),
        description: "SDSS g-band intrinsic rest-frame AB magnitude",
    },
    TngSearchFieldSpec {
        key: "stellarphotometrics_r",
        category: "photometry",
        label: "SDSS r-band Magnitude (M_r)",
        short_label: "M_r",
        unit: "AB mag",
        value_kind: "float",
        valid_min: -35.0,
        valid_max: 10.0,
        default_min: Some(-24.0),
        default_max: Some(-19.5),
        description: "SDSS r-band intrinsic rest-frame AB magnitude",
    },
    TngSearchFieldSpec {
        key: "stellarphotometrics_i",
        category: "photometry",
        label: "SDSS i-band Magnitude (M_i)",
        short_label: "M_i",
        unit: "AB mag",
        value_kind: "float",
        valid_min: -35.0,
        valid_max: 10.0,
        default_min: Some(-24.0),
        default_max: Some(-20.0),
        description: "SDSS i-band intrinsic rest-frame AB magnitude",
    },
    TngSearchFieldSpec {
        key: "stellarphotometrics_z",
        category: "photometry",
        label: "SDSS z-band Magnitude (M_z)",
        short_label: "M_z",
        unit: "AB mag",
        value_kind: "float",
        valid_min: -35.0,
        valid_max: 10.0,
        default_min: Some(-24.0),
        default_max: Some(-20.0),
        description: "SDSS z-band intrinsic rest-frame AB magnitude",
    },
    // --- 6. Halo, Environment & Resolution ---
    TngSearchFieldSpec {
        key: "primary_flag",
        category: "halo_resolution",
        label: "Central / Primary Subhalo",
        short_label: "Central",
        unit: "flag (1=central, 0=sat)",
        value_kind: "bool",
        valid_min: 0.0,
        valid_max: 1.0,
        default_min: Some(1.0),
        default_max: Some(1.0),
        description: "1 for the primary (central) subhalo of a FoF halo, 0 for satellites",
    },
    TngSearchFieldSpec {
        key: "subhaloflag",
        category: "halo_resolution",
        label: "Cosmological Origin Flag",
        short_label: "SubhaloFlag",
        unit: "flag (1=valid)",
        value_kind: "bool",
        valid_min: 0.0,
        valid_max: 1.0,
        default_min: Some(1.0),
        default_max: Some(1.0),
        description: "1 for genuine cosmological subhalos, 0 for non-cosmological clumps",
    },
    TngSearchFieldSpec {
        key: "grnr",
        category: "halo_resolution",
        label: "Parent FoF Group ID (GrNr)",
        short_label: "FoF GrNr",
        unit: "index",
        value_kind: "int",
        valid_min: 0.0,
        valid_max: 1e9,
        default_min: Some(0.0),
        default_max: Some(100.0),
        description: "Index into the FoF Group catalog of the parent halo",
    },
    TngSearchFieldSpec {
        key: "len",
        category: "halo_resolution",
        label: "Total Particle Count (N_tot)",
        short_label: "N_tot",
        unit: "particles",
        value_kind: "int",
        valid_min: 0.0,
        valid_max: 1e11,
        default_min: Some(10000.0),
        default_max: None,
        description: "Total number of bound particles/cells across all types",
    },
    TngSearchFieldSpec {
        key: "len_gas",
        category: "halo_resolution",
        label: "Gas Cell Count (N_gas)",
        short_label: "N_gas",
        unit: "cells",
        value_kind: "int",
        valid_min: 0.0,
        valid_max: 1e11,
        default_min: Some(5000.0),
        default_max: None,
        description: "Number of bound Voronoi gas cells (PartType0)",
    },
    TngSearchFieldSpec {
        key: "len_stars",
        category: "halo_resolution",
        label: "Star Particle Count (N_*)",
        short_label: "N_*",
        unit: "particles",
        value_kind: "int",
        valid_min: 0.0,
        valid_max: 1e11,
        default_min: Some(1000.0),
        default_max: None,
        description: "Number of bound star/wind particles (PartType4)",
    },
    TngSearchFieldSpec {
        key: "len_dm",
        category: "halo_resolution",
        label: "DM Particle Count (N_DM)",
        short_label: "N_DM",
        unit: "particles",
        value_kind: "int",
        valid_min: 0.0,
        valid_max: 1e11,
        default_min: Some(10000.0),
        default_max: None,
        description: "Number of bound dark matter particles (PartType1)",
    },
    TngSearchFieldSpec {
        key: "len_bhs",
        category: "halo_resolution",
        label: "BH Particle Count (N_BH)",
        short_label: "N_BH",
        unit: "particles",
        value_kind: "int",
        valid_min: 0.0,
        valid_max: 1e6,
        default_min: Some(1.0),
        default_max: None,
        description: "Number of bound supermassive black hole particles (PartType5)",
    },
    TngSearchFieldSpec {
        key: "parent",
        category: "halo_resolution",
        label: "Subfind Parent Index",
        short_label: "Parent",
        unit: "index",
        value_kind: "int",
        valid_min: 0.0,
        valid_max: 1e9,
        default_min: Some(0.0),
        default_max: Some(0.0),
        description: "Subfind hierarchy parent index (0 for primary subhalo)",
    },
    TngSearchFieldSpec {
        key: "id",
        category: "halo_resolution",
        label: "Subhalo ID",
        short_label: "Subhalo ID",
        unit: "index",
        value_kind: "int",
        valid_min: 0.0,
        valid_max: MAX_SUBHALO_ID as f64,
        default_min: Some(0.0),
        default_max: Some(10000.0),
        description: "Subfind subhalo catalog index (exact match or range)",
    },
    // --- Remaining scalar fields of the TNG Web API subhalo object (tng-project.org/data/docs/specifications) ---
    TngSearchFieldSpec {
        key: "massinrad",
        category: "masses",
        label: "Total Mass within 2 R_1/2,*",
        short_label: "log M(<2R_1/2)",
        unit: "log10(M/Msun)",
        value_kind: "log_mass",
        valid_min: 4.0,
        valid_max: 16.0,
        default_min: Some(10.0),
        default_max: Some(12.0),
        description: "SubhaloMassInRad: all particles/cells within twice the stellar half-mass radius",
    },
    TngSearchFieldSpec {
        key: "massinrad_dm",
        category: "masses",
        label: "DM Mass within 2 R_1/2,*",
        short_label: "log M_DM(<2R_1/2)",
        unit: "log10(M/Msun)",
        value_kind: "log_mass",
        valid_min: 4.0,
        valid_max: 16.0,
        default_min: Some(10.0),
        default_max: Some(12.0),
        description: "SubhaloMassInRadType[1]: dark matter within twice the stellar half-mass radius",
    },
    TngSearchFieldSpec {
        key: "massinhalfrad",
        category: "masses",
        label: "Total Mass within R_1/2,*",
        short_label: "log M(<R_1/2)",
        unit: "log10(M/Msun)",
        value_kind: "log_mass",
        valid_min: 4.0,
        valid_max: 16.0,
        default_min: Some(9.5),
        default_max: Some(11.5),
        description: "SubhaloMassInHalfRad: all particles/cells within the stellar half-mass radius",
    },
    TngSearchFieldSpec {
        key: "massinhalfrad_dm",
        category: "masses",
        label: "DM Mass within R_1/2,*",
        short_label: "log M_DM(<R_1/2)",
        unit: "log10(M/Msun)",
        value_kind: "log_mass",
        valid_min: 4.0,
        valid_max: 16.0,
        default_min: Some(9.5),
        default_max: Some(11.5),
        description: "SubhaloMassInHalfRadType[1]: dark matter within the stellar half-mass radius",
    },
    TngSearchFieldSpec {
        key: "massinmaxrad",
        category: "masses",
        label: "Total Mass within R_max",
        short_label: "log M(<R_max)",
        unit: "log10(M/Msun)",
        value_kind: "log_mass",
        valid_min: 4.0,
        valid_max: 16.0,
        default_min: Some(10.0),
        default_max: Some(12.0),
        description: "SubhaloMassInMaxRad: all particles/cells within the radius of V_max",
    },
    TngSearchFieldSpec {
        key: "massinmaxrad_stars",
        category: "masses",
        label: "Stellar Mass within R_max",
        short_label: "log M*(<R_max)",
        unit: "log10(M/Msun)",
        value_kind: "log_mass",
        valid_min: 4.0,
        valid_max: 14.0,
        default_min: Some(9.5),
        default_max: Some(11.0),
        description: "SubhaloMassInMaxRadType[4]: stars within the radius of V_max",
    },
    TngSearchFieldSpec {
        key: "massinmaxrad_gas",
        category: "masses",
        label: "Gas Mass within R_max",
        short_label: "log M_gas(<R_max)",
        unit: "log10(M/Msun)",
        value_kind: "log_mass",
        valid_min: 4.0,
        valid_max: 15.0,
        default_min: Some(9.0),
        default_max: Some(11.0),
        description: "SubhaloMassInMaxRadType[0]: gas within the radius of V_max",
    },
    TngSearchFieldSpec {
        key: "massinmaxrad_dm",
        category: "masses",
        label: "DM Mass within R_max",
        short_label: "log M_DM(<R_max)",
        unit: "log10(M/Msun)",
        value_kind: "log_mass",
        valid_min: 4.0,
        valid_max: 16.0,
        default_min: Some(10.0),
        default_max: Some(12.0),
        description: "SubhaloMassInMaxRadType[1]: dark matter within the radius of V_max",
    },
    TngSearchFieldSpec {
        key: "stellarphotometricsmassinrad",
        category: "masses",
        label: "Stellar Mass within R_phot",
        short_label: "log M*(<R_phot)",
        unit: "log10(M/Msun)",
        value_kind: "log_mass",
        valid_min: 4.0,
        valid_max: 14.0,
        default_min: Some(9.5),
        default_max: Some(11.0),
        description: "SubhaloStellarPhotometricsMassInRad: stellar mass within SubhaloStellarPhotometricsRad",
    },
    TngSearchFieldSpec {
        key: "massinrad_bhs",
        category: "bh_agn",
        label: "BH Mass within 2 R_1/2,*",
        short_label: "log M_BH(<2R_1/2)",
        unit: "log10(M/Msun)",
        value_kind: "log_mass",
        valid_min: 4.0,
        valid_max: 12.0,
        default_min: Some(7.0),
        default_max: None,
        description: "SubhaloMassInRadType[5]: black hole particle mass within twice the stellar half-mass radius",
    },
    TngSearchFieldSpec {
        key: "massinhalfrad_bhs",
        category: "bh_agn",
        label: "BH Mass within R_1/2,*",
        short_label: "log M_BH(<R_1/2)",
        unit: "log10(M/Msun)",
        value_kind: "log_mass",
        valid_min: 4.0,
        valid_max: 12.0,
        default_min: Some(7.0),
        default_max: None,
        description: "SubhaloMassInHalfRadType[5]: black hole particle mass within the stellar half-mass radius",
    },
    TngSearchFieldSpec {
        key: "massinmaxrad_bhs",
        category: "bh_agn",
        label: "BH Mass within R_max",
        short_label: "log M_BH(<R_max)",
        unit: "log10(M/Msun)",
        value_kind: "log_mass",
        valid_min: 4.0,
        valid_max: 12.0,
        default_min: Some(7.0),
        default_max: None,
        description: "SubhaloMassInMaxRadType[5]: black hole particle mass within the radius of V_max",
    },
    TngSearchFieldSpec {
        key: "halfmassrad_bhs",
        category: "bh_agn",
        label: "BH Half-Mass Radius",
        short_label: "R_1/2,BH",
        unit: "ckpc/h",
        value_kind: "float",
        valid_min: 0.0,
        valid_max: 1e6,
        default_min: None,
        default_max: None,
        description: "SubhaloHalfmassRadType[5]: comoving radius containing half the black hole particle mass",
    },
    TngSearchFieldSpec {
        key: "sfrinmaxrad",
        category: "sf_metals",
        label: "SFR within R_max",
        short_label: "SFR(<R_max)",
        unit: "Msun/yr",
        value_kind: "float",
        valid_min: 0.0,
        valid_max: 1e5,
        default_min: Some(0.5),
        default_max: None,
        description: "SubhaloSFRinMaxRad: star formation rate of gas cells within the radius of V_max",
    },
    TngSearchFieldSpec {
        key: "gasmetallicitymaxrad",
        category: "sf_metals",
        label: "Gas Metallicity (< R_max)",
        short_label: "Z_gas,max",
        unit: "mass frac",
        value_kind: "float",
        valid_min: 0.0,
        valid_max: 1.0,
        default_min: Some(0.002),
        default_max: Some(0.04),
        description: "SubhaloGasMetallicityMaxRad: mass-weighted gas metallicity within the radius of V_max",
    },
    TngSearchFieldSpec {
        key: "gasmetallicitysfrweighted",
        category: "sf_metals",
        label: "SFR-Weighted Gas Metallicity",
        short_label: "Z_gas,SFR-w",
        unit: "mass frac",
        value_kind: "float",
        valid_min: 0.0,
        valid_max: 1.0,
        default_min: Some(0.005),
        default_max: Some(0.05),
        description: "SubhaloGasMetallicitySfrWeighted: star-forming gas metallicity weighted by cell SFR",
    },
    TngSearchFieldSpec {
        key: "starmetallicitymaxrad",
        category: "sf_metals",
        label: "Stellar Metallicity (< R_max)",
        short_label: "Z*,max",
        unit: "mass frac",
        value_kind: "float",
        valid_min: 0.0,
        valid_max: 1.0,
        default_min: Some(0.005),
        default_max: Some(0.04),
        description: "SubhaloStarMetallicityMaxRad: mass-weighted stellar metallicity within the radius of V_max",
    },
    TngSearchFieldSpec {
        key: "stellarphotometricsrad",
        category: "sizes_kinematics",
        label: "Photometric Radius (R_phot, K 20.7)",
        short_label: "R_phot",
        unit: "ckpc/h",
        value_kind: "float",
        valid_min: 0.0,
        valid_max: 1e6,
        default_min: Some(5.0),
        default_max: Some(50.0),
        description: "SubhaloStellarPhotometricsRad: radius where the K-band surface brightness drops below 20.7 mag/arcsec^2",
    },
    TngSearchFieldSpec {
        key: "vel_x",
        category: "sizes_kinematics",
        label: "Peculiar Velocity X",
        short_label: "v_x",
        unit: "km/s",
        value_kind: "float",
        valid_min: -1e5,
        valid_max: 1e5,
        default_min: None,
        default_max: None,
        description: "SubhaloVel[0]: mass-weighted peculiar velocity",
    },
    TngSearchFieldSpec {
        key: "vel_y",
        category: "sizes_kinematics",
        label: "Peculiar Velocity Y",
        short_label: "v_y",
        unit: "km/s",
        value_kind: "float",
        valid_min: -1e5,
        valid_max: 1e5,
        default_min: None,
        default_max: None,
        description: "SubhaloVel[1]: mass-weighted peculiar velocity",
    },
    TngSearchFieldSpec {
        key: "vel_z",
        category: "sizes_kinematics",
        label: "Peculiar Velocity Z",
        short_label: "v_z",
        unit: "km/s",
        value_kind: "float",
        valid_min: -1e5,
        valid_max: 1e5,
        default_min: None,
        default_max: None,
        description: "SubhaloVel[2]: mass-weighted peculiar velocity",
    },
    TngSearchFieldSpec {
        key: "pos_x",
        category: "halo_resolution",
        label: "Position X",
        short_label: "x",
        unit: "ckpc/h",
        value_kind: "float",
        valid_min: 0.0,
        valid_max: 7e5,
        default_min: None,
        default_max: None,
        description: "SubhaloPos[0]: comoving position of the most bound particle",
    },
    TngSearchFieldSpec {
        key: "pos_y",
        category: "halo_resolution",
        label: "Position Y",
        short_label: "y",
        unit: "ckpc/h",
        value_kind: "float",
        valid_min: 0.0,
        valid_max: 7e5,
        default_min: None,
        default_max: None,
        description: "SubhaloPos[1]: comoving position of the most bound particle",
    },
    TngSearchFieldSpec {
        key: "pos_z",
        category: "halo_resolution",
        label: "Position Z",
        short_label: "z",
        unit: "ckpc/h",
        value_kind: "float",
        valid_min: 0.0,
        valid_max: 7e5,
        default_min: None,
        default_max: None,
        description: "SubhaloPos[2]: comoving position of the most bound particle",
    },
    TngSearchFieldSpec {
        key: "cm_x",
        category: "halo_resolution",
        label: "Centre of Mass X",
        short_label: "cm_x",
        unit: "ckpc/h",
        value_kind: "float",
        valid_min: 0.0,
        valid_max: 7e5,
        default_min: None,
        default_max: None,
        description: "SubhaloCM[0]: comoving mass-weighted centre of mass",
    },
    TngSearchFieldSpec {
        key: "cm_y",
        category: "halo_resolution",
        label: "Centre of Mass Y",
        short_label: "cm_y",
        unit: "ckpc/h",
        value_kind: "float",
        valid_min: 0.0,
        valid_max: 7e5,
        default_min: None,
        default_max: None,
        description: "SubhaloCM[1]: comoving mass-weighted centre of mass",
    },
    TngSearchFieldSpec {
        key: "cm_z",
        category: "halo_resolution",
        label: "Centre of Mass Z",
        short_label: "cm_z",
        unit: "ckpc/h",
        value_kind: "float",
        valid_min: 0.0,
        valid_max: 7e5,
        default_min: None,
        default_max: None,
        description: "SubhaloCM[2]: comoving mass-weighted centre of mass",
    },
    TngSearchFieldSpec {
        key: "prog_snap",
        category: "halo_resolution",
        label: "Main Progenitor Snapshot",
        short_label: "prog_snap",
        unit: "snapshot",
        value_kind: "int",
        valid_min: -1.0,
        valid_max: 135.0,
        default_min: None,
        default_max: None,
        description: "SubLink main progenitor snapshot (-1 if none)",
    },
    TngSearchFieldSpec {
        key: "prog_sfid",
        category: "halo_resolution",
        label: "Main Progenitor Subhalo ID",
        short_label: "prog_sfid",
        unit: "index",
        value_kind: "int",
        valid_min: -1.0,
        valid_max: 1e9,
        default_min: None,
        default_max: None,
        description: "SubLink main progenitor Subfind ID (-1 if none)",
    },
    TngSearchFieldSpec {
        key: "desc_snap",
        category: "halo_resolution",
        label: "Descendant Snapshot",
        short_label: "desc_snap",
        unit: "snapshot",
        value_kind: "int",
        valid_min: -1.0,
        valid_max: 135.0,
        default_min: None,
        default_max: None,
        description: "SubLink descendant snapshot (-1 if none)",
    },
    TngSearchFieldSpec {
        key: "desc_sfid",
        category: "halo_resolution",
        label: "Descendant Subhalo ID",
        short_label: "desc_sfid",
        unit: "index",
        value_kind: "int",
        valid_min: -1.0,
        valid_max: 1e9,
        default_min: None,
        default_max: None,
        description: "SubLink descendant Subfind ID (-1 if none)",
    },
];

pub fn lookup_search_field(key: &str) -> Option<&'static TngSearchFieldSpec> {
    // Legacy keys that tng-project.org silently ignored (it returns the unfiltered catalog).
    let key = match key {
        "gasmetallicityhalf" => "gasmetallicityhalfrad",
        "starmetallicityhalf" => "starmetallicityhalfrad",
        k => k,
    };
    TNG_SEARCH_FIELDS.iter().find(|f| f.key == key)
}

/// Map UI/API search field keys to their canonical upstream IllustrisTNG Web API
/// group-catalog parameter name. `mass_log_msun` is a derived response field on
/// tng-project.org, so filters and `order_by` must target `mass` (in `1e10 Msun/h`).
fn upstream_search_field_key(key: &str) -> &str {
    match key {
        "mass_log_msun" => "mass",
        other => other,
    }
}

/// Planck 2015 cosmology parameters shared by all IllustrisTNG runs.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct TngCosmology {
    pub name: &'static str,
    pub h: f64,
    pub omega_m: f64,
    pub omega_lambda: f64,
    pub omega_b: f64,
}

pub const TNG_COSMOLOGY: TngCosmology = TngCosmology {
    name: "Planck 2015",
    h: TNG_LITTLE_H,
    omega_m: 0.3089,
    omega_lambda: 0.6911,
    omega_b: 0.0486,
};

#[derive(Debug, Clone, Copy, Serialize)]
pub struct TngRedshiftPreset {
    pub snap: u32,
    pub redshift: f64,
    pub label: &'static str,
}

pub const TNG_REDSHIFT_PRESETS: &[TngRedshiftPreset] = &[
    TngRedshiftPreset {
        snap: 99,
        redshift: 0.0,
        label: "Snap 99 (z=0.0)",
    },
    TngRedshiftPreset {
        snap: 91,
        redshift: 0.1,
        label: "Snap 91 (z=0.1)",
    },
    TngRedshiftPreset {
        snap: 67,
        redshift: 0.5,
        label: "Snap 67 (z=0.5)",
    },
    TngRedshiftPreset {
        snap: 50,
        redshift: 1.0,
        label: "Snap 50 (z=1.0)",
    },
    TngRedshiftPreset {
        snap: 33,
        redshift: 2.0,
        label: "Snap 33 (z=2.0)",
    },
    TngRedshiftPreset {
        snap: 25,
        redshift: 3.0,
        label: "Snap 25 (z=3.0)",
    },
];

#[derive(Debug, Clone, Copy, Serialize)]
pub struct TngSimulationInfo {
    pub name: &'static str,
    pub box_size_mpc_h: f64,
    pub box_size_mpc: f64,
    pub m_baryon_msun: Option<f64>,
    pub m_dm_msun: f64,
    pub is_dark: bool,
    pub scale: &'static str,
    pub description: &'static str,
}

pub const SUPPORTED_TNG_SIMULATIONS: &[TngSimulationInfo] = &[
    TngSimulationInfo {
        name: "TNG50-1",
        box_size_mpc_h: 35.0,
        box_size_mpc: 51.7,
        m_baryon_msun: Some(8.5e4),
        m_dm_msun: 4.5e5,
        is_dark: false,
        scale: "CGM",
        description: "Highest-resolution TNG cosmological box (51.7 Mpc, m_b = 8.5e4 Msun)",
    },
    TngSimulationInfo {
        name: "TNG50-2",
        box_size_mpc_h: 35.0,
        box_size_mpc: 51.7,
        m_baryon_msun: Some(6.8e5),
        m_dm_msun: 3.6e6,
        is_dark: false,
        scale: "CGM",
        description: "Intermediate-resolution TNG50 box (51.7 Mpc, m_b = 6.8e5 Msun)",
    },
    TngSimulationInfo {
        name: "TNG50-3",
        box_size_mpc_h: 35.0,
        box_size_mpc: 51.7,
        m_baryon_msun: Some(5.4e6),
        m_dm_msun: 2.9e7,
        is_dark: false,
        scale: "CGM",
        description: "Lower-resolution TNG50 box (51.7 Mpc, m_b = 5.4e6 Msun)",
    },
    TngSimulationInfo {
        name: "TNG50-4",
        box_size_mpc_h: 35.0,
        box_size_mpc: 51.7,
        m_baryon_msun: Some(4.3e7),
        m_dm_msun: 2.3e8,
        is_dark: false,
        scale: "CGM",
        description: "Fastest TNG50 box (51.7 Mpc, m_b = 4.3e7 Msun)",
    },
    TngSimulationInfo {
        name: "TNG100-1",
        box_size_mpc_h: 75.0,
        box_size_mpc: 110.7,
        m_baryon_msun: Some(1.4e6),
        m_dm_msun: 7.5e6,
        is_dark: false,
        scale: "CGM",
        description: "Flagship 110.7 Mpc galaxy population box (m_b = 1.4e6 Msun)",
    },
    TngSimulationInfo {
        name: "TNG100-2",
        box_size_mpc_h: 75.0,
        box_size_mpc: 110.7,
        m_baryon_msun: Some(1.1e7),
        m_dm_msun: 6.0e7,
        is_dark: false,
        scale: "CGM",
        description: "Medium-resolution TNG100 box (110.7 Mpc, m_b = 1.1e7 Msun)",
    },
    TngSimulationInfo {
        name: "TNG100-3",
        box_size_mpc_h: 75.0,
        box_size_mpc: 110.7,
        m_baryon_msun: Some(8.9e7),
        m_dm_msun: 4.8e8,
        is_dark: false,
        scale: "CGM",
        description: "Low-resolution TNG100 box (110.7 Mpc, m_b = 8.9e7 Msun)",
    },
    TngSimulationInfo {
        name: "TNG300-1",
        box_size_mpc_h: 205.0,
        box_size_mpc: 302.6,
        m_baryon_msun: Some(1.1e7),
        m_dm_msun: 5.9e7,
        is_dark: false,
        scale: "ICM",
        description: "Large-volume 302.6 Mpc box for galaxy groups, clusters, and cosmic web",
    },
    TngSimulationInfo {
        name: "TNG300-2",
        box_size_mpc_h: 205.0,
        box_size_mpc: 302.6,
        m_baryon_msun: Some(8.8e7),
        m_dm_msun: 4.7e8,
        is_dark: false,
        scale: "ICM",
        description: "Medium-resolution TNG300 box (302.6 Mpc, m_b = 8.8e7 Msun)",
    },
    TngSimulationInfo {
        name: "TNG300-3",
        box_size_mpc_h: 205.0,
        box_size_mpc: 302.6,
        m_baryon_msun: Some(7.0e8),
        m_dm_msun: 3.8e9,
        is_dark: false,
        scale: "ICM",
        description: "Low-resolution TNG300 box (302.6 Mpc, m_b = 7.0e8 Msun)",
    },
    TngSimulationInfo {
        name: "TNG-Cluster",
        box_size_mpc_h: 680.0,
        box_size_mpc: 1003.8,
        m_baryon_msun: Some(1.2e7),
        m_dm_msun: 6.1e7,
        is_dark: false,
        scale: "ICM",
        description: "352 massive galaxy cluster zoom-ins (10^14.3 to 10^15.4 Msun)",
    },
    TngSimulationInfo {
        name: "TNG50-1-Dark",
        box_size_mpc_h: 35.0,
        box_size_mpc: 51.7,
        m_baryon_msun: None,
        m_dm_msun: 5.4e5,
        is_dark: true,
        scale: "CGM",
        description: "Dark-matter-only counterpart of TNG50-1",
    },
    TngSimulationInfo {
        name: "TNG50-2-Dark",
        box_size_mpc_h: 35.0,
        box_size_mpc: 51.7,
        m_baryon_msun: None,
        m_dm_msun: 4.3e6,
        is_dark: true,
        scale: "CGM",
        description: "Dark-matter-only counterpart of TNG50-2",
    },
    TngSimulationInfo {
        name: "TNG50-3-Dark",
        box_size_mpc_h: 35.0,
        box_size_mpc: 51.7,
        m_baryon_msun: None,
        m_dm_msun: 3.4e7,
        is_dark: true,
        scale: "CGM",
        description: "Dark-matter-only counterpart of TNG50-3",
    },
    TngSimulationInfo {
        name: "TNG50-4-Dark",
        box_size_mpc_h: 35.0,
        box_size_mpc: 51.7,
        m_baryon_msun: None,
        m_dm_msun: 2.7e8,
        is_dark: true,
        scale: "CGM",
        description: "Dark-matter-only counterpart of TNG50-4",
    },
    TngSimulationInfo {
        name: "TNG100-1-Dark",
        box_size_mpc_h: 75.0,
        box_size_mpc: 110.7,
        m_baryon_msun: None,
        m_dm_msun: 8.9e6,
        is_dark: true,
        scale: "CGM",
        description: "Dark-matter-only counterpart of TNG100-1",
    },
    TngSimulationInfo {
        name: "TNG100-2-Dark",
        box_size_mpc_h: 75.0,
        box_size_mpc: 110.7,
        m_baryon_msun: None,
        m_dm_msun: 7.1e7,
        is_dark: true,
        scale: "CGM",
        description: "Dark-matter-only counterpart of TNG100-2",
    },
    TngSimulationInfo {
        name: "TNG100-3-Dark",
        box_size_mpc_h: 75.0,
        box_size_mpc: 110.7,
        m_baryon_msun: None,
        m_dm_msun: 5.7e8,
        is_dark: true,
        scale: "CGM",
        description: "Dark-matter-only counterpart of TNG100-3",
    },
    TngSimulationInfo {
        name: "TNG300-1-Dark",
        box_size_mpc_h: 205.0,
        box_size_mpc: 302.6,
        m_baryon_msun: None,
        m_dm_msun: 7.0e7,
        is_dark: true,
        scale: "ICM",
        description: "Dark-matter-only counterpart of TNG300-1",
    },
    TngSimulationInfo {
        name: "TNG300-2-Dark",
        box_size_mpc_h: 205.0,
        box_size_mpc: 302.6,
        m_baryon_msun: None,
        m_dm_msun: 5.6e8,
        is_dark: true,
        scale: "ICM",
        description: "Dark-matter-only counterpart of TNG300-2",
    },
    TngSimulationInfo {
        name: "TNG300-3-Dark",
        box_size_mpc_h: 205.0,
        box_size_mpc: 302.6,
        m_baryon_msun: None,
        m_dm_msun: 4.5e9,
        is_dark: true,
        scale: "ICM",
        description: "Dark-matter-only counterpart of TNG300-3",
    },
    TngSimulationInfo {
        name: "TNG-Cluster-Dark",
        box_size_mpc_h: 680.0,
        box_size_mpc: 1003.8,
        m_baryon_msun: None,
        m_dm_msun: 7.3e7,
        is_dark: true,
        scale: "ICM",
        description: "Dark-matter-only counterpart of TNG-Cluster",
    },
];

/// Configuration for the IllustrisTNG Web API proxy.
/// Custom `Debug` implementation strictly redacts `server_api_key`.
#[derive(Clone)]
pub struct TngApiConfig {
    pub api_base: String,
    pub server_api_key: Option<String>,
    pub request_timeout: Duration,
    pub download_timeout: Duration,
    /// Exponential backoff delays (in milliseconds) between transient retry attempts
    /// (default: `[1500, 3500]` -> up to 3 total attempts).
    pub retry_delays_ms: Vec<u64>,
    /// Maximum allowed byte size for upstream TNG JSON metadata/search responses
    /// (default: 8 MiB).
    pub max_metadata_bytes: usize,
    /// Shared no-redirect HTTP client built once at startup to reuse TCP/TLS/HTTP2
    /// connections and avoid loading system TLS roots on Tokio worker threads per request.
    pub http_client: reqwest::Client,
}

impl std::fmt::Debug for TngApiConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TngApiConfig")
            .field("api_base", &self.api_base)
            .field(
                "server_api_key",
                &self.server_api_key.as_ref().map(|_| "<redacted>"),
            )
            .field("request_timeout", &self.request_timeout)
            .field("download_timeout", &self.download_timeout)
            .field("retry_delays_ms", &self.retry_delays_ms)
            .field("max_metadata_bytes", &self.max_metadata_bytes)
            .field("http_client", &"<shared>")
            .finish()
    }
}

impl Default for TngApiConfig {
    fn default() -> Self {
        Self {
            api_base: DEFAULT_TNG_API_BASE.to_string(),
            server_api_key: None,
            request_timeout: Duration::from_secs(45),
            download_timeout: Duration::from_secs(900),
            retry_delays_ms: vec![1500, 3500],
            max_metadata_bytes: crate::bounded_http::MAX_UPSTREAM_METADATA_BYTES,
            http_client: build_shared_no_redirect_client(),
        }
    }
}

impl TngApiConfig {
    pub fn from_env() -> Self {
        let api_base = std::env::var("CGS_TNG_API_BASE")
            .ok()
            .and_then(|raw| validate_base_url(&raw).ok())
            .unwrap_or_else(|| DEFAULT_TNG_API_BASE.to_string());

        let server_api_key = std::env::var("TNG_API_KEY")
            .ok()
            .and_then(|raw| sanitize_api_key(&raw));

        Self {
            api_base,
            server_api_key,
            ..Self::default()
        }
    }

    pub fn has_server_key(&self) -> bool {
        self.server_api_key
            .as_deref()
            .is_some_and(|k| !k.is_empty())
    }
}

/// Validate a configured TNG API base URL. Permits official `tng-project.org`
/// HTTPS endpoints and loopback HTTP endpoints (for unit/integration mock servers).
pub fn validate_base_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err("TNG API base URL must not be empty".to_string());
    }
    if trimmed
        .bytes()
        .any(|b| b.is_ascii_control() || b.is_ascii_whitespace())
    {
        return Err("TNG API base URL contains invalid characters".to_string());
    }
    if trimmed.contains("..") || trimmed.contains('?') || trimmed.contains('#') {
        return Err("TNG API base URL must not contain traversal, query, or fragment".to_string());
    }
    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|_| "TNG API base URL is not a valid URL".to_string())?;
    let host = parsed
        .host_str()
        .ok_or_else(|| "TNG API base URL missing host".to_string())?
        .to_ascii_lowercase();
    let is_tng_https = parsed.scheme() == "https" && is_tng_project_host(&host);
    let is_loopback = (parsed.scheme() == "http" || parsed.scheme() == "https")
        && is_loopback_host_str(&host);
    if !is_tng_https && !is_loopback {
        return Err(
            "CGS_TNG_API_BASE must point to *.tng-project.org (https) or loopback".to_string(),
        );
    }
    Ok(trimmed.to_string())
}

fn is_loopback_host_str(host_lower: &str) -> bool {
    matches!(host_lower, "127.0.0.1" | "localhost" | "::1" | "[::1]")
}

fn is_tng_project_host(host_lower: &str) -> bool {
    host_lower == "tng-project.org" || host_lower.ends_with(".tng-project.org")
}

fn is_tng_official_host(host_lower: &str) -> bool {
    is_tng_project_host(host_lower)
        || host_lower == "mpcdf.mpg.de"
        || host_lower.ends_with(".mpcdf.mpg.de")
}

fn is_same_origin(a: &reqwest::Url, b: &reqwest::Url) -> bool {
    let a_host = a.host_str().map(|h| h.to_ascii_lowercase());
    let b_host = b.host_str().map(|h| h.to_ascii_lowercase());
    a.scheme() == b.scheme()
        && a_host.is_some()
        && a_host == b_host
        && a.port_or_known_default() == b.port_or_known_default()
}

fn url_has_signed_token(url: &reqwest::Url) -> bool {
    url.query_pairs()
        .any(|(k, v)| k.eq_ignore_ascii_case("token") && !v.is_empty())
}

/// Validate that a redirect target URL stays strictly within official
/// `*.tng-project.org` / `*.mpcdf.mpg.de` hosts or the configured `api_base` origin.
fn validate_redirect_target(
    current_url: &reqwest::Url,
    location: &str,
    allowed_base: &reqwest::Url,
) -> Result<reqwest::Url, String> {
    let loc_trimmed = location.trim();
    if loc_trimmed.is_empty() || loc_trimmed.bytes().any(|b| b.is_ascii_control()) {
        return Err("Upstream returned an invalid redirect Location header".to_string());
    }
    let next = current_url
        .join(loc_trimmed)
        .map_err(|_| "Upstream returned an unparseable redirect URL".to_string())?;
    let host = next
        .host_str()
        .ok_or_else(|| "Redirect target missing host".to_string())?
        .to_ascii_lowercase();

    let same_base_origin = is_same_origin(&next, allowed_base);
    let official_tng_https = next.scheme() == "https" && is_tng_official_host(&host);
    let both_loopback = allowed_base
        .host_str()
        .is_some_and(|h| is_loopback_host_str(&h.to_ascii_lowercase()))
        && is_loopback_host_str(&host)
        && (next.scheme() == "http" || next.scheme() == "https");

    if !same_base_origin && !official_tng_https && !both_loopback {
        return Err("Refused redirect to non-allowlisted upstream host".to_string());
    }
    Ok(next)
}

fn is_ignorable_key_char(c: char) -> bool {
    matches!(
        c,
        ' ' | '\t'
            | '\r'
            | '\n'
            | '\u{00A0}'
            | '\u{200B}'
            | '\u{200C}'
            | '\u{200D}'
            | '\u{2060}'
            | '\u{FEFF}'
            | '\u{00AD}'
    ) || (!c.is_ascii() && c.is_whitespace())
}

fn strip_leading_key_prefix(s: &str) -> Option<&str> {
    let lower = s.to_ascii_lowercase();
    for prefix in [
        "x-tng-api-key:",
        "x-tng-api-key=",
        "api-key:",
        "api-key=",
        "tng_api_key:",
        "tng_api_key=",
    ] {
        if lower.starts_with(prefix) {
            return Some(&s[prefix.len()..]);
        }
    }
    if lower.starts_with("bearer") {
        let rest = &s["bearer".len()..];
        if let Some(first) = rest.chars().next() {
            if is_ignorable_key_char(first) {
                return Some(rest);
            }
        }
    }
    None
}

/// Sanitize a pasted or env-provided IllustrisTNG API key.
/// Strips surrounding quotes, common `api-key:` / `x-tng-api-key:` / `Bearer ` prefixes
/// (case-insensitive), and invisible/Unicode whitespace before enforcing printable ASCII.
pub fn sanitize_api_key(raw: &str) -> Option<String> {
    // Reject non-whitespace ASCII control characters (e.g. NUL, ESC, DEL, VT, FF) immediately.
    if raw
        .chars()
        .any(|c| c.is_ascii_control() && !matches!(c, '\t' | '\r' | '\n'))
    {
        return None;
    }

    let mut cur = raw.trim_matches(is_ignorable_key_char);
    for _ in 0..6 {
        let prev = cur;
        cur = cur.trim_matches(is_ignorable_key_char);

        // Strip matching surrounding quotes (`"..."`, `'...'`, `` `...` ``, or smart quotes).
        let mut chars = cur.chars();
        if let (Some(first), Some(last)) = (chars.next(), chars.next_back()) {
            let matching_quotes = matches!(
                (first, last),
                ('"', '"') | ('\'', '\'') | ('`', '`') | ('\u{201C}', '\u{201D}') | ('\u{2018}', '\u{2019}')
            );
            if matching_quotes {
                cur = &cur[first.len_utf8()..cur.len() - last.len_utf8()];
                cur = cur.trim_matches(is_ignorable_key_char);
            }
        }

        if let Some(rest) = strip_leading_key_prefix(cur) {
            cur = rest.trim_matches(is_ignorable_key_char);
        }

        if cur == prev {
            break;
        }
    }

    let cleaned: String = cur
        .chars()
        .filter(|&c| !is_ignorable_key_char(c))
        .collect();

    if cleaned.is_empty()
        || cleaned.len() > 256
        || !cleaned.bytes().all(|b| b.is_ascii_graphic())
    {
        return None;
    }
    Some(cleaned)
}

fn header_utf8(headers: &HeaderMap, name: &str) -> Option<String> {
    headers
        .get(name)
        .and_then(|v| std::str::from_utf8(v.as_bytes()).ok())
        .map(|s| s.to_string())
}

fn has_nonempty_session_key_header(headers: &HeaderMap) -> bool {
    header_utf8(headers, TNG_API_KEY_HEADER)
        .is_some_and(|s| !s.trim_matches(is_ignorable_key_char).is_empty())
}

fn resolve_api_key_with_source(
    headers: &HeaderMap,
    cfg: &TngApiConfig,
) -> (Option<String>, &'static str) {
    if let Some(val) = header_utf8(headers, TNG_API_KEY_HEADER) {
        if let Some(clean) = sanitize_api_key(&val) {
            return (Some(clean), "session");
        }
    }
    if let Some(server_key) = cfg.server_api_key.clone() {
        return (Some(server_key), "server");
    }
    (None, "none")
}

fn resolve_api_key(headers: &HeaderMap, cfg: &TngApiConfig) -> Option<String> {
    resolve_api_key_with_source(headers, cfg).0
}

/// Scrub any accidental secret occurrence from an error string (defense-in-depth).
pub fn redact_secret(text: &str, secret: Option<&str>) -> String {
    match secret {
        Some(key) if !key.is_empty() => text.replace(key, "<redacted>"),
        _ => text.to_string(),
    }
}

/// Strictly validate a simulation name against the IllustrisTNG allowlist.
pub fn validate_sim(sim: &str) -> Result<&'static TngSimulationInfo, String> {
    let trimmed = sim.trim();
    if trimmed.is_empty()
        || trimmed.contains("..")
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains('?')
        || trimmed.contains('&')
        || trimmed.contains('#')
        || trimmed.bytes().any(|b| b.is_ascii_control())
    {
        return Err("Invalid IllustrisTNG simulation name".to_string());
    }
    SUPPORTED_TNG_SIMULATIONS
        .iter()
        .find(|info| info.name == trimmed)
        .ok_or_else(|| {
            format!(
                "Unsupported simulation '{}'. Allowed runs: TNG50-1..4, TNG100-1..3, TNG300-1..3, TNG-Cluster (and -Dark variants).",
                trimmed.chars().take(32).collect::<String>()
            )
        })
}

/// Strictly validate snapshot number (`0..=99`).
pub fn validate_snap(snap: u32) -> Result<u32, String> {
    if snap > MAX_SNAPSHOT_INDEX {
        return Err(format!(
            "Invalid snapshot {snap}: IllustrisTNG snapshots must be in 0..={MAX_SNAPSHOT_INDEX}"
        ));
    }
    Ok(snap)
}

/// Strictly validate subhalo ID (`0..=100_000_000`).
pub fn validate_subhalo_id(id: u64) -> Result<u64, String> {
    if id > MAX_SUBHALO_ID {
        return Err(format!(
            "Invalid subhalo_id {id}: must be <= {MAX_SUBHALO_ID}"
        ));
    }
    Ok(id)
}

/// Strictly validate `order_by` sort key against the full allowlisted TNG field catalog
/// (ascending `field` or descending `-field`, plus `id` / `-id`).
pub fn validate_order_by(raw: Option<&str>) -> Result<String, String> {
    let key = raw
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("-mass_stars");
    let (desc, field_name) = match key.strip_prefix('-') {
        Some(rest) => (true, rest),
        None => (false, key),
    };
    if field_name == "id" {
        return Ok(if desc { "-id".to_string() } else { "id".to_string() });
    }
    if let Some(spec) = lookup_search_field(field_name) {
        let upstream_key = upstream_search_field_key(spec.key);
        return Ok(if desc {
            format!("-{upstream_key}")
        } else {
            upstream_key.to_string()
        });
    }
    Err(format!(
        "Invalid order_by sort field '{}'",
        key.chars().take(40).collect::<String>()
    ))
}

/// Validate cutout `cutout_profile` / `fields_preset` and map it to the safe TNG query string.
/// Defaults to `"cgm_minimal"` (10 gas fields including `NeutralHydrogenAbundance` and `GFM_Metals`, ~3x smaller than `full`).
pub fn resolve_cutout_query(preset: Option<&str>) -> Result<(&'static str, &'static str), String> {
    let clean = preset
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("cgm_minimal");
    match clean {
        "cgm_minimal" => Ok(("cgm_minimal", CUTOUT_QUERY_CGM_MINIMAL)),
        "mhd_metals" => Ok(("mhd_metals", CUTOUT_QUERY_MHD_METALS)),
        "standard" => Ok(("standard", CUTOUT_QUERY_STANDARD)),
        "gas_only" => Ok(("gas_only", CUTOUT_QUERY_GAS_ONLY)),
        "full" => Ok(("full", CUTOUT_QUERY_FULL)),
        _ => Err(
            "Invalid cutout_profile / fields_preset: expected 'cgm_minimal', 'mhd_metals', 'standard', 'gas_only', or 'full'"
                .to_string(),
        ),
    }
}

/// Convert `log10(M / Msun)` to IllustrisTNG API mass units (`1e10 Msun / h`, `h = 0.6774`).
#[inline]
pub fn log_msun_to_tng_mass(log_m_msun: f64) -> f64 {
    10f64.powf(log_m_msun - 10.0) * TNG_LITTLE_H
}

/// Convert IllustrisTNG API mass units (`1e10 Msun / h`) to `log10(M / Msun)`.
#[inline]
pub fn tng_mass_to_log_msun(mass_tng: f64) -> Option<f64> {
    if !mass_tng.is_finite() || mass_tng <= 0.0 {
        return None;
    }
    Some(10.0 + (mass_tng / TNG_LITTLE_H).log10())
}

/// Convert IllustrisTNG API mass units (`1e10 Msun / h`) to physical solar masses (`Msun`).
#[inline]
pub fn tng_mass_to_msun(mass_tng: f64) -> Option<f64> {
    if !mass_tng.is_finite() || mass_tng < 0.0 {
        return None;
    }
    Some(mass_tng * 1e10 / TNG_LITTLE_H)
}

/// Compute the deterministic SSD cache directory for a validated `(sim, snap, subhalo_id)`.
pub fn subhalo_cache_dir(cache_root: &Path, sim: &str, snap: u32, subhalo_id: u64) -> PathBuf {
    cache_root
        .join("tng")
        .join(sim)
        .join(format!("snap_{snap}"))
        .join(format!("sub_{subhalo_id}"))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TngSubhaloMeta {
    pub sim: String,
    pub snap: u32,
    pub subhalo_id: u64,
    #[serde(default)]
    pub redshift: Option<f64>,
    #[serde(default)]
    pub log_mstar: Option<f64>,
    #[serde(default)]
    pub log_mtot: Option<f64>,
    #[serde(default)]
    pub log_mgas: Option<f64>,
    #[serde(default)]
    pub log_mbh: Option<f64>,
    #[serde(default)]
    pub sfr: Option<f64>,
    #[serde(default)]
    pub primary_flag: Option<bool>,
    #[serde(default)]
    pub halfmassrad_stars_ckpc_h: Option<f64>,
    #[serde(default)]
    pub len_gas: Option<u64>,
    #[serde(default)]
    pub len_stars: Option<u64>,
    #[serde(default)]
    pub len_dm: Option<u64>,
    #[serde(default)]
    pub len_bhs: Option<u64>,
    #[serde(default)]
    pub pos_ckpc_h: Option<[f64; 3]>,
    #[serde(default)]
    pub fields_preset: Option<String>,
    #[serde(default)]
    pub has_stars: Option<bool>,
    #[serde(default)]
    pub has_bhs: Option<bool>,
    #[serde(default)]
    pub has_dm: Option<bool>,
    #[serde(default)]
    pub sha256_short: Option<String>,
    /// Query string the cached cutout was actually downloaded with (`None` for caches written before #1628).
    #[serde(default)]
    pub cutout_query: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CachedTngCutout {
    pub sim: String,
    pub snap: u32,
    pub subhalo_id: u64,
    pub path: String,
    pub size_bytes: u64,
    pub has_mpb: bool,
    pub mpb_path: Option<String>,
    #[serde(default)]
    pub fields_preset: Option<String>,
    #[serde(default)]
    pub has_stars: Option<bool>,
    #[serde(default)]
    pub has_bhs: Option<bool>,
    #[serde(default)]
    pub has_dm: Option<bool>,
    #[serde(default)]
    pub sha256_short: Option<String>,
    #[serde(default)]
    pub modified_unix_s: Option<u64>,
    pub meta: Option<TngSubhaloMeta>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TngCacheListResponse {
    pub total_count: usize,
    pub total_bytes: u64,
    pub cached_cutouts: Vec<CachedTngCutout>,
    pub elapsed_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TngCacheDeleteResponse {
    pub deleted: bool,
    pub sim: String,
    pub snap: u32,
    pub subhalo_id: u64,
    pub freed_bytes: u64,
    pub remaining_count: usize,
}

#[derive(Debug, Clone, Deserialize)]
pub struct TngBatchFetchRequest {
    pub sim: String,
    pub snap: u32,
    pub subhalo_ids: Vec<u64>,
    #[serde(default)]
    pub cutout_profile: Option<String>,
    #[serde(default)]
    pub fields_preset: Option<String>,
    #[serde(default)]
    pub force_refresh: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TngBatchItemResult {
    pub subhalo_id: u64,
    pub status: String,
    pub cached: bool,
    pub bytes: u64,
    pub fields_preset: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cutout_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sha256_short: Option<String>,
    pub elapsed_ms: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_category: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TngBatchFetchResponse {
    pub sim: String,
    pub snap: u32,
    pub cutout_profile: String,
    pub total: usize,
    pub succeeded: usize,
    pub cached_hits: usize,
    pub downloaded: usize,
    pub failed: usize,
    pub total_bytes: u64,
    pub total_elapsed_ms: f64,
    pub items: Vec<TngBatchItemResult>,
}

#[derive(Debug, Serialize)]
pub struct TngSearchFieldsResponse {
    pub categories: &'static [TngSearchCategory],
    pub fields: &'static [TngSearchFieldSpec],
}

#[derive(Debug, Serialize)]
pub struct TngSimulationsResponse {
    pub simulations: &'static [TngSimulationInfo],
    pub redshift_presets: &'static [TngRedshiftPreset],
    pub cosmology: TngCosmology,
    pub has_server_key: bool,
    pub cached_cutouts: Vec<CachedTngCutout>,
    pub search_categories: &'static [TngSearchCategory],
    pub search_fields: &'static [TngSearchFieldSpec],
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TngSearchFilter {
    pub field: String,
    #[serde(default)]
    pub min: Option<f64>,
    #[serde(default)]
    pub max: Option<f64>,
    #[serde(default)]
    pub eq: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct TngSearchRequest {
    pub sim: String,
    pub snap: u32,
    #[serde(default)]
    pub log_mstar_min: Option<f64>,
    #[serde(default)]
    pub log_mstar_max: Option<f64>,
    #[serde(default)]
    pub sfr_min: Option<f64>,
    #[serde(default)]
    pub sfr_max: Option<f64>,
    #[serde(default)]
    pub log_mbh_min: Option<f64>,
    #[serde(default)]
    pub primary_only: Option<bool>,
    #[serde(default)]
    pub filters: Vec<TngSearchFilter>,
    #[serde(default)]
    pub limit: Option<usize>,
    #[serde(default)]
    pub offset: Option<usize>,
    #[serde(default)]
    pub order_by: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TngSearchRow {
    pub id: u64,
    pub sim: String,
    pub snap: u32,
    pub log_mstar: Option<f64>,
    pub log_mtot: Option<f64>,
    pub mass_log_msun: Option<f64>,
    pub sfr: Option<f64>,
    pub log_mbh: Option<f64>,
    pub mass_gas: Option<f64>,
    pub log_mgas: Option<f64>,
    pub halfmassrad_stars: Option<f64>,
    pub vmax: Option<f64>,
    pub veldisp: Option<f64>,
    pub gasmetallicity: Option<f64>,
    pub starmetallicity: Option<f64>,
    pub len_gas: Option<u64>,
    pub len_stars: Option<u64>,
    pub primary_flag: Option<bool>,
    pub grnr: Option<u64>,
    #[serde(default)]
    pub extra_fields: BTreeMap<String, Value>,
    pub cached: bool,
    #[serde(default)]
    pub cached_preset: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct TngSearchResponse {
    pub sim: String,
    pub snap: u32,
    pub count: u64,
    pub limit: usize,
    pub offset: usize,
    pub has_next: bool,
    pub has_prev: bool,
    pub results: Vec<TngSearchRow>,
    pub elapsed_ms: f64,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Deserialize)]
pub struct TngFetchCutoutRequest {
    pub sim: String,
    pub snap: u32,
    pub subhalo_id: u64,
    /// Preferred Wave 53B smart cutout profile (`cgm_minimal`, `mhd_metals`, `standard`, `gas_only`, `full`).
    #[serde(default)]
    pub cutout_profile: Option<String>,
    /// Legacy alias for `cutout_profile`.
    #[serde(default)]
    pub fields_preset: Option<String>,
    #[serde(default)]
    pub force_refresh: bool,
    #[serde(default = "default_true")]
    pub auto_open: bool,
    #[serde(default)]
    pub max_cells: Option<usize>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct TngFetchCutoutResponse {
    pub status: String,
    pub sim: String,
    pub snap: u32,
    pub subhalo_id: u64,
    pub fields_preset: String,
    pub cutout_path: String,
    pub meta: TngSubhaloMeta,
    pub cached: bool,
    pub bytes: u64,
    pub elapsed_ms: f64,
    pub auto_open: bool,
    pub max_cells: Option<usize>,
    pub has_mpb: bool,
}

#[derive(Debug, Deserialize)]
pub struct TngFetchTreeRequest {
    pub sim: String,
    pub snap: u32,
    pub subhalo_id: u64,
    #[serde(default)]
    pub force_refresh: bool,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct TngFetchTreeResponse {
    pub status: String,
    pub sim: String,
    pub snap: u32,
    pub subhalo_id: u64,
    pub mpb_path: String,
    pub cached: bool,
    pub bytes: u64,
    pub elapsed_ms: f64,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct TngVerifyKeyResponse {
    pub valid: bool,
    pub key_source: String,
    pub simulation_count: usize,
    pub sample_simulations: Vec<String>,
    pub status_code: u16,
    pub detail: String,
    pub elapsed_ms: f64,
}

const MAX_ERROR_BODY_BYTES: usize = 4096;

fn build_shared_no_redirect_client() -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent(format!("halosight/{}", cgs_core::ENGINE_VERSION))
        .redirect(reqwest::redirect::Policy::none())
        .dns_resolver(crate::security::global_ip_dns_resolver())
        .connect_timeout(Duration::from_secs(20))
        .build()
        .expect("failed to initialize shared TNG HTTP client")
}

/// Dedicated loopback-only no-redirect client (without `GlobalIpDnsResolver`), used exclusively
/// when `api_base` is explicitly configured to a loopback test origin and the target hop is loopback.
fn shared_loopback_no_redirect_client() -> &'static reqwest::Client {
    static LOOPBACK_CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    LOOPBACK_CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent(format!("halosight/{}", cgs_core::ENGINE_VERSION))
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            .connect_timeout(Duration::from_secs(20))
            .build()
            .expect("failed to initialize loopback TNG HTTP client")
    })
}

/// Logical cache-relative identifier for a cached cutout (never exposes raw host paths).
pub(crate) fn logical_cutout_path(sim: &str, snap: u32, subhalo_id: u64) -> String {
    format!("tng/{sim}/snap_{snap:03}/subhalo_{subhalo_id}/cutout.hdf5")
}

/// Logical cache-relative identifier for a cached SubLink MPB tree (never exposes raw host paths).
pub(crate) fn logical_mpb_path(sim: &str, snap: u32, subhalo_id: u64) -> String {
    format!("tng/{sim}/snap_{snap:03}/subhalo_{subhalo_id}/mpb.hdf5")
}

/// Resolve a logical TNG cutout identifier (`tng/<sim>/snap_<snap>/subhalo_<id>/cutout.hdf5`,
/// or `sub_<id>`) back to its validated on-disk path under `cache_root`.
pub(crate) fn resolve_logical_tng_cutout_path(
    cache_root: &Path,
    logical_path: &str,
) -> Option<PathBuf> {
    let trimmed = logical_path.trim().trim_start_matches("./");
    let mut parts = trimmed.split('/');
    let prefix = parts.next()?;
    let sim = parts.next()?;
    let snap_seg = parts.next()?;
    let sub_seg = parts.next()?;
    let filename = parts.next()?;
    if parts.next().is_some() || prefix != "tng" || filename != "cutout.hdf5" {
        return None;
    }
    let sim_info = validate_sim(sim).ok()?;
    let snap_str = snap_seg.strip_prefix("snap_")?;
    if snap_str.is_empty() || !snap_str.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let snap = validate_snap(snap_str.parse::<u32>().ok()?).ok()?;
    let sub_str = sub_seg
        .strip_prefix("subhalo_")
        .or_else(|| sub_seg.strip_prefix("sub_"))?;
    if sub_str.is_empty() || !sub_str.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let subhalo_id = validate_subhalo_id(sub_str.parse::<u64>().ok()?).ok()?;
    Some(subhalo_cache_dir(cache_root, sim_info.name, snap, subhalo_id).join("cutout.hdf5"))
}

enum UpstreamFailure {
    AuthError {
        status: StatusCode,
        message: String,
        hop: usize,
        host: String,
        detail: String,
    },
    NotFound(String),
    Network(String),
    UpstreamStatus(StatusCode, String),
}

impl UpstreamFailure {
    fn status_code(&self) -> u16 {
        match self {
            UpstreamFailure::AuthError { status, .. } => status.as_u16(),
            UpstreamFailure::NotFound(_) => StatusCode::NOT_FOUND.as_u16(),
            UpstreamFailure::Network(_) => StatusCode::SERVICE_UNAVAILABLE.as_u16(),
            UpstreamFailure::UpstreamStatus(code, _) => code.as_u16(),
        }
    }

    fn message(&self) -> &str {
        match self {
            UpstreamFailure::AuthError { message, .. } => message,
            UpstreamFailure::NotFound(msg) => msg,
            UpstreamFailure::Network(msg) => msg,
            UpstreamFailure::UpstreamStatus(_, msg) => msg,
        }
    }

    fn is_retryable_cutout_field_error(&self) -> bool {
        matches!(
            self,
            UpstreamFailure::NotFound(_)
                | UpstreamFailure::UpstreamStatus(StatusCode::BAD_REQUEST, _)
        )
    }

    fn is_hop_gt_zero_forbidden(&self) -> bool {
        matches!(
            self,
            UpstreamFailure::AuthError {
                status: StatusCode::FORBIDDEN,
                hop,
                ..
            } if *hop > 0
        )
    }

    fn is_transient_retryable(&self, retry_hop_gt_zero_403: bool) -> bool {
        match self {
            UpstreamFailure::Network(_) => true,
            UpstreamFailure::UpstreamStatus(code, _) => {
                matches!(code.as_u16(), 429 | 500 | 502 | 503 | 504)
            }
            UpstreamFailure::AuthError { status, hop, .. } => {
                retry_hop_gt_zero_403 && *hop > 0 && *status == StatusCode::FORBIDDEN
            }
            UpstreamFailure::NotFound(_) => false,
        }
    }

    fn error_category(&self) -> &'static str {
        match self {
            UpstreamFailure::AuthError { hop, .. } => {
                if *hop > 0 {
                    "cutout_worker_forbidden"
                } else {
                    "auth"
                }
            }
            UpstreamFailure::NotFound(_) => "not_found",
            UpstreamFailure::Network(_) => "network",
            UpstreamFailure::UpstreamStatus(code, _) => match code.as_u16() {
                400 => "invalid_cutout_query",
                429 => "rate_limited",
                500 | 502 | 503 | 504 => "upstream_timeout",
                _ => "upstream_error",
            },
        }
    }

    fn diagnostic_hint(&self) -> &'static str {
        match self {
            UpstreamFailure::AuthError { hop, .. } if *hop > 0 => {
                "The TNG redirect worker rejected the cutout request. Try 'CGM Minimal' to reduce cutout load or retry shortly."
            }
            UpstreamFailure::AuthError { .. } => {
                "Verify your API key at tng-project.org/users/profile/ using the Test Key button."
            }
            UpstreamFailure::NotFound(_) => {
                "Check that the Simulation, Snapshot (0-99), and Subhalo ID exist and that requested fields exist in this snapshot."
            }
            UpstreamFailure::Network(_) => {
                "Network or TLS timeout reaching tng-project.org. Check connectivity and retry."
            }
            UpstreamFailure::UpstreamStatus(code, _) => match code.as_u16() {
                400 => "Invalid or unavailable cutout field in query; switch to 'CGM Minimal' or 'Standard'.",
                429 | 500 | 502 | 503 | 504 => {
                    "Upstream EU mirror (data-eu.tng-project.org) timed out or is overloaded; switch to 'CGM Minimal' (~3x smaller than Full) and retry."
                }
                _ => "IllustrisTNG upstream service returned an unexpected status.",
            },
        }
    }

    fn with_exhausted_retry_context(self, attempts: usize, is_cutout: bool) -> Self {
        if attempts <= 1 {
            return self;
        }
        let hint = if is_cutout {
            "This is usually caused by IllustrisTNG cutout worker load or timeout on data-eu.tng-project.org — retry shortly or switch to 'CGM Minimal' / 'Gas Only' for massive halos."
        } else {
            "IllustrisTNG Web API is temporarily overloaded or timed out — please retry shortly."
        };
        match self {
            UpstreamFailure::UpstreamStatus(code, msg)
                if matches!(code.as_u16(), 429 | 500 | 502 | 503 | 504) =>
            {
                UpstreamFailure::UpstreamStatus(
                    code,
                    format!("{msg} (after {attempts} attempts). {hint}"),
                )
            }
            UpstreamFailure::Network(msg) => {
                UpstreamFailure::Network(format!("{msg} (after {attempts} attempts). {hint}"))
            }
            other => other,
        }
    }

    fn into_response(self) -> Response {
        let category = self.error_category();
        let hint = self.diagnostic_hint();
        match self {
            UpstreamFailure::AuthError { status, message, .. } => (
                status,
                Json(serde_json::json!({
                    "error": message,
                    "error_category": category,
                    "diagnostic_hint": hint
                })),
            )
                .into_response(),
            UpstreamFailure::NotFound(msg) => (
                StatusCode::NOT_FOUND,
                Json(serde_json::json!({
                    "error": msg,
                    "error_category": category,
                    "diagnostic_hint": hint
                })),
            )
                .into_response(),
            UpstreamFailure::Network(msg) => (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(serde_json::json!({
                    "error": msg,
                    "error_category": category,
                    "diagnostic_hint": hint
                })),
            )
                .into_response(),
            UpstreamFailure::UpstreamStatus(code, msg) => (
                code,
                Json(serde_json::json!({
                    "error": msg,
                    "error_category": category,
                    "diagnostic_hint": hint
                })),
            )
                .into_response(),
        }
    }
}

/// Parse a numeric `Retry-After` response header (seconds), capped at 30 s.
pub(crate) fn parse_retry_after_header(headers: &reqwest::header::HeaderMap) -> Option<Duration> {
    const MAX_RETRY_AFTER_MS: u64 = 30_000;
    let raw = headers.get(reqwest::header::RETRY_AFTER)?.to_str().ok()?.trim();
    if raw.is_empty() {
        return None;
    }
    let secs: f64 = raw.parse().ok()?;
    if !secs.is_finite() || secs < 0.0 {
        return None;
    }
    let ms = (secs * 1000.0).round().clamp(0.0, MAX_RETRY_AFTER_MS as f64) as u64;
    Some(Duration::from_millis(ms))
}

/// Read up to `MAX_ERROR_BODY_BYTES` from an upstream error response, parse JSON
/// `{"detail": "..."}` (or plain-text snippet), and scrub any accidental secret.
pub(crate) async fn read_upstream_error_detail(mut resp: reqwest::Response, api_key: Option<&str>) -> String {
    let mut buf: Vec<u8> = Vec::with_capacity(512);
    while buf.len() < MAX_ERROR_BODY_BYTES {
        match resp.chunk().await {
            Ok(Some(chunk)) => {
                let remaining = MAX_ERROR_BODY_BYTES - buf.len();
                let take = chunk.len().min(remaining);
                buf.extend_from_slice(&chunk[..take]);
                if chunk.len() >= remaining {
                    break;
                }
            }
            Ok(None) | Err(_) => break,
        }
    }

    if buf.is_empty() {
        return String::new();
    }

    let raw_detail = if let Ok(val) = serde_json::from_slice::<Value>(&buf) {
        if let Some(obj) = val.as_object() {
            ["detail", "error", "message"]
                .iter()
                .find_map(|k| {
                    obj.get(*k).and_then(|v| match v {
                        Value::String(s) if !s.trim().is_empty() => Some(s.trim().to_string()),
                        Value::Array(arr) => {
                            let joined: Vec<&str> = arr
                                .iter()
                                .filter_map(|item| item.as_str().map(str::trim))
                                .filter(|s| !s.is_empty())
                                .collect();
                            if joined.is_empty() {
                                None
                            } else {
                                Some(joined.join("; "))
                            }
                        }
                        _ => None,
                    })
                })
                .unwrap_or_default()
        } else if let Some(s) = val.as_str() {
            s.trim().to_string()
        } else {
            String::new()
        }
    } else {
        let text = String::from_utf8_lossy(&buf);
        let trimmed = text.trim();
        let lower = trimmed.to_ascii_lowercase();
        if lower.starts_with("<!doctype") || lower.starts_with("<html") {
            if let (Some(start), Some(end)) = (lower.find("<title>"), lower.find("</title>")) {
                let title_start = start + "<title>".len();
                if title_start < end && end <= trimmed.len() {
                    trimmed[title_start..end].trim().to_string()
                } else {
                    String::new()
                }
            } else {
                String::new()
            }
        } else {
            trimmed.to_string()
        }
    };

    let redacted = redact_secret(&raw_detail, api_key);
    let compact: String = redacted
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .filter(|c| !c.is_ascii_control())
        .take(300)
        .collect();
    compact
}

fn format_auth_error_message(
    status_u16: u16,
    host: &str,
    api_key_sent: bool,
    detail: &str,
) -> String {
    if !api_key_sent {
        return "No TNG API key sent. Paste your key from tng-project.org/users/profile/ (or set TNG_API_KEY on the server)."
            .to_string();
    }

    let base_msg = if detail.is_empty() {
        format!("IllustrisTNG API returned HTTP {status_u16} ({host}): Authentication or permission denied")
    } else {
        format!("IllustrisTNG API returned HTTP {status_u16} ({host}): {detail}")
    };

    let lower = detail.to_ascii_lowercase();
    if lower.contains("no valid user") || lower.contains("invalid") {
        format!(
            "{base_msg} — Verify your key at tng-project.org/users/profile/ (click Test Key to check for typos)."
        )
    } else if lower.contains("permission") || lower.contains("forbidden") || status_u16 == 403 {
        format!(
            "{base_msg} — Check that your tng-project.org account is approved and has access to this simulation."
        )
    } else {
        base_msg
    }
}

/// Decide whether `api-key` should be sent on the FIRST attempt for a request hop.
///
/// Matches official Python `requests.get(url, headers={"api-key": key})`:
/// - `hop == 0`: always sends `api-key` if present.
/// - `hop > 0`: sends `api-key` on the FIRST attempt whenever the target is
///   `https://*.tng-project.org` (including `data-eu.tng-project.org`) OR the
///   configured `allowed_base` origin.
/// - NEVER sends `api-key` to `*.mpcdf.mpg.de` or any non-TNG external host.
pub fn should_send_api_key_first(
    hop: usize,
    current: &reqwest::Url,
    allowed_base: &reqwest::Url,
    has_api_key: bool,
) -> bool {
    if !has_api_key {
        return false;
    }
    if hop == 0 {
        return true;
    }
    let host = current
        .host_str()
        .unwrap_or("")
        .to_ascii_lowercase();
    is_same_origin(current, allowed_base)
        || (current.scheme() == "https" && is_tng_project_host(&host))
}

/// Issue a GET request against the IllustrisTNG API, manually following up to
/// `MAX_REDIRECT_HOPS` redirects strictly within allowlisted TNG hosts
/// (`*.tng-project.org`, `*.mpcdf.mpg.de`, or the configured mock origin).
///
/// Auth redirect strategy (Wave 53B):
/// - `hop == 0`: always sends `api-key` if present.
/// - `hop > 0` on `https://*.tng-project.org` (e.g. `data-eu.tng-project.org`) or
///   `same_base_origin`: sends `api-key` on the FIRST attempt. If ANY `hop > 0`
///   redirect rejects with `401`/`403` when `api-key` was sent (regardless of
///   whether a `?token=` query parameter is present!), retries ONCE without `api-key`.
/// - Conversely, if `hop > 0` on an allowed `*.tng-project.org` / `same_base_origin`
///   host omitted `api-key` and returned `401`/`403`, retries ONCE with `api-key`.
/// - `hop > 0` on `*.mpcdf.mpg.de` or any non-TNG external host: NEVER sends `api-key`.
async fn tng_get_following_redirects(
    client: &reqwest::Client,
    initial_url: &str,
    base_url: &str,
    api_key: Option<&str>,
    timeout: Duration,
) -> Result<reqwest::Response, UpstreamFailure> {
    tng_get_following_redirects_inner(client, initial_url, base_url, api_key, timeout)
        .await
        .map_err(|(fail, _)| fail)
}

async fn tng_get_following_redirects_inner(
    client: &reqwest::Client,
    initial_url: &str,
    base_url: &str,
    api_key: Option<&str>,
    timeout: Duration,
) -> Result<reqwest::Response, (UpstreamFailure, Option<Duration>)> {
    let allowed_base = reqwest::Url::parse(base_url).map_err(|_| {
        (
            UpstreamFailure::Network("Invalid configured TNG API base URL".to_string()),
            None,
        )
    })?;
    let mut current = reqwest::Url::parse(initial_url).map_err(|_| {
        (
            UpstreamFailure::Network("Failed to construct TNG API URL".to_string()),
            None,
        )
    })?;

    for hop in 0..=MAX_REDIRECT_HOPS {
        let host = current
            .host_str()
            .unwrap_or("tng-project.org")
            .to_ascii_lowercase();
        let has_signed_token = url_has_signed_token(&current);
        let send_key_first =
            should_send_api_key_first(hop, &current, &allowed_base, api_key.is_some());
        let may_send_key_to_host = api_key.is_some()
            && (is_same_origin(&current, &allowed_base)
                || (current.scheme() == "https" && is_tng_project_host(&host)));

        let hop_client = if crate::security::is_loopback_url(&allowed_base)
            && crate::security::is_loopback_url(&current)
        {
            shared_loopback_no_redirect_client()
        } else {
            client
        };

        let send_request = |with_key: bool| {
            let mut req = hop_client.get(current.clone()).timeout(timeout);
            if with_key {
                if let Some(key) = api_key {
                    req = req.header("api-key", key);
                }
            }
            req.send()
        };

        let mut resp = send_request(send_key_first).await.map_err(|e| {
            let clean = redact_secret(&e.to_string(), api_key);
            (
                UpstreamFailure::Network(format!("IllustrisTNG Web API unreachable: {clean}")),
                None,
            )
        })?;

        let mut status = resp.status();
        if hop > 0
            && (status == reqwest::StatusCode::UNAUTHORIZED
                || status == reqwest::StatusCode::FORBIDDEN)
        {
            let initial_status = status.as_u16();
            if send_key_first {
                tracing::info!(
                    hop,
                    host = %host,
                    has_signed_token,
                    initial_status,
                    "TNG redirect hop rejected request with api-key; retrying once without api-key"
                );
                drop(resp);
                resp = send_request(false).await.map_err(|e| {
                    let clean = redact_secret(&e.to_string(), api_key);
                    (
                        UpstreamFailure::Network(format!("IllustrisTNG Web API unreachable: {clean}")),
                        None,
                    )
                })?;
                status = resp.status();
                let retry_succeeded = status.is_success() || status.is_redirection();
                tracing::info!(
                    hop,
                    host = %host,
                    retry_status = status.as_u16(),
                    retry_succeeded,
                    "TNG redirect retry without api-key finished"
                );
            } else if may_send_key_to_host {
                tracing::info!(
                    hop,
                    host = %host,
                    has_signed_token,
                    initial_status,
                    "TNG redirect hop rejected unauthenticated request; retrying once with api-key"
                );
                drop(resp);
                resp = send_request(true).await.map_err(|e| {
                    let clean = redact_secret(&e.to_string(), api_key);
                    (
                        UpstreamFailure::Network(format!("IllustrisTNG Web API unreachable: {clean}")),
                        None,
                    )
                })?;
                status = resp.status();
                let retry_succeeded = status.is_success() || status.is_redirection();
                tracing::info!(
                    hop,
                    host = %host,
                    retry_status = status.as_u16(),
                    retry_succeeded,
                    "TNG redirect retry with api-key finished"
                );
            }
        }

        if status.is_redirection() {
            let Some(loc_hdr) = resp
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
            else {
                return Err((
                    UpstreamFailure::UpstreamStatus(
                        StatusCode::BAD_GATEWAY,
                        "Upstream redirect missing Location header".to_string(),
                    ),
                    None,
                ));
            };
            current = validate_redirect_target(&current, loc_hdr, &allowed_base).map_err(|msg| {
                (
                    UpstreamFailure::UpstreamStatus(StatusCode::BAD_GATEWAY, msg),
                    None,
                )
            })?;
            continue;
        }

        if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
            let status_u16 = status.as_u16();
            let detail = read_upstream_error_detail(resp, api_key).await;
            tracing::warn!(
                status = status_u16,
                hop,
                host = %host,
                has_key = api_key.is_some(),
                detail = %detail,
                "IllustrisTNG API authentication/permission error"
            );
            let message = format_auth_error_message(status_u16, &host, api_key.is_some(), &detail);
            let axum_status = if api_key.is_none() {
                StatusCode::UNAUTHORIZED
            } else {
                StatusCode::from_u16(status_u16).unwrap_or(StatusCode::UNAUTHORIZED)
            };
            return Err((
                UpstreamFailure::AuthError {
                    status: axum_status,
                    message,
                    hop,
                    host,
                    detail,
                },
                None,
            ));
        }

        if status == reqwest::StatusCode::NOT_FOUND {
            let detail = read_upstream_error_detail(resp, api_key).await;
            let msg = if detail.is_empty() {
                "Subhalo or snapshot not found".to_string()
            } else {
                format!("Subhalo or snapshot not found ({host}): {detail}")
            };
            return Err((UpstreamFailure::NotFound(msg), None));
        }

        if !status.is_success() {
            let status_u16 = status.as_u16();
            let retry_after = if matches!(status_u16, 429 | 503) {
                parse_retry_after_header(resp.headers())
            } else {
                None
            };
            let detail = read_upstream_error_detail(resp, api_key).await;
            let code = StatusCode::from_u16(status_u16).unwrap_or(StatusCode::BAD_GATEWAY);
            let msg = if detail.is_empty() {
                format!("IllustrisTNG API returned HTTP {status_u16} ({host})")
            } else {
                format!("IllustrisTNG API returned HTTP {status_u16} ({host}): {detail}")
            };
            return Err((UpstreamFailure::UpstreamStatus(code, msg), retry_after));
        }

        return Ok(resp);
    }

    Err((
        UpstreamFailure::UpstreamStatus(
            StatusCode::BAD_GATEWAY,
            "Too many upstream redirects from IllustrisTNG API".to_string(),
        ),
        None,
    ))
}

/// Structured classification of upstream IllustrisTNG HTTP status codes
/// for actionable user diagnostics and retry/backoff decisions.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TngHttpErrorClassification {
    pub status: u16,
    pub category: &'static str,
    pub retryable: bool,
    pub user_message: &'static str,
    pub diagnostic_hint: &'static str,
}

/// Classify an upstream IllustrisTNG HTTP error status (including 403, 404, 503, 504)
/// into a deterministic category, retryability flag, and actionable user guidance.
pub fn classify_tng_http_status(
    status: StatusCode,
    hop: usize,
    is_cutout: bool,
) -> TngHttpErrorClassification {
    match status.as_u16() {
        401 => TngHttpErrorClassification {
            status: 401,
            category: "auth_unauthorized",
            retryable: false,
            user_message: "IllustrisTNG API rejected authentication (HTTP 401 Unauthorized).",
            diagnostic_hint: "Verify your TNG API key at tng-project.org/users/profile/ using Test Key or paste a fresh key.",
        },
        403 if hop > 0 => TngHttpErrorClassification {
            status: 403,
            category: "cutout_worker_forbidden",
            retryable: true,
            user_message: "IllustrisTNG redirect/data worker returned HTTP 403 Forbidden (possible signed-token expiry or worker rate limit).",
            diagnostic_hint: "Retry shortly or switch to 'CGM Minimal' to reduce cutout worker load.",
        },
        403 => TngHttpErrorClassification {
            status: 403,
            category: "auth_forbidden",
            retryable: false,
            user_message: "IllustrisTNG API denied access (HTTP 403 Forbidden).",
            diagnostic_hint: "Confirm your TNG API key is valid and authorized for this simulation at tng-project.org/users/profile/.",
        },
        404 => TngHttpErrorClassification {
            status: 404,
            category: "not_found",
            retryable: false,
            user_message: "Requested IllustrisTNG resource was not found (HTTP 404).",
            diagnostic_hint: "Check that the Simulation, Snapshot (0-99), Subhalo ID, and requested fields exist in this snapshot.",
        },
        429 => TngHttpErrorClassification {
            status: 429,
            category: "rate_limited",
            retryable: true,
            user_message: "IllustrisTNG API rate limit reached (HTTP 429 Too Many Requests).",
            diagnostic_hint: "Automatic backoff retry will re-attempt; reduce concurrent batch fetches if this persists.",
        },
        503 => TngHttpErrorClassification {
            status: 503,
            category: "service_unavailable",
            retryable: true,
            user_message: "IllustrisTNG upstream service is temporarily unavailable (HTTP 503).",
            diagnostic_hint: if is_cutout {
                "Retry shortly, switch to 'CGM Minimal' (~3x smaller than Full), or reopen a cached cutout from local SSD."
            } else {
                "IllustrisTNG Web API is temporarily overloaded or under maintenance; retry shortly."
            },
        },
        504 => TngHttpErrorClassification {
            status: 504,
            category: "gateway_timeout",
            retryable: true,
            user_message: "IllustrisTNG upstream gateway timed out (HTTP 504).",
            diagnostic_hint: if is_cutout {
                "Upstream EU mirror (data-eu.tng-project.org) timed out; switch to 'CGM Minimal' (~3x smaller than Full) and retry."
            } else {
                "Upstream TNG API gateway timed out; narrow your search filters or retry shortly."
            },
        },
        502 => TngHttpErrorClassification {
            status: 502,
            category: "bad_gateway",
            retryable: true,
            user_message: "IllustrisTNG upstream returned HTTP 502 Bad Gateway.",
            diagnostic_hint: "Transient upstream gateway error; retry shortly.",
        },
        500 => TngHttpErrorClassification {
            status: 500,
            category: "internal_server_error",
            retryable: true,
            user_message: "IllustrisTNG upstream server encountered an internal error (HTTP 500).",
            diagnostic_hint: "Transient upstream server error; automatic backoff retry will re-attempt or retry shortly.",
        },
        other => TngHttpErrorClassification {
            status: other,
            category: "upstream_error",
            retryable: false,
            user_message: "IllustrisTNG upstream service returned an unexpected HTTP error.",
            diagnostic_hint: "Check TNG API status and request parameters, then retry.",
        },
    }
}

fn backoff_duration_with_jitter(base_delay_ms: u64) -> Duration {
    if base_delay_ms == 0 {
        return Duration::from_millis(0);
    }
    let jitter_cap = (base_delay_ms / 5).min(250);
    let jitter = if jitter_cap >= 10 {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| u64::from(d.subsec_nanos()))
            .unwrap_or(0);
        nanos % (jitter_cap + 1)
    } else {
        0
    };
    Duration::from_millis(base_delay_ms.saturating_add(jitter))
}

/// Execute `tng_get_following_redirects` with automatic exponential backoff + jitter
/// retry restarting from `hop = 0` on transient upstream errors (`429`, `502`, `503`,
/// `504`, network resets, and optionally `hop > 0` HTTP `403` when `meta` already proved
/// the API key valid).
#[allow(clippy::too_many_arguments)]
async fn tng_get_with_retry(
    client: &reqwest::Client,
    initial_url: &str,
    base_url: &str,
    api_key: Option<&str>,
    timeout: Duration,
    retry_delays_ms: &[u64],
    retry_hop_gt_zero_403: bool,
    is_cutout: bool,
) -> Result<reqwest::Response, UpstreamFailure> {
    let total_attempts = 1 + retry_delays_ms.len();
    for attempt in 0..total_attempts {
        match tng_get_following_redirects_inner(client, initial_url, base_url, api_key, timeout)
            .await
        {
            Ok(resp) => return Ok(resp),
            Err((fail, retry_after)) => {
                let next_delay_ms = retry_delays_ms.get(attempt).copied();
                let Some(base_delay_ms) =
                    next_delay_ms.filter(|_| fail.is_transient_retryable(retry_hop_gt_zero_403))
                else {
                    return Err(fail.with_exhausted_retry_context(attempt + 1, is_cutout));
                };
                let delay = backoff_duration_with_jitter(base_delay_ms)
                    .max(retry_after.unwrap_or_default());
                tracing::warn!(
                    attempt = attempt + 1,
                    total_attempts,
                    status = fail.status_code(),
                    delay_ms = delay.as_millis() as u64,
                    "Transient IllustrisTNG upstream error; retrying from hop=0 after backoff"
                );
                if !delay.is_zero() {
                    tokio::time::sleep(delay).await;
                }
            }
        }
    }
    Err(UpstreamFailure::Network(
        "IllustrisTNG Web API request failed after retries".to_string(),
    ))
}

/// Stream a `reqwest::Response` directly into a sibling `.tmp` file and atomically
/// rename to `dest` so partial downloads never corrupt the SSD cache.
async fn stream_response_atomic(
    mut resp: reqwest::Response,
    dest: &Path,
    max_bytes: u64,
    api_key: Option<&str>,
) -> Result<u64, UpstreamFailure> {
    if let Some(content_len) = resp.content_length() {
        if content_len > max_bytes {
            return Err(UpstreamFailure::UpstreamStatus(
                StatusCode::PAYLOAD_TOO_LARGE,
                format!(
                    "Upstream TNG file Content-Length ({content_len} bytes) exceeds safety cap ({max_bytes} bytes)"
                ),
            ));
        }
    }

    if let Some(parent) = dest.parent() {
        tokio::fs::create_dir_all(parent).await.map_err(|_| {
            UpstreamFailure::UpstreamStatus(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Failed creating TNG cache directory".to_string(),
            )
        })?;
    }

    let seq = TNG_TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let fname = dest
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("download");
    let tmp_path = dest.with_file_name(format!(".{fname}.{}.{seq}.tmp", std::process::id()));

    let mut file = tokio::fs::File::create(&tmp_path).await.map_err(|_| {
        UpstreamFailure::UpstreamStatus(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Failed creating temporary TNG cache file".to_string(),
        )
    })?;

    let mut total: u64 = 0;
    let stream_res: Result<(), UpstreamFailure> = async {
        while let Some(chunk) = resp.chunk().await.map_err(|e| {
            let clean = redact_secret(&e.to_string(), api_key);
            UpstreamFailure::Network(format!("Download interrupted while streaming TNG file: {clean}"))
        })? {
            total = total.saturating_add(chunk.len() as u64);
            if total > max_bytes {
                return Err(UpstreamFailure::UpstreamStatus(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    format!("Downloaded TNG file exceeds safety cap ({max_bytes} bytes)"),
                ));
            }
            file.write_all(&chunk).await.map_err(|_| {
                UpstreamFailure::UpstreamStatus(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "Failed writing TNG cache file".to_string(),
                )
            })?;
        }
        file.flush().await.map_err(|_| {
            UpstreamFailure::UpstreamStatus(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Failed flushing TNG cache file".to_string(),
            )
        })?;
        Ok(())
    }
    .await;

    drop(file);

    if let Err(err) = stream_res {
        let _ = tokio::fs::remove_file(&tmp_path).await;
        return Err(err);
    }

    if total == 0 {
        let _ = tokio::fs::remove_file(&tmp_path).await;
        return Err(UpstreamFailure::UpstreamStatus(
            StatusCode::BAD_GATEWAY,
            "IllustrisTNG API returned an empty file".to_string(),
        ));
    }

    if tokio::fs::rename(&tmp_path, dest).await.is_err() {
        let _ = tokio::fs::remove_file(&tmp_path).await;
        return Err(UpstreamFailure::UpstreamStatus(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Failed committing TNG cache file atomically".to_string(),
        ));
    }

    Ok(total)
}

fn json_f64(obj: &serde_json::Map<String, Value>, key: &str) -> Option<f64> {
    obj.get(key).and_then(|v| match v {
        Value::Number(n) => n.as_f64().filter(|x| x.is_finite()),
        Value::String(s) => s.trim().parse::<f64>().ok().filter(|x| x.is_finite()),
        _ => None,
    })
}

fn json_u64(obj: &serde_json::Map<String, Value>, key: &str) -> Option<u64> {
    obj.get(key).and_then(|v| match v {
        Value::Number(n) => n.as_u64(),
        Value::String(s) => s.trim().parse::<u64>().ok(),
        _ => None,
    })
}

fn json_bool(obj: &serde_json::Map<String, Value>, key: &str) -> Option<bool> {
    obj.get(key).and_then(|v| match v {
        Value::Bool(b) => Some(*b),
        Value::Number(n) => n.as_i64().map(|i| i != 0),
        _ => None,
    })
}

fn snap_to_approx_redshift(snap: u32) -> Option<f64> {
    TNG_REDSHIFT_PRESETS
        .iter()
        .find(|p| p.snap == snap)
        .map(|p| p.redshift)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Hdf5PartTypes {
    pub has_gas: bool,
    pub has_dm: bool,
    pub has_lowres_dm: bool,
    pub has_stars: bool,
    pub has_bhs: bool,
}

fn read_u64_le_var(buf: &[u8], offset: usize, size: usize) -> Option<u64> {
    if offset.checked_add(size)? > buf.len() {
        return None;
    }
    match size {
        4 => Some(u32::from_le_bytes(buf[offset..offset + 4].try_into().ok()?) as u64),
        8 => Some(u64::from_le_bytes(buf[offset..offset + 8].try_into().ok()?)),
        _ => None,
    }
}

fn contains_bytes(haystack: &[u8], needle: &[u8]) -> bool {
    if needle.is_empty() || haystack.len() < needle.len() {
        return false;
    }
    haystack.windows(needle.len()).any(|w| w == needle)
}

/// Fast O(1) HDF5 root group probe for `PartType0` (Gas), `PartType1` (DM),
/// `PartType4` (Stars), and `PartType5` (BHs).
///
/// For standard HDF5 v0/v1 files (written by `h5py` / IllustrisTNG cutouts), reads
/// the Superblock Root Group Symbol Table Entry -> Local Heap directly in two tiny
/// seeks (`< 0.1 ms` regardless of file size). Falls back to bounded head+tail scan
/// for HDF5 v2/v3 files. Returns `None` for non-HDF5 or tiny mock test payloads.
pub fn inspect_hdf5_part_types(path: &Path) -> Option<Hdf5PartTypes> {
    const HDF5_MAGIC: &[u8; 8] = b"\x89HDF\r\n\x1a\n";
    let mut file = std::fs::File::open(path).ok()?;
    let file_len = file.metadata().ok()?.len();
    if file_len < 64 {
        return None;
    }

    let mut head = vec![0u8; (file_len as usize).min(256)];
    file.read_exact(&mut head).ok()?;
    if !head.starts_with(HDF5_MAGIC) {
        return None;
    }

    let sb_version = head[8];
    if sb_version == 0 || sb_version == 1 {
        let off_sz = head[13] as usize;
        let len_sz = head[14] as usize;
        if (off_sz == 4 || off_sz == 8) && (len_sz == 4 || len_sz == 8) {
            let ste_off = (if sb_version == 0 { 24 } else { 28 }) + 4 * off_sz;
            if ste_off + 2 * off_sz + 8 + 2 * off_sz <= head.len() {
                let cache_type =
                    u32::from_le_bytes(head[ste_off + 2 * off_sz..ste_off + 2 * off_sz + 4].try_into().ok()?);
                if cache_type == 1 {
                    let lheap_addr = read_u64_le_var(&head, ste_off + 2 * off_sz + 8 + off_sz, off_sz)?;
                    if lheap_addr < file_len && file.seek(SeekFrom::Start(lheap_addr)).is_ok() {
                        let mut lh = vec![0u8; 8 + 2 * len_sz + off_sz];
                        if file.read_exact(&mut lh).is_ok() && &lh[0..4] == b"HEAP" {
                            if let (Some(seg_sz), Some(seg_addr)) = (
                                read_u64_le_var(&lh, 8, len_sz),
                                read_u64_le_var(&lh, 8 + 2 * len_sz, off_sz),
                            ) {
                                let to_read = (seg_sz.min(65_536)) as usize;
                                if to_read > 0
                                    && seg_addr < file_len
                                    && file.seek(SeekFrom::Start(seg_addr)).is_ok()
                                {
                                    let mut seg = vec![0u8; to_read];
                                    if file.read_exact(&mut seg).is_ok() {
                                        let has_gas = contains_bytes(&seg, b"PartType0\0");
                                        let has_dm = contains_bytes(&seg, b"PartType1\0");
                                        let has_lowres_dm = contains_bytes(&seg, b"PartType2\0")
                                            || contains_bytes(&seg, b"PartType3\0");
                                        let has_stars = contains_bytes(&seg, b"PartType4\0");
                                        let has_bhs = contains_bytes(&seg, b"PartType5\0");
                                        let has_header = contains_bytes(&seg, b"Header\0");
                                        if has_header
                                            || has_gas
                                            || has_dm
                                            || has_lowres_dm
                                            || has_stars
                                            || has_bhs
                                        {
                                            return Some(Hdf5PartTypes {
                                                has_gas,
                                                has_dm,
                                                has_lowres_dm,
                                                has_stars,
                                                has_bhs,
                                            });
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // Fallback for HDF5 v2/v3 or custom layouts: bounded head + tail scan (<= 1 MiB)
    const SCAN_WIN: usize = 512 * 1024;
    let mut scan_buf = Vec::new();
    let _ = file.seek(SeekFrom::Start(0));
    if file_len <= (SCAN_WIN as u64) * 2 {
        let mut all = vec![0u8; file_len as usize];
        if file.read_exact(&mut all).is_ok() {
            scan_buf = all;
        }
    } else {
        let mut first = vec![0u8; SCAN_WIN];
        if file.read_exact(&mut first).is_ok() {
            scan_buf.extend_from_slice(&first);
        }
        if file.seek(SeekFrom::Start(file_len - SCAN_WIN as u64)).is_ok() {
            let mut last = vec![0u8; SCAN_WIN];
            if file.read_exact(&mut last).is_ok() {
                scan_buf.extend_from_slice(&last);
            }
        }
    }

    let has_gas = contains_bytes(&scan_buf, b"PartType0");
    let has_dm = contains_bytes(&scan_buf, b"PartType1");
    let has_lowres_dm =
        contains_bytes(&scan_buf, b"PartType2") || contains_bytes(&scan_buf, b"PartType3");
    let has_stars = contains_bytes(&scan_buf, b"PartType4");
    let has_bhs = contains_bytes(&scan_buf, b"PartType5");
    if has_gas || has_dm || has_lowres_dm || has_stars || has_bhs {
        Some(Hdf5PartTypes {
            has_gas,
            has_dm,
            has_lowres_dm,
            has_stars,
            has_bhs,
        })
    } else {
        None
    }
}

/// Exact field-superset partial order for hydrodynamic cutout presets.
///
/// Field sets:
/// - `fallback`: `gas=Coordinates,Masses,Density,InternalEnergy,Velocities` (+ basic stars) —
///   omits `ElectronAbundance`, `GFM_Metallicity`, `StarFormationRate`, `MagneticField`,
///   `NeutralHydrogenAbundance`, `GFM_Metals`, and `bhs`; never satisfies any named preset.
/// - `cgm_minimal`: 10 hydro/chemistry gas fields (including `NeutralHydrogenAbundance` and `GFM_Metals`).
/// - `gas_only`: 9 `cgm_minimal` fields without `GFM_Metals`, + `MagneticField`.
/// - `mhd_metals`: `cgm_minimal` + `MagneticField` (legacy cached `mhd_metals` cutouts lacked `NeutralHydrogenAbundance`, so `mhd_metals` conservatively does not satisfy `gas_only`).
/// - `standard`: `gas_only` + stars + BHs (lacks `GFM_Metals`).
/// - `full`: `gas=all`, `stars=all`, `bhs=all`, `dm=Coordinates,Velocities`.
fn hydro_preset_satisfies(cached_preset: &str, requested_preset: &str) -> bool {
    match requested_preset {
        "cgm_minimal" => matches!(cached_preset, "cgm_minimal" | "mhd_metals" | "full"),
        "gas_only" => matches!(cached_preset, "gas_only" | "standard" | "full"),
        "mhd_metals" => matches!(cached_preset, "mhd_metals" | "full"),
        "standard" => matches!(cached_preset, "standard" | "full"),
        "full" => cached_preset == "full",
        _ => false,
    }
}

/// Determine whether an existing cached `cutout.hdf5` satisfies the user's requested
/// `fields_preset`. Enforces the exact field-superset partial order across all presets,
/// rejects degraded `fallback` cutouts, distinguishes `-Dark` `full` (`dm=all`) from
/// `dark` (`dm=Coordinates,Velocities`), and prevents returning a stale cache hit missing
/// `PartType4` stars when `len_stars > 0`.
pub fn cache_satisfies_preset(
    sim_info: &TngSimulationInfo,
    requested_preset: &str,
    meta: Option<&TngSubhaloMeta>,
    hdf5_pt: Option<Hdf5PartTypes>,
) -> bool {
    let cached_preset = meta.and_then(|m| m.fields_preset.as_deref());

    if sim_info.is_dark {
        return match requested_preset {
            // `-Dark` `full` requests `dm=all`, whereas default/standard requests `dm=Coordinates,Velocities`.
            "full" => cached_preset == Some("full"),
            "cgm_minimal" | "gas_only" | "mhd_metals" | "standard" | "dark" => matches!(
                cached_preset,
                None | Some("dark")
                    | Some("cgm_minimal")
                    | Some("gas_only")
                    | Some("mhd_metals")
                    | Some("standard")
                    | Some("full")
            ),
            _ => false,
        };
    }

    let subhalo_has_zero_stars = meta.and_then(|m| m.len_stars) == Some(0);
    let cached_has_stars = hdf5_pt
        .map(|pt| pt.has_stars)
        .or_else(|| meta.and_then(|m| m.has_stars));
    let cached_has_dm = hdf5_pt
        .map(|pt| pt.has_dm)
        .or_else(|| meta.and_then(|m| m.has_dm));

    if let Some(cached) = cached_preset {
        if !hydro_preset_satisfies(cached, requested_preset) {
            return false;
        }
        // `cgm_minimal` caches written before #1628 (no recorded query) lack `GFM_Metals`.
        if cached == "cgm_minimal" && meta.is_some_and(|m| m.cutout_query.is_none()) {
            return false;
        }
        if matches!(requested_preset, "standard" | "full")
            && !subhalo_has_zero_stars
            && cached_has_stars == Some(false)
        {
            return false;
        }
        return true;
    }

    // Legacy cache entries without `fields_preset` recorded in `meta.json`.
    match requested_preset {
        "gas_only" => true,
        // Legacy `gas_only`/`standard` cutouts lacked `GFM_Metals`; only `full` (`has_dm`) had `gas=all`.
        "cgm_minimal" | "mhd_metals" => cached_has_dm == Some(true),
        "standard" => !(!subhalo_has_zero_stars && cached_has_stars == Some(false)),
        "full" => {
            if !subhalo_has_zero_stars && cached_has_stars == Some(false) {
                return false;
            }
            cached_has_dm != Some(false)
        }
        _ => false,
    }
}

fn infer_cached_preset(
    sim: &str,
    meta: Option<&TngSubhaloMeta>,
    hdf5_pt: Option<Hdf5PartTypes>,
) -> (Option<String>, Option<bool>, Option<bool>, Option<bool>) {
    let has_stars = hdf5_pt
        .map(|p| p.has_stars)
        .or_else(|| meta.and_then(|m| m.has_stars));
    let has_bhs = hdf5_pt
        .map(|p| p.has_bhs)
        .or_else(|| meta.and_then(|m| m.has_bhs));
    let has_dm = hdf5_pt
        .map(|p| p.has_dm)
        .or_else(|| meta.and_then(|m| m.has_dm));

    let preset = meta
        .and_then(|m| m.fields_preset.clone())
        .or_else(|| {
            if sim.ends_with("-Dark") {
                return Some("dark".to_string());
            }
            if let Some(pt) = hdf5_pt {
                if pt.has_dm {
                    return Some("full".to_string());
                }
                if !pt.has_stars && meta.and_then(|m| m.len_stars) != Some(0) {
                    return Some("gas_only".to_string());
                }
                return Some("standard".to_string());
            }
            None
        });
    (preset, has_stars, has_bhs, has_dm)
}

fn parse_subhalo_meta(sim: &str, snap: u32, subhalo_id: u64, raw: &Value) -> TngSubhaloMeta {
    let Some(obj) = raw.as_object() else {
        return TngSubhaloMeta {
            sim: sim.to_string(),
            snap,
            subhalo_id,
            redshift: snap_to_approx_redshift(snap),
            log_mstar: None,
            log_mtot: None,
            log_mgas: None,
            log_mbh: None,
            sfr: None,
            primary_flag: None,
            halfmassrad_stars_ckpc_h: None,
            len_gas: None,
            len_stars: None,
            len_dm: None,
            len_bhs: None,
            pos_ckpc_h: None,
            fields_preset: None,
            has_stars: None,
            has_bhs: None,
            has_dm: None,
            sha256_short: None,
            cutout_query: None,
        };
    };

    let log_mstar = json_f64(obj, "log_mstar")
        .or_else(|| json_f64(obj, "mass_stars").and_then(tng_mass_to_log_msun));
    let log_mtot = json_f64(obj, "mass_log_msun")
        .or_else(|| json_f64(obj, "mass").and_then(tng_mass_to_log_msun));
    let log_mgas = json_f64(obj, "log_mgas")
        .or_else(|| json_f64(obj, "mass_gas").and_then(tng_mass_to_log_msun));
    let log_mbh = json_f64(obj, "log_mbh")
        .or_else(|| json_f64(obj, "mass_bhs").and_then(tng_mass_to_log_msun))
        .or_else(|| json_f64(obj, "mass_bh").and_then(tng_mass_to_log_msun));
    let sfr = json_f64(obj, "sfr");
    let primary_flag = json_bool(obj, "primary_flag");
    let redshift = json_f64(obj, "redshift").or_else(|| snap_to_approx_redshift(snap));
    let halfmassrad_stars_ckpc_h = json_f64(obj, "halfmassrad_stars");
    let len_gas = json_u64(obj, "len_gas");
    let len_stars = json_u64(obj, "len_stars");
    let len_dm = json_u64(obj, "len_dm");
    let len_bhs = json_u64(obj, "len_bhs").or_else(|| json_u64(obj, "len_bh"));
    let pos_ckpc_h = match (
        json_f64(obj, "pos_x"),
        json_f64(obj, "pos_y"),
        json_f64(obj, "pos_z"),
    ) {
        (Some(x), Some(y), Some(z)) => Some([x, y, z]),
        _ => None,
    };

    TngSubhaloMeta {
        sim: sim.to_string(),
        snap,
        subhalo_id,
        redshift,
        log_mstar,
        log_mtot,
        log_mgas,
        log_mbh,
        sfr,
        primary_flag,
        halfmassrad_stars_ckpc_h,
        len_gas,
        len_stars,
        len_dm,
        len_bhs,
        pos_ckpc_h,
        fields_preset: None,
        has_stars: None,
        has_bhs: None,
        has_dm: None,
        sha256_short: None,
        cutout_query: None,
    }
}

/// Compute a fast deterministic 12-hex-char SHA-256 fingerprint for a cached cutout file.
/// Files `<= 4 MiB` are hashed in full; larger files hash `(first 512 KiB || last 512 KiB || exact byte size)`
/// so local cache inspection stays `< 5 ms` even for multi-GB TNG50 cutouts.
pub fn compute_file_sha256_short(path: &Path) -> Option<String> {
    const FULL_HASH_LIMIT: u64 = 4 * 1024 * 1024;
    const WINDOW_BYTES: usize = 512 * 1024;

    let mut file = std::fs::File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    if len == 0 {
        return None;
    }
    let mut buf = Vec::new();
    if len <= FULL_HASH_LIMIT {
        buf.resize(len as usize, 0);
        file.read_exact(&mut buf).ok()?;
    } else {
        let mut head = vec![0u8; WINDOW_BYTES];
        file.read_exact(&mut head).ok()?;
        buf.extend_from_slice(&head);
        file.seek(SeekFrom::Start(len - WINDOW_BYTES as u64)).ok()?;
        let mut tail = vec![0u8; WINDOW_BYTES];
        file.read_exact(&mut tail).ok()?;
        buf.extend_from_slice(&tail);
        buf.extend_from_slice(&len.to_le_bytes());
    }
    let full = cgs_core::derived_cache::sha256_hex(&buf);
    Some(full.chars().take(12).collect())
}

/// Enumerate all locally cached TNG cutouts under `<cache_root>/tng/<sim>/snap_<n>/sub_<id>/`.
pub fn enumerate_cached_cutouts(cache_root: &Path) -> Vec<CachedTngCutout> {
    let tng_root = cache_root.join("tng");
    let Ok(sim_dirs) = std::fs::read_dir(&tng_root) else {
        return Vec::new();
    };

    let mut found: Vec<(SystemTime, CachedTngCutout)> = Vec::new();

    for sim_entry in sim_dirs.flatten() {
        let sim_name = sim_entry.file_name().to_string_lossy().into_owned();
        if validate_sim(&sim_name).is_err() {
            continue;
        }
        let Ok(snap_dirs) = std::fs::read_dir(sim_entry.path()) else {
            continue;
        };
        for snap_entry in snap_dirs.flatten() {
            let snap_name = snap_entry.file_name().to_string_lossy().into_owned();
            let Some(snap_str) = snap_name.strip_prefix("snap_") else {
                continue;
            };
            let Ok(snap) = snap_str.parse::<u32>() else {
                continue;
            };
            if validate_snap(snap).is_err() {
                continue;
            }
            let Ok(sub_dirs) = std::fs::read_dir(snap_entry.path()) else {
                continue;
            };
            for sub_entry in sub_dirs.flatten() {
                let sub_name = sub_entry.file_name().to_string_lossy().into_owned();
                let Some(sub_str) = sub_name.strip_prefix("sub_") else {
                    continue;
                };
                let Ok(subhalo_id) = sub_str.parse::<u64>() else {
                    continue;
                };
                if validate_subhalo_id(subhalo_id).is_err() {
                    continue;
                }
                let dir = sub_entry.path();
                let cutout_path = dir.join("cutout.hdf5");
                let Ok(cutout_md) = std::fs::metadata(&cutout_path) else {
                    continue;
                };
                if !cutout_md.is_file() || cutout_md.len() == 0 {
                    continue;
                }
                let mpb_path_buf = dir.join("mpb.hdf5");
                let has_mpb = mpb_path_buf.is_file()
                    && std::fs::metadata(&mpb_path_buf)
                        .map(|m| m.len() > 0)
                        .unwrap_or(false);
                let meta: Option<TngSubhaloMeta> = std::fs::read(dir.join("meta.json"))
                    .ok()
                    .and_then(|bytes| serde_json::from_slice(&bytes).ok());
                let hdf5_pt = inspect_hdf5_part_types(&cutout_path);
                let (fields_preset, has_stars, has_bhs, has_dm) =
                    infer_cached_preset(&sim_name, meta.as_ref(), hdf5_pt);

                let modified = cutout_md.modified().unwrap_or(SystemTime::UNIX_EPOCH);
                let modified_unix_s = modified
                    .duration_since(UNIX_EPOCH)
                    .ok()
                    .map(|d| d.as_secs());
                let sha256_short = meta
                    .as_ref()
                    .and_then(|m| m.sha256_short.clone())
                    .or_else(|| compute_file_sha256_short(&cutout_path));
                found.push((
                    modified,
                    CachedTngCutout {
                        sim: sim_name.clone(),
                        snap,
                        subhalo_id,
                        path: logical_cutout_path(&sim_name, snap, subhalo_id),
                        size_bytes: cutout_md.len(),
                        has_mpb,
                        mpb_path: if has_mpb {
                            Some(logical_mpb_path(&sim_name, snap, subhalo_id))
                        } else {
                            None
                        },
                        fields_preset,
                        has_stars,
                        has_bhs,
                        has_dm,
                        sha256_short,
                        modified_unix_s,
                        meta,
                    },
                ));
            }
        }
    }

    found.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| a.1.sim.cmp(&b.1.sim))
            .then_with(|| b.1.snap.cmp(&a.1.snap))
            .then_with(|| a.1.subhalo_id.cmp(&b.1.subhalo_id))
    });
    found.into_iter().map(|(_, item)| item).collect()
}

/// `GET /api/tng/search-fields`
/// Returns the comprehensive, strictly allowlisted catalog of official IllustrisTNG
/// Subfind queryable fields grouped into 6 science categories.
pub async fn tng_search_fields_handler() -> Json<TngSearchFieldsResponse> {
    Json(TngSearchFieldsResponse {
        categories: TNG_SEARCH_CATEGORIES,
        fields: TNG_SEARCH_FIELDS,
    })
}

/// `GET /api/tng/simulations`
/// Returns supported IllustrisTNG simulations, redshift presets, server key presence
/// (boolean only — never the key itself), search field catalog, and locally cached cutouts.
pub async fn tng_simulations_handler(State(state): State<AppState>) -> Json<TngSimulationsResponse> {
    let cache_root = state.cache.root().to_path_buf();
    let cached_cutouts = tokio::task::spawn_blocking(move || enumerate_cached_cutouts(&cache_root))
        .await
        .unwrap_or_default();

    Json(TngSimulationsResponse {
        simulations: SUPPORTED_TNG_SIMULATIONS,
        redshift_presets: TNG_REDSHIFT_PRESETS,
        cosmology: TNG_COSMOLOGY,
        has_server_key: state.tng_api.has_server_key(),
        cached_cutouts,
        search_categories: TNG_SEARCH_CATEGORIES,
        search_fields: TNG_SEARCH_FIELDS,
    })
}

/// `POST /api/tng/verify-key`
/// Live-verifies the resolved IllustrisTNG API key (`X-TNG-API-Key` or server `TNG_API_KEY`)
/// against `GET {base}/` and returns accessible simulation counts and exact upstream diagnostics.
/// NEVER echoes the API key in the response.
pub async fn tng_verify_key_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Response {
    let t0 = Instant::now();
    let (api_key, key_source) = resolve_api_key_with_source(&headers, &state.tng_api);

    // If the user explicitly passed a non-empty header that failed sanitization, report it clearly.
    if key_source != "session" && has_nonempty_session_key_header(&headers) {
        return (
            StatusCode::OK,
            Json(TngVerifyKeyResponse {
                valid: false,
                key_source: "session".to_string(),
                simulation_count: 0,
                sample_simulations: Vec::new(),
                status_code: StatusCode::BAD_REQUEST.as_u16(),
                detail: "API key contains invalid characters. Paste the raw key from tng-project.org/users/profile/."
                    .to_string(),
                elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
            }),
        )
            .into_response();
    }

    let Some(resolved_key) = api_key else {
        return (
            StatusCode::OK,
            Json(TngVerifyKeyResponse {
                valid: false,
                key_source: "none".to_string(),
                simulation_count: 0,
                sample_simulations: Vec::new(),
                status_code: StatusCode::UNAUTHORIZED.as_u16(),
                detail: "No TNG API key sent. Paste your key from tng-project.org/users/profile/ (or set TNG_API_KEY on the server)."
                    .to_string(),
                elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
            }),
        )
            .into_response();
    };

    let base = &state.tng_api.api_base;
    let verify_url = format!("{}/", base.trim_end_matches('/'));
    let resp = match tng_get_following_redirects(
        &state.tng_api.http_client,
        &verify_url,
        base,
        Some(&resolved_key),
        state.tng_api.request_timeout,
    )
    .await
    {
        Ok(r) => r,
        Err(fail) => {
            let detail = redact_secret(fail.message(), Some(&resolved_key));
            return (
                StatusCode::OK,
                Json(TngVerifyKeyResponse {
                    valid: false,
                    key_source: key_source.to_string(),
                    simulation_count: 0,
                    sample_simulations: Vec::new(),
                    status_code: fail.status_code(),
                    detail,
                    elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
                }),
            )
                .into_response();
        }
    };

    let status_u16 = resp.status().as_u16();
    let bytes = match crate::bounded_http::read_bounded_bytes(
        resp,
        state.tng_api.max_metadata_bytes,
    )
    .await
    {
        Ok(b) => b,
        Err(e @ crate::bounded_http::BoundedReadError::TooLarge { .. }) => {
            return (
                StatusCode::OK,
                Json(TngVerifyKeyResponse {
                    valid: false,
                    key_source: key_source.to_string(),
                    simulation_count: 0,
                    sample_simulations: Vec::new(),
                    status_code: StatusCode::BAD_GATEWAY.as_u16(),
                    detail: format!("IllustrisTNG API verification response exceeded size limit: {e}"),
                    elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
                }),
            )
                .into_response();
        }
        Err(e) => {
            let clean = redact_secret(&e.to_string(), Some(&resolved_key));
            return (
                StatusCode::OK,
                Json(TngVerifyKeyResponse {
                    valid: false,
                    key_source: key_source.to_string(),
                    simulation_count: 0,
                    sample_simulations: Vec::new(),
                    status_code: StatusCode::SERVICE_UNAVAILABLE.as_u16(),
                    detail: format!("Failed reading TNG API verification response: {clean}"),
                    elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
                }),
            )
                .into_response();
        }
    };

    let payload: Value = match serde_json::from_slice(&bytes) {
        Ok(v) => v,
        Err(_) => {
            return (
                StatusCode::OK,
                Json(TngVerifyKeyResponse {
                    valid: false,
                    key_source: key_source.to_string(),
                    simulation_count: 0,
                    sample_simulations: Vec::new(),
                    status_code: StatusCode::BAD_GATEWAY.as_u16(),
                    detail: "IllustrisTNG API returned non-JSON payload while verifying key"
                        .to_string(),
                    elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
                }),
            )
                .into_response();
        }
    };

    let sims_arr = payload
        .get("simulations")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let simulation_count = sims_arr.len();
    let sample_simulations: Vec<String> = sims_arr
        .iter()
        .filter_map(|item| {
            item.get("name")
                .and_then(Value::as_str)
                .or_else(|| item.as_str())
                .map(|s| s.to_string())
        })
        .take(6)
        .collect();

    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
    let sim_word = if simulation_count == 1 {
        "simulation"
    } else {
        "simulations"
    };
    let detail = format!("Key valid ({simulation_count} TNG {sim_word} accessible)");

    tracing::info!(
        key_source,
        simulation_count,
        elapsed_ms,
        "IllustrisTNG API key verified successfully"
    );

    (
        StatusCode::OK,
        Json(TngVerifyKeyResponse {
            valid: true,
            key_source: key_source.to_string(),
            simulation_count,
            sample_simulations,
            status_code: status_u16,
            detail,
            elapsed_ms,
        }),
    )
        .into_response()
}

/// Build the IllustrisTNG search query string from validated multi-category filters
/// and legacy shorthand fields (`log_mstar_min/max`, `sfr_min/max`, `log_mbh_min`, `primary_only`).
pub fn build_search_query_pairs(req: &TngSearchRequest) -> Result<Vec<(String, String)>, String> {
    let limit = req.limit.unwrap_or(20).clamp(1, 50);
    let offset = req.offset.unwrap_or(0);
    if offset > 1_000_000 {
        return Err("offset must be <= 1,000,000".to_string());
    }
    let order_by = validate_order_by(req.order_by.as_deref())?;

    if req.filters.len() > MAX_SEARCH_FILTERS {
        return Err(format!(
            "Too many search filters (max {MAX_SEARCH_FILTERS})"
        ));
    }

    let mut pairs = vec![
        ("limit".to_string(), limit.to_string()),
        ("order_by".to_string(), order_by),
    ];
    if offset > 0 {
        pairs.push(("offset".to_string(), offset.to_string()));
    }

    let mut seen_fields = std::collections::HashSet::<&'static str>::new();

    for f in &req.filters {
        let field_trimmed = f.field.trim();
        let spec = lookup_search_field(field_trimmed).ok_or_else(|| {
            format!(
                "Unsupported TNG search field '{}'{}",
                field_trimmed.chars().take(40).collect::<String>(),
                if field_trimmed == "bhmass" {
                    " (SubhaloBHMass is not queryable on the TNG Web API; use mass_bhs)"
                } else {
                    ""
                }
            )
        })?;
        seen_fields.insert(spec.key);
        let upstream_key = upstream_search_field_key(spec.key);

        if let (Some(lo), Some(hi)) = (f.min, f.max) {
            if !lo.is_finite() || !hi.is_finite() {
                return Err(format!("{} bounds must be finite numbers", spec.key));
            }
            if lo > hi {
                return Err(format!("{} min ({lo}) must be <= max ({hi})", spec.key));
            }
        }

        match spec.value_kind {
            "log_mass" => {
                if let Some(lo) = f.min {
                    if !lo.is_finite() || !(spec.valid_min..=spec.valid_max).contains(&lo) {
                        return Err(format!(
                            "{} min must be between {} and {} log10(M/Msun)",
                            spec.key, spec.valid_min, spec.valid_max
                        ));
                    }
                    pairs.push((
                        format!("{upstream_key}__gt"),
                        format!("{:.6e}", log_msun_to_tng_mass(lo)),
                    ));
                }
                if let Some(hi) = f.max {
                    if !hi.is_finite() || !(spec.valid_min..=spec.valid_max).contains(&hi) {
                        return Err(format!(
                            "{} max must be between {} and {} log10(M/Msun)",
                            spec.key, spec.valid_min, spec.valid_max
                        ));
                    }
                    pairs.push((
                        format!("{upstream_key}__lt"),
                        format!("{:.6e}", log_msun_to_tng_mass(hi)),
                    ));
                }
                if let Some(eq_raw) = f.eq.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    let v = eq_raw
                        .parse::<f64>()
                        .map_err(|_| format!("{} eq must be a numeric log10(M/Msun) value", spec.key))?;
                    if !v.is_finite() || !(spec.valid_min..=spec.valid_max).contains(&v) {
                        return Err(format!(
                            "{} eq must be between {} and {}",
                            spec.key, spec.valid_min, spec.valid_max
                        ));
                    }
                    pairs.push((
                        upstream_key.to_string(),
                        format!("{:.6e}", log_msun_to_tng_mass(v)),
                    ));
                }
            }
            "bool" => {
                let flag_val = if let Some(eq_raw) =
                    f.eq.as_deref().map(str::trim).filter(|s| !s.is_empty())
                {
                    match eq_raw.to_ascii_lowercase().as_str() {
                        "1" | "true" | "yes" => Some("1"),
                        "0" | "false" | "no" => Some("0"),
                        _ => {
                            return Err(format!(
                                "{} must be '1'/'0' or 'true'/'false'",
                                spec.key
                            ));
                        }
                    }
                } else if let Some(v) = f.min.or(f.max) {
                    if !v.is_finite() || (v != 0.0 && v != 1.0) {
                        return Err(format!("{} must be 0 or 1", spec.key));
                    }
                    Some(if v == 1.0 { "1" } else { "0" })
                } else {
                    None
                };
                if let Some(fv) = flag_val {
                    pairs.push((spec.key.to_string(), fv.to_string()));
                }
            }
            "int" => {
                if let Some(lo) = f.min {
                    if !lo.is_finite() || lo < spec.valid_min || lo > spec.valid_max {
                        return Err(format!(
                            "{} min must be between {} and {}",
                            spec.key, spec.valid_min, spec.valid_max
                        ));
                    }
                    pairs.push((format!("{}__gte", spec.key), format!("{}", lo.round() as i64)));
                }
                if let Some(hi) = f.max {
                    if !hi.is_finite() || hi < spec.valid_min || hi > spec.valid_max {
                        return Err(format!(
                            "{} max must be between {} and {}",
                            spec.key, spec.valid_min, spec.valid_max
                        ));
                    }
                    pairs.push((format!("{}__lte", spec.key), format!("{}", hi.round() as i64)));
                }
                if let Some(eq_raw) = f.eq.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    let v = eq_raw
                        .parse::<i64>()
                        .map_err(|_| format!("{} eq must be an integer", spec.key))?;
                    if (v as f64) < spec.valid_min || (v as f64) > spec.valid_max {
                        return Err(format!("{} eq exceeds allowed range", spec.key));
                    }
                    pairs.push((spec.key.to_string(), v.to_string()));
                }
            }
            _ => {
                // "float"
                if let Some(lo) = f.min {
                    if !lo.is_finite() || !(spec.valid_min..=spec.valid_max).contains(&lo) {
                        return Err(format!(
                            "{} min must be between {} and {}",
                            spec.key, spec.valid_min, spec.valid_max
                        ));
                    }
                    pairs.push((format!("{}__gt", spec.key), format!("{lo:.6}")));
                }
                if let Some(hi) = f.max {
                    if !hi.is_finite() || !(spec.valid_min..=spec.valid_max).contains(&hi) {
                        return Err(format!(
                            "{} max must be between {} and {}",
                            spec.key, spec.valid_min, spec.valid_max
                        ));
                    }
                    pairs.push((format!("{}__lt", spec.key), format!("{hi:.6}")));
                }
                if let Some(eq_raw) = f.eq.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    let v = eq_raw
                        .parse::<f64>()
                        .map_err(|_| format!("{} eq must be a finite number", spec.key))?;
                    if !v.is_finite() || !(spec.valid_min..=spec.valid_max).contains(&v) {
                        return Err(format!(
                            "{} eq must be between {} and {}",
                            spec.key, spec.valid_min, spec.valid_max
                        ));
                    }
                    pairs.push((spec.key.to_string(), format!("{v:.6}")));
                }
            }
        }
    }

    // Backwards-compatible legacy shorthand filters (when not already supplied in `req.filters`)
    if !seen_fields.contains("mass_stars") {
        if let Some(v) = req.log_mstar_min {
            if !v.is_finite() || !(4.0..=14.0).contains(&v) {
                return Err("log_mstar_min must be a finite value between 4.0 and 14.0".to_string());
            }
            pairs.push((
                "mass_stars__gt".to_string(),
                format!("{:.6e}", log_msun_to_tng_mass(v)),
            ));
        }
        if let Some(v) = req.log_mstar_max {
            if !v.is_finite() || !(4.0..=14.0).contains(&v) {
                return Err("log_mstar_max must be a finite value between 4.0 and 14.0".to_string());
            }
            pairs.push((
                "mass_stars__lt".to_string(),
                format!("{:.6e}", log_msun_to_tng_mass(v)),
            ));
        }
        if let (Some(lo), Some(hi)) = (req.log_mstar_min, req.log_mstar_max) {
            if lo > hi {
                return Err("log_mstar_min must be <= log_mstar_max".to_string());
            }
        }
    }
    if !seen_fields.contains("sfr") {
        if let Some(v) = req.sfr_min {
            if !v.is_finite() || v < 0.0 || v > 1e5 {
                return Err("sfr_min must be a finite non-negative value".to_string());
            }
            pairs.push(("sfr__gt".to_string(), format!("{v:.6}")));
        }
        if let Some(v) = req.sfr_max {
            if !v.is_finite() || v < 0.0 || v > 1e5 {
                return Err("sfr_max must be a finite non-negative value".to_string());
            }
            pairs.push(("sfr__lt".to_string(), format!("{v:.6}")));
        }
        if let (Some(lo), Some(hi)) = (req.sfr_min, req.sfr_max) {
            if lo > hi {
                return Err("sfr_min must be <= sfr_max".to_string());
            }
        }
    }
    if !seen_fields.contains("mass_bhs") {
        if let Some(v) = req.log_mbh_min {
            if !v.is_finite() || !(4.0..=12.0).contains(&v) {
                return Err("log_mbh_min must be a finite value between 4.0 and 12.0".to_string());
            }
            pairs.push((
                "mass_bhs__gt".to_string(),
                format!("{:.6e}", log_msun_to_tng_mass(v)),
            ));
        }
    }
    if !seen_fields.contains("primary_flag") && req.primary_only == Some(true) {
        pairs.push(("primary_flag".to_string(), "1".to_string()));
    }

    Ok(pairs)
}

/// `POST /api/tng/search`
/// Queries `/api/{sim}/snapshots/{snap}/subhalos/?...` with physical-to-TNG unit
/// conversion across all allowlisted Subfind categories and returns rich normalized
/// subhalo rows annotated with local SSD cache status and pagination metadata.
pub async fn tng_search_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<TngSearchRequest>,
) -> Response {
    let t0 = Instant::now();
    let sim_info = match validate_sim(&req.sim) {
        Ok(s) => s,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
                .into_response();
        }
    };
    let snap = match validate_snap(req.snap) {
        Ok(n) => n,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
                .into_response();
        }
    };
    let query_pairs = match build_search_query_pairs(&req) {
        Ok(p) => p,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
                .into_response();
        }
    };
    let limit = req.limit.unwrap_or(20).clamp(1, 50);
    let offset = req.offset.unwrap_or(0);

    let base = &state.tng_api.api_base;
    let mut url = match reqwest::Url::parse(&format!(
        "{base}/{}/snapshots/{snap}/subhalos/",
        sim_info.name
    )) {
        Ok(u) => u,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": "Failed to build IllustrisTNG search URL" })),
            )
                .into_response();
        }
    };
    {
        let mut qp = url.query_pairs_mut();
        for (k, v) in &query_pairs {
            qp.append_pair(k, v);
        }
    }

    let api_key = resolve_api_key(&headers, &state.tng_api);

    let resp = match tng_get_with_retry(
        &state.tng_api.http_client,
        url.as_str(),
        base,
        api_key.as_deref(),
        state.tng_api.request_timeout,
        &state.tng_api.retry_delays_ms,
        false,
        false,
    )
    .await
    {
        Ok(r) => r,
        Err(fail) => return fail.into_response(),
    };

    let bytes = match crate::bounded_http::read_bounded_bytes(
        resp,
        state.tng_api.max_metadata_bytes,
    )
    .await
    {
        Ok(b) => b,
        Err(e @ crate::bounded_http::BoundedReadError::TooLarge { .. }) => {
            return (
                StatusCode::BAD_GATEWAY,
                Json(serde_json::json!({
                    "error": format!("IllustrisTNG search response exceeded size limit: {e}")
                })),
            )
                .into_response();
        }
        Err(e) => {
            let clean = redact_secret(&e.to_string(), api_key.as_deref());
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(serde_json::json!({ "error": format!("Failed reading TNG search response: {clean}") })),
            )
                .into_response();
        }
    };

    let payload: Value = match serde_json::from_slice(&bytes) {
        Ok(v) => v,
        Err(_) => {
            return (
                StatusCode::BAD_GATEWAY,
                Json(serde_json::json!({ "error": "IllustrisTNG API returned non-JSON search payload" })),
            )
                .into_response();
        }
    };

    let count = payload
        .get("count")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let raw_results = payload
        .get("results")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let requested_filter_keys: Vec<&'static str> = req
        .filters
        .iter()
        .filter_map(|f| lookup_search_field(f.field.trim()).map(|s| s.key))
        .collect();

    let cache_root = state.cache.root().to_path_buf();
    let sim_name = sim_info.name;
    let rows = tokio::task::spawn_blocking(move || {
        let mut rows = Vec::with_capacity(raw_results.len());
        for item in raw_results {
            let Some(obj) = item.as_object() else {
                continue;
            };
            let Some(id) = json_u64(obj, "id") else {
                continue;
            };
            let dir = subhalo_cache_dir(&cache_root, sim_name, snap, id);
            let cutout = dir.join("cutout.hdf5");
            let cached = cutout.is_file()
                && std::fs::metadata(&cutout)
                    .map(|m| m.len() > 0)
                    .unwrap_or(false);

            let cached_meta: Option<TngSubhaloMeta> = if cached {
                std::fs::read(dir.join("meta.json"))
                    .ok()
                    .and_then(|b| serde_json::from_slice(&b).ok())
            } else {
                None
            };
            let cached_preset = if cached {
                infer_cached_preset(
                    sim_name,
                    cached_meta.as_ref(),
                    inspect_hdf5_part_types(&cutout),
                )
                .0
            } else {
                None
            };

            let log_mstar = json_f64(obj, "log_mstar")
                .or_else(|| json_f64(obj, "mass_stars").and_then(tng_mass_to_log_msun))
                .or_else(|| cached_meta.as_ref().and_then(|m| m.log_mstar));
            let mass_log_msun = json_f64(obj, "mass_log_msun")
                .or_else(|| json_f64(obj, "mass").and_then(tng_mass_to_log_msun))
                .or_else(|| cached_meta.as_ref().and_then(|m| m.log_mtot));
            let sfr = json_f64(obj, "sfr").or_else(|| cached_meta.as_ref().and_then(|m| m.sfr));
            let log_mbh = json_f64(obj, "log_mbh")
                .or_else(|| json_f64(obj, "mass_bhs").and_then(tng_mass_to_log_msun))
                .or_else(|| json_f64(obj, "bhmass").and_then(tng_mass_to_log_msun))
                .or_else(|| json_f64(obj, "mass_bh").and_then(tng_mass_to_log_msun))
                .or_else(|| cached_meta.as_ref().and_then(|m| m.log_mbh));
            let mass_gas_tng = json_f64(obj, "mass_gas");
            let mass_gas = mass_gas_tng.and_then(tng_mass_to_msun);
            let log_mgas = json_f64(obj, "log_mgas")
                .or_else(|| mass_gas_tng.and_then(tng_mass_to_log_msun))
                .or_else(|| cached_meta.as_ref().and_then(|m| m.log_mgas));
            let halfmassrad_stars = json_f64(obj, "halfmassrad_stars")
                .or_else(|| cached_meta.as_ref().and_then(|m| m.halfmassrad_stars_ckpc_h));
            let vmax = json_f64(obj, "vmax");
            let veldisp = json_f64(obj, "veldisp");
            let gasmetallicity = json_f64(obj, "gasmetallicity");
            let starmetallicity = json_f64(obj, "starmetallicity");
            let len_gas = json_u64(obj, "len_gas")
                .or_else(|| cached_meta.as_ref().and_then(|m| m.len_gas));
            let len_stars = json_u64(obj, "len_stars")
                .or_else(|| cached_meta.as_ref().and_then(|m| m.len_stars));
            let primary_flag = json_bool(obj, "primary_flag")
                .or_else(|| cached_meta.as_ref().and_then(|m| m.primary_flag));
            let grnr = json_u64(obj, "grnr");

            // Collect values for any filtered fields (or extra allowlisted fields present in the row)
            let mut extra_fields = BTreeMap::<String, Value>::new();
            for spec in TNG_SEARCH_FIELDS {
                let is_requested = requested_filter_keys.contains(&spec.key);
                if spec.key == "mass_log_msun" {
                    if obj.contains_key("mass_log_msun") || is_requested {
                        if let Some(log_v) = mass_log_msun {
                            extra_fields.insert(spec.key.to_string(), serde_json::json!(log_v));
                        }
                    }
                    continue;
                }
                if !obj.contains_key(spec.key) && !is_requested {
                    continue;
                }
                if let Some(raw_val) = obj.get(spec.key) {
                    if spec.value_kind == "log_mass" {
                        if let Some(log_v) = raw_val.as_f64().and_then(tng_mass_to_log_msun) {
                            extra_fields.insert(spec.key.to_string(), serde_json::json!(log_v));
                        }
                    } else if !raw_val.is_null() {
                        extra_fields.insert(spec.key.to_string(), raw_val.clone());
                    }
                }
            }

            rows.push(TngSearchRow {
                id,
                sim: sim_name.to_string(),
                snap,
                log_mstar,
                log_mtot: mass_log_msun,
                mass_log_msun,
                sfr,
                log_mbh,
                mass_gas,
                log_mgas,
                halfmassrad_stars,
                vmax,
                veldisp,
                gasmetallicity,
                starmetallicity,
                len_gas,
                len_stars,
                primary_flag,
                grnr,
                extra_fields,
                cached,
                cached_preset,
            });
        }
        rows
    })
    .await
    .unwrap_or_default();

    let total_count = count.max(rows.len() as u64);
    let has_prev = offset > 0;
    let has_next = (offset as u64).saturating_add(rows.len() as u64) < total_count;

    tracing::info!(
        sim = sim_info.name,
        snap,
        results = rows.len(),
        filters = req.filters.len(),
        offset,
        elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0,
        "TNG Web API search completed"
    );

    (
        StatusCode::OK,
        Json(TngSearchResponse {
            sim: sim_info.name.to_string(),
            snap,
            count: total_count,
            limit,
            offset,
            has_next,
            has_prev,
            results: rows,
            elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
        }),
    )
        .into_response()
}

/// Assemble an optimal cutout query string conditioned on subhalo particle presence.
/// Omits `&bhs=...` when `meta.len_bhs == Some(0)` and `&stars=...` when `meta.len_stars == Some(0)`
/// so high-z or low-mass subhalos never trigger upstream cutout errors on absent particle groups.
pub fn build_effective_cutout_query(
    sim_info: &TngSimulationInfo,
    preset_name: &str,
    meta: &TngSubhaloMeta,
) -> String {
    if sim_info.is_dark {
        return match preset_name {
            "full" => "dm=all".to_string(),
            _ => CUTOUT_QUERY_DARK.to_string(),
        };
    }

    match preset_name {
        "cgm_minimal" => CUTOUT_QUERY_CGM_MINIMAL.to_string(),
        "mhd_metals" => CUTOUT_QUERY_MHD_METALS.to_string(),
        "gas_only" => CUTOUT_QUERY_GAS_ONLY.to_string(),
        "full" => {
            let mut parts: Vec<&str> = Vec::with_capacity(4);
            if meta.len_gas != Some(0) {
                parts.push("gas=all");
            }
            if meta.len_stars != Some(0) {
                parts.push("stars=all");
            }
            if meta.len_bhs != Some(0) {
                parts.push("bhs=all");
            }
            if meta.len_dm != Some(0) {
                parts.push("dm=Coordinates,Velocities");
            }
            if parts.is_empty() {
                CUTOUT_QUERY_FULL.to_string()
            } else {
                parts.join("&")
            }
        }
        _ => {
            // "standard"
            let mut parts: Vec<&str> = Vec::with_capacity(3);
            if meta.len_gas != Some(0) {
                parts.push(CUTOUT_QUERY_GAS_ONLY);
            }
            if meta.len_stars != Some(0) {
                parts.push(CUTOUT_QUERY_STARS_STANDARD);
            }
            if meta.len_bhs != Some(0) {
                parts.push(CUTOUT_QUERY_BHS_STANDARD);
            }
            if parts.is_empty() {
                CUTOUT_QUERY_STANDARD.to_string()
            } else {
                parts.join("&")
            }
        }
    }
}

/// Minimal safe fallback query omitting optional MHD/chemistry/BH fields,
/// also omitting `&stars=...` if `meta.len_stars == Some(0)`.
pub fn build_fallback_cutout_query(meta: &TngSubhaloMeta) -> String {
    let mut parts: Vec<&str> = Vec::with_capacity(2);
    if meta.len_gas != Some(0) {
        parts.push(CUTOUT_QUERY_GAS_FALLBACK);
    }
    if meta.len_stars != Some(0) {
        parts.push(CUTOUT_QUERY_STARS_FALLBACK);
    }
    if parts.is_empty() {
        CUTOUT_QUERY_STANDARD_FALLBACK.to_string()
    } else {
        parts.join("&")
    }
}

fn format_cutout_worker_forbidden_error(host: &str, detail: &str) -> String {
    let detail_bit = if detail.is_empty() {
        String::new()
    } else {
        format!(": {detail}")
    };
    format!(
        "Your TNG API key is valid (subhalo metadata succeeded), but the IllustrisTNG cutout worker ({host}) returned HTTP 403{detail_bit}. This indicates upstream cutout worker rate-limiting, token contention, or unavailable fields — retry shortly or select 'CGM Minimal' / 'Gas Only' for massive halos."
    )
}

struct CutoutFetchFailure {
    status: StatusCode,
    message: String,
    category: &'static str,
    hint: &'static str,
}

impl CutoutFetchFailure {
    fn from_upstream(fail: UpstreamFailure) -> Self {
        let status = match &fail {
            UpstreamFailure::AuthError { status, .. } => *status,
            UpstreamFailure::NotFound(_) => StatusCode::NOT_FOUND,
            UpstreamFailure::Network(_) => StatusCode::SERVICE_UNAVAILABLE,
            UpstreamFailure::UpstreamStatus(code, _) => *code,
        };
        let category = fail.error_category();
        let hint = fail.diagnostic_hint();
        Self {
            status,
            message: fail.message().to_string(),
            category,
            hint,
        }
    }

    fn into_response(self) -> Response {
        (
            self.status,
            Json(serde_json::json!({
                "error": self.message,
                "error_category": self.category,
                "diagnostic_hint": self.hint,
            })),
        )
            .into_response()
    }
}

/// Core single-subhalo cutout fetch helper shared by `POST /api/tng/fetch-cutout`
/// and `POST /api/tng/batch-fetch`.
#[allow(clippy::too_many_arguments)]
async fn fetch_single_cutout_inner(
    state: &AppState,
    api_key: Option<&str>,
    sim_info: &'static TngSimulationInfo,
    snap: u32,
    subhalo_id: u64,
    preset_name: &'static str,
    force_refresh: bool,
    auto_open: bool,
    max_cells: Option<usize>,
) -> Result<TngFetchCutoutResponse, CutoutFetchFailure> {
    let t0 = Instant::now();
    let dir = subhalo_cache_dir(state.cache.root(), sim_info.name, snap, subhalo_id);
    let cutout_path = dir.join("cutout.hdf5");
    let meta_path = dir.join("meta.json");
    let mpb_path = dir.join("mpb.hdf5");
    let has_mpb = tokio::fs::metadata(&mpb_path)
        .await
        .map(|m| m.is_file() && m.len() > 0)
        .unwrap_or(false);

    // 1. Instant preset-aware SSD cache hit (< 5 ms offline)
    if !force_refresh {
        if let Ok(md) = tokio::fs::metadata(&cutout_path).await {
            if md.is_file() && md.len() > 0 {
                let cached_meta = tokio::fs::read(&meta_path)
                    .await
                    .ok()
                    .and_then(|b| serde_json::from_slice::<TngSubhaloMeta>(&b).ok());
                let cutout_for_probe = cutout_path.clone();
                let hdf5_pt = tokio::task::spawn_blocking(move || {
                    inspect_hdf5_part_types(&cutout_for_probe)
                })
                .await
                .ok()
                .flatten();

                if cache_satisfies_preset(sim_info, preset_name, cached_meta.as_ref(), hdf5_pt) {
                    state.inc_disk_cache_hit();
                    let meta = cached_meta.unwrap_or_else(|| {
                        parse_subhalo_meta(sim_info.name, snap, subhalo_id, &Value::Null)
                    });
                    let effective_preset = meta
                        .fields_preset
                        .clone()
                        .unwrap_or_else(|| preset_name.to_string());
                    return Ok(TngFetchCutoutResponse {
                        status: "ok".to_string(),
                        sim: sim_info.name.to_string(),
                        snap,
                        subhalo_id,
                        fields_preset: effective_preset,
                        cutout_path: logical_cutout_path(sim_info.name, snap, subhalo_id),
                        meta,
                        cached: true,
                        bytes: md.len(),
                        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
                        auto_open,
                        max_cells,
                        has_mpb,
                    });
                } else {
                    tracing::info!(
                        sim = sim_info.name,
                        snap,
                        subhalo_id,
                        requested_preset = preset_name,
                        cached_preset = cached_meta
                            .as_ref()
                            .and_then(|m| m.fields_preset.as_deref())
                            .unwrap_or("unknown"),
                        "Cached cutout does not satisfy requested preset; re-fetching"
                    );
                }
            }
        }
    }

    // 2. Cache miss (or preset upgrade) -> fetch metadata + stream cutout.hdf5 atomically
    let base = &state.tng_api.api_base;
    let retry_delays = &state.tng_api.retry_delays_ms;
    let client = &state.tng_api.http_client;

    let meta_url = format!("{base}/{}/snapshots/{snap}/subhalos/{subhalo_id}/", sim_info.name);
    let meta_succeeded = true;
    let mut meta = match tng_get_with_retry(
        client,
        &meta_url,
        base,
        api_key,
        state.tng_api.request_timeout,
        retry_delays,
        false,
        false,
    )
    .await
    {
        Ok(r) => {
            match crate::bounded_http::read_bounded_bytes(r, state.tng_api.max_metadata_bytes).await
            {
                Ok(b) => serde_json::from_slice::<Value>(&b)
                    .map(|v| parse_subhalo_meta(sim_info.name, snap, subhalo_id, &v))
                    .unwrap_or_else(|_| {
                        parse_subhalo_meta(sim_info.name, snap, subhalo_id, &Value::Null)
                    }),
                Err(e) => {
                    if e.is_too_large() {
                        tracing::warn!(
                            sim = sim_info.name,
                            snap,
                            subhalo_id,
                            error = %e,
                            "TNG subhalo metadata response exceeded size cap; falling back to defaults"
                        );
                    }
                    parse_subhalo_meta(sim_info.name, snap, subhalo_id, &Value::Null)
                }
            }
        }
        Err(fail) => {
            return Err(CutoutFetchFailure::from_upstream(fail));
        }
    };

    let effective_query = build_effective_cutout_query(sim_info, preset_name, &meta);
    let cutout_url = format!(
        "{base}/{}/snapshots/{snap}/subhalos/{subhalo_id}/cutout.hdf5?{effective_query}",
        sim_info.name
    );

    let mut used_fallback = false;
    let mut used_query = effective_query.clone();
    let resp = match tng_get_with_retry(
        client,
        &cutout_url,
        base,
        api_key,
        state.tng_api.download_timeout,
        retry_delays,
        meta_succeeded,
        true,
    )
    .await
    {
        Ok(r) => r,
        Err(ref fail)
            if !sim_info.is_dark
                && preset_name == "cgm_minimal"
                && fail.is_retryable_cutout_field_error() =>
        {
            tracing::warn!(
                sim = sim_info.name,
                snap,
                subhalo_id,
                status = fail.status_code(),
                "cgm_minimal fields unavailable (mini snapshot); retrying without GFM_Metals/NeutralHydrogenAbundance"
            );
            let mini_url = format!(
                "{base}/{}/snapshots/{snap}/subhalos/{subhalo_id}/cutout.hdf5?{CUTOUT_QUERY_CGM_MINI_SNAPSHOT}",
                sim_info.name
            );
            let r = tng_get_with_retry(
                client,
                &mini_url,
                base,
                api_key,
                state.tng_api.download_timeout,
                retry_delays,
                meta_succeeded,
                true,
            )
            .await
            .map_err(CutoutFetchFailure::from_upstream)?;
            used_query = CUTOUT_QUERY_CGM_MINI_SNAPSHOT.to_string();
            r
        }
        Err(ref fail)
            if !sim_info.is_dark
                && matches!(preset_name, "standard" | "mhd_metals")
                && (fail.is_retryable_cutout_field_error()
                    || (meta_succeeded && fail.is_hop_gt_zero_forbidden())) =>
        {
            tracing::warn!(
                sim = sim_info.name,
                snap,
                subhalo_id,
                preset = preset_name,
                status = fail.status_code(),
                "Cutout query failed; retrying with minimal safe fallback fields"
            );
            let fallback_query = build_fallback_cutout_query(&meta);
            let fallback_url = format!(
                "{base}/{}/snapshots/{snap}/subhalos/{subhalo_id}/cutout.hdf5?{fallback_query}",
                sim_info.name
            );
            match tng_get_with_retry(
                client,
                &fallback_url,
                base,
                api_key,
                state.tng_api.download_timeout,
                retry_delays,
                meta_succeeded,
                true,
            )
            .await
            {
                Ok(r) => {
                    used_fallback = true;
                    used_query = fallback_query;
                    r
                }
                Err(UpstreamFailure::AuthError {
                    status: StatusCode::FORBIDDEN,
                    host,
                    detail,
                    ..
                }) if meta_succeeded => {
                    return Err(CutoutFetchFailure {
                        status: StatusCode::BAD_GATEWAY,
                        message: format_cutout_worker_forbidden_error(&host, &detail),
                        category: "cutout_worker_forbidden",
                        hint: "Switch cutout profile to 'CGM Minimal' (~3x smaller than Full) or retry shortly.",
                    });
                }
                Err(fallback_fail) => return Err(CutoutFetchFailure::from_upstream(fallback_fail)),
            }
        }
        Err(UpstreamFailure::AuthError {
            status: StatusCode::FORBIDDEN,
            host,
            detail,
            ..
        }) if meta_succeeded => {
            return Err(CutoutFetchFailure {
                status: StatusCode::BAD_GATEWAY,
                message: format_cutout_worker_forbidden_error(&host, &detail),
                category: "cutout_worker_forbidden",
                hint: "Switch cutout profile to 'CGM Minimal' (~3x smaller than Full) or retry shortly.",
            });
        }
        Err(fail) => return Err(CutoutFetchFailure::from_upstream(fail)),
    };

    let bytes = stream_response_atomic(resp, &cutout_path, MAX_CUTOUT_BYTES, api_key)
        .await
        .map_err(CutoutFetchFailure::from_upstream)?;

    // Inspect downloaded HDF5 for actual PartType presence + SHA-256 fingerprint and persist preset metadata
    let cutout_for_probe = cutout_path.clone();
    let (hdf5_pt, sha256_short) = tokio::task::spawn_blocking(move || {
        (
            inspect_hdf5_part_types(&cutout_for_probe),
            compute_file_sha256_short(&cutout_for_probe),
        )
    })
    .await
    .unwrap_or((None, None));
    let persisted_preset = if used_fallback {
        "fallback"
    } else if sim_info.is_dark {
        if preset_name == "full" {
            "full"
        } else {
            "dark"
        }
    } else {
        preset_name
    };
    meta.fields_preset = Some(persisted_preset.to_string());
    meta.cutout_query = Some(used_query);
    meta.sha256_short = sha256_short;
    if let Some(pt) = hdf5_pt {
        meta.has_stars = Some(pt.has_stars);
        meta.has_bhs = Some(pt.has_bhs);
        meta.has_dm = Some(pt.has_dm);
    } else {
        meta.has_stars = Some(
            !sim_info.is_dark
                && (used_fallback || matches!(preset_name, "standard" | "full"))
                && meta.len_stars != Some(0),
        );
        meta.has_bhs = Some(
            !sim_info.is_dark
                && !used_fallback
                && matches!(preset_name, "standard" | "full")
                && meta.len_bhs != Some(0),
        );
        meta.has_dm = Some(sim_info.is_dark || (!used_fallback && preset_name == "full"));
    }

    if let Ok(meta_bytes) = serde_json::to_vec_pretty(&meta) {
        crate::routes_hosted::atomic_write_disk_cache(&state.cache, &meta_path, meta_bytes.into()).await;
    }

    state.inc_disk_cache_miss();
    state.invalidate_stats_cache();

    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
    tracing::info!(
        sim = sim_info.name,
        snap,
        subhalo_id,
        requested_preset = preset_name,
        persisted_preset,
        used_fallback,
        bytes,
        cached = false,
        elapsed_ms,
        "TNG Web API cutout fetched and cached atomically"
    );

    Ok(TngFetchCutoutResponse {
        status: "ok".to_string(),
        sim: sim_info.name.to_string(),
        snap,
        subhalo_id,
        fields_preset: persisted_preset.to_string(),
        cutout_path: logical_cutout_path(sim_info.name, snap, subhalo_id),
        meta,
        cached: false,
        bytes,
        elapsed_ms,
        auto_open,
        max_cells,
        has_mpb,
    })
}

/// `POST /api/tng/fetch-cutout`
/// Streams `cutout.hdf5` + preset-annotated `meta.json` through the atomic SSD cache.
/// Supports `cutout_profile` (`cgm_minimal` default, `mhd_metals`, `standard`, `gas_only`, `full`)
/// as well as legacy `fields_preset`.
pub async fn tng_fetch_cutout_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<TngFetchCutoutRequest>,
) -> Response {
    let sim_info = match validate_sim(&req.sim) {
        Ok(s) => s,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
                .into_response();
        }
    };
    let snap = match validate_snap(req.snap) {
        Ok(n) => n,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
                .into_response();
        }
    };
    let subhalo_id = match validate_subhalo_id(req.subhalo_id) {
        Ok(id) => id,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
                .into_response();
        }
    };
    let requested_profile = req
        .cutout_profile
        .as_deref()
        .or(req.fields_preset.as_deref());
    let (preset_name, _base_query) = match resolve_cutout_query(requested_profile) {
        Ok(p) => p,
        Err(msg) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": msg,
                    "error_category": "invalid_cutout_query"
                })),
            )
                .into_response();
        }
    };

    let api_key = resolve_api_key(&headers, &state.tng_api);
    match fetch_single_cutout_inner(
        &state,
        api_key.as_deref(),
        sim_info,
        snap,
        subhalo_id,
        preset_name,
        req.force_refresh,
        req.auto_open,
        req.max_cells,
    )
    .await
    {
        Ok(res) => (StatusCode::OK, Json(res)).into_response(),
        Err(err) => err.into_response(),
    }
}

/// `GET /api/tng/cache`
/// Lists all locally cached IllustrisTNG cutouts with disk size, SHA-256 fingerprint,
/// field profile metadata, and aggregate SSD cache footprint.
pub async fn tng_cache_list_handler(State(state): State<AppState>) -> Json<TngCacheListResponse> {
    let t0 = Instant::now();
    let cache_root = state.cache.root().to_path_buf();
    let cached_cutouts = tokio::task::spawn_blocking(move || enumerate_cached_cutouts(&cache_root))
        .await
        .unwrap_or_default();
    let total_count = cached_cutouts.len();
    let total_bytes = cached_cutouts.iter().map(|c| c.size_bytes).sum();
    Json(TngCacheListResponse {
        total_count,
        total_bytes,
        cached_cutouts,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    })
}

/// `DELETE /api/tng/cache/{sim}/{snap}/{subhalo_id}`
/// Safely removes a single locally cached TNG subhalo directory after strict allowlist validation.
pub async fn tng_cache_delete_handler(
    State(state): State<AppState>,
    AxumPath((sim, snap, subhalo_id)): AxumPath<(String, u32, u64)>,
) -> Response {
    let sim_info = match validate_sim(&sim) {
        Ok(s) => s,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
                .into_response();
        }
    };
    let snap = match validate_snap(snap) {
        Ok(n) => n,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
                .into_response();
        }
    };
    let subhalo_id = match validate_subhalo_id(subhalo_id) {
        Ok(id) => id,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
                .into_response();
        }
    };

    let cache_root = state.cache.root().to_path_buf();
    let dir = subhalo_cache_dir(&cache_root, sim_info.name, snap, subhalo_id);
    let (deleted, freed_bytes, remaining_count) = tokio::task::spawn_blocking(move || {
        let mut freed = 0u64;
        let existed = dir.exists();
        if existed {
            if let Ok(entries) = std::fs::read_dir(&dir) {
                for ent in entries.flatten() {
                    if let Ok(md) = ent.metadata() {
                        if md.is_file() {
                            freed = freed.saturating_add(md.len());
                        }
                    }
                }
            }
            let _ = std::fs::remove_dir_all(&dir);
        }
        let rem = enumerate_cached_cutouts(&cache_root).len();
        (existed, freed, rem)
    })
    .await
    .unwrap_or((false, 0, 0));

    if deleted {
        state.invalidate_stats_cache();
    }

    (
        StatusCode::OK,
        Json(TngCacheDeleteResponse {
            deleted,
            sim: sim_info.name.to_string(),
            snap,
            subhalo_id,
            freed_bytes,
            remaining_count,
        }),
    )
        .into_response()
}

/// `POST /api/tng/batch-fetch`
/// Bounded sequential multi-subhalo cutout prefetch queue (up to 20 unique subhalos per call)
/// returning per-subhalo cache/download status, byte size, SHA-256 fingerprint, and diagnostics.
pub async fn tng_batch_fetch_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<TngBatchFetchRequest>,
) -> Response {
    let t0 = Instant::now();
    let sim_info = match validate_sim(&req.sim) {
        Ok(s) => s,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
                .into_response();
        }
    };
    let snap = match validate_snap(req.snap) {
        Ok(n) => n,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
                .into_response();
        }
    };
    if req.subhalo_ids.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "subhalo_ids must contain at least one Subhalo ID" })),
        )
            .into_response();
    }
    let requested_profile = req
        .cutout_profile
        .as_deref()
        .or(req.fields_preset.as_deref());
    let (preset_name, _) = match resolve_cutout_query(requested_profile) {
        Ok(p) => p,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
                .into_response();
        }
    };

    // Deduplicate while preserving input order and enforcing MAX_BATCH_FETCH_SUBHALOS
    let mut unique_ids: Vec<u64> = Vec::new();
    for &id in &req.subhalo_ids {
        if let Err(msg) = validate_subhalo_id(id) {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
                .into_response();
        }
        if !unique_ids.contains(&id) {
            unique_ids.push(id);
            if unique_ids.len() >= MAX_BATCH_FETCH_SUBHALOS {
                break;
            }
        }
    }

    let api_key = resolve_api_key(&headers, &state.tng_api);
    let mut items = Vec::with_capacity(unique_ids.len());
    let mut succeeded = 0usize;
    let mut cached_hits = 0usize;
    let mut downloaded = 0usize;
    let mut failed = 0usize;
    let mut total_bytes = 0u64;

    let mut idx = 0usize;
    while idx < unique_ids.len() {
        let subhalo_id = unique_ids[idx];
        let item_t0 = Instant::now();
        match fetch_single_cutout_inner(
            &state,
            api_key.as_deref(),
            sim_info,
            snap,
            subhalo_id,
            preset_name,
            req.force_refresh,
            false,
            None,
        )
        .await
        {
            Ok(res) => {
                succeeded += 1;
                if res.cached {
                    cached_hits += 1;
                } else {
                    downloaded += 1;
                }
                total_bytes = total_bytes.saturating_add(res.bytes);
                items.push(TngBatchItemResult {
                    subhalo_id,
                    status: "ok".to_string(),
                    cached: res.cached,
                    bytes: res.bytes,
                    fields_preset: res.fields_preset,
                    cutout_path: Some(res.cutout_path),
                    sha256_short: res.meta.sha256_short,
                    elapsed_ms: res.elapsed_ms,
                    error: None,
                    error_category: None,
                });
            }
            Err(err) => {
                let abort_category = matches!(err.category, "rate_limited" | "auth");
                let abort_cat = err.category;
                let abort_msg = err.message.clone();
                failed += 1;
                items.push(TngBatchItemResult {
                    subhalo_id,
                    status: "error".to_string(),
                    cached: false,
                    bytes: 0,
                    fields_preset: preset_name.to_string(),
                    cutout_path: None,
                    sha256_short: None,
                    elapsed_ms: item_t0.elapsed().as_secs_f64() * 1000.0,
                    error: Some(err.message),
                    error_category: Some(abort_cat.to_string()),
                });
                if abort_category {
                    tracing::warn!(
                        sim = sim_info.name,
                        snap,
                        category = abort_cat,
                        remaining = unique_ids.len() - idx - 1,
                        "Aborting remaining batch cutout fetches after upstream rate-limit/auth failure"
                    );
                    for skipped_id in &unique_ids[idx + 1..] {
                        failed += 1;
                        items.push(TngBatchItemResult {
                            subhalo_id: *skipped_id,
                            status: "error".to_string(),
                            cached: false,
                            bytes: 0,
                            fields_preset: preset_name.to_string(),
                            cutout_path: None,
                            sha256_short: None,
                            elapsed_ms: 0.0,
                            error: Some(format!(
                                "Skipped remaining batch fetch after {abort_cat}: {abort_msg}"
                            )),
                            error_category: Some(abort_cat.to_string()),
                        });
                    }
                    break;
                }
            }
        }
        idx += 1;
    }

    (
        StatusCode::OK,
        Json(TngBatchFetchResponse {
            sim: sim_info.name.to_string(),
            snap,
            cutout_profile: preset_name.to_string(),
            total: items.len(),
            succeeded,
            cached_hits,
            downloaded,
            failed,
            total_bytes,
            total_elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
            items,
        }),
    )
        .into_response()
}

/// `POST /api/tng/fetch-tree`
/// Streams and atomically caches `/api/{sim}/snapshots/{snap}/subhalos/{id}/sublink/mpb.hdf5`.
pub async fn tng_fetch_tree_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<TngFetchTreeRequest>,
) -> Response {
    let t0 = Instant::now();
    let sim_info = match validate_sim(&req.sim) {
        Ok(s) => s,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
                .into_response();
        }
    };
    let snap = match validate_snap(req.snap) {
        Ok(n) => n,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
                .into_response();
        }
    };
    let subhalo_id = match validate_subhalo_id(req.subhalo_id) {
        Ok(id) => id,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
                .into_response();
        }
    };

    let dir = subhalo_cache_dir(state.cache.root(), sim_info.name, snap, subhalo_id);
    let mpb_path = dir.join("mpb.hdf5");

    if !req.force_refresh {
        if let Ok(md) = tokio::fs::metadata(&mpb_path).await {
            if md.is_file() && md.len() > 0 {
                state.inc_disk_cache_hit();
                return (
                    StatusCode::OK,
                    Json(TngFetchTreeResponse {
                        status: "ok".to_string(),
                        sim: sim_info.name.to_string(),
                        snap,
                        subhalo_id,
                        mpb_path: logical_mpb_path(sim_info.name, snap, subhalo_id),
                        cached: true,
                        bytes: md.len(),
                        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
                    }),
                )
                    .into_response();
            }
        }
    }

    let api_key = resolve_api_key(&headers, &state.tng_api);
    let base = &state.tng_api.api_base;

    let tree_url = format!(
        "{base}/{}/snapshots/{snap}/subhalos/{subhalo_id}/sublink/mpb.hdf5",
        sim_info.name
    );
    let resp = match tng_get_with_retry(
        &state.tng_api.http_client,
        &tree_url,
        base,
        api_key.as_deref(),
        state.tng_api.download_timeout,
        &state.tng_api.retry_delays_ms,
        false,
        false,
    )
    .await
    {
        Ok(r) => r,
        Err(fail) => return fail.into_response(),
    };

    let bytes = match stream_response_atomic(resp, &mpb_path, MAX_TREE_BYTES, api_key.as_deref())
        .await
    {
        Ok(n) => n,
        Err(fail) => return fail.into_response(),
    };

    state.inc_disk_cache_miss();
    state.invalidate_stats_cache();

    tracing::info!(
        sim = sim_info.name,
        snap,
        subhalo_id,
        bytes,
        cached = false,
        elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0,
        "TNG Web API SubLink MPB tree fetched and cached atomically"
    );

    (
        StatusCode::OK,
        Json(TngFetchTreeResponse {
            status: "ok".to_string(),
            sim: sim_info.name.to_string(),
            snap,
            subhalo_id,
            mpb_path: logical_mpb_path(sim_info.name, snap, subhalo_id),
            cached: false,
            bytes,
            elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
        }),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        body::Body,
        extract::Query,
        http::{header, Request},
        routing::get,
        Router,
    };
    use http_body_util::BodyExt;
    use std::collections::HashMap;
    use std::sync::{
        atomic::{AtomicUsize, Ordering as AtomicOrdering},
        Arc,
    };
    use tower::ServiceExt;

    fn temp_test_dir(tag: &str) -> PathBuf {
        let seq = TNG_TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "cgs-tng-api-test-{tag}-{}-{seq}",
            std::process::id()
        ));
        let _ = std::fs::create_dir_all(&dir);
        dir
    }

    #[test]
    fn strict_validation_rejects_traversal_and_invalid_inputs() {
        assert!(validate_sim("TNG50-1").is_ok());
        assert!(validate_sim("TNG100-1").is_ok());
        assert!(validate_sim("TNG300-3").is_ok());
        assert!(validate_sim("TNG-Cluster").is_ok());
        assert!(validate_sim("TNG50-1-Dark").is_ok());

        assert!(validate_sim("../etc/passwd").is_err());
        assert!(validate_sim("TNG50-1/../../secret").is_err());
        assert!(validate_sim("http://evil.com").is_err());
        assert!(validate_sim("TNG50-1?foo=bar").is_err());
        assert!(validate_sim("TNG50-1\r\nX-Injected: 1").is_err());
        assert!(validate_sim("TNG999-1").is_err());
        assert!(validate_sim("").is_err());

        assert!(validate_snap(0).is_ok());
        assert!(validate_snap(99).is_ok());
        assert!(validate_snap(100).is_err());
        assert!(validate_snap(999).is_err());

        assert!(validate_subhalo_id(0).is_ok());
        assert!(validate_subhalo_id(590_218).is_ok());
        assert!(validate_subhalo_id(MAX_SUBHALO_ID).is_ok());
        assert!(validate_subhalo_id(MAX_SUBHALO_ID + 1).is_err());

        assert!(validate_order_by(Some("-mass_stars")).is_ok());
        assert!(validate_order_by(Some("-sfr")).is_ok());
        assert!(validate_order_by(Some("-mass_stars&evil=1")).is_err());
        assert!(validate_order_by(Some("../bad")).is_err());

        assert!(validate_base_url("https://www.tng-project.org/api").is_ok());
        assert!(validate_base_url("http://127.0.0.1:19999/api").is_ok());
        assert!(validate_base_url("https://evil.example.com/api").is_err());
        assert!(validate_base_url("http://www.tng-project.org/api").is_err());
        assert!(validate_base_url("https://www.tng-project.org/api/../etc").is_err());
    }

    #[test]
    fn api_key_never_leaks_in_debug_or_redacted_errors() {
        let secret = "super_secret_tng_key_9f8e7d6c5b4a";
        let cfg = TngApiConfig {
            api_base: DEFAULT_TNG_API_BASE.to_string(),
            server_api_key: Some(secret.to_string()),
            ..TngApiConfig::default()
        };
        let dbg = format!("{cfg:?}");
        assert!(!dbg.contains(secret), "Debug output must never contain API key");
        assert!(dbg.contains("<redacted>"));

        let err = format!("upstream error echoing {secret} in header");
        let clean = redact_secret(&err, Some(secret));
        assert!(!clean.contains(secret));
        assert!(clean.contains("<redacted>"));
    }

    #[test]
    fn unit_conversions_between_log_msun_and_tng_units_are_accurate() {
        // log M* = 10.5 => M = 3.16227766e10 Msun => in 1e10 Msun/h (h = 0.6774): 3.16227766 * 0.6774 = 2.14212689
        let tng = log_msun_to_tng_mass(10.5);
        let expected = 10f64.powf(0.5) * 0.6774;
        assert!((tng - expected).abs() < 1e-12);
        assert!((tng - 2.142_126_886_9).abs() < 1e-6);

        let back = tng_mass_to_log_msun(tng).expect("positive mass");
        assert!((back - 10.5).abs() < 1e-12);

        let msun = tng_mass_to_msun(tng).expect("solar mass");
        assert!((msun - 10f64.powf(10.5)).abs() / 10f64.powf(10.5) < 1e-12);

        assert!(tng_mass_to_log_msun(0.0).is_none());
        assert!(tng_mass_to_log_msun(-1.0).is_none());
    }

    #[test]
    fn sanitize_api_key_handles_quotes_prefixes_whitespace_and_rejects_bad_chars() {
        assert_eq!(
            sanitize_api_key("9f8e7d6c5b4a3210").as_deref(),
            Some("9f8e7d6c5b4a3210")
        );
        assert_eq!(
            sanitize_api_key("  \"9f8e7d6c5b4a3210\"  ").as_deref(),
            Some("9f8e7d6c5b4a3210")
        );
        assert_eq!(
            sanitize_api_key("'9f8e7d6c5b4a3210'").as_deref(),
            Some("9f8e7d6c5b4a3210")
        );
        assert_eq!(
            sanitize_api_key("`9f8e7d6c5b4a3210`").as_deref(),
            Some("9f8e7d6c5b4a3210")
        );
        assert_eq!(
            sanitize_api_key("api-key: 9f8e7d6c5b4a3210").as_deref(),
            Some("9f8e7d6c5b4a3210")
        );
        assert_eq!(
            sanitize_api_key("API-KEY=9f8e7d6c5b4a3210").as_deref(),
            Some("9f8e7d6c5b4a3210")
        );
        assert_eq!(
            sanitize_api_key("X-TNG-API-Key: '9f8e7d6c5b4a3210'").as_deref(),
            Some("9f8e7d6c5b4a3210")
        );
        assert_eq!(
            sanitize_api_key("Bearer 9f8e7d6c5b4a3210").as_deref(),
            Some("9f8e7d6c5b4a3210")
        );
        assert_eq!(
            sanitize_api_key("\u{FEFF} 9f8e\u{200B}7d6c\u{00A0}5b4a\r\n3210 \t ").as_deref(),
            Some("9f8e7d6c5b4a3210")
        );
        assert_eq!(
            sanitize_api_key("  \"api-key: 'abc\u{200B}123\r\n'\"  ").as_deref(),
            Some("abc123")
        );

        // Empty, control-char, non-ASCII, and overlong inputs must be rejected.
        assert!(sanitize_api_key("").is_none());
        assert!(sanitize_api_key("   \r\n\t\u{200B}  ").is_none());
        assert!(sanitize_api_key("\"\"").is_none());
        assert!(sanitize_api_key("api-key:   ").is_none());
        assert!(sanitize_api_key("abc\x00def").is_none());
        assert!(sanitize_api_key("abc\x1bdef").is_none());
        assert!(sanitize_api_key("abc\x7fdef").is_none());
        assert!(sanitize_api_key("abc🔑def").is_none());
        assert!(sanitize_api_key(&"a".repeat(257)).is_none());
    }

    #[test]
    fn redirect_validation_blocks_untrusted_hosts() {
        let base = reqwest::Url::parse("https://www.tng-project.org/api").unwrap();
        let cur = reqwest::Url::parse(
            "https://www.tng-project.org/api/TNG50-1/snapshots/99/subhalos/488530/cutout.hdf5",
        )
        .unwrap();

        assert!(validate_redirect_target(
            &cur,
            "https://data-eu.tng-project.org/cutout/488530.hdf5?token=abc",
            &base
        )
        .is_ok());
        assert!(validate_redirect_target(
            &cur,
            "https://tng-data.mpcdf.mpg.de/cutout/488530.hdf5?token=signed999",
            &base
        )
        .is_ok());
        assert!(validate_redirect_target(&cur, "/download/488530.hdf5", &base).is_ok());
        assert!(validate_redirect_target(&cur, "https://attacker.example.org/steal", &base).is_err());
        assert!(validate_redirect_target(&cur, "http://data-eu.tng-project.org/downgrade", &base).is_err());
        assert!(validate_redirect_target(&cur, "http://tng-data.mpcdf.mpg.de/downgrade", &base).is_err());
        assert!(validate_redirect_target(&cur, "http://127.0.0.1:8080/ssrf", &base).is_err());
    }

    #[derive(Clone)]
    struct MockTngState {
        expected_key: String,
        cutout_hits: Arc<AtomicUsize>,
        tree_hits: Arc<AtomicUsize>,
    }

    async fn start_mock_tng_server(expected_key: &str) -> (String, MockTngState) {
        let st = MockTngState {
            expected_key: expected_key.to_string(),
            cutout_hits: Arc::new(AtomicUsize::new(0)),
            tree_hits: Arc::new(AtomicUsize::new(0)),
        };

        let mock_router = Router::new()
            .route(
                "/api/{sim}/snapshots/{snap}/subhalos/",
                get(
                    |State(ms): State<MockTngState>,
                     headers: HeaderMap,
                     Query(q): Query<HashMap<String, String>>| async move {
                        let key = headers
                            .get("api-key")
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("");
                        if key != ms.expected_key {
                            return (
                                StatusCode::UNAUTHORIZED,
                                Json(serde_json::json!({ "detail": "Invalid API key" })),
                            )
                                .into_response();
                        }
                        assert!(q.contains_key("limit"));
                        (
                            StatusCode::OK,
                            Json(serde_json::json!({
                                "count": 2,
                                "results": [
                                    {
                                        "id": 488530,
                                        "mass_stars": log_msun_to_tng_mass(10.62),
                                        "mass_gas": log_msun_to_tng_mass(10.18),
                                        "mass_bhs": log_msun_to_tng_mass(8.15),
                                        "mass_log_msun": 12.05,
                                        "sfr": 2.41,
                                        "primary_flag": 1
                                    },
                                    {
                                        "id": 590218,
                                        "mass_stars": log_msun_to_tng_mass(10.45),
                                        "mass_gas": log_msun_to_tng_mass(9.95),
                                        "mass_bhs": log_msun_to_tng_mass(7.92),
                                        "mass_log_msun": 11.88,
                                        "sfr": 1.35,
                                        "primary_flag": 1
                                    }
                                ]
                            })),
                        )
                            .into_response()
                    },
                ),
            )
            .route(
                "/api/{sim}/snapshots/{snap}/subhalos/{id}/",
                get(
                    |State(ms): State<MockTngState>, headers: HeaderMap| async move {
                        let key = headers
                            .get("api-key")
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("");
                        if key != ms.expected_key {
                            return StatusCode::UNAUTHORIZED.into_response();
                        }
                        (
                            StatusCode::OK,
                            Json(serde_json::json!({
                                "id": 488530,
                                "mass_stars": log_msun_to_tng_mass(10.62),
                                "mass_gas": log_msun_to_tng_mass(10.18),
                                "mass_bhs": log_msun_to_tng_mass(8.15),
                                "mass": log_msun_to_tng_mass(12.05),
                                "sfr": 2.41,
                                "primary_flag": 1,
                                "len_gas": 182400,
                                "len_stars": 94100,
                                "len_dm": 210000,
                                "pos_x": 12345.0,
                                "pos_y": 23456.0,
                                "pos_z": 3456.0
                            })),
                        )
                            .into_response()
                    },
                ),
            )
            .route(
                "/api/{sim}/snapshots/{snap}/subhalos/{id}/cutout.hdf5",
                get(
                    |State(ms): State<MockTngState>, headers: HeaderMap| async move {
                        let key = headers
                            .get("api-key")
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("");
                        if key != ms.expected_key {
                            return StatusCode::UNAUTHORIZED.into_response();
                        }
                        // Test 302 redirect preserving api-key header!
                        (
                            StatusCode::FOUND,
                            [(header::LOCATION, "/data-node/cutout_stream.hdf5")],
                        )
                            .into_response()
                    },
                ),
            )
            .route(
                "/data-node/cutout_stream.hdf5",
                get(
                    |State(ms): State<MockTngState>, headers: HeaderMap| async move {
                        let key = headers
                            .get("api-key")
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("");
                        if key != ms.expected_key {
                            return StatusCode::UNAUTHORIZED.into_response();
                        }
                        ms.cutout_hits.fetch_add(1, AtomicOrdering::SeqCst);
                        (
                            StatusCode::OK,
                            [(header::CONTENT_TYPE, "application/octet-stream")],
                            b"\x89HDF\r\n\x1a\nMOCK_TNG_CUTOUT_BYTES_0123456789".to_vec(),
                        )
                            .into_response()
                    },
                ),
            )
            .route(
                "/api/{sim}/snapshots/{snap}/subhalos/{id}/sublink/mpb.hdf5",
                get(
                    |State(ms): State<MockTngState>, headers: HeaderMap| async move {
                        let key = headers
                            .get("api-key")
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("");
                        if key != ms.expected_key {
                            return StatusCode::UNAUTHORIZED.into_response();
                        }
                        ms.tree_hits.fetch_add(1, AtomicOrdering::SeqCst);
                        (
                            StatusCode::OK,
                            [(header::CONTENT_TYPE, "application/octet-stream")],
                            b"\x89HDF\r\n\x1a\nMOCK_SUBLINK_MPB_TREE".to_vec(),
                        )
                            .into_response()
                    },
                ),
            )
            .with_state(st.clone());

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, mock_router).await;
        });
        (format!("http://{addr}/api"), st)
    }

    #[tokio::test]
    async fn end_to_end_mock_tng_api_search_cutout_tree_and_ssd_cache() {
        let expected_key = "test_tng_secret_key_never_leaked";
        let (mock_base, mock_state) = start_mock_tng_server(expected_key).await;
        let cache_dir = temp_test_dir("e2e");

        let app_state = AppState::new("/nonexistent-ui", &cache_dir).with_tng_api_config(
            TngApiConfig {
                api_base: mock_base,
                server_api_key: None,
                ..TngApiConfig::default()
            },
        );
        let router = crate::build_router(app_state);

        // 1. GET /api/tng/simulations
        let resp = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/tng/simulations")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let sims_json: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(sims_json["has_server_key"], false);
        assert!(sims_json["simulations"].as_array().unwrap().len() >= 11);
        assert_eq!(sims_json["cached_cutouts"].as_array().unwrap().len(), 0);

        // 2. POST /api/tng/search without key -> 401 clean error, key never echoed
        let resp = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/search")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "sim": "TNG50-1",
                            "snap": 99,
                            "log_mstar_min": 10.2,
                            "primary_only": true
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
        let err_text = String::from_utf8(
            resp.into_body().collect().await.unwrap().to_bytes().to_vec(),
        )
        .unwrap();
        assert!(err_text.contains("No TNG API key sent"));
        assert!(!err_text.contains(expected_key));

        // 3. POST /api/tng/search with valid X-TNG-API-Key -> normalized rows
        let resp = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/search")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("X-TNG-API-Key", expected_key)
                    .body(Body::from(
                        serde_json::json!({
                            "sim": "TNG50-1",
                            "snap": 99,
                            "log_mstar_min": 10.2,
                            "log_mstar_max": 11.2,
                            "sfr_min": 0.5,
                            "primary_only": true,
                            "limit": 10
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let search_json: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(search_json["results"].as_array().unwrap().len(), 2);
        assert_eq!(search_json["results"][0]["id"], 488530);
        let log_mstar = search_json["results"][0]["log_mstar"].as_f64().unwrap();
        assert!((log_mstar - 10.62).abs() < 1e-6);
        assert_eq!(search_json["results"][0]["cached"], false);

        // 4. POST /api/tng/fetch-cutout -> cache miss, follows 302 redirect, writes atomically
        let resp = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/fetch-cutout")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("X-TNG-API-Key", expected_key)
                    .body(Body::from(
                        serde_json::json!({
                            "sim": "TNG50-1",
                            "snap": 99,
                            "subhalo_id": 488530,
                            "fields_preset": "standard"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let fetch1: TngFetchCutoutResponse = serde_json::from_slice(&body).unwrap();
        assert!(!fetch1.cached);
        assert!(fetch1.bytes > 20);
        assert_eq!(mock_state.cutout_hits.load(AtomicOrdering::SeqCst), 1);
        assert_eq!(
            fetch1.cutout_path,
            "tng/TNG50-1/snap_099/subhalo_488530/cutout.hdf5"
        );
        assert!(
            !fetch1.cutout_path.contains(&cache_dir.to_string_lossy().to_string()),
            "cutout_path must not leak host filesystem root"
        );
        assert!(subhalo_cache_dir(&cache_dir, "TNG50-1", 99, 488530)
            .join("cutout.hdf5")
            .is_file());

        // 5. Repeat POST /api/tng/fetch-cutout WITHOUT any API key -> instant SSD cache hit!
        // (same preset: since #1628 a cached `standard` no longer satisfies the default, which needs GFM_Metals)
        let resp = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/fetch-cutout")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "sim": "TNG50-1",
                            "snap": 99,
                            "subhalo_id": 488530,
                            "fields_preset": "standard"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let fetch2: TngFetchCutoutResponse = serde_json::from_slice(&body).unwrap();
        assert!(fetch2.cached);
        assert_eq!(fetch2.bytes, fetch1.bytes);
        assert_eq!(
            mock_state.cutout_hits.load(AtomicOrdering::SeqCst),
            1,
            "Cached cutout must NOT hit upstream"
        );

        // 6. POST /api/tng/fetch-tree -> miss then hit
        let resp = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/fetch-tree")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("X-TNG-API-Key", expected_key)
                    .body(Body::from(
                        serde_json::json!({
                            "sim": "TNG50-1",
                            "snap": 99,
                            "subhalo_id": 488530
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let tree1: TngFetchTreeResponse =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert!(!tree1.cached);
        assert_eq!(mock_state.tree_hits.load(AtomicOrdering::SeqCst), 1);

        let resp = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/fetch-tree")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "sim": "TNG50-1",
                            "snap": 99,
                            "subhalo_id": 488530
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let tree2: TngFetchTreeResponse =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert!(tree2.cached);
        assert_eq!(mock_state.tree_hits.load(AtomicOrdering::SeqCst), 1);

        // 7. GET /api/tng/simulations now lists cached cutout with has_mpb == true
        let resp = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/tng/simulations")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let sims_after: Value =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        let cached = sims_after["cached_cutouts"].as_array().unwrap();
        assert_eq!(cached.len(), 1);
        assert_eq!(cached[0]["sim"], "TNG50-1");
        assert_eq!(cached[0]["snap"], 99);
        assert_eq!(cached[0]["subhalo_id"], 488530);
        assert_eq!(cached[0]["has_mpb"], true);

        let _ = std::fs::remove_dir_all(&cache_dir);
    }

    #[tokio::test]
    async fn cross_host_signed_token_redirect_strips_api_key_and_succeeds() {
        let expected_key = "tng_key_cross_host_test_12345";
        let data_hits = Arc::new(AtomicUsize::new(0));
        let data_hits_clone = Arc::clone(&data_hits);

        // Mock data node (different host/port) that REJECTS any `api-key` header with 403
        // and ACCEPTS signed `token=signed123` requests without `api-key`.
        let data_router = Router::new().route(
            "/cutout/488530.hdf5",
            get(
                move |headers: HeaderMap, Query(q): Query<HashMap<String, String>>| {
                    let hits = Arc::clone(&data_hits_clone);
                    async move {
                        if headers.contains_key("api-key") {
                            return (
                                StatusCode::FORBIDDEN,
                                Json(serde_json::json!({
                                    "detail": "Unexpected api-key header on signed-token mirror"
                                })),
                            )
                                .into_response();
                        }
                        if q.get("token").map(String::as_str) != Some("signed123") {
                            return (
                                StatusCode::FORBIDDEN,
                                Json(serde_json::json!({ "detail": "Missing signed token" })),
                            )
                                .into_response();
                        }
                        hits.fetch_add(1, AtomicOrdering::SeqCst);
                        (
                            StatusCode::OK,
                            b"\x89HDF\r\n\x1a\nCROSS_HOST_SIGNED_TOKEN_OK".to_vec(),
                        )
                            .into_response()
                    }
                },
            ),
        );
        let data_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let data_addr = data_listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(data_listener, data_router).await;
        });

        let redirect_target = format!("http://{data_addr}/cutout/488530.hdf5?token=signed123");
        let www_router = Router::new().route(
            "/api/TNG50-1/snapshots/99/subhalos/488530/cutout.hdf5",
            get(move |headers: HeaderMap| {
                let target = redirect_target.clone();
                async move {
                    let key = headers
                        .get("api-key")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("");
                    if key != expected_key {
                        return StatusCode::UNAUTHORIZED.into_response();
                    }
                    (StatusCode::FOUND, [(header::LOCATION, target)]).into_response()
                }
            }),
        );
        let www_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let www_addr = www_listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(www_listener, www_router).await;
        });

        let base_url = format!("http://{www_addr}/api");
        let initial_url = format!("{base_url}/TNG50-1/snapshots/99/subhalos/488530/cutout.hdf5");
        let client = build_shared_no_redirect_client();

        let resp = tng_get_following_redirects(
            &client,
            &initial_url,
            &base_url,
            Some(expected_key),
            Duration::from_secs(10),
        )
        .await
                .unwrap_or_else(|e| panic!("Expected 200 OK, got error: {}", e.message()));
        assert_eq!(resp.status(), reqwest::StatusCode::OK);
        let body = resp.bytes().await.unwrap();
        assert!(body.ends_with(b"CROSS_HOST_SIGNED_TOKEN_OK"));
        assert_eq!(data_hits.load(AtomicOrdering::SeqCst), 1);
    }

    #[tokio::test]
    async fn same_origin_redirect_retries_with_api_key_when_required() {
        let expected_key = "tng_same_origin_retry_key_999";
        let attempts = Arc::new(AtomicUsize::new(0));
        let attempts_clone = Arc::clone(&attempts);

        let router = Router::new()
            .route(
                "/api/start",
                get(move |headers: HeaderMap| async move {
                    let key = headers
                        .get("api-key")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("");
                    if key != expected_key {
                        return StatusCode::UNAUTHORIZED.into_response();
                    }
                    (
                        StatusCode::FOUND,
                        [(header::LOCATION, "/data/cutout.hdf5?token=sameorigin")],
                    )
                        .into_response()
                }),
            )
            .route(
                "/data/cutout.hdf5",
                get(move |headers: HeaderMap| {
                    let cnt = Arc::clone(&attempts_clone);
                    async move {
                        cnt.fetch_add(1, AtomicOrdering::SeqCst);
                        let key = headers
                            .get("api-key")
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("");
                        if key != expected_key {
                            return (
                                StatusCode::FORBIDDEN,
                                Json(serde_json::json!({ "detail": "api-key required here" })),
                            )
                                .into_response();
                        }
                        (StatusCode::OK, b"SAME_ORIGIN_RETRY_OK".to_vec()).into_response()
                    }
                }),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
        });

        let base_url = format!("http://{addr}/api");
        let initial_url = format!("{base_url}/start");
        let client = build_shared_no_redirect_client();

        let resp = tng_get_following_redirects(
            &client,
            &initial_url,
            &base_url,
            Some(expected_key),
            Duration::from_secs(10),
        )
        .await
                .unwrap_or_else(|e| panic!("Expected 200 OK on first attempt, got error: {}", e.message()));
        assert_eq!(resp.status(), reqwest::StatusCode::OK);
        let body = resp.bytes().await.unwrap();
        assert_eq!(&body[..], b"SAME_ORIGIN_RETRY_OK");
        // Wave 41E: api-key is sent immediately on hop=1 for same_base_origin -> succeeds on 1st attempt!
        assert_eq!(attempts.load(AtomicOrdering::SeqCst), 1);
    }

    #[tokio::test]
    async fn upstream_403_detail_is_surfaced_without_leaking_key() {
        let secret_key = "my_private_tng_key_do_not_leak";
        let router = Router::new().route(
            "/api/TNG50-1/snapshots/99/subhalos/",
            get(move |headers: HeaderMap| async move {
                let echoed = headers
                    .get("api-key")
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("");
                (
                    StatusCode::FORBIDDEN,
                    Json(serde_json::json!({
                        "detail": format!("Custom TNG access message (rejected key {echoed})")
                    })),
                )
                    .into_response()
            }),
        );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
        });

        let cache_dir = temp_test_dir("err403");
        let app_state = AppState::new("/nonexistent-ui", &cache_dir).with_tng_api_config(
            TngApiConfig {
                api_base: format!("http://{addr}/api"),
                server_api_key: None,
                ..TngApiConfig::default()
            },
        );
        let app = crate::build_router(app_state);

        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/search")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header(
                        "X-TNG-API-Key",
                        axum::http::HeaderValue::from_bytes(
                            format!("  \"api-key: {secret_key}\u{200B}\"  ").as_bytes(),
                        )
                        .unwrap(),
                    )
                    .body(Body::from(
                        serde_json::json!({ "sim": "TNG50-1", "snap": 99 }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);
        let text = String::from_utf8(
            resp.into_body().collect().await.unwrap().to_bytes().to_vec(),
        )
        .unwrap();
        assert!(
            text.contains("Custom TNG access message"),
            "Expected real upstream detail in error, got: {text}"
        );
        assert!(
            text.contains("HTTP 403"),
            "Expected HTTP 403 status in error, got: {text}"
        );
        assert!(
            !text.contains(secret_key),
            "API key must NEVER leak into error string: {text}"
        );

        let _ = std::fs::remove_dir_all(&cache_dir);
    }

    #[tokio::test]
    async fn verify_key_endpoint_valid_invalid_and_missing_key() {
        let valid_key = "valid_tng_key_abcdef123456";
        let bad_key = "wrong_tng_key_000000";

        let mock_router = Router::new().route(
            "/api/",
            get(move |headers: HeaderMap| async move {
                let key = headers
                    .get("api-key")
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("");
                if key == valid_key {
                    return (
                        StatusCode::OK,
                        Json(serde_json::json!({
                            "simulations": [
                                { "name": "TNG50-1" },
                                { "name": "TNG100-1" },
                                { "name": "TNG300-1" }
                            ]
                        })),
                    )
                        .into_response();
                }
                (
                    StatusCode::FORBIDDEN,
                    Json(serde_json::json!({
                        "detail": "No valid user found for API key."
                    })),
                )
                    .into_response()
            }),
        );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, mock_router).await;
        });

        let cache_dir = temp_test_dir("verify-key");
        let app_state = AppState::new("/nonexistent-ui", &cache_dir).with_tng_api_config(
            TngApiConfig {
                api_base: format!("http://{addr}/api"),
                server_api_key: None,
                ..TngApiConfig::default()
            },
        );
        let app = crate::build_router(app_state);

        // 1. Missing key -> valid: false, key_source: "none"
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/verify-key")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let v_none: TngVerifyKeyResponse =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert!(!v_none.valid);
        assert_eq!(v_none.key_source, "none");
        assert_eq!(v_none.simulation_count, 0);
        assert!(v_none.detail.contains("No TNG API key sent"));

        // 2. Valid session key (with pasted prefix + quotes) -> valid: true, 3 simulations
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/verify-key")
                    .header("X-TNG-API-Key", format!("Bearer \"{valid_key}\""))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body_bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let body_str = std::str::from_utf8(&body_bytes).unwrap();
        assert!(!body_str.contains(valid_key));
        let v_ok: TngVerifyKeyResponse = serde_json::from_slice(&body_bytes).unwrap();
        assert!(v_ok.valid);
        assert_eq!(v_ok.key_source, "session");
        assert_eq!(v_ok.simulation_count, 3);
        assert_eq!(
            v_ok.sample_simulations,
            vec!["TNG50-1", "TNG100-1", "TNG300-1"]
        );
        assert_eq!(v_ok.status_code, 200);

        // 3. Invalid session key -> valid: false, status_code: 403, exact detail
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/verify-key")
                    .header("X-TNG-API-Key", bad_key)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body_bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let body_str = std::str::from_utf8(&body_bytes).unwrap();
        assert!(!body_str.contains(bad_key));
        let v_bad: TngVerifyKeyResponse = serde_json::from_slice(&body_bytes).unwrap();
        assert!(!v_bad.valid);
        assert_eq!(v_bad.key_source, "session");
        assert_eq!(v_bad.status_code, 403);
        assert!(v_bad.detail.contains("No valid user found for API key."));

        let _ = std::fs::remove_dir_all(&cache_dir);
    }

    #[tokio::test]
    async fn cutout_fetch_dark_sim_and_standard_fallback_retry() {
        let valid_key = "cutout_fallback_test_key";
        let fallback_hits = Arc::new(AtomicUsize::new(0));
        let dark_hits = Arc::new(AtomicUsize::new(0));
        let fb_clone = Arc::clone(&fallback_hits);
        let dark_clone = Arc::clone(&dark_hits);

        let mock_router = Router::new()
            .route(
                "/api/{sim}/snapshots/{snap}/subhalos/{id}/",
                get(move || async move {
                    (StatusCode::OK, Json(serde_json::json!({ "id": 100 }))).into_response()
                }),
            )
            .route(
                "/api/{sim}/snapshots/{snap}/subhalos/{id}/cutout.hdf5",
                get(
                    move |axum::extract::Path((sim, _snap, _id)): axum::extract::Path<(
                        String,
                        u32,
                        u64,
                    )>,
                          Query(q): Query<HashMap<String, String>>| {
                        let fb = Arc::clone(&fb_clone);
                        let dk = Arc::clone(&dark_clone);
                        async move {
                            if sim.ends_with("-Dark") {
                                assert!(
                                    q.contains_key("dm") && !q.contains_key("gas"),
                                    "Dark run must request dm fields only, got {q:?}"
                                );
                                dk.fetch_add(1, AtomicOrdering::SeqCst);
                                return (
                                    StatusCode::OK,
                                    b"\x89HDF\r\n\x1a\nDARK_CUTOUT_OK".to_vec(),
                                )
                                    .into_response();
                            }
                            // Simulate mini-snapshot missing MagneticField -> 400 on full standard query
                            if q.get("gas")
                                .is_some_and(|g| g.contains("MagneticField"))
                            {
                                return (
                                    StatusCode::BAD_REQUEST,
                                    Json(serde_json::json!({
                                        "detail": "Field MagneticField not available in mini-snapshot"
                                    })),
                                )
                                    .into_response();
                            }
                            fb.fetch_add(1, AtomicOrdering::SeqCst);
                            (
                                StatusCode::OK,
                                b"\x89HDF\r\n\x1a\nFALLBACK_CUTOUT_OK".to_vec(),
                            )
                                .into_response()
                        }
                    },
                ),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, mock_router).await;
        });

        let cache_dir = temp_test_dir("cutout-fallback");
        let app_state = AppState::new("/nonexistent-ui", &cache_dir).with_tng_api_config(
            TngApiConfig {
                api_base: format!("http://{addr}/api"),
                server_api_key: Some(valid_key.to_string()),
                ..TngApiConfig::default()
            },
        );
        let app = crate::build_router(app_state);

        // 1. Mini-snapshot hydro cutout -> 400 on standard query -> retries with minimal fallback -> 200 OK
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/fetch-cutout")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "sim": "TNG50-1",
                            "snap": 98,
                            "subhalo_id": 100,
                            "fields_preset": "standard"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(fallback_hits.load(AtomicOrdering::SeqCst), 1);

        // 2. -Dark simulation with standard preset -> uses dm=Coordinates,Velocities -> 200 OK
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/fetch-cutout")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "sim": "TNG50-1-Dark",
                            "snap": 99,
                            "subhalo_id": 100,
                            "fields_preset": "standard"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(dark_hits.load(AtomicOrdering::SeqCst), 1);

        let _ = std::fs::remove_dir_all(&cache_dir);
    }

    #[test]
    fn data_eu_tng_forwards_api_key_and_mpcdf_strips_it() {
        let base = reqwest::Url::parse("https://www.tng-project.org/api").unwrap();

        let data_eu = reqwest::Url::parse(
            "https://data-eu.tng-project.org/cutout/subhalo_26704.hdf5?token=signed123",
        )
        .unwrap();
        assert!(
            should_send_api_key_first(1, &data_eu, &base, true),
            "data-eu.tng-project.org MUST receive api-key on first hop=1 attempt"
        );
        assert!(!should_send_api_key_first(1, &data_eu, &base, false));

        let www = reqwest::Url::parse("https://www.tng-project.org/api/TNG50-1/").unwrap();
        assert!(should_send_api_key_first(0, &www, &base, true));
        assert!(should_send_api_key_first(1, &www, &base, true));

        let mpcdf = reqwest::Url::parse(
            "https://tng-data.mpcdf.mpg.de/cutout/subhalo_26704.hdf5?token=signed456",
        )
        .unwrap();
        assert!(
            !should_send_api_key_first(1, &mpcdf, &base, true),
            "*.mpcdf.mpg.de MUST NEVER receive api-key"
        );

        let external = reqwest::Url::parse("https://evil.example.com/steal").unwrap();
        assert!(!should_send_api_key_first(1, &external, &base, true));
    }

    #[tokio::test]
    async fn signed_token_same_origin_retries_without_key_on_403() {
        let expected_key = "tng_signed_fallback_key_888";
        let attempts = Arc::new(AtomicUsize::new(0));
        let attempts_clone = Arc::clone(&attempts);

        let router = Router::new()
            .route(
                "/api/start",
                get(move |headers: HeaderMap| async move {
                    let key = headers
                        .get("api-key")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("");
                    if key != expected_key {
                        return StatusCode::UNAUTHORIZED.into_response();
                    }
                    (
                        StatusCode::FOUND,
                        [(header::LOCATION, "/signed/cutout.hdf5?token=one_time")],
                    )
                        .into_response()
                }),
            )
            .route(
                "/signed/cutout.hdf5",
                get(move |headers: HeaderMap| {
                    let cnt = Arc::clone(&attempts_clone);
                    async move {
                        cnt.fetch_add(1, AtomicOrdering::SeqCst);
                        // Reject request WITH api-key, accept token-only retry
                        if headers.contains_key("api-key") {
                            return StatusCode::FORBIDDEN.into_response();
                        }
                        (StatusCode::OK, b"TOKEN_ONLY_FALLBACK_OK".to_vec()).into_response()
                    }
                }),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
        });

        let base_url = format!("http://{addr}/api");
        let initial_url = format!("{base_url}/start");
        let client = build_shared_no_redirect_client();

        let resp = tng_get_following_redirects(
            &client,
            &initial_url,
            &base_url,
            Some(expected_key),
            Duration::from_secs(10),
        )
        .await
                .unwrap_or_else(|e| panic!("Expected token-only retry 200 OK, got: {}", e.message()));
        assert_eq!(resp.status(), reqwest::StatusCode::OK);
        assert_eq!(&resp.bytes().await.unwrap()[..], b"TOKEN_ONLY_FALLBACK_OK");
        assert_eq!(attempts.load(AtomicOrdering::SeqCst), 2);
    }

    #[tokio::test]
    async fn transient_503_and_504_exponential_backoff_retry_succeeds_from_hop0() {
        let valid_key = "retry_backoff_key_503_504";
        let hop0_hits = Arc::new(AtomicUsize::new(0));
        let hop1_hits = Arc::new(AtomicUsize::new(0));
        let hop0_clone = Arc::clone(&hop0_hits);
        let hop1_clone = Arc::clone(&hop1_hits);

        let mock_router = Router::new()
            .route(
                "/api/{sim}/snapshots/{snap}/subhalos/{id}/",
                get(move || async move {
                    (
                        StatusCode::OK,
                        Json(serde_json::json!({
                            "id": 26704,
                            "len_gas": 4000,
                            "len_stars": 1200,
                            "len_bhs": 0
                        })),
                    )
                        .into_response()
                }),
            )
            .route(
                "/api/{sim}/snapshots/{snap}/subhalos/{id}/cutout.hdf5",
                get(move |Query(q): Query<HashMap<String, String>>| {
                    let h0 = Arc::clone(&hop0_clone);
                    async move {
                        // len_bhs == 0 must omit &bhs=... from the cutout query!
                        assert!(
                            !q.contains_key("bhs"),
                            "Cutout query must omit bhs when len_bhs == 0, got {q:?}"
                        );
                        assert!(q.contains_key("gas"));
                        assert!(q.contains_key("stars"));
                        let n = h0.fetch_add(1, AtomicOrdering::SeqCst) + 1;
                        (
                            StatusCode::FOUND,
                            [(header::LOCATION, format!("/worker/cutout.hdf5?token=fresh_{n}"))],
                        )
                            .into_response()
                    }
                }),
            )
            .route(
                "/worker/cutout.hdf5",
                get(move || {
                    let h1 = Arc::clone(&hop1_clone);
                    async move {
                        let n = h1.fetch_add(1, AtomicOrdering::SeqCst) + 1;
                        if n == 1 {
                            return (
                                StatusCode::SERVICE_UNAVAILABLE,
                                "<html><title>503 Service Temporarily Unavailable</title></html>",
                            )
                                .into_response();
                        }
                        if n == 2 {
                            return (
                                StatusCode::GATEWAY_TIMEOUT,
                                "<html><title>504 Gateway Time-out</title></html>",
                            )
                                .into_response();
                        }
                        (
                            StatusCode::OK,
                            b"\x89HDF\r\n\x1a\nRETRY_SUCCEEDED_ON_ATTEMPT_3".to_vec(),
                        )
                            .into_response()
                    }
                }),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, mock_router).await;
        });

        let cache_dir = temp_test_dir("retry-503-504");
        let app_state = AppState::new("/nonexistent-ui", &cache_dir).with_tng_api_config(
            TngApiConfig {
                api_base: format!("http://{addr}/api"),
                server_api_key: Some(valid_key.to_string()),
                retry_delays_ms: vec![1, 2],
                ..TngApiConfig::default()
            },
        );
        let app = crate::build_router(app_state);

        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/fetch-cutout")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "sim": "TNG50-1",
                            "snap": 25,
                            "subhalo_id": 26704,
                            "fields_preset": "standard"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            hop0_hits.load(AtomicOrdering::SeqCst),
            3,
            "Each transient 503/504 retry must restart from hop=0 for a fresh redirect token"
        );
        assert_eq!(hop1_hits.load(AtomicOrdering::SeqCst), 3);

        let _ = std::fs::remove_dir_all(&cache_dir);
    }

    #[tokio::test]
    async fn cutout_hop1_403_after_valid_meta_surfaces_worker_error_not_bad_key() {
        let valid_key = "valid_key_worker_403_test";
        let mock_router = Router::new()
            .route(
                "/api/{sim}/snapshots/{snap}/subhalos/{id}/",
                get(|| async {
                    (
                        StatusCode::OK,
                        Json(serde_json::json!({ "id": 26704, "len_gas": 5000, "len_stars": 800, "len_bhs": 0 })),
                    )
                        .into_response()
                }),
            )
            .route(
                "/api/{sim}/snapshots/{snap}/subhalos/{id}/cutout.hdf5",
                get(|| async {
                    (
                        StatusCode::FOUND,
                        [(header::LOCATION, "/worker/forbidden.hdf5")],
                    )
                        .into_response()
                }),
            )
            .route(
                "/worker/forbidden.hdf5",
                get(|| async {
                    (
                        StatusCode::FORBIDDEN,
                        "<html><head><title>403 Forbidden</title></head><body><h1>403 Forbidden</h1></body></html>",
                    )
                        .into_response()
                }),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, mock_router).await;
        });

        let cache_dir = temp_test_dir("worker-403");
        let app_state = AppState::new("/nonexistent-ui", &cache_dir).with_tng_api_config(
            TngApiConfig {
                api_base: format!("http://{addr}/api"),
                server_api_key: Some(valid_key.to_string()),
                retry_delays_ms: vec![1],
                ..TngApiConfig::default()
            },
        );
        let app = crate::build_router(app_state);

        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/fetch-cutout")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "sim": "TNG50-1",
                            "snap": 25,
                            "subhalo_id": 26704,
                            "fields_preset": "standard"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_GATEWAY);
        let body = String::from_utf8(
            resp.into_body().collect().await.unwrap().to_bytes().to_vec(),
        )
        .unwrap();
        assert!(
            body.contains("Your TNG API key is valid"),
            "Expected worker-vs-key distinction, got: {body}"
        );
        assert!(body.contains("Gas Only"));

        let _ = std::fs::remove_dir_all(&cache_dir);
    }

    #[tokio::test]
    async fn preset_aware_cache_invalidates_gas_only_when_standard_requested() {
        let valid_key = "preset_cache_test_key";
        let cutout_hits = Arc::new(AtomicUsize::new(0));
        let hits_clone = Arc::clone(&cutout_hits);

        let mock_router = Router::new()
            .route(
                "/api/{sim}/snapshots/{snap}/subhalos/{id}/",
                get(|| async {
                    (
                        StatusCode::OK,
                        Json(serde_json::json!({
                            "id": 488530,
                            "mass_stars": log_msun_to_tng_mass(10.6),
                            "len_gas": 10000,
                            "len_stars": 5000,
                            "len_bhs": 1
                        })),
                    )
                        .into_response()
                }),
            )
            .route(
                "/api/{sim}/snapshots/{snap}/subhalos/{id}/cutout.hdf5",
                get(move |Query(q): Query<HashMap<String, String>>| {
                    let hits = Arc::clone(&hits_clone);
                    async move {
                        hits.fetch_add(1, AtomicOrdering::SeqCst);
                        // Embed PartType0 / PartType4 markers in >= 64-byte HDF5-headed payload
                        let mut payload = b"\x89HDF\r\n\x1a\n\x02________________________________Header__PartType0__".to_vec();
                        if q.contains_key("stars") {
                            payload.extend_from_slice(b"PartType4__PartType5__");
                        }
                        while payload.len() < 96 {
                            payload.push(b'_');
                        }
                        (StatusCode::OK, payload).into_response()
                    }
                }),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, mock_router).await;
        });

        let cache_dir = temp_test_dir("preset-cache");
        let app_state = AppState::new("/nonexistent-ui", &cache_dir).with_tng_api_config(
            TngApiConfig {
                api_base: format!("http://{addr}/api"),
                server_api_key: Some(valid_key.to_string()),
                retry_delays_ms: vec![1],
                ..TngApiConfig::default()
            },
        );
        let app = crate::build_router(app_state);

        // 1. Fetch gas_only -> miss (hits = 1), recorded as gas_only + has_stars = false
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/fetch-cutout")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "sim": "TNG50-1",
                            "snap": 99,
                            "subhalo_id": 488530,
                            "fields_preset": "gas_only"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let r1: TngFetchCutoutResponse =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert!(!r1.cached);
        assert_eq!(r1.meta.fields_preset.as_deref(), Some("gas_only"));
        assert_eq!(r1.meta.has_stars, Some(false));
        assert_eq!(cutout_hits.load(AtomicOrdering::SeqCst), 1);

        // 2. Request gas_only again -> cache hit (hits still 1)
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/fetch-cutout")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "sim": "TNG50-1",
                            "snap": 99,
                            "subhalo_id": 488530,
                            "fields_preset": "gas_only"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let r2: TngFetchCutoutResponse =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert!(r2.cached);
        assert_eq!(cutout_hits.load(AtomicOrdering::SeqCst), 1);

        // 3. Request standard -> MUST NOT return stale gas_only cache! Re-fetches (hits = 2)
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/fetch-cutout")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "sim": "TNG50-1",
                            "snap": 99,
                            "subhalo_id": 488530,
                            "fields_preset": "standard"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let r3: TngFetchCutoutResponse =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert!(!r3.cached, "Stale gas_only cache MUST NOT satisfy standard preset");
        assert_eq!(r3.meta.fields_preset.as_deref(), Some("standard"));
        assert_eq!(r3.meta.has_stars, Some(true));
        assert_eq!(cutout_hits.load(AtomicOrdering::SeqCst), 2);

        // 4. Subsequent standard request -> instant SSD cache hit (hits still 2)
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/fetch-cutout")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "sim": "TNG50-1",
                            "snap": 99,
                            "subhalo_id": 488530,
                            "fields_preset": "standard"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let r4: TngFetchCutoutResponse =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert!(r4.cached);
        assert_eq!(cutout_hits.load(AtomicOrdering::SeqCst), 2);

        let _ = std::fs::remove_dir_all(&cache_dir);
    }

    #[tokio::test]
    async fn multi_category_search_filters_allowlist_pagination_and_injection_rejection() {
        let valid_key = "multi_cat_search_key";
        let mock_router = Router::new().route(
            "/api/{sim}/snapshots/{snap}/subhalos/",
            get(move |Query(q): Query<HashMap<String, String>>| async move {
                assert_eq!(q.get("order_by").map(String::as_str), Some("-vmax"));
                assert_eq!(q.get("offset").map(String::as_str), Some("20"));
                assert_eq!(q.get("limit").map(String::as_str), Some("10"));
                assert!(q.contains_key("mass_stars__gt"));
                assert!(q.contains_key("gasmetallicity__lt"));
                assert!(q.contains_key("halfmassrad_stars__gt"));
                assert!(q.contains_key("stellarphotometrics_r__lt"));
                assert_eq!(q.get("len_gas__gte").map(String::as_str), Some("1000"));
                assert_eq!(q.get("primary_flag").map(String::as_str), Some("1"));
                (
                    StatusCode::OK,
                    Json(serde_json::json!({
                        "count": 85,
                        "results": [
                            {
                                "id": 123456,
                                "mass_stars": log_msun_to_tng_mass(10.55),
                                "mass": log_msun_to_tng_mass(12.01),
                                "mass_gas": log_msun_to_tng_mass(10.10),
                                "mass_bhs": log_msun_to_tng_mass(8.20),
                                "sfr": 3.25,
                                "halfmassrad_stars": 4.2,
                                "vmax": 215.4,
                                "veldisp": 142.0,
                                "gasmetallicity": 0.0045,
                                "starmetallicity": 0.011,
                                "stellarphotometrics_r": -21.4,
                                "len_gas": 42000,
                                "len_stars": 19500,
                                "primary_flag": 1,
                                "grnr": 42
                            }
                        ]
                    })),
                )
                    .into_response()
            }),
        );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, mock_router).await;
        });

        let cache_dir = temp_test_dir("multi-cat-search");
        let app_state = AppState::new("/nonexistent-ui", &cache_dir).with_tng_api_config(
            TngApiConfig {
                api_base: format!("http://{addr}/api"),
                server_api_key: Some(valid_key.to_string()),
                retry_delays_ms: vec![1],
                ..TngApiConfig::default()
            },
        );
        let app = crate::build_router(app_state);

        // 1. GET /api/tng/search-fields returns 6 categories & >= 38 allowlisted fields
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/tng/search-fields")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let sf: Value =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(sf["categories"].as_array().unwrap().len(), 6);
        assert!(sf["fields"].as_array().unwrap().len() >= 38);

        // 2. Valid multi-category search with pagination + order_by -vmax
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/search")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "sim": "TNG50-1",
                            "snap": 99,
                            "limit": 10,
                            "offset": 20,
                            "order_by": "-vmax",
                            "filters": [
                                { "field": "mass_stars", "min": 10.0, "max": 11.0 },
                                { "field": "gasmetallicity", "max": 0.006 },
                                { "field": "halfmassrad_stars", "min": 2.0 },
                                { "field": "stellarphotometrics_r", "min": -23.0, "max": -19.5 },
                                { "field": "len_gas", "min": 1000 },
                                { "field": "primary_flag", "eq": "1" }
                            ]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let res_json: Value =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(res_json["count"], 85);
        assert_eq!(res_json["offset"], 20);
        assert_eq!(res_json["has_prev"], true);
        assert_eq!(res_json["has_next"], true);
        let row = &res_json["results"][0];
        assert_eq!(row["id"], 123456);
        assert!((row["vmax"].as_f64().unwrap() - 215.4).abs() < 1e-6);
        assert_eq!(row["grnr"], 42);
        assert!((row["extra_fields"]["stellarphotometrics_r"].as_f64().unwrap() - (-21.4)).abs() < 1e-6);

        // 3. Injection / unknown field MUST be rejected with HTTP 400
        for bad_payload in [
            serde_json::json!({
                "sim": "TNG50-1",
                "snap": 99,
                "filters": [{ "field": "mass_stars&evil=1", "min": 10.0 }]
            }),
            serde_json::json!({
                "sim": "TNG50-1",
                "snap": 99,
                "filters": [{ "field": "../etc/passwd", "min": 1.0 }]
            }),
            serde_json::json!({
                "sim": "TNG50-1",
                "snap": 99,
                "order_by": "-vmax&injected=1"
            }),
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/tng/search")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(bad_payload.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        }

        let _ = std::fs::remove_dir_all(&cache_dir);
    }

    #[test]
    fn wave53b_cutout_profiles_generate_expected_field_subsets() {
        let sim_info = validate_sim("TNG50-1").unwrap();
        let meta = parse_subhalo_meta(
            "TNG50-1",
            99,
            488530,
            &serde_json::json!({
                "id": 488530,
                "len_gas": 25000,
                "len_stars": 8000,
                "len_bhs": 1,
                "len_dm": 40000
            }),
        );

        // Default (None) resolves to smart cgm_minimal
        let (def_name, def_q) = resolve_cutout_query(None).unwrap();
        assert_eq!(def_name, "cgm_minimal");
        assert_eq!(def_q, CUTOUT_QUERY_CGM_MINIMAL);
        assert!(def_q.contains("Coordinates"));
        assert!(def_q.contains("ElectronAbundance"));
        assert!(def_q.contains("GFM_Metallicity"));
        assert!(def_q.contains("StarFormationRate"));
        assert!(def_q.contains("NeutralHydrogenAbundance"));
        assert!(def_q.contains("GFM_Metals"));
        assert!(!def_q.contains("MagneticField"));

        // Mini-snapshot retry drops exactly the two full-snapshot-only fields
        assert_eq!(
            CUTOUT_QUERY_CGM_MINIMAL,
            format!("{CUTOUT_QUERY_CGM_MINI_SNAPSHOT},NeutralHydrogenAbundance,GFM_Metals")
        );

        // mhd_metals adds MagneticField
        let (mhd_name, mhd_q) = resolve_cutout_query(Some("mhd_metals")).unwrap();
        assert_eq!(mhd_name, "mhd_metals");
        assert!(mhd_q.contains("MagneticField"));
        assert!(mhd_q.contains("GFM_Metals"));
        assert!(mhd_q.contains("NeutralHydrogenAbundance"));

        let eff_min = build_effective_cutout_query(sim_info, "cgm_minimal", &meta);
        let eff_mhd = build_effective_cutout_query(sim_info, "mhd_metals", &meta);
        let eff_full = build_effective_cutout_query(sim_info, "full", &meta);
        assert_eq!(eff_min, CUTOUT_QUERY_CGM_MINIMAL);
        assert_eq!(eff_mhd, CUTOUT_QUERY_MHD_METALS);
        assert!(eff_full.contains("gas=all"));
        assert!(eff_full.contains("stars=all"));

        // Invalid profile rejected
        assert!(resolve_cutout_query(Some("evil&gas=all")).is_err());
    }

    #[tokio::test]
    async fn wave53b_hop1_403_without_token_param_retries_without_api_key_and_succeeds() {
        let valid_key = "wave53b_hop1_redirect_key";
        let hop1_with_key_hits = Arc::new(AtomicUsize::new(0));
        let hop1_without_key_hits = Arc::new(AtomicUsize::new(0));
        let hk_clone = Arc::clone(&hop1_with_key_hits);
        let hnk_clone = Arc::clone(&hop1_without_key_hits);

        // Simulates live data-eu.tng-project.org behavior where hop=1 has NO `?token=` query param
        // and rejects any request carrying `api-key` with HTTP 403, succeeding only without `api-key`!
        let mock_router = Router::new()
            .route(
                "/api/{sim}/snapshots/{snap}/subhalos/{id}/",
                get(move |headers: HeaderMap| async move {
                    let key_ok = headers
                        .get("api-key")
                        .and_then(|v| v.to_str().ok())
                        == Some(valid_key);
                    if !key_ok {
                        return (StatusCode::FORBIDDEN, "missing key").into_response();
                    }
                    (
                        StatusCode::OK,
                        Json(serde_json::json!({
                            "id": 472,
                            "len_gas": 12000,
                            "len_stars": 3000,
                            "len_bhs": 1
                        })),
                    )
                        .into_response()
                }),
            )
            .route(
                "/api/{sim}/snapshots/{snap}/subhalos/{id}/cutout.hdf5",
                get(move |headers: HeaderMap, Query(q): Query<HashMap<String, String>>| async move {
                    let key_ok = headers
                        .get("api-key")
                        .and_then(|v| v.to_str().ok())
                        == Some(valid_key);
                    if !key_ok {
                        return (StatusCode::FORBIDDEN, "hop0 requires key").into_response();
                    }
                    assert!(
                        q.get("gas").is_some_and(|g| g.contains("ElectronAbundance") && g.contains("GFM_Metals") && !g.contains("MagneticField")),
                        "Expected cgm_minimal gas fields in cutout query, got: {q:?}"
                    );
                    // Redirect WITHOUT any `?token=` query parameter!
                    (
                        StatusCode::FOUND,
                        [(header::LOCATION, "/eu-mirror/subhalo_472_cutout.hdf5")],
                    )
                        .into_response()
                }),
            )
            .route(
                "/eu-mirror/subhalo_472_cutout.hdf5",
                get(move |headers: HeaderMap| {
                    let hk = Arc::clone(&hk_clone);
                    let hnk = Arc::clone(&hnk_clone);
                    async move {
                        if headers.contains_key("api-key") {
                            hk.fetch_add(1, AtomicOrdering::SeqCst);
                            return (
                                StatusCode::FORBIDDEN,
                                "<html><title>403 Forbidden</title></html>",
                            )
                                .into_response();
                        }
                        hnk.fetch_add(1, AtomicOrdering::SeqCst);
                        let mut payload =
                            b"\x89HDF\r\n\x1a\n\x02________________Header__PartType0__".to_vec();
                        payload.resize(128, b'_');
                        (StatusCode::OK, payload).into_response()
                    }
                }),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, mock_router).await;
        });

        let cache_dir = temp_test_dir("w53b-hop1-403-notoken");
        let app_state = AppState::new("/nonexistent-ui", &cache_dir).with_tng_api_config(
            TngApiConfig {
                api_base: format!("http://{addr}/api"),
                server_api_key: Some(valid_key.to_string()),
                retry_delays_ms: vec![1],
                ..TngApiConfig::default()
            },
        );
        let app = crate::build_router(app_state);

        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/fetch-cutout")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "sim": "TNG50-1",
                            "snap": 99,
                            "subhalo_id": 472,
                            "cutout_profile": "cgm_minimal"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body: TngFetchCutoutResponse =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(body.fields_preset, "cgm_minimal");
        assert!(!body.cached);
        assert_eq!(body.bytes, 128);
        assert!(body.meta.sha256_short.as_deref().is_some_and(|s| s.len() == 12));
        assert_eq!(hop1_with_key_hits.load(AtomicOrdering::SeqCst), 1);
        assert_eq!(hop1_without_key_hits.load(AtomicOrdering::SeqCst), 1);

        let _ = std::fs::remove_dir_all(&cache_dir);
    }

    #[tokio::test]
    async fn wave53b_504_transient_retry_and_cache_and_batch_endpoints() {
        let valid_key = "wave53b_batch_and_504_key";
        let sub100_attempts = Arc::new(AtomicUsize::new(0));
        let sub100_clone = Arc::clone(&sub100_attempts);

        let mock_router = Router::new()
            .route(
                "/api/{sim}/snapshots/{snap}/subhalos/{id}/",
                get(|AxumPath((_sim, _snap, id)): AxumPath<(String, u32, u64)>| async move {
                    (
                        StatusCode::OK,
                        Json(serde_json::json!({
                            "id": id,
                            "len_gas": 6000,
                            "len_stars": 1200,
                            "len_bhs": 1
                        })),
                    )
                        .into_response()
                }),
            )
            .route(
                "/api/{sim}/snapshots/{snap}/subhalos/{id}/cutout.hdf5",
                get(
                    move |AxumPath((_sim, _snap, id)): AxumPath<(String, u32, u64)>,
                          Query(q): Query<HashMap<String, String>>| {
                        let c100 = Arc::clone(&sub100_clone);
                        async move {
                            assert!(
                                q.get("gas")
                                    .is_some_and(|g| g.contains("MagneticField") && g.contains("GFM_Metals")),
                                "Expected mhd_metals query fields, got {q:?}"
                            );
                            if id == 100 && c100.fetch_add(1, AtomicOrdering::SeqCst) == 0 {
                                return (
                                    StatusCode::GATEWAY_TIMEOUT,
                                    "<html><title>504 Gateway Time-out</title></html>",
                                )
                                    .into_response();
                            }
                            let mut payload = b"\x89HDF\r\n\x1a\n\x02________".to_vec();
                            payload.extend_from_slice(
                                format!("sub_{id}__Header__PartType0__").as_bytes(),
                            );
                            payload.resize(112, b'_');
                            (StatusCode::OK, payload).into_response()
                        }
                    },
                ),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, mock_router).await;
        });

        let cache_dir = temp_test_dir("w53b-batch-cache");
        let app_state = AppState::new("/nonexistent-ui", &cache_dir).with_tng_api_config(
            TngApiConfig {
                api_base: format!("http://{addr}/api"),
                server_api_key: Some(valid_key.to_string()),
                retry_delays_ms: vec![1, 1],
                ..TngApiConfig::default()
            },
        );
        let app = crate::build_router(app_state);

        // 1. POST /api/tng/batch-fetch with 2 subhalos (subhalo 100 hits 504 on first try then succeeds!)
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/batch-fetch")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "sim": "TNG50-1",
                            "snap": 99,
                            "subhalo_ids": [100, 101, 100],
                            "cutout_profile": "mhd_metals"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let batch: TngBatchFetchResponse =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(batch.total, 2, "Duplicate subhalo ID 100 must be deduplicated");
        assert_eq!(batch.succeeded, 2);
        assert_eq!(batch.downloaded, 2);
        assert_eq!(batch.failed, 0);
        assert_eq!(batch.cutout_profile, "mhd_metals");
        assert_eq!(sub100_attempts.load(AtomicOrdering::SeqCst), 2);

        // 2. GET /api/tng/cache lists both cutouts with SHA-256 telemetry
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/tng/cache")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let cache_list: TngCacheListResponse =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(cache_list.total_count, 2);
        assert_eq!(cache_list.total_bytes, 224);
        assert!(cache_list
            .cached_cutouts
            .iter()
            .all(|c| c.sha256_short.as_deref().is_some_and(|s| s.len() == 12)));

        // 3. DELETE /api/tng/cache/TNG50-1/99/100 removes only subhalo 100
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("DELETE")
                    .uri("/api/tng/cache/TNG50-1/99/100")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let del: TngCacheDeleteResponse =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert!(del.deleted);
        assert!(del.freed_bytes >= 112);
        assert_eq!(del.remaining_count, 1);

        let _ = std::fs::remove_dir_all(&cache_dir);
    }

    #[test]
    fn cache_satisfies_preset_enforces_exact_field_superset_matrix() {
        let hydro = validate_sim("TNG50-1").unwrap();
        let dark = validate_sim("TNG50-1-Dark").unwrap();

        let make_meta = |preset: Option<&str>, len_stars: Option<u64>, has_stars: Option<bool>, has_dm: Option<bool>| {
            let mut m = parse_subhalo_meta("TNG50-1", 99, 42, &serde_json::json!({}));
            m.fields_preset = preset.map(str::to_string);
            m.len_stars = len_stars;
            m.has_stars = has_stars;
            m.has_dm = has_dm;
            m.cutout_query = preset
                .and_then(|p| resolve_cutout_query(Some(p)).ok())
                .map(|(_, q)| q.to_string());
            m
        };

        // Full 6x5 hydro transition matrix: (cached_preset, requested_preset) -> expected
        let requested_all = ["cgm_minimal", "gas_only", "mhd_metals", "standard", "full"];
        let matrix: &[(&str, [bool; 5])] = &[
            //                 cgm_min, gas_only, mhd_met, standard, full
            ("fallback",      [false,   false,    false,   false,    false]),
            ("cgm_minimal",   [true,    false,    false,   false,    false]),
            ("gas_only",      [false,   true,     false,   false,    false]),
            ("mhd_metals",    [true,    false,    true,    false,    false]),
            ("standard",      [false,   true,     false,   true,     false]),
            ("full",          [true,    true,     true,    true,     true]),
        ];

        for &(cached, expected_row) in matrix {
            let has_stars = Some(matches!(cached, "standard" | "full"));
            let has_dm = Some(cached == "full");
            let meta = make_meta(Some(cached), Some(500), has_stars, has_dm);
            for (i, &req) in requested_all.iter().enumerate() {
                let got = cache_satisfies_preset(hydro, req, Some(&meta), None);
                assert_eq!(
                    got, expected_row[i],
                    "hydro matrix mismatch for cached={cached:?} -> requested={req:?}"
                );
            }
        }

        // Star guard on standard/full when len_stars > 0 vs len_stars == 0
        let std_missing_stars = make_meta(Some("standard"), Some(100), Some(false), Some(false));
        assert!(!cache_satisfies_preset(hydro, "standard", Some(&std_missing_stars), None));
        let std_zero_stars = make_meta(Some("standard"), Some(0), Some(false), Some(false));
        assert!(cache_satisfies_preset(hydro, "standard", Some(&std_zero_stars), None));

        // `cgm_minimal` caches from before #1628 (no recorded query) lack GFM_Metals; a mini-snapshot retry does not
        let mut stale_min = make_meta(Some("cgm_minimal"), Some(500), Some(false), Some(false));
        stale_min.cutout_query = None;
        assert!(
            !cache_satisfies_preset(hydro, "cgm_minimal", Some(&stale_min), None),
            "Pre-#1628 cgm_minimal cache without GFM_Metals must not satisfy the new default"
        );
        stale_min.cutout_query = Some(CUTOUT_QUERY_CGM_MINI_SNAPSHOT.to_string());
        assert!(cache_satisfies_preset(hydro, "cgm_minimal", Some(&stale_min), None));

        // Legacy entries with fields_preset == None
        let legacy_no_dm = make_meta(None, Some(100), Some(true), Some(false));
        assert!(
            !cache_satisfies_preset(hydro, "cgm_minimal", Some(&legacy_no_dm), None),
            "Legacy non-full cache without GFM_Metals must not satisfy cgm_minimal"
        );
        assert!(cache_satisfies_preset(hydro, "gas_only", Some(&legacy_no_dm), None));
        assert!(
            !cache_satisfies_preset(hydro, "mhd_metals", Some(&legacy_no_dm), None),
            "Legacy non-full cache without GFM_Metals must not satisfy mhd_metals"
        );
        assert!(cache_satisfies_preset(hydro, "standard", Some(&legacy_no_dm), None));
        assert!(!cache_satisfies_preset(hydro, "full", Some(&legacy_no_dm), None));

        let legacy_full = make_meta(None, Some(100), Some(true), Some(true));
        assert!(cache_satisfies_preset(hydro, "cgm_minimal", Some(&legacy_full), None));
        assert!(cache_satisfies_preset(hydro, "mhd_metals", Some(&legacy_full), None));
        assert!(cache_satisfies_preset(hydro, "full", Some(&legacy_full), None));

        // -Dark simulation matrix: `full` (`dm=all`) strictly requires cached `full`
        let dark_default = make_meta(Some("dark"), Some(0), Some(false), Some(true));
        assert!(cache_satisfies_preset(dark, "standard", Some(&dark_default), None));
        assert!(cache_satisfies_preset(dark, "cgm_minimal", Some(&dark_default), None));
        assert!(
            !cache_satisfies_preset(dark, "full", Some(&dark_default), None),
            "-Dark cached `dark` (dm=Coordinates,Velocities) must NOT satisfy `full` (dm=all)"
        );

        let dark_full = make_meta(Some("full"), Some(0), Some(false), Some(true));
        assert!(cache_satisfies_preset(dark, "standard", Some(&dark_full), None));
        assert!(cache_satisfies_preset(dark, "full", Some(&dark_full), None));

        let dark_fallback = make_meta(Some("fallback"), Some(0), Some(false), Some(true));
        assert!(!cache_satisfies_preset(dark, "standard", Some(&dark_fallback), None));
        assert!(!cache_satisfies_preset(dark, "full", Some(&dark_fallback), None));

        let dark_legacy = make_meta(None, Some(0), Some(false), Some(true));
        assert!(cache_satisfies_preset(dark, "standard", Some(&dark_legacy), None));
        assert!(!cache_satisfies_preset(dark, "full", Some(&dark_legacy), None));
    }

    #[tokio::test]
    async fn fallback_cutout_does_not_poison_meta_json_and_preset_cache_validates_fields() {
        let valid_key = "issue445_fallback_poison_key";
        let fail_first_standard = Arc::new(AtomicUsize::new(1));
        let cutout_hits = Arc::new(AtomicUsize::new(0));
        let fail_clone = Arc::clone(&fail_first_standard);
        let hits_clone = Arc::clone(&cutout_hits);

        let mock_router = Router::new()
            .route(
                "/api/{sim}/snapshots/{snap}/subhalos/{id}/",
                get(
                    |AxumPath((sim, _snap, id)): AxumPath<(String, u32, u64)>| async move {
                        let is_dark = sim.ends_with("-Dark");
                        (
                            StatusCode::OK,
                            Json(serde_json::json!({
                                "id": id,
                                "len_gas": if is_dark { 0 } else { 5000 },
                                "len_stars": if is_dark { 0 } else { 1000 },
                                "len_bhs": if is_dark { 0 } else { 1 },
                                "len_dm": 10000
                            })),
                        )
                            .into_response()
                    },
                ),
            )
            .route(
                "/api/{sim}/snapshots/{snap}/subhalos/{id}/cutout.hdf5",
                get(
                    move |AxumPath((sim, _snap, _id)): AxumPath<(String, u32, u64)>,
                          Query(q): Query<HashMap<String, String>>| {
                        let fail_flag = Arc::clone(&fail_clone);
                        let hits = Arc::clone(&hits_clone);
                        async move {
                            // First standard request triggers a retryable field error -> forces fallback retry
                            if !sim.ends_with("-Dark")
                                && q.get("gas").is_some_and(|g| g.contains("MagneticField"))
                                && fail_flag.swap(0, AtomicOrdering::SeqCst) == 1
                            {
                                return (
                                    StatusCode::BAD_REQUEST,
                                    Json(serde_json::json!({
                                        "detail": "Field MagneticField not available in mini-snapshot"
                                    })),
                                )
                                    .into_response();
                            }

                            hits.fetch_add(1, AtomicOrdering::SeqCst);
                            let mut payload = b"\x89HDF\r\n\x1a\n\x02________Header__".to_vec();
                            if sim.ends_with("-Dark") {
                                payload.extend_from_slice(b"PartType1__");
                                if q.get("dm").map(String::as_str) == Some("all") {
                                    payload.extend_from_slice(b"DM_ALL__");
                                }
                            } else {
                                payload.extend_from_slice(b"PartType0__");
                                if q.contains_key("stars") {
                                    payload.extend_from_slice(b"PartType4__");
                                }
                                if q.contains_key("bhs") {
                                    payload.extend_from_slice(b"PartType5__");
                                }
                                if q.contains_key("dm") {
                                    payload.extend_from_slice(b"PartType1__");
                                }
                            }
                            payload.resize(128, b'_');
                            (StatusCode::OK, payload).into_response()
                        }
                    },
                ),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, mock_router).await;
        });

        let cache_dir = temp_test_dir("issue445-preset-cache");
        let app_state = AppState::new("/nonexistent-ui", &cache_dir).with_tng_api_config(
            TngApiConfig {
                api_base: format!("http://{addr}/api"),
                server_api_key: Some(valid_key.to_string()),
                retry_delays_ms: vec![1],
                ..TngApiConfig::default()
            },
        );
        let app = crate::build_router(app_state);

        let fetch = |sim: &'static str, preset: &'static str| {
            let app = app.clone();
            async move {
                let resp = app
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri("/api/tng/fetch-cutout")
                            .header(header::CONTENT_TYPE, "application/json")
                            .body(Body::from(
                                serde_json::json!({
                                    "sim": sim,
                                    "snap": 99,
                                    "subhalo_id": 44500,
                                    "fields_preset": preset
                                })
                                .to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp.status(), StatusCode::OK);
                serde_json::from_slice::<TngFetchCutoutResponse>(
                    &resp.into_body().collect().await.unwrap().to_bytes(),
                )
                .unwrap()
            }
        };

        // 1. Request standard -> 400 triggers fallback -> MUST persist "fallback" in meta.json (not "standard")
        let r1 = fetch("TNG50-1", "standard").await;
        assert!(!r1.cached);
        assert_eq!(r1.fields_preset, "fallback");
        assert_eq!(r1.meta.fields_preset.as_deref(), Some("fallback"));
        assert_eq!(cutout_hits.load(AtomicOrdering::SeqCst), 1);

        let meta_disk_bytes =
            std::fs::read(subhalo_cache_dir(&cache_dir, "TNG50-1", 99, 44500).join("meta.json"))
                .unwrap();
        let meta_disk: TngSubhaloMeta = serde_json::from_slice(&meta_disk_bytes).unwrap();
        assert_eq!(
            meta_disk.fields_preset.as_deref(),
            Some("fallback"),
            "meta.json on disk must record 'fallback', never the unfulfilled 'standard' preset"
        );

        // 2. Subsequent cgm_minimal request MUST NOT hit the degraded fallback cache
        let r2 = fetch("TNG50-1", "cgm_minimal").await;
        assert!(!r2.cached, "Fallback cutout must NOT satisfy cgm_minimal");
        assert_eq!(r2.meta.fields_preset.as_deref(), Some("cgm_minimal"));
        assert_eq!(cutout_hits.load(AtomicOrdering::SeqCst), 2);

        // 3. Cached cgm_minimal MUST NOT satisfy gas_only (missing MagneticField)
        let r3 = fetch("TNG50-1", "gas_only").await;
        assert!(!r3.cached, "cgm_minimal cutout must NOT satisfy gas_only");
        assert_eq!(r3.meta.fields_preset.as_deref(), Some("gas_only"));
        assert_eq!(cutout_hits.load(AtomicOrdering::SeqCst), 3);

        // 4. Cached gas_only MUST NOT satisfy mhd_metals (missing GFM_Metals)
        let r4 = fetch("TNG50-1", "mhd_metals").await;
        assert!(!r4.cached, "gas_only cutout must NOT satisfy mhd_metals");
        assert_eq!(r4.meta.fields_preset.as_deref(), Some("mhd_metals"));
        assert_eq!(cutout_hits.load(AtomicOrdering::SeqCst), 4);

        // 5. Cached mhd_metals MUST satisfy cgm_minimal (cache HIT!)
        let r5 = fetch("TNG50-1", "cgm_minimal").await;
        assert!(r5.cached, "mhd_metals cutout MUST satisfy cgm_minimal");
        assert_eq!(cutout_hits.load(AtomicOrdering::SeqCst), 4);

        // 6. Cached mhd_metals MUST NOT satisfy standard (missing NeutralHydrogenAbundance, stars, bhs)
        let r6 = fetch("TNG50-1", "standard").await;
        assert!(!r6.cached, "mhd_metals cutout must NOT satisfy standard");
        assert_eq!(r6.meta.fields_preset.as_deref(), Some("standard"));
        assert_eq!(cutout_hits.load(AtomicOrdering::SeqCst), 5);

        // 7. Cached standard MUST NOT satisfy mhd_metals (standard lacks GFM_Metals)
        let r7 = fetch("TNG50-1", "mhd_metals").await;
        assert!(!r7.cached, "standard cutout must NOT satisfy mhd_metals");
        assert_eq!(r7.meta.fields_preset.as_deref(), Some("mhd_metals"));
        assert_eq!(cutout_hits.load(AtomicOrdering::SeqCst), 6);

        // 8. -Dark simulation: standard caches "dark", does NOT satisfy "full" (dm=all)
        let d1 = fetch("TNG50-1-Dark", "standard").await;
        assert!(!d1.cached);
        assert_eq!(d1.fields_preset, "dark");
        assert_eq!(d1.meta.fields_preset.as_deref(), Some("dark"));
        assert_eq!(cutout_hits.load(AtomicOrdering::SeqCst), 7);

        let d2 = fetch("TNG50-1-Dark", "standard").await;
        assert!(d2.cached);
        assert_eq!(cutout_hits.load(AtomicOrdering::SeqCst), 7);

        let d3 = fetch("TNG50-1-Dark", "full").await;
        assert!(!d3.cached, "-Dark cached 'dark' must NOT satisfy 'full' (dm=all)");
        assert_eq!(d3.fields_preset, "full");
        assert_eq!(d3.meta.fields_preset.as_deref(), Some("full"));
        assert_eq!(cutout_hits.load(AtomicOrdering::SeqCst), 8);

        let d4 = fetch("TNG50-1-Dark", "full").await;
        assert!(d4.cached);
        assert_eq!(cutout_hits.load(AtomicOrdering::SeqCst), 8);

        let _ = std::fs::remove_dir_all(&cache_dir);
    }

    #[tokio::test]
    async fn cgm_minimal_retries_without_full_snapshot_fields_on_mini_snapshot_400() {
        let valid_key = "issue1628_mini_snapshot_key";
        let queries = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        let q_clone = Arc::clone(&queries);
        let mock_router = Router::new()
            .route(
                "/api/{sim}/snapshots/{snap}/subhalos/{id}/",
                get(|| async {
                    Json(serde_json::json!({"id": 7, "len_gas": 100, "len_stars": 10, "len_bhs": 0}))
                }),
            )
            .route(
                "/api/{sim}/snapshots/{snap}/subhalos/{id}/cutout.hdf5",
                get(move |Query(q): Query<HashMap<String, String>>| {
                    let seen = Arc::clone(&q_clone);
                    async move {
                        let gas = q.get("gas").cloned().unwrap_or_default();
                        seen.lock().unwrap().push(gas.clone());
                        // Live TNG answer for full-snapshot-only fields at a mini snapshot
                        if gas.contains("GFM_Metals") || gas.contains("NeutralHydrogenAbundance") {
                            return (StatusCode::BAD_REQUEST, Json(serde_json::json!(["Invalid input."])))
                                .into_response();
                        }
                        let mut payload = b"\x89HDF\r\n\x1a\n\x02________Header__PartType0__".to_vec();
                        payload.resize(128, b'_');
                        (StatusCode::OK, payload).into_response()
                    }
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, mock_router).await;
        });
        let cache_dir = temp_test_dir("issue1628-mini-snapshot");
        let app = crate::build_router(AppState::new("/nonexistent-ui", &cache_dir).with_tng_api_config(
            TngApiConfig {
                api_base: format!("http://{addr}/api"),
                server_api_key: Some(valid_key.to_string()),
                retry_delays_ms: vec![1],
                ..TngApiConfig::default()
            },
        ));
        let fetch = || {
            let app = app.clone();
            async move {
                let resp = app
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri("/api/tng/fetch-cutout")
                            .header(header::CONTENT_TYPE, "application/json")
                            .body(Body::from(
                                serde_json::json!({"sim": "TNG50-1", "snap": 98, "subhalo_id": 7}).to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp.status(), StatusCode::OK);
                serde_json::from_slice::<TngFetchCutoutResponse>(
                    &resp.into_body().collect().await.unwrap().to_bytes(),
                )
                .unwrap()
            }
        };

        let r1 = fetch().await;
        assert!(!r1.cached);
        assert_eq!(r1.fields_preset, "cgm_minimal");
        assert_eq!(r1.meta.cutout_query.as_deref(), Some(CUTOUT_QUERY_CGM_MINI_SNAPSHOT));
        {
            let seen = queries.lock().unwrap();
            assert_eq!(seen.len(), 2, "one rejected default request, one mini-snapshot retry: {seen:?}");
            assert_eq!(format!("gas={}", seen[0]), CUTOUT_QUERY_CGM_MINIMAL);
            assert_eq!(format!("gas={}", seen[1]), CUTOUT_QUERY_CGM_MINI_SNAPSHOT);
        }

        // The mini-snapshot cutout is the most this snapshot offers, so it is a cache hit
        let r2 = fetch().await;
        assert!(r2.cached);
        assert_eq!(queries.lock().unwrap().len(), 2);

        let _ = std::fs::remove_dir_all(&cache_dir);
    }

    #[tokio::test]
    async fn tng_handlers_enforce_bounded_upstream_metadata_and_cutout_content_length() {
        use axum::routing::get;
        use std::sync::atomic::AtomicBool;

        let oversize_flag = Arc::new(AtomicBool::new(false));
        let oversize_for_root = oversize_flag.clone();
        let oversize_for_search = oversize_flag.clone();

        let mock_tng = axum::Router::new()
            .route(
                "/api/",
                get(move || {
                    let big = oversize_for_root.load(AtomicOrdering::SeqCst);
                    async move {
                        if big {
                            serde_json::json!({
                                "simulations": [{"name": "TNG50-1"}],
                                "padding": "A".repeat(2048)
                            })
                            .to_string()
                        } else {
                            serde_json::json!({
                                "simulations": [{"name": "TNG50-1"}]
                            })
                            .to_string()
                        }
                    }
                }),
            )
            .route(
                "/api/TNG50-1/snapshots/99/subhalos/",
                get(move || {
                    let big = oversize_for_search.load(AtomicOrdering::SeqCst);
                    async move {
                        if big {
                            serde_json::json!({
                                "count": 1,
                                "results": [{"id": 1, "pad": "B".repeat(2048)}]
                            })
                            .to_string()
                        } else {
                            serde_json::json!({
                                "count": 1,
                                "results": [{"id": 42, "mass_log_msun": 11.5}]
                            })
                            .to_string()
                        }
                    }
                }),
            )
            .route(
                "/api/TNG50-1/snapshots/99/subhalos/42/cutout.hdf5",
                get(|| async { "C".repeat(2048) }),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let mock_handle = tokio::spawn(async move {
            let _ = axum::serve(listener, mock_tng).await;
        });

        let cache_dir = std::env::temp_dir().join(format!(
            "cgs-tng-bounded-http-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&cache_dir).unwrap();
        let state = AppState::new(cache_dir.join("ui"), cache_dir.clone()).with_tng_api_config(
            TngApiConfig {
                api_base: format!("http://{addr}/api"),
                server_api_key: Some("test-tng-key".into()),
                request_timeout: Duration::from_secs(5),
                download_timeout: Duration::from_secs(5),
                retry_delays_ms: vec![],
                max_metadata_bytes: 512,
                ..TngApiConfig::default()
            },
        );
        let app = crate::build_router(state);

        // 1. Valid bounded verify-key and search succeed
        let verify_ok = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/verify-key")
                    .header("content-type", "application/json")
                    .body(Body::from("{}"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(verify_ok.status(), StatusCode::OK);
        let verify_ok_json: Value =
            serde_json::from_slice(&verify_ok.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(verify_ok_json["valid"], Value::Bool(true));

        let search_ok = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/search")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "sim": "TNG50-1",
                            "snap": 99,
                            "limit": 5
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(search_ok.status(), StatusCode::OK);

        // 2. Oversized verify-key and search are rejected with 502 Bad Gateway
        oversize_flag.store(true, AtomicOrdering::SeqCst);

        let verify_big = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/verify-key")
                    .header("content-type", "application/json")
                    .body(Body::from("{}"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(verify_big.status(), StatusCode::OK);
        let verify_big_json: Value =
            serde_json::from_slice(&verify_big.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(verify_big_json["valid"], Value::Bool(false));
        assert_eq!(
            verify_big_json["status_code"],
            Value::from(StatusCode::BAD_GATEWAY.as_u16())
        );

        let search_big = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/search")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "sim": "TNG50-1",
                            "snap": 99,
                            "limit": 5
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(search_big.status(), StatusCode::BAD_GATEWAY);

        // 3. stream_response_atomic rejects oversized Content-Length upfront with 413
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let resp = client
            .get(format!(
                "http://{addr}/api/TNG50-1/snapshots/99/subhalos/42/cutout.hdf5"
            ))
            .send()
            .await
            .unwrap();
        let dest = cache_dir.join("cutout_should_not_exist.hdf5");
        let err = stream_response_atomic(resp, &dest, 512, None)
            .await
            .expect_err("oversized cutout Content-Length must be rejected upfront");
        assert_eq!(err.status_code(), StatusCode::PAYLOAD_TOO_LARGE.as_u16());
        assert!(!dest.exists(), "rejected cutout must not create destination file");

        mock_handle.abort();
        let _ = std::fs::remove_dir_all(&cache_dir);
    }

    #[test]
    fn cached_cutouts_expose_logical_paths_only_and_config_shares_http_client() {
        let uniq = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let cache_dir = std::env::temp_dir().join(format!("cgs-tng-logical-path-{uniq}"));
        let sub_dir = subhalo_cache_dir(&cache_dir, "TNG50-1", 99, 488530);
        std::fs::create_dir_all(&sub_dir).unwrap();
        std::fs::write(sub_dir.join("cutout.hdf5"), b"fake-hdf5-cutout").unwrap();
        std::fs::write(sub_dir.join("mpb.hdf5"), b"fake-hdf5-mpb").unwrap();

        let entries = enumerate_cached_cutouts(&cache_dir);
        assert_eq!(entries.len(), 1);
        let entry = &entries[0];
        assert_eq!(
            entry.path,
            "tng/TNG50-1/snap_099/subhalo_488530/cutout.hdf5"
        );
        assert_eq!(
            entry.mpb_path.as_deref(),
            Some("tng/TNG50-1/snap_099/subhalo_488530/mpb.hdf5")
        );
        let root_str = cache_dir.to_string_lossy();
        assert!(!entry.path.contains(root_str.as_ref()));
        assert!(!entry.mpb_path.as_deref().unwrap().contains(root_str.as_ref()));

        // Logical cutout identifiers round-trip cleanly back to the real SSD cache file
        // while rejecting traversal, unknown simulations, or non-cutout targets.
        let resolved = resolve_logical_tng_cutout_path(&cache_dir, &entry.path)
            .expect("logical cutout path must resolve against cache_root");
        assert_eq!(resolved, sub_dir.join("cutout.hdf5"));
        assert!(resolved.is_file());
        assert_eq!(
            resolve_logical_tng_cutout_path(
                &cache_dir,
                "tng/TNG50-1/snap_99/sub_488530/cutout.hdf5"
            ),
            Some(sub_dir.join("cutout.hdf5"))
        );
        assert!(resolve_logical_tng_cutout_path(
            &cache_dir,
            "tng/../etc/snap_099/subhalo_488530/cutout.hdf5"
        )
        .is_none());
        assert!(resolve_logical_tng_cutout_path(
            &cache_dir,
            "tng/TNG50-1/snap_099/subhalo_488530/mpb.hdf5"
        )
        .is_none());
        assert!(resolve_logical_tng_cutout_path(
            &cache_dir,
            "tng/UNKNOWN-SIM/snap_099/subhalo_488530/cutout.hdf5"
        )
        .is_none());
        assert!(resolve_logical_tng_cutout_path(
            &cache_dir,
            "tng/TNG50-1/snap_999/subhalo_488530/cutout.hdf5"
        )
        .is_none());

        // TngApiConfig Debug output shows shared client and redacts server_api_key.
        let cfg = TngApiConfig {
            server_api_key: Some("secret-tng-key".to_string()),
            ..TngApiConfig::default()
        };
        let dbg = format!("{cfg:?}");
        assert!(dbg.contains("<shared>"));
        assert!(!dbg.contains("secret-tng-key"));

        let _ = std::fs::remove_dir_all(&cache_dir);
    }

    #[tokio::test]
    async fn shared_no_redirect_client_blocks_loopback_via_global_dns_resolver() {
        let client = build_shared_no_redirect_client();
        let err = client
            .get("http://localhost:1/")
            .timeout(Duration::from_secs(2))
            .send()
            .await
            .expect_err("shared TNG client must block localhost via GlobalIpDnsResolver");
        assert!(
            err.to_string().contains("blocked") || err.is_connect(),
            "expected DNS/connect block, got: {err}"
        );
    }

    #[test]
    fn test_build_search_query_pairs_all_14_multifield_filters() {
        let req = TngSearchRequest {
            sim: "TNG50-1".to_string(),
            snap: 99,
            filters: vec![
                TngSearchFilter {
                    field: "mass_log_msun".to_string(),
                    min: Some(11.5),
                    max: Some(12.8),
                    eq: None,
                },
                TngSearchFilter {
                    field: "mass_stars".to_string(),
                    min: Some(10.2),
                    max: Some(11.0),
                    eq: None,
                },
                TngSearchFilter {
                    field: "mass_gas".to_string(),
                    min: Some(9.5),
                    max: None,
                    eq: None,
                },
                TngSearchFilter {
                    field: "mass_dm".to_string(),
                    min: Some(11.0),
                    max: None,
                    eq: None,
                },
                TngSearchFilter {
                    field: "sfr".to_string(),
                    min: Some(0.5),
                    max: Some(10.0),
                    eq: None,
                },
                TngSearchFilter {
                    field: "halfmassrad".to_string(),
                    min: Some(15.0),
                    max: Some(180.0),
                    eq: None,
                },
                TngSearchFilter {
                    field: "halfmassrad_stars".to_string(),
                    min: Some(2.0),
                    max: Some(12.0),
                    eq: None,
                },
                TngSearchFilter {
                    field: "vmax".to_string(),
                    min: Some(150.0),
                    max: Some(260.0),
                    eq: None,
                },
                TngSearchFilter {
                    field: "veldisp".to_string(),
                    min: Some(90.0),
                    max: Some(220.0),
                    eq: None,
                },
                TngSearchFilter {
                    field: "gasmetallicity".to_string(),
                    min: Some(0.005),
                    max: Some(0.03),
                    eq: None,
                },
                TngSearchFilter {
                    field: "starmetallicity".to_string(),
                    min: Some(0.008),
                    max: Some(0.035),
                    eq: None,
                },
                TngSearchFilter {
                    field: "primary_flag".to_string(),
                    min: None,
                    max: None,
                    eq: Some("1".to_string()),
                },
                TngSearchFilter {
                    field: "subhaloflag".to_string(),
                    min: None,
                    max: None,
                    eq: Some("true".to_string()),
                },
                TngSearchFilter {
                    field: "id".to_string(),
                    min: Some(100.0),
                    max: Some(500000.0),
                    eq: None,
                },
            ],
            order_by: Some("-mass_log_msun".to_string()),
            limit: Some(25),
            offset: Some(10),
            log_mstar_min: None,
            log_mstar_max: None,
            sfr_min: None,
            sfr_max: None,
            log_mbh_min: None,
            primary_only: None,
        };

        let pairs = build_search_query_pairs(&req).expect("all 14 multi-field filters must validate");
        let map: BTreeMap<String, String> = pairs.into_iter().collect();

        assert_eq!(map.get("limit").map(String::as_str), Some("25"));
        assert_eq!(map.get("offset").map(String::as_str), Some("10"));
        // `mass_log_msun` is a derived response field on tng-project.org; it must map to
        // upstream `mass` (converted from log10(M/Msun) to 1e10 Msun/h) for both filters and sorting.
        assert_eq!(map.get("order_by").map(String::as_str), Some("-mass"));
        assert_eq!(
            map.get("mass__gt").map(String::as_str),
            Some(format!("{:.6e}", log_msun_to_tng_mass(11.5)).as_str())
        );
        assert_eq!(
            map.get("mass__lt").map(String::as_str),
            Some(format!("{:.6e}", log_msun_to_tng_mass(12.8)).as_str())
        );
        assert!(!map.contains_key("mass_log_msun__gt"));
        assert!(!map.contains_key("mass_log_msun__lt"));
        assert!(map.contains_key("mass_stars__gt"));
        assert!(map.contains_key("mass_stars__lt"));
        assert!(map.contains_key("mass_gas__gt"));
        assert!(map.contains_key("mass_dm__gt"));
        assert_eq!(map.get("sfr__gt").map(String::as_str), Some("0.500000"));
        assert_eq!(map.get("sfr__lt").map(String::as_str), Some("10.000000"));
        assert_eq!(map.get("halfmassrad__gt").map(String::as_str), Some("15.000000"));
        assert_eq!(map.get("halfmassrad_stars__lt").map(String::as_str), Some("12.000000"));
        assert_eq!(map.get("vmax__gt").map(String::as_str), Some("150.000000"));
        assert_eq!(map.get("veldisp__lt").map(String::as_str), Some("220.000000"));
        assert_eq!(map.get("gasmetallicity__gt").map(String::as_str), Some("0.005000"));
        assert_eq!(map.get("starmetallicity__lt").map(String::as_str), Some("0.035000"));
        assert_eq!(map.get("primary_flag").map(String::as_str), Some("1"));
        assert_eq!(map.get("subhaloflag").map(String::as_str), Some("1"));
        assert_eq!(map.get("id__gte").map(String::as_str), Some("100"));
        assert_eq!(map.get("id__lte").map(String::as_str), Some("500000"));

        // Exact ID equality also serializes cleanly
        let exact_id_req = TngSearchRequest {
            sim: "TNG50-1".to_string(),
            snap: 99,
            filters: vec![TngSearchFilter {
                field: "id".to_string(),
                min: None,
                max: None,
                eq: Some("488530".to_string()),
            }],
            order_by: Some("id".to_string()),
            limit: None,
            offset: None,
            log_mstar_min: None,
            log_mstar_max: None,
            sfr_min: None,
            sfr_max: None,
            log_mbh_min: None,
            primary_only: None,
        };
        let exact_pairs: BTreeMap<String, String> = build_search_query_pairs(&exact_id_req)
            .expect("exact id filter must validate")
            .into_iter()
            .collect();
        assert_eq!(exact_pairs.get("id").map(String::as_str), Some("488530"));
        assert_eq!(exact_pairs.get("order_by").map(String::as_str), Some("id"));
    }

    #[test]
    fn test_classify_tng_http_status_403_404_503_504() {
        let c403_hop0 = classify_tng_http_status(StatusCode::FORBIDDEN, 0, true);
        assert_eq!(c403_hop0.status, 403);
        assert_eq!(c403_hop0.category, "auth_forbidden");
        assert!(!c403_hop0.retryable);
        assert!(c403_hop0.diagnostic_hint.contains("tng-project.org"));

        let c403_hop1 = classify_tng_http_status(StatusCode::FORBIDDEN, 1, true);
        assert_eq!(c403_hop1.category, "cutout_worker_forbidden");
        assert!(c403_hop1.retryable);

        let c404 = classify_tng_http_status(StatusCode::NOT_FOUND, 0, false);
        assert_eq!(c404.status, 404);
        assert_eq!(c404.category, "not_found");
        assert!(!c404.retryable);
        assert!(c404.diagnostic_hint.contains("Simulation"));

        let c503 = classify_tng_http_status(StatusCode::SERVICE_UNAVAILABLE, 0, true);
        assert_eq!(c503.status, 503);
        assert_eq!(c503.category, "service_unavailable");
        assert!(c503.retryable);
        assert!(c503.diagnostic_hint.contains("CGM Minimal"));

        let c504 = classify_tng_http_status(StatusCode::GATEWAY_TIMEOUT, 0, true);
        assert_eq!(c504.status, 504);
        assert_eq!(c504.category, "gateway_timeout");
        assert!(c504.retryable);
        assert!(c504.diagnostic_hint.contains("data-eu.tng-project.org"));
    }

    /// Scalar keys of `GET /api/TNG50-1/snapshots/99/subhalos/0/` recorded 2026-12-04. The Web API
    /// silently ignores unknown filter/order keys and returns the unfiltered catalog, so every search
    /// field must map to one of these.
    const TNG_API_SUBHALO_SCALAR_KEYS: &[&str] = &[
        "bhmdot", "cm_x", "cm_y", "cm_z", "desc_sfid", "desc_snap",
        "gasmetallicity", "gasmetallicityhalfrad", "gasmetallicitymaxrad", "gasmetallicitysfr", "gasmetallicitysfrweighted", "grnr",
        "halfmassrad", "halfmassrad_bhs", "halfmassrad_dm", "halfmassrad_gas", "halfmassrad_stars", "id",
        "len", "len_bhs", "len_dm", "len_gas", "len_stars", "mass",
        "mass_bhs", "mass_dm", "mass_gas", "mass_log_msun", "mass_stars", "massinhalfrad",
        "massinhalfrad_bhs", "massinhalfrad_dm", "massinhalfrad_gas", "massinhalfrad_stars", "massinmaxrad", "massinmaxrad_bhs",
        "massinmaxrad_dm", "massinmaxrad_gas", "massinmaxrad_stars", "massinrad", "massinrad_bhs", "massinrad_dm",
        "massinrad_gas", "massinrad_stars", "parent", "pos_x", "pos_y", "pos_z",
        "primary_flag", "prog_sfid", "prog_snap", "sfr", "sfrinhalfrad", "sfrinmaxrad",
        "sfrinrad", "snap", "spin_x", "spin_y", "spin_z", "starmetallicity",
        "starmetallicityhalfrad", "starmetallicitymaxrad", "stellarphotometrics_b", "stellarphotometrics_g", "stellarphotometrics_i", "stellarphotometrics_k",
        "stellarphotometrics_r", "stellarphotometrics_u", "stellarphotometrics_v", "stellarphotometrics_z", "stellarphotometricsmassinrad", "stellarphotometricsrad",
        "subhaloflag", "vel_x", "vel_y", "vel_z", "veldisp", "vmax",
        "vmaxrad", "windmass",
    ];

    fn search_req(filters: Vec<TngSearchFilter>) -> TngSearchRequest {
        TngSearchRequest {
            sim: "TNG50-1".to_string(),
            snap: 99,
            filters,
            order_by: None,
            limit: None,
            offset: None,
            log_mstar_min: None,
            log_mstar_max: None,
            sfr_min: None,
            sfr_max: None,
            log_mbh_min: None,
            primary_only: None,
        }
    }

    #[test]
    fn search_fields_map_to_real_tng_api_keys() {
        for spec in TNG_SEARCH_FIELDS {
            let up = upstream_search_field_key(spec.key);
            assert!(
                TNG_API_SUBHALO_SCALAR_KEYS.contains(&up),
                "search field `{}` maps to `{up}`, which the TNG API does not expose",
                spec.key
            );
        }
        // Every API scalar except the snapshot number (chosen separately) is searchable.
        for key in TNG_API_SUBHALO_SCALAR_KEYS.iter().filter(|k| **k != "snap") {
            assert!(
                TNG_SEARCH_FIELDS
                    .iter()
                    .any(|s| s.key == *key || upstream_search_field_key(s.key) == *key),
                "TNG API field `{key}` has no search control"
            );
        }
    }

    #[test]
    fn legacy_and_sentinel_search_keys() {
        let f = |field: &str, min: Option<f64>, eq: Option<&str>| TngSearchFilter {
            field: field.to_string(),
            min,
            max: None,
            eq: eq.map(str::to_string),
        };
        let pairs: BTreeMap<String, String> = build_search_query_pairs(&search_req(vec![
            f("gasmetallicityhalf", Some(0.02), None),
            f("starmetallicityhalf", Some(0.02), None),
            f("prog_snap", Some(-1.0), None),
            f("desc_sfid", None, Some("-1")),
        ]))
        .expect("legacy aliases and -1 sentinels must validate")
        .into_iter()
        .collect();
        assert!(pairs.contains_key("gasmetallicityhalfrad__gt"));
        assert!(pairs.contains_key("starmetallicityhalfrad__gt"));
        assert_eq!(pairs.get("prog_snap__gte").map(String::as_str), Some("-1"));
        assert_eq!(pairs.get("desc_sfid").map(String::as_str), Some("-1"));
        assert_eq!(
            validate_order_by(Some("-gasmetallicityhalf")).unwrap(),
            "-gasmetallicityhalfrad"
        );

        let err = build_search_query_pairs(&search_req(vec![f("bhmass", Some(8.0), None)]))
            .expect_err("bhmass is not a TNG API field");
        assert!(err.contains("mass_bhs"), "{err}");
    }

    #[tokio::test]
    async fn tng_429_retry_after_500_retry_meta_failure_and_batch_429_bailout() {
        use std::sync::atomic::AtomicUsize;

        let sub100_meta_hits = Arc::new(AtomicUsize::new(0));
        let sub101_meta_hits = Arc::new(AtomicUsize::new(0));
        let sub200_meta_hits = Arc::new(AtomicUsize::new(0));
        let sub201_meta_hits = Arc::new(AtomicUsize::new(0));
        let sub300_meta_hits = Arc::new(AtomicUsize::new(0));
        let sub300_cutout_hits = Arc::new(AtomicUsize::new(0));

        let m100 = Arc::clone(&sub100_meta_hits);
        let m101 = Arc::clone(&sub101_meta_hits);
        let m200 = Arc::clone(&sub200_meta_hits);
        let m201 = Arc::clone(&sub201_meta_hits);
        let m300 = Arc::clone(&sub300_meta_hits);
        let c300 = Arc::clone(&sub300_cutout_hits);

        let mock_router = Router::new()
            .route(
                "/api/{sim}/snapshots/{snap}/subhalos/{id}/",
                get(move |AxumPath((_sim, _snap, id)): AxumPath<(String, u32, u64)>| {
                    let m100 = Arc::clone(&m100);
                    let m101 = Arc::clone(&m101);
                    let m200 = Arc::clone(&m200);
                    let m201 = Arc::clone(&m201);
                    let m300 = Arc::clone(&m300);
                    async move {
                        match id {
                            100 => {
                                let n = m100.fetch_add(1, AtomicOrdering::SeqCst);
                                if n == 0 {
                                    return (
                                        StatusCode::TOO_MANY_REQUESTS,
                                        [(header::RETRY_AFTER, "0.02")],
                                        Json(serde_json::json!({"detail": "rate limit hit"})),
                                    )
                                        .into_response();
                                }
                            }
                            101 => {
                                let n = m101.fetch_add(1, AtomicOrdering::SeqCst);
                                if n == 0 {
                                    return (
                                        StatusCode::INTERNAL_SERVER_ERROR,
                                        "transient 500",
                                    )
                                        .into_response();
                                }
                            }
                            200 => {
                                m200.fetch_add(1, AtomicOrdering::SeqCst);
                                return (
                                    StatusCode::TOO_MANY_REQUESTS,
                                    [(header::RETRY_AFTER, "0")],
                                    "still rate limited",
                                )
                                    .into_response();
                            }
                            201 => {
                                m201.fetch_add(1, AtomicOrdering::SeqCst);
                            }
                            300 => {
                                m300.fetch_add(1, AtomicOrdering::SeqCst);
                                return (StatusCode::SERVICE_UNAVAILABLE, "meta unavailable")
                                    .into_response();
                            }
                            _ => {}
                        }
                        (
                            StatusCode::OK,
                            Json(serde_json::json!({
                                "id": id,
                                "len_gas": 500,
                                "len_stars": 100,
                                "len_bhs": 0
                            })),
                        )
                            .into_response()
                    }
                }),
            )
            .route(
                "/api/{sim}/snapshots/{snap}/subhalos/{id}/cutout.hdf5",
                get(move |AxumPath((_sim, _snap, id)): AxumPath<(String, u32, u64)>| {
                    let c300 = Arc::clone(&c300);
                    async move {
                        if id == 300 {
                            c300.fetch_add(1, AtomicOrdering::SeqCst);
                        }
                        let mut payload = b"\x89HDF\r\n\x1a\n\x02________Header__PartType0__".to_vec();
                        payload.resize(96, b'_');
                        (StatusCode::OK, payload).into_response()
                    }
                }),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            let _ = axum::serve(listener, mock_router).await;
        });

        let cache_dir = temp_test_dir("r19-tng-429-500-retry");
        let app_state = AppState::new("/nonexistent-ui", &cache_dir).with_tng_api_config(
            TngApiConfig {
                api_base: format!("http://{addr}/api"),
                server_api_key: Some("test-key-r19".to_string()),
                retry_delays_ms: vec![1],
                ..TngApiConfig::default()
            },
        );
        let app = crate::build_router(app_state);

        // 1. Subhalo 100 recovers from 429 (with Retry-After) and subhalo 101 recovers from 500
        let t0 = Instant::now();
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/batch-fetch")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "sim": "TNG50-1",
                            "snap": 99,
                            "subhalo_ids": [100, 101],
                            "cutout_profile": "cgm_minimal"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert!(
            t0.elapsed() >= Duration::from_millis(15),
            "Retry-After: 0.02 should delay at least ~20ms beyond 1ms backoff"
        );
        let batch: TngBatchFetchResponse =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(batch.succeeded, 2);
        assert_eq!(sub100_meta_hits.load(AtomicOrdering::SeqCst), 2);
        assert_eq!(sub101_meta_hits.load(AtomicOrdering::SeqCst), 2);

        // 2. Persistent 429 on subhalo 200 aborts batch early without hitting subhalo 201
        let resp_429 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/batch-fetch")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "sim": "TNG50-1",
                            "snap": 99,
                            "subhalo_ids": [200, 201],
                            "cutout_profile": "cgm_minimal"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_429.status(), StatusCode::OK);
        let batch_429: TngBatchFetchResponse =
            serde_json::from_slice(&resp_429.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(batch_429.total, 2);
        assert_eq!(batch_429.failed, 2);
        assert_eq!(batch_429.items[0].error_category.as_deref(), Some("rate_limited"));
        assert_eq!(batch_429.items[1].error_category.as_deref(), Some("rate_limited"));
        assert_eq!(sub201_meta_hits.load(AtomicOrdering::SeqCst), 0);

        // 3. Transient meta_url 503 failure does NOT silently proceed to cutout_url
        let resp_meta_fail = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/fetch-cutout")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "sim": "TNG50-1",
                            "snap": 99,
                            "subhalo_id": 300,
                            "cutout_profile": "standard"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_meta_fail.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(sub300_meta_hits.load(AtomicOrdering::SeqCst), 2);
        assert_eq!(sub300_cutout_hits.load(AtomicOrdering::SeqCst), 0);

        // 4. inspect_hdf5_part_types detects PartType2 low-resolution DM
        let pt2_path = cache_dir.join("zoom_pt2.hdf5");
        let mut pt2_bytes = b"\x89HDF\r\n\x1a\n\x02________________Header__PartType0__PartType2__".to_vec();
        pt2_bytes.resize(128, b'_');
        std::fs::write(&pt2_path, pt2_bytes).unwrap();
        let pt = inspect_hdf5_part_types(&pt2_path).unwrap();
        assert!(pt.has_gas);
        assert!(pt.has_lowres_dm);
        assert!(!pt.has_dm);

        handle.abort();
        let _ = std::fs::remove_dir_all(&cache_dir);
    }
}
