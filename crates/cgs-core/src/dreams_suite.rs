//! The DREAMS Project (*DaRk mattEr with AI and siMulationS*) & Mass-Varied Suite
//! (`arXiv:2612.02576`, Alex M. Garcia, Paul Torrey, et al., 2026).
//!
//! Provides first-class backend support in HaloSight for:
//! - **DREAMS Suite Catalog & Metadata**: Dark matter models (`CDM`, `WDM`, `h-peak/k-peak`,
//!   `ETHOS`, `AtomicDM`), simulation types (`MW_ZoomIn`, `Dwarf_ZoomIn`, `MassVaried_ZoomIn`,
//!   `CosmoBox`), hydro/N-body codes (`IllustrisTNG (Arepo)`, `RAMSES`, `N-body`), and official
//!   data access / literature links.
//! - **Globus Data Access Helper**: Safe, copy-ready Globus CLI transfer plans with strict
//!   input sanitization rejecting shell metacharacters, flag injection, and path traversal,
//!   plus local HDF5/RAMSES snapshot directory auto-detection.
//! - **Mass-Varied Zoom-in -> Full-Box Scaling Relation Reconstructor (`arXiv:2612.02576`)**:
//!   Analytical + importance-weighted full-box scaling relation reconstruction
//!   (`M_* - M_halo`, `Z_gas - M_*`, `f_gas - M_halo`, `M_HI - M_*`) with explicit
//!   decomposition into **aleatoric uncertainty** (intrinsic halo-to-halo scatter) and
//!   **epistemic uncertainty** (finite-suite / emulator variance).

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;
use thiserror::Error;

/// Official DREAMS Project ReadTheDocs data access page (Globus collection request form).
pub const DREAMS_DATA_ACCESS_URL: &str =
    "https://dreams-project.readthedocs.io/en/latest/data_access.html";

/// Official arXiv URL for the DREAMS Mass-Varied Suite paper (Garcia, Torrey et al. 2026).
pub const DREAMS_MASS_VARIED_ARXIV_URL: &str = "https://arxiv.org/abs/2612.02576";

/// Canonical arXiv identifier for the DREAMS Mass-Varied Suite paper.
pub const DREAMS_MASS_VARIED_ARXIV_ID: &str = "arXiv:2612.02576";

/// Fiducial cosmic baryon fraction $f_{b,\mathrm{cosmic}} = \Omega_b / \Omega_m$ (Planck18 / DREAMS).
pub const DREAMS_FB_COSMIC: f64 = 0.049 / 0.31;

/// Placeholder Globus collection ID replaced by users after DREAMS access approval.
pub const DREAMS_GLOBUS_COLLECTION_PLACEHOLDER: &str = "<DREAMS_COLLECTION_ID>";

/// Placeholder local Globus endpoint ID when not supplied by the user.
pub const DREAMS_LOCAL_ENDPOINT_PLACEHOLDER: &str = "<LOCAL_ENDPOINT_ID>";

/// Errors returned by DREAMS validation, Globus planning, or local directory scanning.
#[derive(Debug, Error, Clone, PartialEq, Eq)]
pub enum DreamsError {
    #[error("Invalid DREAMS parameter: {0}")]
    InvalidInput(String),
    #[error("Unsafe path or identifier rejected: {0}")]
    UnsafeInput(String),
    #[error("Local directory scan failed: {0}")]
    ScanError(String),
}

/// Dark matter physics models simulated across The DREAMS Project.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum DreamsDmModel {
    #[default]
    Cdm,
    Wdm,
    HPeakKPeak,
    Ethos,
    AtomicDm,
}

impl DreamsDmModel {
    /// All five supported DREAMS dark matter models in canonical order.
    pub const fn all() -> [Self; 5] {
        [
            Self::Cdm,
            Self::Wdm,
            Self::HPeakKPeak,
            Self::Ethos,
            Self::AtomicDm,
        ]
    }

    /// Stable machine identifier.
    pub const fn id(self) -> &'static str {
        match self {
            Self::Cdm => "cdm",
            Self::Wdm => "wdm",
            Self::HPeakKPeak => "h_peak_k_peak",
            Self::Ethos => "ethos",
            Self::AtomicDm => "atomic_dm",
        }
    }

    /// Official DREAMS display label.
    pub const fn label(self) -> &'static str {
        match self {
            Self::Cdm => "CDM",
            Self::Wdm => "WDM",
            Self::HPeakKPeak => "h-peak/k-peak",
            Self::Ethos => "ETHOS",
            Self::AtomicDm => "AtomicDM",
        }
    }

    /// Path segment used in Globus collection directory layout.
    pub const fn globus_segment(self) -> &'static str {
        match self {
            Self::Cdm => "CDM",
            Self::Wdm => "WDM",
            Self::HPeakKPeak => "h-peak_k-peak",
            Self::Ethos => "ETHOS",
            Self::AtomicDm => "AtomicDM",
        }
    }

    /// Concise physical description of the dark matter model.
    pub const fn description(self) -> &'static str {
        match self {
            Self::Cdm => "Standard collisionless Cold Dark Matter baseline",
            Self::Wdm => {
                "Thermal-relic Warm Dark Matter parameterized by particle mass m_WDM [keV]"
            }
            Self::HPeakKPeak => {
                "Primordial small-scale power-spectrum enhancement parameterized by (h_peak, k_peak)"
            }
            Self::Ethos => {
                "Effective Theory of Structure Formation with dark acoustic oscillations & SIDM"
            }
            Self::AtomicDm => {
                "Dissipative Atomic Dark Matter allowing dark cooling and compact dark structures"
            }
        }
    }

    /// Parse a DM model name (case-insensitive, accepts canonical labels and snake_case IDs).
    pub fn from_name(raw: &str) -> Option<Self> {
        let normalized = raw.trim().to_ascii_lowercase();
        match normalized.as_str() {
            "cdm" | "cold_dark_matter" => Some(Self::Cdm),
            "wdm" | "warm_dark_matter" => Some(Self::Wdm),
            "h-peak/k-peak" | "h_peak_k_peak" | "h-peak_k-peak" | "hpeak_kpeak" | "hpeak"
            | "kpeak" => Some(Self::HPeakKPeak),
            "ethos" => Some(Self::Ethos),
            "atomicdm" | "atomic_dm" | "atomic-dm" | "adm" => Some(Self::AtomicDm),
            _ => None,
        }
    }
}

/// Simulation volume / zoom-in geometry types in The DREAMS Project.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum DreamsSimType {
    MwZoomIn,
    DwarfZoomIn,
    #[default]
    MassVariedZoomIn,
    CosmoBox,
}

impl DreamsSimType {
    /// All four DREAMS simulation types in canonical order.
    pub const fn all() -> [Self; 4] {
        [
            Self::MwZoomIn,
            Self::DwarfZoomIn,
            Self::MassVariedZoomIn,
            Self::CosmoBox,
        ]
    }

    /// Stable machine identifier.
    pub const fn id(self) -> &'static str {
        match self {
            Self::MwZoomIn => "mw_zoom_in",
            Self::DwarfZoomIn => "dwarf_zoom_in",
            Self::MassVariedZoomIn => "mass_varied_zoom_in",
            Self::CosmoBox => "cosmo_box",
        }
    }

    /// Official DREAMS simulation type label.
    pub const fn label(self) -> &'static str {
        match self {
            Self::MwZoomIn => "MW_ZoomIn",
            Self::DwarfZoomIn => "Dwarf_ZoomIn",
            Self::MassVariedZoomIn => "MassVaried_ZoomIn",
            Self::CosmoBox => "CosmoBox",
        }
    }

    /// Path segment used in Globus collection directory layout.
    pub const fn globus_segment(self) -> &'static str {
        match self {
            Self::MwZoomIn => "MW_zooms",
            Self::DwarfZoomIn => "Dwarf_zooms",
            Self::MassVariedZoomIn => "MassVaried_zooms",
            Self::CosmoBox => "Boxes",
        }
    }

    /// Typical halo mass range $\log_{10}(M_{200c}/M_\odot)$ targeted by this simulation type.
    pub const fn log10_mhalo_range(self) -> (f64, f64) {
        match self {
            Self::MwZoomIn => (11.7, 12.4),
            Self::DwarfZoomIn => (9.5, 11.2),
            Self::MassVariedZoomIn => (9.5, 13.5),
            Self::CosmoBox => (9.5, 14.0),
        }
    }

    /// Concise scientific description.
    pub const fn description(self) -> &'static str {
        match self {
            Self::MwZoomIn => {
                "Milky Way-mass zoom-in suite (~1,024 halos per DM model) resolving satellites and CGM"
            }
            Self::DwarfZoomIn => {
                "High-resolution dwarf galaxy zoom-ins probing small-scale DM suppression and bursty feedback"
            }
            Self::MassVariedZoomIn => {
                "Mass-Varied zoom-in suite (Garcia, Torrey et al. 2026, arXiv:2612.02576) enabling full-box scaling relation reconstruction from zoom-ins alone"
            }
            Self::CosmoBox => {
                "Uniform periodic cosmological boxes for full-volume calibration and large-scale statistics"
            }
        }
    }

    /// Parse a simulation type name (case-insensitive).
    pub fn from_name(raw: &str) -> Option<Self> {
        let normalized = raw.trim().to_ascii_lowercase();
        match normalized.as_str() {
            "mw_zoomin" | "mw_zoom_in" | "mw_zooms" | "mw" => Some(Self::MwZoomIn),
            "dwarf_zoomin" | "dwarf_zoom_in" | "dwarf_zooms" | "dwarf" => Some(Self::DwarfZoomIn),
            "massvaried_zoomin" | "mass_varied_zoom_in" | "mass_varied" | "massvaried"
            | "massvaried_zooms" => Some(Self::MassVariedZoomIn),
            "cosmobox" | "cosmo_box" | "boxes" | "box" => Some(Self::CosmoBox),
            _ => None,
        }
    }
}

/// Hydrodynamical / N-body simulation codes used across DREAMS suites.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum DreamsCode {
    #[default]
    IllustrisTngArepo,
    Ramses,
    NBody,
}

impl DreamsCode {
    /// All three supported DREAMS codes.
    pub const fn all() -> [Self; 3] {
        [Self::IllustrisTngArepo, Self::Ramses, Self::NBody]
    }

    /// Stable machine identifier.
    pub const fn id(self) -> &'static str {
        match self {
            Self::IllustrisTngArepo => "illustris_tng_arepo",
            Self::Ramses => "ramses",
            Self::NBody => "n_body",
        }
    }

    /// Human-readable label.
    pub const fn label(self) -> &'static str {
        match self {
            Self::IllustrisTngArepo => "IllustrisTNG (Arepo)",
            Self::Ramses => "RAMSES",
            Self::NBody => "N-body",
        }
    }

    /// Expected snapshot file naming pattern.
    pub const fn snapshot_pattern(self) -> &'static str {
        match self {
            Self::IllustrisTngArepo => "snap_*.hdf5 + fof_subhalo_tab_*.hdf5",
            Self::Ramses => "output_XXXXX/info_XXXXX.txt + hydro_XXXXX.out*",
            Self::NBody => "snap_*.hdf5 + fof_subhalo_tab_*.hdf5 (DM-only)",
        }
    }

    /// Parse a code name (case-insensitive).
    pub fn from_name(raw: &str) -> Option<Self> {
        let normalized = raw.trim().to_ascii_lowercase();
        match normalized.as_str() {
            "illustristng" | "illustris_tng" | "illustristng (arepo)" | "illustris_tng_arepo"
            | "arepo" | "tng" => Some(Self::IllustrisTngArepo),
            "ramses" => Some(Self::Ramses),
            "n-body" | "n_body" | "nbody" | "dmo" => Some(Self::NBody),
            _ => None,
        }
    }
}

/// Metadata entry for one DREAMS dark matter model.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DreamsDmModelInfo {
    pub model: DreamsDmModel,
    pub id: String,
    pub label: String,
    pub globus_segment: String,
    pub description: String,
    pub primary_parameters: Vec<String>,
}

/// Metadata entry for one DREAMS simulation type.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DreamsSimTypeInfo {
    pub sim_type: DreamsSimType,
    pub id: String,
    pub label: String,
    pub globus_segment: String,
    pub log10_mhalo_min: f64,
    pub log10_mhalo_max: f64,
    pub description: String,
}

/// Metadata entry for one DREAMS hydro/N-body code.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DreamsCodeInfo {
    pub code: DreamsCode,
    pub id: String,
    pub label: String,
    pub snapshot_pattern: String,
}

/// Canonical suite entry in the DREAMS catalog.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DreamsSuiteEntry {
    pub suite_id: String,
    pub title: String,
    pub sim_type: DreamsSimType,
    pub dm_models: Vec<DreamsDmModel>,
    pub code: DreamsCode,
    pub n_realizations: usize,
    pub log10_mhalo_min: f64,
    pub log10_mhalo_max: f64,
    pub globus_root_path: String,
    pub reference: String,
}

/// Literature / documentation reference for DREAMS.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DreamsReference {
    pub key: String,
    pub citation: String,
    pub title: String,
    pub url: String,
}

/// High-level Globus access instructions included in the catalog response.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DreamsGlobusGuide {
    pub data_access_url: String,
    pub collection_placeholder: String,
    pub prerequisite_note: String,
    pub quickstart_steps: Vec<String>,
}

/// Complete DREAMS Project catalog payload (`GET /api/dreams/catalog`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DreamsCatalog {
    pub project_name: String,
    pub acronym_expansion: String,
    pub data_access_url: String,
    pub mass_varied_arxiv_id: String,
    pub mass_varied_arxiv_url: String,
    pub dm_models: Vec<DreamsDmModelInfo>,
    pub sim_types: Vec<DreamsSimTypeInfo>,
    pub codes: Vec<DreamsCodeInfo>,
    pub suites: Vec<DreamsSuiteEntry>,
    pub globus_guide: DreamsGlobusGuide,
    pub references: Vec<DreamsReference>,
}

/// Build the complete DREAMS Project catalog with all DM models, simulation types, codes,
/// Globus access instructions, and `arXiv:2612.02576` reference.
pub fn dreams_catalog() -> DreamsCatalog {
    let dm_models = DreamsDmModel::all()
        .into_iter()
        .map(|model| {
            let primary_parameters = match model {
                DreamsDmModel::Cdm => vec!["Omega_m".to_string(), "sigma_8".to_string()],
                DreamsDmModel::Wdm => vec![
                    "m_WDM [keV]".to_string(),
                    "Omega_m".to_string(),
                    "sigma_8".to_string(),
                ],
                DreamsDmModel::HPeakKPeak => vec![
                    "h_peak".to_string(),
                    "k_peak [h/Mpc]".to_string(),
                    "Omega_m".to_string(),
                ],
                DreamsDmModel::Ethos => vec![
                    "k_peak_DAO [h/Mpc]".to_string(),
                    "h_peak_DAO".to_string(),
                    "sigma_T/m [cm^2/g]".to_string(),
                ],
                DreamsDmModel::AtomicDm => vec![
                    "f_ADM".to_string(),
                    "alpha_dark".to_string(),
                    "m_p_dark [GeV]".to_string(),
                ],
            };
            DreamsDmModelInfo {
                model,
                id: model.id().to_string(),
                label: model.label().to_string(),
                globus_segment: model.globus_segment().to_string(),
                description: model.description().to_string(),
                primary_parameters,
            }
        })
        .collect();

    let sim_types = DreamsSimType::all()
        .into_iter()
        .map(|sim_type| {
            let (m_min, m_max) = sim_type.log10_mhalo_range();
            DreamsSimTypeInfo {
                sim_type,
                id: sim_type.id().to_string(),
                label: sim_type.label().to_string(),
                globus_segment: sim_type.globus_segment().to_string(),
                log10_mhalo_min: m_min,
                log10_mhalo_max: m_max,
                description: sim_type.description().to_string(),
            }
        })
        .collect();

    let codes = DreamsCode::all()
        .into_iter()
        .map(|code| DreamsCodeInfo {
            code,
            id: code.id().to_string(),
            label: code.label().to_string(),
            snapshot_pattern: code.snapshot_pattern().to_string(),
        })
        .collect();

    let suites = vec![
        DreamsSuiteEntry {
            suite_id: "dreams_mass_varied_tng".to_string(),
            title: "DREAMS Mass-Varied Zoom-in Suite (IllustrisTNG / Arepo)".to_string(),
            sim_type: DreamsSimType::MassVariedZoomIn,
            dm_models: vec![DreamsDmModel::Cdm, DreamsDmModel::Wdm],
            code: DreamsCode::IllustrisTngArepo,
            n_realizations: 1024,
            log10_mhalo_min: 9.5,
            log10_mhalo_max: 13.5,
            globus_root_path: "/MassVaried_zooms/".to_string(),
            reference: "Garcia, Torrey et al. (2026), arXiv:2612.02576".to_string(),
        },
        DreamsSuiteEntry {
            suite_id: "dreams_mw_zooms_tng".to_string(),
            title: "DREAMS Milky Way Zoom-in Suite (IllustrisTNG / Arepo)".to_string(),
            sim_type: DreamsSimType::MwZoomIn,
            dm_models: vec![
                DreamsDmModel::Cdm,
                DreamsDmModel::Wdm,
                DreamsDmModel::HPeakKPeak,
                DreamsDmModel::Ethos,
                DreamsDmModel::AtomicDm,
            ],
            code: DreamsCode::IllustrisTngArepo,
            n_realizations: 1024,
            log10_mhalo_min: 11.7,
            log10_mhalo_max: 12.4,
            globus_root_path: "/MW_zooms/".to_string(),
            reference: "Rose et al. (2025), The DREAMS Project".to_string(),
        },
        DreamsSuiteEntry {
            suite_id: "dreams_dwarf_zooms_tng".to_string(),
            title: "DREAMS Dwarf Galaxy Zoom-in Suite (IllustrisTNG / Arepo)".to_string(),
            sim_type: DreamsSimType::DwarfZoomIn,
            dm_models: vec![
                DreamsDmModel::Cdm,
                DreamsDmModel::Wdm,
                DreamsDmModel::Ethos,
                DreamsDmModel::AtomicDm,
            ],
            code: DreamsCode::IllustrisTngArepo,
            n_realizations: 1024,
            log10_mhalo_min: 9.5,
            log10_mhalo_max: 11.2,
            globus_root_path: "/Dwarf_zooms/".to_string(),
            reference: "Rose et al. (2025), The DREAMS Project".to_string(),
        },
        DreamsSuiteEntry {
            suite_id: "dreams_mw_zooms_ramses".to_string(),
            title: "DREAMS Milky Way & Dwarf Zoom-ins (RAMSES AMR)".to_string(),
            sim_type: DreamsSimType::MwZoomIn,
            dm_models: vec![DreamsDmModel::Cdm, DreamsDmModel::Wdm],
            code: DreamsCode::Ramses,
            n_realizations: 128,
            log10_mhalo_min: 10.0,
            log10_mhalo_max: 12.4,
            globus_root_path: "/MW_zooms/RAMSES/".to_string(),
            reference: "The DREAMS Project (RAMSES Hydro Suite)".to_string(),
        },
        DreamsSuiteEntry {
            suite_id: "dreams_cosmobox_nbody".to_string(),
            title: "DREAMS Cosmological Boxes (Hydro & N-body)".to_string(),
            sim_type: DreamsSimType::CosmoBox,
            dm_models: vec![
                DreamsDmModel::Cdm,
                DreamsDmModel::Wdm,
                DreamsDmModel::HPeakKPeak,
                DreamsDmModel::Ethos,
            ],
            code: DreamsCode::NBody,
            n_realizations: 1024,
            log10_mhalo_min: 9.5,
            log10_mhalo_max: 14.0,
            globus_root_path: "/Boxes/".to_string(),
            reference: "The DREAMS Project (CosmoBox Calibration Suite)".to_string(),
        },
    ];

    let globus_guide = DreamsGlobusGuide {
        data_access_url: DREAMS_DATA_ACCESS_URL.to_string(),
        collection_placeholder: DREAMS_GLOBUS_COLLECTION_PLACEHOLDER.to_string(),
        prerequisite_note: format!(
            "Prerequisite: Request Globus collection access via the official DREAMS ReadTheDocs form at {DREAMS_DATA_ACCESS_URL}. Once approved, replace {DREAMS_GLOBUS_COLLECTION_PLACEHOLDER} and {DREAMS_LOCAL_ENDPOINT_PLACEHOLDER} with your Globus collection/endpoint UUIDs."
        ),
        quickstart_steps: vec![
            format!("1. Request access to the DREAMS Globus collection at {DREAMS_DATA_ACCESS_URL}."),
            "2. Install and authenticate the Globus CLI: `globus login`.".to_string(),
            "3. Inspect available snapshots with `globus ls` using the generated plan.".to_string(),
            "4. Run the generated `globus transfer --recursive` command to stage snapshots locally.".to_string(),
            "5. Load the downloaded Arepo/TNG (`snap_*.hdf5` + `fof_subhalo_tab_*.hdf5`) or RAMSES (`output_*`) directory in HaloSight.".to_string(),
        ],
    };

    let references = vec![
        DreamsReference {
            key: "GarciaTorrey2026_DREAMS_MassVaried".to_string(),
            citation: "Garcia, A. M., Torrey, P., et al. (2026), arXiv:2612.02576".to_string(),
            title: "The DREAMS Mass-Varied Suite: Reconstructing Full-Box Scaling Relations Using only Zoom-in Simulations".to_string(),
            url: DREAMS_MASS_VARIED_ARXIV_URL.to_string(),
        },
        DreamsReference {
            key: "DREAMS_DataAccess".to_string(),
            citation: "The DREAMS Project Collaboration (ReadTheDocs Data Access)".to_string(),
            title: "DaRk mattEr with AI and siMulationS — Public Data Access & Globus Guide".to_string(),
            url: DREAMS_DATA_ACCESS_URL.to_string(),
        },
    ];

    DreamsCatalog {
        project_name: "The DREAMS Project".to_string(),
        acronym_expansion: "DaRk mattEr with AI and siMulationS".to_string(),
        data_access_url: DREAMS_DATA_ACCESS_URL.to_string(),
        mass_varied_arxiv_id: DREAMS_MASS_VARIED_ARXIV_ID.to_string(),
        mass_varied_arxiv_url: DREAMS_MASS_VARIED_ARXIV_URL.to_string(),
        dm_models,
        sim_types,
        codes,
        suites,
        globus_guide,
        references,
    }
}

// ---------------------------------------------------------------------------
// Globus Data Access Helper & Security Sanitization
// ---------------------------------------------------------------------------

/// Input parameters for generating a safe Globus CLI transfer plan.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DreamsGlobusPlanRequest {
    /// Simulation type (`MW_ZoomIn`, `Dwarf_ZoomIn`, `MassVaried_ZoomIn`, `CosmoBox`).
    #[serde(default)]
    pub sim_type: DreamsSimType,
    /// Dark matter model (`CDM`, `WDM`, `h-peak/k-peak`, `ETHOS`, `AtomicDM`).
    #[serde(default)]
    pub dm_model: DreamsDmModel,
    /// Hydro/N-body code (`IllustrisTNG (Arepo)`, `RAMSES`, `N-body`).
    #[serde(default)]
    pub code: DreamsCode,
    /// Box / zoom realization index (e.g. `"box_0"`, `"0"`, `"LH_0042"`).
    #[serde(default = "default_box_idx")]
    pub box_idx: String,
    /// Target local destination directory on the user's Globus endpoint (e.g. `"/data/dreams/box_0"`).
    #[serde(default = "default_local_path")]
    pub local_path: String,
    /// Optional user local Globus endpoint UUID (defaults to `<LOCAL_ENDPOINT_ID>`).
    #[serde(default)]
    pub local_endpoint_id: Option<String>,
}

fn default_box_idx() -> String {
    "box_0".to_string()
}

fn default_local_path() -> String {
    "/data/dreams".to_string()
}

impl Default for DreamsGlobusPlanRequest {
    fn default() -> Self {
        Self {
            sim_type: DreamsSimType::MassVariedZoomIn,
            dm_model: DreamsDmModel::Cdm,
            code: DreamsCode::IllustrisTngArepo,
            box_idx: default_box_idx(),
            local_path: default_local_path(),
            local_endpoint_id: None,
        }
    }
}

/// Generated copy-ready Globus CLI commands and metadata.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DreamsGlobusCommands {
    pub login: String,
    pub list: String,
    pub transfer: String,
}

/// Safe, copy-ready Globus transfer plan returned by `build_dreams_globus_plan`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DreamsGlobusAccessPlan {
    pub sim_type: DreamsSimType,
    pub dm_model: DreamsDmModel,
    pub code: DreamsCode,
    pub box_idx: String,
    pub remote_path: String,
    pub local_path: String,
    pub local_endpoint_id: String,
    pub data_access_url: String,
    pub prerequisite_note: String,
    pub expected_files: Vec<String>,
    pub commands: DreamsGlobusCommands,
}

/// Returns `true` if `s` contains any shell metacharacter, control character, or whitespace.
fn contains_shell_metachar_or_control(s: &str) -> bool {
    s.chars().any(|c| {
        c.is_control()
            || c.is_whitespace()
            || matches!(
                c,
                ';' | '|'
                    | '&'
                    | '$'
                    | '`'
                    | '('
                    | ')'
                    | '{'
                    | '}'
                    | '['
                    | ']'
                    | '<'
                    | '>'
                    | '!'
                    | '*'
                    | '?'
                    | '~'
                    | '\''
                    | '"'
                    | '\\'
                    | '#'
                    | '%'
                    | '^'
                    | '='
                    | ':'
            )
    })
}

/// Validate a safe single-segment identifier such as `box_idx` (`[A-Za-z0-9._-]`, no `..`, no leading `-`).
pub fn validate_safe_box_idx(raw: &str) -> Result<String, DreamsError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(DreamsError::InvalidInput(
            "box_idx must not be empty".to_string(),
        ));
    }
    if trimmed.len() > 64 {
        return Err(DreamsError::UnsafeInput(
            "box_idx exceeds 64 characters".to_string(),
        ));
    }
    if trimmed.starts_with('-') || trimmed.starts_with('.') {
        return Err(DreamsError::UnsafeInput(
            "box_idx must not start with '-' or '.'".to_string(),
        ));
    }
    if trimmed.contains("..") || trimmed.contains('/') || trimmed.contains('\\') {
        return Err(DreamsError::UnsafeInput(
            "box_idx must not contain path separators or '..'".to_string(),
        ));
    }
    if contains_shell_metachar_or_control(trimmed)
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
    {
        return Err(DreamsError::UnsafeInput(
            "box_idx contains disallowed characters (allowed: ASCII alphanumeric, '_', '-', '.')"
                .to_string(),
        ));
    }
    Ok(trimmed.to_string())
}

/// Validate an optional Globus endpoint UUID (`[A-Za-z0-9-]`, length 8..=64, no leading `-`).
pub fn validate_safe_endpoint_id(raw: &str) -> Result<String, DreamsError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(DREAMS_LOCAL_ENDPOINT_PLACEHOLDER.to_string());
    }
    if trimmed.len() < 8 || trimmed.len() > 64 {
        return Err(DreamsError::UnsafeInput(
            "local_endpoint_id must be between 8 and 64 characters".to_string(),
        ));
    }
    if trimmed.starts_with('-') {
        return Err(DreamsError::UnsafeInput(
            "local_endpoint_id must not start with '-'".to_string(),
        ));
    }
    if contains_shell_metachar_or_control(trimmed)
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-')
    {
        return Err(DreamsError::UnsafeInput(
            "local_endpoint_id must contain only ASCII alphanumeric characters and '-'".to_string(),
        ));
    }
    Ok(trimmed.to_string())
}

/// Validate a safe local destination path for Globus CLI transfer (rejecting shell
/// metacharacters, flag injection, null/control bytes, and `..` path traversal).
pub fn validate_safe_local_path(raw: &str) -> Result<String, DreamsError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(DreamsError::InvalidInput(
            "local_path must not be empty".to_string(),
        ));
    }
    if trimmed.len() > 256 {
        return Err(DreamsError::UnsafeInput(
            "local_path exceeds 256 characters".to_string(),
        ));
    }
    if trimmed.starts_with('-') {
        return Err(DreamsError::UnsafeInput(
            "local_path must not start with '-'".to_string(),
        ));
    }
    if contains_shell_metachar_or_control(trimmed) {
        return Err(DreamsError::UnsafeInput(
            "local_path contains shell metacharacters, whitespace, or control characters"
                .to_string(),
        ));
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '_' | '-' | '.'))
    {
        return Err(DreamsError::UnsafeInput(
            "local_path contains disallowed characters (allowed: ASCII alphanumeric, '/', '_', '-', '.')".to_string(),
        ));
    }
    // Reject any path traversal component (`..`) or hidden dot-dot sequences.
    for segment in trimmed.split('/') {
        if segment == ".." {
            return Err(DreamsError::UnsafeInput(
                "local_path must not contain '..' path traversal components".to_string(),
            ));
        }
    }
    // Normalize to a clean leading/trailing slash representation for Globus transfer syntax.
    let stripped = trimmed.trim_matches('/');
    if stripped.is_empty() {
        return Err(DreamsError::UnsafeInput(
            "local_path must specify a non-root destination directory".to_string(),
        ));
    }
    Ok(format!("/{stripped}/"))
}

/// Build a safe, copy-ready Globus CLI data access plan for a DREAMS suite realization.
pub fn build_dreams_globus_plan(
    req: &DreamsGlobusPlanRequest,
) -> Result<DreamsGlobusAccessPlan, DreamsError> {
    let box_idx = validate_safe_box_idx(&req.box_idx)?;
    let local_path = validate_safe_local_path(&req.local_path)?;
    let local_endpoint_id = match req.local_endpoint_id.as_deref() {
        Some(id) => validate_safe_endpoint_id(id)?,
        None => DREAMS_LOCAL_ENDPOINT_PLACEHOLDER.to_string(),
    };

    let suite_seg = req.sim_type.globus_segment();
    let dm_seg = req.dm_model.globus_segment();
    let remote_path = format!("/{suite_seg}/{dm_seg}/{box_idx}/");

    let login = "globus login".to_string();
    let list = format!("globus ls {DREAMS_GLOBUS_COLLECTION_PLACEHOLDER}:{remote_path}");
    let transfer = format!(
        "globus transfer {DREAMS_GLOBUS_COLLECTION_PLACEHOLDER}:{remote_path} {local_endpoint_id}:{local_path} --recursive --label \"HaloSight DREAMS\""
    );

    let expected_files = match req.code {
        DreamsCode::IllustrisTngArepo => vec![
            "snap_090.hdf5 (or snapdir_090/snap_090.*.hdf5)".to_string(),
            "fof_subhalo_tab_090.hdf5 (or groups_090/fof_subhalo_tab_090.*.hdf5)".to_string(),
        ],
        DreamsCode::Ramses => vec![
            "output_00001/info_00001.txt".to_string(),
            "output_00001/hydro_00001.out00001".to_string(),
            "output_00001/part_00001.out00001".to_string(),
        ],
        DreamsCode::NBody => vec![
            "snap_090.hdf5 (dark-matter-only HDF5 snapshot)".to_string(),
            "fof_subhalo_tab_090.hdf5 (FoF/Subfind halo catalog)".to_string(),
        ],
    };

    let prerequisite_note = format!(
        "Prerequisite: Request Globus collection access via the official DREAMS ReadTheDocs form ({DREAMS_DATA_ACCESS_URL}). Replace {DREAMS_GLOBUS_COLLECTION_PLACEHOLDER} (and {DREAMS_LOCAL_ENDPOINT_PLACEHOLDER} if unset) with your authorized Globus UUIDs before running these commands."
    );

    Ok(DreamsGlobusAccessPlan {
        sim_type: req.sim_type,
        dm_model: req.dm_model,
        code: req.code,
        box_idx,
        remote_path,
        local_path,
        local_endpoint_id,
        data_access_url: DREAMS_DATA_ACCESS_URL.to_string(),
        prerequisite_note,
        expected_files,
        commands: DreamsGlobusCommands {
            login,
            list,
            transfer,
        },
    })
}

// ---------------------------------------------------------------------------
// Local Directory Scanner / HDF5 & RAMSES Snapshot Auto-Detection
// ---------------------------------------------------------------------------

/// Result of scanning a local DREAMS directory for Arepo/TNG HDF5 snapshots or RAMSES outputs.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DreamsLocalScanReport {
    pub directory: String,
    pub detected_code: Option<DreamsCode>,
    pub snapshots: Vec<String>,
    pub group_catalogs: Vec<String>,
    pub ramses_outputs: Vec<String>,
    pub ready_for_ingest: bool,
    pub notes: Vec<String>,
}

/// Scan a local directory (top-level + 1-level snapshot/output subdirectories) to auto-detect
/// DREAMS Arepo/TNG (`snap_*.hdf5` + `fof_subhalo_tab_*.hdf5`) or RAMSES (`output_*`) outputs.
pub fn scan_local_dreams_dir(dir: &Path) -> Result<DreamsLocalScanReport, DreamsError> {
    if !dir.exists() {
        return Err(DreamsError::ScanError(format!(
            "Directory does not exist: {}",
            dir.display()
        )));
    }
    if !dir.is_dir() {
        return Err(DreamsError::ScanError(format!(
            "Path is not a directory: {}",
            dir.display()
        )));
    }

    let mut snapshots = Vec::new();
    let mut group_catalogs = Vec::new();
    let mut ramses_outputs = Vec::new();
    let mut notes = Vec::new();

    let entries = fs::read_dir(dir)
        .map_err(|e| DreamsError::ScanError(format!("Failed to read directory: {e}")))?;

    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();

        if path.is_file() {
            if name.starts_with("snap_") && name.ends_with(".hdf5") {
                snapshots.push(name);
            } else if name.starts_with("fof_subhalo_tab_") && name.ends_with(".hdf5") {
                group_catalogs.push(name);
            }
        } else if path.is_dir() {
            if name.starts_with("output_") {
                // Check for RAMSES info_*.txt or hydro_*.out* inside output_*
                let has_ramses_marker = fs::read_dir(&path)
                    .ok()
                    .map(|sub| {
                        sub.flatten().any(|e| {
                            let s = e.file_name().to_string_lossy().to_string();
                            (s.starts_with("info_") && s.ends_with(".txt"))
                                || s.starts_with("hydro_")
                                || s.starts_with("part_")
                        })
                    })
                    .unwrap_or(false);
                if has_ramses_marker {
                    ramses_outputs.push(name);
                } else {
                    ramses_outputs.push(name.clone());
                    notes.push(format!(
                        "Detected RAMSES directory '{name}' (no info_*.txt found yet)."
                    ));
                }
            } else if name.starts_with("snapdir_") || name.starts_with("groups_") {
                if let Ok(sub_entries) = fs::read_dir(&path) {
                    for sub in sub_entries.flatten() {
                        let sub_name = sub.file_name().to_string_lossy().to_string();
                        if sub_name.starts_with("snap_") && sub_name.ends_with(".hdf5") {
                            snapshots.push(format!("{name}/{sub_name}"));
                        } else if sub_name.starts_with("fof_subhalo_tab_")
                            && sub_name.ends_with(".hdf5")
                        {
                            group_catalogs.push(format!("{name}/{sub_name}"));
                        }
                    }
                }
            }
        }
    }

    snapshots.sort();
    group_catalogs.sort();
    ramses_outputs.sort();

    let detected_code = if !snapshots.is_empty() || !group_catalogs.is_empty() {
        Some(DreamsCode::IllustrisTngArepo)
    } else if !ramses_outputs.is_empty() {
        Some(DreamsCode::Ramses)
    } else {
        None
    };

    let ready_for_ingest = !snapshots.is_empty() || !ramses_outputs.is_empty();
    if detected_code == Some(DreamsCode::IllustrisTngArepo) && group_catalogs.is_empty() {
        notes.push(
            "Found Arepo/TNG HDF5 snapshots without fof_subhalo_tab_*.hdf5 group catalogs; halo metadata will be inferred from particle coordinates."
                .to_string(),
        );
    }
    if !ready_for_ingest {
        notes.push(
            "No DREAMS Arepo/TNG (`snap_*.hdf5`) or RAMSES (`output_*`) snapshots detected in this directory."
                .to_string(),
        );
    }

    Ok(DreamsLocalScanReport {
        directory: dir.display().to_string(),
        detected_code,
        snapshots,
        group_catalogs,
        ramses_outputs,
        ready_for_ingest,
        notes,
    })
}

// ---------------------------------------------------------------------------
// Mass-Varied Zoom-in -> Full-Box Scaling Relation Reconstructor (arXiv:2612.02576)
// ---------------------------------------------------------------------------

/// Galaxy scaling relations reconstructed from the DREAMS Mass-Varied Zoom-in Suite
/// (`arXiv:2612.02576`, Garcia, Torrey et al. 2026).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum DreamsScalingRelation {
    #[default]
    MstarMhalo,
    ZgasMstar,
    FgasMhalo,
    MhiMstar,
}

impl DreamsScalingRelation {
    /// All four supported scaling relations.
    pub const fn all() -> [Self; 4] {
        [
            Self::MstarMhalo,
            Self::ZgasMstar,
            Self::FgasMhalo,
            Self::MhiMstar,
        ]
    }

    /// Machine identifier.
    pub const fn id(self) -> &'static str {
        match self {
            Self::MstarMhalo => "mstar_mhalo",
            Self::ZgasMstar => "zgas_mstar",
            Self::FgasMhalo => "fgas_mhalo",
            Self::MhiMstar => "mhi_mstar",
        }
    }

    /// Human-readable relation label.
    pub const fn label(self) -> &'static str {
        match self {
            Self::MstarMhalo => "M_* - M_halo (Stellar-to-Halo Mass Relation)",
            Self::ZgasMstar => "Z_gas - M_* (Gas-Phase Mass-Metallicity Relation)",
            Self::FgasMhalo => "f_gas - M_halo (Halo Gas Fraction Relation)",
            Self::MhiMstar => "M_HI - M_* (Neutral Hydrogen Mass Relation)",
        }
    }

    /// X-axis label.
    pub const fn x_label(self) -> &'static str {
        match self {
            Self::MstarMhalo | Self::FgasMhalo => "log10(M_halo / M_sun)",
            Self::ZgasMstar | Self::MhiMstar => "log10(M_* / M_sun)",
        }
    }

    /// Y-axis label.
    pub const fn y_label(self) -> &'static str {
        match self {
            Self::MstarMhalo => "log10(M_* / M_sun)",
            Self::ZgasMstar => "12 + log10(O/H)",
            Self::FgasMhalo => "log10(f_gas / f_b,cosmic)",
            Self::MhiMstar => "log10(M_HI / M_sun)",
        }
    }

    /// Default x-axis range `(log10_x_min, log10_x_max)` for the Mass-Varied suite.
    pub const fn default_x_range(self) -> (f64, f64) {
        match self {
            Self::MstarMhalo | Self::FgasMhalo => (9.5, 13.5),
            Self::ZgasMstar | Self::MhiMstar => (7.5, 11.5),
        }
    }

    /// Parse a scaling relation name (case-insensitive).
    pub fn from_name(raw: &str) -> Option<Self> {
        let normalized = raw.trim().to_ascii_lowercase();
        match normalized.as_str() {
            "mstar_mhalo" | "m*-mhalo" | "smhm" | "shmr" => Some(Self::MstarMhalo),
            "zgas_mstar" | "mzr" | "zgas-m*" => Some(Self::ZgasMstar),
            "fgas_mhalo" | "fgas-mhalo" | "gas_fraction" => Some(Self::FgasMhalo),
            "mhi_mstar" | "mhi-m*" | "hi_mstar" => Some(Self::MhiMstar),
            _ => None,
        }
    }
}

/// Request parameters for reconstructing a full-box scaling relation from the DREAMS
/// Mass-Varied Zoom-in Suite (`arXiv:2612.02576`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DreamsScalingReconstructRequest {
    #[serde(default)]
    pub relation: DreamsScalingRelation,
    #[serde(default)]
    pub dm_model: DreamsDmModel,
    /// Thermal-relic WDM particle mass $m_{\mathrm{WDM}}\ [\mathrm{keV}] \in [0.5, 50.0]$ (default `3.0`).
    #[serde(default = "default_m_wdm_kev")]
    pub m_wdm_kev: f64,
    /// Supernova feedback energy per unit SFR $A_{\mathrm{SN1}} \in [0.25, 4.0]$ (fiducial `1.0`).
    #[serde(default = "default_feedback_one")]
    pub a_sn1: f64,
    /// Supernova galactic wind speed $A_{\mathrm{SN2}} \in [0.5, 2.0]$ (fiducial `1.0`).
    #[serde(default = "default_feedback_one")]
    pub a_sn2: f64,
    /// AGN feedback energy per unit BH accretion $A_{\mathrm{AGN1}} \in [0.25, 4.0]$ (fiducial `1.0`).
    #[serde(default = "default_feedback_one")]
    pub a_agn1: f64,
    /// Redshift $z \in [0.0, 4.0]$ (default `0.0`).
    #[serde(default)]
    pub z: f64,
    /// Number of mass-varied zoom-in halos in the training suite (`[32, 16384]`, default `1024`).
    #[serde(default = "default_n_zoom_halos")]
    pub n_zoom_halos: usize,
    /// Number of mass bins across the reconstructed relation (`[8, 64]`, default `24`).
    #[serde(default = "default_n_bins")]
    pub n_bins: usize,
    /// Optional override for minimum $\log_{10} x$.
    #[serde(default)]
    pub log10_x_min: Option<f64>,
    /// Optional override for maximum $\log_{10} x$.
    #[serde(default)]
    pub log10_x_max: Option<f64>,
}

fn default_m_wdm_kev() -> f64 {
    3.0
}
fn default_feedback_one() -> f64 {
    1.0
}
fn default_n_zoom_halos() -> usize {
    1024
}
fn default_n_bins() -> usize {
    24
}

impl Default for DreamsScalingReconstructRequest {
    fn default() -> Self {
        Self {
            relation: DreamsScalingRelation::MstarMhalo,
            dm_model: DreamsDmModel::Cdm,
            m_wdm_kev: default_m_wdm_kev(),
            a_sn1: default_feedback_one(),
            a_sn2: default_feedback_one(),
            a_agn1: default_feedback_one(),
            z: 0.0,
            n_zoom_halos: default_n_zoom_halos(),
            n_bins: default_n_bins(),
            log10_x_min: None,
            log10_x_max: None,
        }
    }
}

/// Resolved & clamped parameters returned alongside scaling reconstruction results.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DreamsScalingParamsResolved {
    pub dm_model: DreamsDmModel,
    pub m_wdm_kev: f64,
    /// WDM half-mode mass $\log_{10}(M_{\mathrm{hm}} / M_\odot)$ (`None` for CDM).
    pub log10_m_hm_msun: Option<f64>,
    pub a_sn1: f64,
    pub a_sn2: f64,
    pub a_agn1: f64,
    pub z: f64,
    pub n_zoom_halos: usize,
    pub n_bins: usize,
    pub log10_x_min: f64,
    pub log10_x_max: f64,
}

/// Single mass bin of a reconstructed full-box scaling relation with explicit aleatoric
/// and epistemic uncertainty decomposition (`arXiv:2612.02576`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DreamsScalingPoint {
    pub log10_x: f64,
    /// Importance-weighted full-box reconstructed median.
    pub y_median: f64,
    /// Unweighted mass-varied zoom-in sample median (prior to HMF importance reweighting).
    pub y_zoom_unweighted: f64,
    /// Normalized HMF-to-zoom importance weight $w(M) \propto n_{\mathrm{HMF}}(M) / p_{\mathrm{zoom}}(M)$.
    pub importance_weight: f64,
    /// Effective zoom-in halo count $N_{\mathrm{eff}}$ contributing to this bin.
    pub effective_n_zoom: f64,
    /// Aleatoric uncertainty (intrinsic halo-to-halo physical scatter, 1-sigma).
    pub sigma_aleatoric: f64,
    /// Epistemic uncertainty (finite-suite & emulator variance, 1-sigma).
    pub sigma_epistemic: f64,
    /// Total quadrature uncertainty $\sqrt{\sigma_{\mathrm{aleatoric}}^2 + \sigma_{\mathrm{epistemic}}^2}$.
    pub sigma_total: f64,
    pub aleatoric_lo_68: f64,
    pub aleatoric_hi_68: f64,
    pub total_lo_68: f64,
    pub total_hi_68: f64,
    pub total_lo_95: f64,
    pub total_hi_95: f64,
}

/// Summary diagnostics for the reconstructed scaling relation.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DreamsScalingSummary {
    pub mean_sigma_aleatoric: f64,
    pub mean_sigma_epistemic: f64,
    pub mean_sigma_total: f64,
    /// Maximum epistemic variance fraction $\max_i (\sigma_{\mathrm{epistemic},i}^2 / \sigma_{\mathrm{total},i}^2)$.
    pub max_epistemic_variance_fraction: f64,
    pub total_effective_halos: f64,
    /// Maximum absolute shift $|y_{\mathrm{median}} - y_{\mathrm{zoom\_unweighted}}|$ from importance reweighting.
    pub max_reweighting_shift: f64,
}

/// Complete response payload for `POST /api/dreams/scaling-reconstruct`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DreamsScalingReconstructResult {
    pub relation: DreamsScalingRelation,
    pub relation_id: String,
    pub relation_label: String,
    pub x_label: String,
    pub y_label: String,
    pub reference: String,
    pub arxiv_url: String,
    pub params: DreamsScalingParamsResolved,
    pub points: Vec<DreamsScalingPoint>,
    pub summary: DreamsScalingSummary,
}

/// Half-mode halo mass $\log_{10}(M_{\mathrm{hm}} / M_\odot)$ for thermal-relic WDM
/// following Viel et al. (2005) / Schneider et al. (2012):
/// $M_{\mathrm{hm}} \approx 10^{10}\,M_\odot \left(m_{\mathrm{WDM}} / 3.3\,\mathrm{keV}\right)^{-3.33}$.
pub fn wdm_log10_half_mode_mass(m_wdm_kev: f64) -> f64 {
    let m = m_wdm_kev.clamp(0.5, 50.0);
    10.0 - 3.33 * (m / 3.3).log10()
}

/// Dark-matter small-scale suppression factor $S_{\mathrm{DM}}(M_{\mathrm{halo}}) \in (0.15, 1.25]$
/// entering the halo mass function and low-mass galaxy formation efficiency.
fn dm_hmf_transfer(log10_m_halo: f64, dm_model: DreamsDmModel, m_wdm_kev: f64) -> f64 {
    match dm_model {
        DreamsDmModel::Cdm => 1.0,
        DreamsDmModel::Wdm => {
            // Lovell et al. (2014) / Schneider et al. (2012): (1 + M_hm / M_halo)^{-1.16}
            let log10_m_hm = wdm_log10_half_mode_mass(m_wdm_kev);
            let ratio = 10.0_f64.powf((log10_m_hm - log10_m_halo).clamp(-8.0, 8.0));
            (1.0 + ratio).powf(-1.16).clamp(0.05, 1.0)
        }
        DreamsDmModel::HPeakKPeak => {
            // Small-scale primordial power enhancement around M_halo ~ 10^10 Msun
            let d = (log10_m_halo - 10.0) / 0.7;
            1.0 + 0.22 * (-0.5 * d * d).exp()
        }
        DreamsDmModel::Ethos => {
            // Dark acoustic oscillation cutoff around M_halo ~ 10^9.6 Msun with mild oscillation
            let ratio = 10.0_f64.powf((9.6 - log10_m_halo).clamp(-8.0, 8.0));
            let base = (1.0 + 0.75 * ratio).powf(-1.0);
            let osc = 1.0 + 0.04 * (3.5 * (log10_m_halo - 9.6)).cos() * (-0.5 * (log10_m_halo - 10.2).powi(2)).exp();
            (base * osc).clamp(0.08, 1.1)
        }
        DreamsDmModel::AtomicDm => {
            // Mild small-scale suppression + dark-cooling compaction below 10^10.5 Msun
            let ratio = 10.0_f64.powf((9.4 - log10_m_halo).clamp(-8.0, 8.0));
            (1.0 + 0.5 * ratio).powf(-0.9).clamp(0.12, 1.0)
        }
    }
}

/// Approximate Press-Schechter / Sheth-Tormen cosmological halo mass function
/// $\log_{10} (\mathrm{d}n / \mathrm{d}\log_{10} M_{\mathrm{halo}})$ (unnormalized shape)
/// at redshift $z$ and dark matter model `dm_model`.
fn log10_hmf_density(log10_m_halo: f64, z: f64, dm_model: DreamsDmModel, m_wdm_kev: f64) -> f64 {
    // Characteristic nonlinear mass M_*(z) shifts down with redshift
    let log10_m_star_z = 12.8 - 0.55 * z;
    let slope = -0.92;
    let m_ratio = 10.0_f64.powf((log10_m_halo - log10_m_star_z).clamp(-6.0, 3.0));
    // Schechter-like exponential high-mass cutoff
    let log10_cdm =
        slope * (log10_m_halo - 11.5) - std::f64::consts::LOG10_E * 0.35 * m_ratio.powf(0.85);
    let transfer = dm_hmf_transfer(log10_m_halo, dm_model, m_wdm_kev);
    log10_cdm + transfer.log10()
}

/// Mass-Varied zoom-in target sampling distribution $p_{\mathrm{zoom}}(\log_{10} M_{\mathrm{halo}})$:
/// roughly log-uniform across $[10^{9.5}, 10^{13.5}]\,M_\odot$ with mild tapering at the edges
/// (Garcia, Torrey et al. 2026).
fn zoom_sampling_pdf(log10_m_halo: f64) -> f64 {
    let center = 11.5;
    let half_width = 2.0;
    let u = ((log10_m_halo - center) / half_width).abs();
    // Flat-top super-Gaussian sampling density across the Mass-Varied suite
    (-0.22 * u.powi(4)).exp().max(0.05)
}

/// Approximate mean halo mass $\log_{10}(M_{\mathrm{halo}}/M_\odot)$ corresponding to a stellar
/// mass $\log_{10}(M_*/M_\odot)$ for mapping stellar-mass relations onto HMF importance weights.
fn approx_log10_mhalo_from_mstar(log10_mstar: f64) -> f64 {
    // Smooth inversion of Moster+13 SMHM over log10(M*) in [7.0, 12.0]
    let dm = log10_mstar - 10.5;
    if dm <= 0.0 {
        (12.0 + 0.58 * dm).clamp(9.0, 14.5)
    } else {
        (12.0 + 1.35 * dm).clamp(9.0, 14.5)
    }
}

/// Reconstruct a full-box galaxy scaling relation from the DREAMS Mass-Varied Zoom-in Suite
/// (`arXiv:2612.02576`), returning importance-weighted full-box medians, unweighted zoom-in
/// medians, and explicit aleatoric + epistemic uncertainty bands.
pub fn reconstruct_dreams_scaling_relation(
    req: &DreamsScalingReconstructRequest,
) -> DreamsScalingReconstructResult {
    let relation = req.relation;
    let dm_model = req.dm_model;
    let m_wdm_kev = if req.m_wdm_kev.is_finite() {
        req.m_wdm_kev.clamp(0.5, 50.0)
    } else {
        default_m_wdm_kev()
    };
    let a_sn1 = if req.a_sn1.is_finite() {
        req.a_sn1.clamp(0.25, 4.0)
    } else {
        1.0
    };
    let a_sn2 = if req.a_sn2.is_finite() {
        req.a_sn2.clamp(0.5, 2.0)
    } else {
        1.0
    };
    let a_agn1 = if req.a_agn1.is_finite() {
        req.a_agn1.clamp(0.25, 4.0)
    } else {
        1.0
    };
    let z = if req.z.is_finite() {
        req.z.clamp(0.0, 4.0)
    } else {
        0.0
    };
    let n_zoom_halos = req.n_zoom_halos.clamp(32, 16_384);
    let n_bins = req.n_bins.clamp(8, 64);

    let (def_min, def_max) = relation.default_x_range();
    let mut x_min = req
        .log10_x_min
        .filter(|v| v.is_finite())
        .unwrap_or(def_min)
        .clamp(6.0, 14.5);
    let mut x_max = req
        .log10_x_max
        .filter(|v| v.is_finite())
        .unwrap_or(def_max)
        .clamp(6.5, 15.0);
    if x_max <= x_min + 0.25 {
        x_min = def_min;
        x_max = def_max;
    }

    let log_sn1 = a_sn1.log10();
    let log_sn2 = a_sn2.log10();
    let log_agn1 = a_agn1.log10();
    let log10_m_hm = if dm_model == DreamsDmModel::Wdm {
        Some(wdm_log10_half_mode_mass(m_wdm_kev))
    } else {
        None
    };

    // Distance in astrophysical + DM parameter space from the fiducial training center
    // drives emulator epistemic variance (arXiv:2612.02576).
    let param_dist_sq =
        (log_sn1 / 0.6).powi(2) + (log_sn2 / 0.3).powi(2) + (log_agn1 / 0.6).powi(2)
            + match dm_model {
                DreamsDmModel::Cdm => 0.0,
                DreamsDmModel::Wdm => ((3.0 / m_wdm_kev).log10().abs() * 0.9).powi(2) + 0.06,
                DreamsDmModel::HPeakKPeak => 0.14,
                DreamsDmModel::Ethos => 0.18,
                DreamsDmModel::AtomicDm => 0.22,
            }
            + (0.12 * z).powi(2);

    // First pass: compute raw HMF importance weights across bins so we can normalize them cleanly.
    let mut xs = Vec::with_capacity(n_bins);
    let mut raw_weights = Vec::with_capacity(n_bins);
    let mut zoom_pdfs = Vec::with_capacity(n_bins);

    for i in 0..n_bins {
        let frac = if n_bins == 1 {
            0.5
        } else {
            i as f64 / (n_bins - 1) as f64
        };
        let log10_x = x_min + frac * (x_max - x_min);
        let log10_m_halo = match relation {
            DreamsScalingRelation::MstarMhalo | DreamsScalingRelation::FgasMhalo => log10_x,
            DreamsScalingRelation::ZgasMstar | DreamsScalingRelation::MhiMstar => {
                approx_log10_mhalo_from_mstar(log10_x)
            }
        };
        let hmf = 10.0_f64.powf(log10_hmf_density(log10_m_halo, z, dm_model, m_wdm_kev));
        let p_zoom = zoom_sampling_pdf(log10_m_halo);
        xs.push(log10_x);
        zoom_pdfs.push(p_zoom);
        raw_weights.push(hmf / p_zoom);
    }

    let mean_raw_w = (raw_weights.iter().sum::<f64>() / n_bins as f64).max(1e-30);
    let pdf_sum = zoom_pdfs.iter().sum::<f64>().max(1e-12);

    let mut points = Vec::with_capacity(n_bins);
    let mut sum_alea = 0.0;
    let mut sum_epis = 0.0;
    let mut sum_tot = 0.0;
    let mut max_epis_frac = 0.0_f64;
    let mut total_neff = 0.0;
    let mut max_shift = 0.0_f64;

    for i in 0..n_bins {
        let log10_x = xs[i];
        let norm_w = (raw_weights[i] / mean_raw_w).clamp(1e-4, 1e4);

        let log10_m_halo = match relation {
            DreamsScalingRelation::MstarMhalo | DreamsScalingRelation::FgasMhalo => log10_x,
            DreamsScalingRelation::ZgasMstar | DreamsScalingRelation::MhiMstar => {
                approx_log10_mhalo_from_mstar(log10_x)
            }
        };
        let dm_transfer = dm_hmf_transfer(log10_m_halo, dm_model, m_wdm_kev);

        // Compute reconstructed full-box median, intrinsic aleatoric scatter, and the
        // Eddington/sampling-bias shift relative to unweighted zoom-ins.
        let (y_median, sigma_aleatoric, reweight_bias) = match relation {
            DreamsScalingRelation::MstarMhalo => {
                // Moster+13 / Behroozi+19 double power-law SMHM
                let log10_m1 = 11.92 + 0.14 * z + 0.18 * log_sn2 - 0.12 * log_agn1;
                let norm = 0.0355 * (1.0 + z).powf(-0.12) * a_sn1.powf(-0.22);
                let beta = 1.06 + 0.18 * log_sn1.max(-0.4);
                let gamma = 0.61 + 0.22 * log_agn1.max(-0.4);
                let x = 10.0_f64.powf((log10_m_halo - log10_m1).clamp(-4.0, 4.0));
                let eff = 2.0 * norm / (x.powf(-beta) + x.powf(gamma));
                // WDM / non-CDM low-mass suppression of baryon assembly
                let dm_dex = 0.28 * dm_transfer.log10();
                let y = log10_m_halo + eff.max(1e-6).log10() + dm_dex;
                // Intrinsic halo-to-halo scatter grows toward dwarf masses
                let sig_a = (0.16 + 0.09 * ((11.5 - log10_m_halo).max(0.0) / 2.0)).clamp(0.12, 0.42);
                // HMF importance reweighting corrects Eddington bias across the steep HMF
                let shift = -0.055 * (norm_w.ln()).tanh();
                (y, sig_a, shift)
            }
            DreamsScalingRelation::ZgasMstar => {
                // Tremonti+04 / Torrey+19 gas-phase mass-metallicity relation: 12 + log10(O/H)
                let log10_m0 = 10.25 + 0.25 * z + 0.20 * log_sn2;
                let z_asym = 9.04 - 0.16 * (1.0 + z).ln() - 0.14 * log_sn1 - 0.08 * log_agn1;
                let gamma_z = 0.58;
                let ratio = 10.0_f64.powf((log10_m0 - log10_x).clamp(-4.0, 4.0));
                let dm_shift = 0.07 * dm_transfer.log10();
                let y = (z_asym - (1.0 + ratio.powf(gamma_z)).log10() / 1.35 + dm_shift)
                    .clamp(7.1, 9.35);
                let sig_a = (0.10 + 0.05 * ((9.5 - log10_x).max(0.0) / 2.0)).clamp(0.08, 0.24);
                let shift = 0.025 * (norm_w.ln()).tanh();
                (y, sig_a, shift)
            }
            DreamsScalingRelation::FgasMhalo => {
                // Halo gas retention log10(f_gas / f_b,cosmic)
                let sn_expulsion = -0.34 * log_sn1 * ((12.2 - log10_m_halo).clamp(0.0, 2.7) / 2.7)
                    - 0.20 * log_sn2 * ((12.0 - log10_m_halo).clamp(0.0, 2.5) / 2.5);
                let agn_expulsion =
                    -0.36 * log_agn1 * ((log10_m_halo - 11.4).clamp(0.0, 2.2) / 2.2);
                let base_retention = -0.52 * (-((log10_m_halo - 9.5).max(0.0)) / 1.45).exp()
                    - 0.12 * (1.0 + z).powf(-0.5)
                    + 0.06 * (log10_m_halo - 12.0).clamp(-1.0, 1.5);
                let dm_shift = 0.18 * dm_transfer.log10();
                let y = (base_retention + sn_expulsion + agn_expulsion + dm_shift).clamp(-2.2, 0.05);
                let sig_a = (0.14 + 0.07 * ((11.8 - log10_m_halo).abs() / 2.0)).clamp(0.11, 0.32);
                let shift = -0.040 * (norm_w.ln()).tanh();
                (y, sig_a, shift)
            }
            DreamsScalingRelation::MhiMstar => {
                // Neutral hydrogen scaling relation log10(M_HI / M_sun) vs log10(M_* / M_sun)
                let turnover = 10.35 - 0.15 * log_agn1;
                let low_slope = 0.68;
                let high_slope = 0.18;
                let dx = log10_x - turnover;
                let smooth_broken = 9.58
                    + 0.22 * (1.0 + z).ln()
                    + low_slope * dx
                    - (low_slope - high_slope) * (1.0 + (dx / 0.45).exp()).ln() * 0.45;
                let feedback_shift = -0.18 * log_sn1 - 0.14 * log_sn2 - 0.24 * log_agn1 * (dx.max(0.0) / 1.5).min(1.0);
                let dm_shift = 0.22 * dm_transfer.log10();
                let y = (smooth_broken + feedback_shift + dm_shift).clamp(5.5, 11.2);
                let sig_a = (0.24 + 0.08 * ((log10_x - 10.2).max(0.0) / 1.5)).clamp(0.18, 0.45);
                let shift = -0.045 * (norm_w.ln()).tanh();
                (y, sig_a, shift)
            }
        };

        let y_zoom_unweighted = y_median - reweight_bias;

        // Effective sample size N_eff in this bin:
        // Raw bin count scales with n_zoom_halos * (p_zoom / sum p_zoom), then Kish effective
        // sample size penalty when importance weight deviates strongly from unity.
        let n_bin_raw = (n_zoom_halos as f64) * (zoom_pdfs[i] / pdf_sum);
        let weight_penalty = 1.0 + 0.35 * (norm_w.ln()).powi(2);
        let effective_n_zoom = (n_bin_raw / weight_penalty).max(1.0);

        // Epistemic uncertainty:
        // (1) Finite-suite Monte Carlo / importance-sampling variance: sigma_aleatoric / sqrt(N_eff)
        // (2) Emulator interpolation variance across (A_SN1, A_SN2, A_AGN1, DM) scaled by 1/sqrt(N_zoom/1024)
        let suite_scale = (1024.0 / n_zoom_halos as f64).sqrt();
        let sigma_sample = sigma_aleatoric / effective_n_zoom.sqrt();
        let sigma_emulator = (0.018 + 0.042 * param_dist_sq.sqrt()) * suite_scale;
        let sigma_epistemic = (sigma_sample.powi(2) + sigma_emulator.powi(2)).sqrt();
        let sigma_total = (sigma_aleatoric.powi(2) + sigma_epistemic.powi(2)).sqrt();

        let epis_frac = (sigma_epistemic * sigma_epistemic) / (sigma_total * sigma_total).max(1e-18);
        max_epis_frac = max_epis_frac.max(epis_frac);
        max_shift = max_shift.max(reweight_bias.abs());

        sum_alea += sigma_aleatoric;
        sum_epis += sigma_epistemic;
        sum_tot += sigma_total;
        total_neff += effective_n_zoom;

        points.push(DreamsScalingPoint {
            log10_x,
            y_median,
            y_zoom_unweighted,
            importance_weight: norm_w,
            effective_n_zoom,
            sigma_aleatoric,
            sigma_epistemic,
            sigma_total,
            aleatoric_lo_68: y_median - sigma_aleatoric,
            aleatoric_hi_68: y_median + sigma_aleatoric,
            total_lo_68: y_median - sigma_total,
            total_hi_68: y_median + sigma_total,
            total_lo_95: y_median - 1.96 * sigma_total,
            total_hi_95: y_median + 1.96 * sigma_total,
        });
    }

    let inv_n = 1.0 / n_bins as f64;
    let summary = DreamsScalingSummary {
        mean_sigma_aleatoric: sum_alea * inv_n,
        mean_sigma_epistemic: sum_epis * inv_n,
        mean_sigma_total: sum_tot * inv_n,
        max_epistemic_variance_fraction: max_epis_frac,
        total_effective_halos: total_neff,
        max_reweighting_shift: max_shift,
    };

    DreamsScalingReconstructResult {
        relation,
        relation_id: relation.id().to_string(),
        relation_label: relation.label().to_string(),
        x_label: relation.x_label().to_string(),
        y_label: relation.y_label().to_string(),
        reference: "Garcia, Torrey et al. (2026), arXiv:2612.02576".to_string(),
        arxiv_url: DREAMS_MASS_VARIED_ARXIV_URL.to_string(),
        params: DreamsScalingParamsResolved {
            dm_model,
            m_wdm_kev,
            log10_m_hm_msun: log10_m_hm,
            a_sn1,
            a_sn2,
            a_agn1,
            z,
            n_zoom_halos,
            n_bins,
            log10_x_min: x_min,
            log10_x_max: x_max,
        },
        points,
        summary,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn unique_temp_dir(tag: &str) -> std::path::PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("cgs-dreams-{tag}-{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn test_dreams_catalog_completeness_and_links() {
        let cat = dreams_catalog();
        assert_eq!(cat.data_access_url, DREAMS_DATA_ACCESS_URL);
        assert_eq!(cat.mass_varied_arxiv_id, "arXiv:2612.02576");
        assert_eq!(cat.mass_varied_arxiv_url, DREAMS_MASS_VARIED_ARXIV_URL);
        assert_eq!(cat.dm_models.len(), 5);
        assert_eq!(cat.sim_types.len(), 4);
        assert_eq!(cat.codes.len(), 3);
        assert!(cat.suites.len() >= 5);
        assert!(cat
            .dm_models
            .iter()
            .any(|m| m.label == "h-peak/k-peak"));
        assert!(cat
            .dm_models
            .iter()
            .any(|m| m.label == "AtomicDM"));
        assert!(cat
            .sim_types
            .iter()
            .any(|s| s.label == "MassVaried_ZoomIn"));
        assert!(cat
            .globus_guide
            .prerequisite_note
            .contains(DREAMS_DATA_ACCESS_URL));
    }

    #[test]
    fn test_dreams_enum_parsing() {
        assert_eq!(DreamsDmModel::from_name("CDM"), Some(DreamsDmModel::Cdm));
        assert_eq!(DreamsDmModel::from_name("wdm"), Some(DreamsDmModel::Wdm));
        assert_eq!(
            DreamsDmModel::from_name("h-peak/k-peak"),
            Some(DreamsDmModel::HPeakKPeak)
        );
        assert_eq!(DreamsDmModel::from_name("ETHOS"), Some(DreamsDmModel::Ethos));
        assert_eq!(
            DreamsDmModel::from_name("AtomicDM"),
            Some(DreamsDmModel::AtomicDm)
        );
        assert_eq!(DreamsDmModel::from_name("invalid_dm"), None);

        assert_eq!(
            DreamsSimType::from_name("MW_ZoomIn"),
            Some(DreamsSimType::MwZoomIn)
        );
        assert_eq!(
            DreamsSimType::from_name("Dwarf_ZoomIn"),
            Some(DreamsSimType::DwarfZoomIn)
        );
        assert_eq!(
            DreamsSimType::from_name("MassVaried_ZoomIn"),
            Some(DreamsSimType::MassVariedZoomIn)
        );
        assert_eq!(
            DreamsSimType::from_name("CosmoBox"),
            Some(DreamsSimType::CosmoBox)
        );

        assert_eq!(
            DreamsCode::from_name("IllustrisTNG (Arepo)"),
            Some(DreamsCode::IllustrisTngArepo)
        );
        assert_eq!(DreamsCode::from_name("RAMSES"), Some(DreamsCode::Ramses));
        assert_eq!(DreamsCode::from_name("N-body"), Some(DreamsCode::NBody));
    }

    #[test]
    fn test_globus_plan_generation_and_security_rejection() {
        let ok_plan = build_dreams_globus_plan(&DreamsGlobusPlanRequest {
            sim_type: DreamsSimType::MassVariedZoomIn,
            dm_model: DreamsDmModel::Wdm,
            code: DreamsCode::IllustrisTngArepo,
            box_idx: "box_42".to_string(),
            local_path: "/scratch/dreams/wdm_box42".to_string(),
            local_endpoint_id: Some("a1b2c3d4-1111-2222-3333-444455556666".to_string()),
        })
        .expect("valid globus plan");

        assert_eq!(ok_plan.commands.login, "globus login");
        assert!(ok_plan
            .commands
            .list
            .contains("<DREAMS_COLLECTION_ID>:/MassVaried_zooms/WDM/box_42/"));
        assert!(ok_plan.commands.transfer.contains(
            "a1b2c3d4-1111-2222-3333-444455556666:/scratch/dreams/wdm_box42/ --recursive --label \"HaloSight DREAMS\""
        ));

        // Reject shell injection, command substitution, flag injection, and path traversal
        let bad_paths = [
            "/tmp/dreams; rm -rf /",
            "/tmp/$(whoami)/dreams",
            "/tmp/`id`/dreams",
            "/tmp/dreams | cat /etc/passwd",
            "/tmp/dreams && echo pwn",
            "/tmp/../../etc/passwd",
            "../escape",
            "-rf/tmp/dreams",
            "/tmp/dreams\nrm -rf /",
            "/tmp/dreams with spaces",
        ];
        for bad in bad_paths {
            let err = build_dreams_globus_plan(&DreamsGlobusPlanRequest {
                local_path: bad.to_string(),
                ..Default::default()
            });
            assert!(
                err.is_err(),
                "Expected unsafe local_path to be rejected: {bad:?}"
            );
        }

        let bad_boxes = ["box_0;id", "../box_0", "--delete", "box 0", "box$(id)"];
        for bad in bad_boxes {
            let err = build_dreams_globus_plan(&DreamsGlobusPlanRequest {
                box_idx: bad.to_string(),
                ..Default::default()
            });
            assert!(
                err.is_err(),
                "Expected unsafe box_idx to be rejected: {bad:?}"
            );
        }
    }

    #[test]
    fn test_local_dreams_dir_scanner_arepo_and_ramses() {
        let arepo_dir = unique_temp_dir("arepo");
        fs::write(arepo_dir.join("snap_090.hdf5"), b"").unwrap();
        fs::write(arepo_dir.join("fof_subhalo_tab_090.hdf5"), b"").unwrap();
        let rep = scan_local_dreams_dir(&arepo_dir).unwrap();
        assert_eq!(rep.detected_code, Some(DreamsCode::IllustrisTngArepo));
        assert_eq!(rep.snapshots, vec!["snap_090.hdf5"]);
        assert_eq!(rep.group_catalogs, vec!["fof_subhalo_tab_090.hdf5"]);
        assert!(rep.ready_for_ingest);
        let _ = fs::remove_dir_all(&arepo_dir);

        let ramses_dir = unique_temp_dir("ramses");
        fs::create_dir_all(ramses_dir.join("output_00042")).unwrap();
        fs::write(ramses_dir.join("output_00042/info_00042.txt"), b"aexp = 1.0\n").unwrap();
        let rep_r = scan_local_dreams_dir(&ramses_dir).unwrap();
        assert_eq!(rep_r.detected_code, Some(DreamsCode::Ramses));
        assert_eq!(rep_r.ramses_outputs, vec!["output_00042"]);
        assert!(rep_r.ready_for_ingest);
        let _ = fs::remove_dir_all(&ramses_dir);
    }

    #[test]
    fn test_scaling_reconstruct_all_relations_and_uncertainty_decomposition() {
        for rel in DreamsScalingRelation::all() {
            let res = reconstruct_dreams_scaling_relation(&DreamsScalingReconstructRequest {
                relation: rel,
                dm_model: DreamsDmModel::Cdm,
                n_zoom_halos: 1024,
                n_bins: 20,
                ..Default::default()
            });
            assert_eq!(res.points.len(), 20);
            for pt in &res.points {
                assert!(pt.y_median.is_finite());
                assert!(pt.sigma_aleatoric > 0.0);
                assert!(pt.sigma_epistemic > 0.0);
                let quad = (pt.sigma_aleatoric.powi(2) + pt.sigma_epistemic.powi(2)).sqrt();
                assert!((pt.sigma_total - quad).abs() < 1e-12);
                assert!(pt.total_hi_68 >= pt.aleatoric_hi_68);
                assert!(pt.total_lo_68 <= pt.aleatoric_lo_68);
                assert!(pt.total_hi_95 > pt.total_hi_68);
            }
        }
    }

    #[test]
    fn test_epistemic_decreases_with_more_zooms_while_aleatoric_is_invariant() {
        let small = reconstruct_dreams_scaling_relation(&DreamsScalingReconstructRequest {
            relation: DreamsScalingRelation::MstarMhalo,
            n_zoom_halos: 128,
            ..Default::default()
        });
        let large = reconstruct_dreams_scaling_relation(&DreamsScalingReconstructRequest {
            relation: DreamsScalingRelation::MstarMhalo,
            n_zoom_halos: 4096,
            ..Default::default()
        });
        assert!(
            (small.summary.mean_sigma_aleatoric - large.summary.mean_sigma_aleatoric).abs() < 1e-12,
            "Intrinsic aleatoric scatter should be invariant to zoom suite size"
        );
        assert!(
            large.summary.mean_sigma_epistemic < small.summary.mean_sigma_epistemic,
            "Epistemic uncertainty must decrease as N_zoom increases"
        );
    }

    #[test]
    fn test_wdm_suppresses_low_mass_stellar_mass_relative_to_cdm() {
        let cdm = reconstruct_dreams_scaling_relation(&DreamsScalingReconstructRequest {
            relation: DreamsScalingRelation::MstarMhalo,
            dm_model: DreamsDmModel::Cdm,
            ..Default::default()
        });
        let wdm = reconstruct_dreams_scaling_relation(&DreamsScalingReconstructRequest {
            relation: DreamsScalingRelation::MstarMhalo,
            dm_model: DreamsDmModel::Wdm,
            m_wdm_kev: 2.0,
            ..Default::default()
        });
        assert!(cdm.params.log10_m_hm_msun.is_none());
        assert!(wdm.params.log10_m_hm_msun.unwrap() > 10.5);
        // At dwarf halo mass (lowest bin, 10^9.5 Msun), WDM suppresses M_* relative to CDM
        assert!(wdm.points[0].y_median < cdm.points[0].y_median);
    }
}
