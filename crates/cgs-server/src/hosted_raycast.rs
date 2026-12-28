//! `POST /api/hosted/raycast` — Live Rust `cgs-core` (`cast_ray` + CLOUDY + SPICE)
//! sightline synthesis on real Hugging Face Option B (`CGS1`) gas bundles, with
//! confined `DiskCache` + in-memory LRU caching and optional `CGS_ORACLE_RAYCAST_URL`
//! upstream proxy support.

use std::collections::{BTreeMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

use axum::{
    extract::State,
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::{
    absorbers::{spice_extract_ions_with_report, Absorber, SpiceConfig},
    atlas::AtlasScale,
    diagnostics::{
        flag_sightline_anomalies_with_model, partial_cutout_coverage_anomaly,
        spice_non_finite_anomaly, AnomalyFlag, ProvenanceCapsule,
    },
    kernel_ray::EstimatorRecord,
    kinematics::SpectrumKinematics,
    raycast::{LosSample, MultiMessengerIntegrals, RayCastResult, RaySpec},
    voigt::{synthesize_all_16_ions, IonSpectrum, SynthesisConfig},
    GasSnapshot, SimFormat, SpatialIndex, ALL_IONS,
};
use serde::{Deserialize, Serialize};

use crate::{
    routes_hosted::{
        confined_file_len, confined_upstream_url, ensure_confined_cache_file,
        fetch_bundle_to_disk, remove_confined_if_exists, safe_join_relative,
        MAX_HF_BODY_BYTES,
    },
    routes_spectra::{
        absorbers_for, apply_ionization_model_to_raycast, attach_kinematics,
        build_ray_from_angles, default_ray_length_kpc, parse_estimator, resolve_estimator, resolve_hi_model,
        resolve_ionization_model, trim_unrequested_flux_arrays, validate_attribution_request,
        validate_ray_spec, validate_synthesis_config, AttributionRequest,
        IonSpectrumWithKinematics, MAX_NUM_PIXELS,
    },
    AppState, LoadedSnapshot, HF_ALLOWED_PREFIX,
};

fn default_true() -> bool {
    true
}

/// Request payload for `POST /api/hosted/raycast`.
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct HostedRayCastRequest {
    pub object_id: String,
    /// Optional hosted catalog base URL (must be under `HF_ALLOWED_PREFIX` to be used).
    #[serde(default)]
    pub base_url: Option<String>,
    /// Optional explicit Option B CGS1 gas bundle URL (strictly confined to `HF_ALLOWED_PREFIX`).
    #[serde(default)]
    pub bundle_url: Option<String>,
    /// Optional two-point custom ray start endpoint in kpc (disk/halo frame).
    #[serde(default)]
    pub p0: Option<[f64; 3]>,
    /// Optional two-point custom ray end endpoint in kpc (disk/halo frame).
    #[serde(default)]
    pub p1: Option<[f64; 3]>,
    /// Optional explicit ray specification (same schema as `POST /api/ray/cast`).
    #[serde(default)]
    pub ray: Option<RaySpec>,
    /// Optional angular ray fallback: normalized impact parameter `b / (box/2)`.
    #[serde(default)]
    pub impact_b: Option<f64>,
    #[serde(default)]
    pub azimuth_deg: Option<f64>,
    #[serde(default)]
    pub inclination_deg: Option<f64>,
    #[serde(default)]
    pub num_samples: Option<usize>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub box_size: Option<f64>,
    /// Optional list of ion IDs/names to return (defaults to all 16 ions when omitted/empty).
    #[serde(default)]
    pub ions: Option<Vec<String>>,
    /// Optional instrument preset shorthand (e.g. `COS-G130M`, `STIS-E140M`, `HIRES`, `XRISM-Resolve`).
    #[serde(default)]
    pub instrument: Option<String>,
    /// Optional S/N shorthand override applied to `synthesis.snr`.
    #[serde(default)]
    pub snr: Option<f64>,
    /// Optional turbulent broadening [km/s], a shorthand for `synthesis.b_turb_kms`.
    #[serde(default)]
    pub b_turb_kms: Option<f64>,
    #[serde(default)]
    pub synthesis: Option<SynthesisConfig>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub hi_model: Option<String>,
    /// Sightline estimator: `auto` (default), `kernel` or `nearest_cell`.
    #[serde(default)]
    pub estimator: Option<String>,
    /// Optional line ids of the line list to synthesise beyond the 16 ions (at most 64).
    #[serde(default)]
    pub lines: Option<Vec<String>>,
    /// Optional line list the ids belong to (`halosight-v1`, the only one).
    #[serde(default)]
    pub line_list: Option<String>,
    #[serde(default)]
    pub include_samples: bool,
    #[serde(default = "default_true")]
    pub include_flux_true: bool,
    #[serde(default = "default_true")]
    pub include_flux_lsf: bool,
    #[serde(default = "default_true")]
    pub include_absorbers: bool,
    #[serde(default)]
    pub spice: Option<SpiceConfig>,
    #[serde(default)]
    pub attribution: Option<AttributionRequest>,
    /// When `true`, only consult the local confined SSD cache without making network requests.
    #[serde(default)]
    pub prefer_local: Option<bool>,
}

/// Response payload for `POST /api/hosted/raycast` on real Option B gas cells.
#[derive(Debug, Serialize)]
pub struct HostedRayCastResponse {
    pub available: bool,
    pub source: String,
    pub object_id: String,
    pub snapshot_source: String,
    pub bundle_url: String,
    pub cache_status: String,
    pub oracle_proxied: bool,
    pub synthetic: bool,
    /// Always `simulation_cells`: bundles marked Synthetic are refused before casting.
    pub data_provenance: &'static str,
    pub model: &'static str,
    pub model_label: &'static str,
    pub hi_source: &'static str,
    /// The star-forming gas rule the cells follow (`GasSnapshot::cold_phase`).
    pub cold_phase: String,
    /// Estimator of the path elements, with the smoothing kernel of particle data.
    pub estimator: EstimatorRecord,
    pub abundance_source: &'static str,
    pub raycast_ms: f64,
    pub voigt_ms: f64,
    pub total_ms: f64,
    pub total_nh_cm2: f64,
    pub column_densities_cm2: [f64; 16],
    pub num_cells_intersected: usize,
    pub samples: Vec<cgs_core::RayCellSample>,
    pub los_profile: Vec<LosSample>,
    pub spectra: Vec<IonSpectrumWithKinematics>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provenance: Option<ProvenanceCapsule>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub anomalies: Vec<AnomalyFlag>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub multi_messenger: Option<MultiMessengerIntegrals>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attribution: Option<cgs_core::tau_attribution::TauAttribution>,
    pub noise_seed: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub absorbers: Option<Vec<Absorber>>,
    /// Present when the cells came from a bricked pack: bricks and bytes this sightline needed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bricked: Option<crate::bricked_cells::BrickedStats>,
    /// Ray coverage against the loaded gas-cell cutout support.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub coverage: Option<HostedRayCoverage>,
    /// One spectrum per requested line, in request order; absent when `lines` was not sent.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line_spectra: Option<Vec<cgs_core::voigt::LineSpectrum>>,
}

/// Cutout coverage summary for `POST /api/hosted/raycast`.
#[derive(Debug, Clone, Serialize)]
pub struct HostedRayCoverage {
    pub requested_path_kpc: f64,
    pub covered_path_kpc: f64,
    pub coverage_fraction: f64,
    pub support_radius_kpc: f64,
    pub partial_coverage: bool,
}

/// Structured fallback response when no Option B gas bundle exists for an object yet.
#[derive(Debug, Serialize)]
pub struct HostedRayCastUnavailable {
    pub available: bool,
    pub source: &'static str,
    pub object_id: String,
    pub fallback_reason: String,
    pub checked_urls: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub oracle_note: Option<String>,
    pub error: String,
    /// Seconds after which the same request can work, set when Hugging Face limits requests or
    /// fails for a moment. Also sent as `Retry-After`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retry_after_s: Option<u64>,
}

pub(crate) fn allowed_hf_prefix(state: &AppState) -> &str {
    #[cfg(test)]
    if let Some(ref p) = state.hosted_raycast_prefix_override {
        return p.as_str();
    }
    let _ = state;
    HF_ALLOWED_PREFIX
}

/// Maximum accepted normalized impact parameter `b / (box / 2)` for angular hosted raycasts.
/// Matches `build_ray_from_angles`'s clamp upper bound so out-of-range values fail with HTTP 400
/// instead of being silently clamped.
const MAX_HOSTED_IMPACT_B: f64 = 1.5;

/// Strip canonical UI scale prefix (`cgm-`, `icm-`, `igm-`, `ism-`) to obtain the raw HF folder ID.
pub(crate) fn normalize_hosted_object_id(object_id: &str) -> Result<String, String> {
    let trimmed = object_id.trim();
    if trimmed.is_empty() || trimmed.len() > 128 {
        return Err("object_id must be a non-empty string up to 128 characters".to_string());
    }
    if trimmed.contains(['/', '\\', '\0', '?', '#', '\r', '\n', '%'])
        || trimmed.contains("..")
        || trimmed.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err(
            "object_id contains disallowed path or control characters".to_string(),
        );
    }
    let stripped = trimmed
        .strip_prefix("cgm-")
        .or_else(|| trimmed.strip_prefix("icm-"))
        .or_else(|| trimmed.strip_prefix("igm-"))
        .or_else(|| trimmed.strip_prefix("ism-"))
        .unwrap_or(trimmed);
    if stripped.is_empty() {
        return Err("object_id cannot be only a scale prefix".to_string());
    }
    if stripped == "."
        || !stripped
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
    {
        return Err(
            "object_id contains disallowed path or control characters".to_string(),
        );
    }
    Ok(stripped.to_string())
}

fn parse_scale(raw: Option<&str>, object_id: &str) -> AtlasScale {
    if let Some(s) = raw.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(parsed) = AtlasScale::from_slug(s) {
            return parsed;
        }
    }
    let trimmed = object_id.trim();
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("icm-") {
        AtlasScale::Icm
    } else if lower.starts_with("igm-") {
        AtlasScale::Igm
    } else if lower.starts_with("ism-") {
        AtlasScale::Ism
    } else if !lower.starts_with("cgm-") && is_icm_cells_live_raw_id(trimmed) {
        AtlasScale::Icm
    } else if !lower.starts_with("cgm-")
        && (is_ism_the_well_live_raw_id(trimmed) || is_ism_catalog_raw_id(trimmed))
    {
        AtlasScale::Ism
    } else {
        AtlasScale::Cgm
    }
}

/// Live public CC-BY-4.0 3D ISM & MHD cell bundles hosted in `tanmay-starslab/ism-the-well-web-0`:
/// - The Well (`polymathic-ai/supernova_explosion_64` and `polymathic-ai/turbulence_gravity_cooling`,
///   uniform 64^3 grid, `hsml=dx`, `solar_scaled_Z`)
/// - Wibking & Krumholz (2023) GIZMO MFM + Grackle MHD & HYDRO control solar-circle patches
///   (`zenodo:4744917`, `wibking_mhd570_solar_circle` with `B`-field `flags=3075`, and
///   `wibking_hydro1000_solar_circle` unmagnetized control `flags=3074`)
/// - CosmicGrain II GADGET-4 Milky Way-analog live-dust patch
///   (`zenodo:24602201`, `cosmicgrain_cg10_z0`, 2,660 SPH cells, tracked elements, `flags=3654`)
/// - Dhandha, Faes & Smith (2024) AREPO decaying molecular cloud turbulence hub patches
///   (`zenodo:8176097`, `bundle_dhandha_m57_s1000` mixed 2:1 turbulence, 278,717 Voronoi cells,
///   and `bundle_dhandha_s57_s1000` purely solenoidal companion, 316,090 Voronoi cells; `SGChem`, `code_id=11`, `flags=3074`)
const ISM_THE_WELL_LIVE_RAW_IDS: [&str; 10] = [
    "supernova_explosion_64_t29",
    "supernova_explosion_64_t58",
    "turbulence_gravity_cooling_rho4p45_Z1_T100_t49",
    "turbulence_gravity_cooling_rho44p5_Z0p1_T100_t49",
    "turbulence_gravity_cooling_rho0p445_Z1_T1000_t49",
    "wibking_mhd570_solar_circle",
    "wibking_hydro1000_solar_circle",
    "cosmicgrain_cg10_z0",
    "bundle_dhandha_m57_s1000",
    "bundle_dhandha_s57_s1000",
];

/// Returns `true` when `raw_id` is one of the live `CC-BY-4.0` 3D ISM `gas.cgs1` bundles in
/// `tanmay-starslab/ism-the-well-web-0`.
pub(crate) fn is_ism_the_well_live_raw_id(raw_id: &str) -> bool {
    ISM_THE_WELL_LIVE_RAW_IDS.contains(&raw_id)
}

/// Returns `true` when `raw_id` is an ISM object of the embedded catalog with a hosted directory
/// (TIGRESS, STARFORGE, SILCC and FIRE-2 patches live in their own repos, not in
/// `ism-the-well-web-0`): an unprefixed id only needs its scale, the bundle URL is the catalog `baseUrl`.
pub(crate) fn is_ism_catalog_raw_id(raw_id: &str) -> bool {
    catalog_hf_entries().contains_key(&(AtlasScale::Ism, raw_id.to_string()))
}

/// The 20 TNG300-1 halos whose 400 kpc `gas.cgs1` bundles are already live in
/// `tanmay-starslab/tng-illustris-z0-web-0` (shared across CGM and ICM catalog entries;
/// `icm-atlas-web-0` holds ICM sightlines and metadata only).
const TNG300_ICM_LIVE_CELLS_RAW_IDS: [&str; 20] = [
    "tng300_sub1338052",
    "tng300_sub1350644",
    "tng300_sub1355775",
    "tng300_sub1367418",
    "tng300_sub1370133",
    "tng300_sub1373756",
    "tng300_sub1374416",
    "tng300_sub1378965",
    "tng300_sub1379575",
    "tng300_sub1383502",
    "tng300_sub1383532",
    "tng300_sub1387471",
    "tng300_sub1390930",
    "tng300_sub1396739",
    "tng300_sub1400458",
    "tng300_sub1404688",
    "tng300_sub1404742",
    "tng300_sub1409345",
    "tng300_sub1443129",
    "tng300_sub1451907",
];

/// Returns `true` when `raw_id` is one of the 20 TNG300-1 objects with a live `gas.cgs1` bundle
/// in `tanmay-starslab/tng-illustris-z0-web-0`.
pub(crate) fn is_tng300_icm_live_cells_raw_id(raw_id: &str) -> bool {
    TNG300_ICM_LIVE_CELLS_RAW_IDS.contains(&raw_id)
}

/// The 362 ICM clusters (352 TNG-Cluster + 10 SIMBA-100) whose 400 kpc `cgs-bricked/1`
/// packs (`gas.cgsb`, `gas.cgsb-idx`, `gas.cgsb.json` with `brick_max_map_h_kpc`) are live in
/// `tanmay-starslab/icm-cells-0` (`icm-atlas-web-{0,1}` hold sightlines and metadata only).
/// Sorted for `binary_search`.
const ICM_CELLS_LIVE_RAW_IDS: [&str; 362] = [
    "simba100_c01_h0", "simba100_c02_h1", "simba100_c03_h2", "simba100_c04_h4",
    "simba100_c05_h5", "simba100_c06_h6", "simba100_c07_h3", "simba100_c08_h9",
    "simba100_c09_h8", "simba100_c10_h12", "tngc_h0", "tngc_h10017312",
    "tngc_h10087222", "tngc_h10157377", "tngc_h10219640", "tngc_h10293151",
    "tngc_h10351662", "tngc_h10422957", "tngc_h10484363", "tngc_h10545631",
    "tngc_h10612178", "tngc_h10672584", "tngc_h1068507", "tngc_h10739656",
    "tngc_h10809596", "tngc_h10886163", "tngc_h10943032", "tngc_h11009511",
    "tngc_h11069985", "tngc_h11128914", "tngc_h11186149", "tngc_h11247535",
    "tngc_h11318647", "tngc_h11375025", "tngc_h11433807", "tngc_h11484512",
    "tngc_h11543591", "tngc_h11603245", "tngc_h11659115", "tngc_h11713845",
    "tngc_h11767506", "tngc_h11823213", "tngc_h11876224", "tngc_h11929315",
    "tngc_h11988351", "tngc_h12045847", "tngc_h12109947", "tngc_h12169414",
    "tngc_h12224103", "tngc_h12274768", "tngc_h12334208", "tngc_h12381782",
    "tngc_h12432056", "tngc_h12485362", "tngc_h12534413", "tngc_h12582631",
    "tngc_h12632860", "tngc_h1263653", "tngc_h12698185", "tngc_h12755885",
    "tngc_h12816749", "tngc_h12871237", "tngc_h12925049", "tngc_h12981983",
    "tngc_h13035077", "tngc_h13083432", "tngc_h13133868", "tngc_h13176044",
    "tngc_h13231280", "tngc_h13291544", "tngc_h13341116", "tngc_h13388143",
    "tngc_h13432142", "tngc_h13479426", "tngc_h13532711", "tngc_h13581051",
    "tngc_h13634459", "tngc_h13686751", "tngc_h13737849", "tngc_h13792287",
    "tngc_h13845328", "tngc_h13886810", "tngc_h13927129", "tngc_h13988217",
    "tngc_h14038844", "tngc_h14084296", "tngc_h14128437", "tngc_h14179019",
    "tngc_h14219518", "tngc_h14258311", "tngc_h14300805", "tngc_h1431487",
    "tngc_h14346919", "tngc_h14397702", "tngc_h14441698", "tngc_h14486018",
    "tngc_h14528100", "tngc_h14579813", "tngc_h14623683", "tngc_h14664682",
    "tngc_h14718371", "tngc_h14760358", "tngc_h14814156", "tngc_h14859514",
    "tngc_h14900038", "tngc_h14940417", "tngc_h14985016", "tngc_h15031462",
    "tngc_h15087132", "tngc_h15125179", "tngc_h15172951", "tngc_h15214679",
    "tngc_h15264704", "tngc_h15304907", "tngc_h15348580", "tngc_h15386285",
    "tngc_h15428207", "tngc_h15465516", "tngc_h15500142", "tngc_h15543062",
    "tngc_h15586138", "tngc_h15620242", "tngc_h15668851", "tngc_h15708936",
    "tngc_h15746111", "tngc_h15789938", "tngc_h1580995", "tngc_h15834634",
    "tngc_h15876167", "tngc_h15916351", "tngc_h15955034", "tngc_h15989514",
    "tngc_h16033074", "tngc_h16065958", "tngc_h16103108", "tngc_h16137289",
    "tngc_h16171546", "tngc_h16207140", "tngc_h16242314", "tngc_h16276166",
    "tngc_h16311240", "tngc_h16348359", "tngc_h16376258", "tngc_h16420527",
    "tngc_h16460046", "tngc_h16493902", "tngc_h16529449", "tngc_h16561645",
    "tngc_h16596897", "tngc_h16634007", "tngc_h16665012", "tngc_h16699050",
    "tngc_h16731208", "tngc_h16762704", "tngc_h16796850", "tngc_h16831490",
    "tngc_h16860243", "tngc_h16892124", "tngc_h16921354", "tngc_h16951023",
    "tngc_h16976876", "tngc_h17008669", "tngc_h17037164", "tngc_h17068674",
    "tngc_h17098902", "tngc_h17129688", "tngc_h17164637", "tngc_h17195160",
    "tngc_h17222002", "tngc_h17250499", "tngc_h17283893", "tngc_h17315353",
    "tngc_h17352215", "tngc_h17382530", "tngc_h17411815", "tngc_h17440255",
    "tngc_h17469179", "tngc_h17503683", "tngc_h17534833", "tngc_h17560743",
    "tngc_h17589327", "tngc_h17613539", "tngc_h1763481", "tngc_h17645096",
    "tngc_h17672515", "tngc_h17704708", "tngc_h17735014", "tngc_h17759338",
    "tngc_h17784892", "tngc_h17812828", "tngc_h17838922", "tngc_h17869429",
    "tngc_h17902774", "tngc_h17927695", "tngc_h17950429", "tngc_h17983895",
    "tngc_h18007868", "tngc_h18031884", "tngc_h18057470", "tngc_h18083780",
    "tngc_h18115595", "tngc_h18143062", "tngc_h18168907", "tngc_h18193714",
    "tngc_h18215742", "tngc_h18235846", "tngc_h18259461", "tngc_h18285440",
    "tngc_h18305929", "tngc_h18326474", "tngc_h18351627", "tngc_h18373383",
    "tngc_h18399944", "tngc_h18421126", "tngc_h18445260", "tngc_h18464818",
    "tngc_h18491313", "tngc_h18512862", "tngc_h18539098", "tngc_h18558842",
    "tngc_h18579555", "tngc_h18602073", "tngc_h18624090", "tngc_h18643420",
    "tngc_h18663609", "tngc_h18685064", "tngc_h18706787", "tngc_h18727320",
    "tngc_h18750520", "tngc_h18771334", "tngc_h18788090", "tngc_h18809506",
    "tngc_h18827654", "tngc_h18851017", "tngc_h18867961", "tngc_h18887856",
    "tngc_h18908963", "tngc_h18929622", "tngc_h18948062", "tngc_h18969218",
    "tngc_h18989886", "tngc_h19007993", "tngc_h19030246", "tngc_h19048967",
    "tngc_h19063700", "tngc_h19082221", "tngc_h19102051", "tngc_h19119113",
    "tngc_h19136797", "tngc_h19153100", "tngc_h19170433", "tngc_h19184393",
    "tngc_h1921024", "tngc_h19211783", "tngc_h19230547", "tngc_h19246529",
    "tngc_h19262770", "tngc_h19277552", "tngc_h19296435", "tngc_h19313671",
    "tngc_h19327357", "tngc_h19340302", "tngc_h19357750", "tngc_h19372389",
    "tngc_h19389199", "tngc_h19402069", "tngc_h19416927", "tngc_h19429412",
    "tngc_h19441351", "tngc_h2069291", "tngc_h2213486", "tngc_h2380799",
    "tngc_h2507618", "tngc_h252455", "tngc_h2637623", "tngc_h2771226",
    "tngc_h2892630", "tngc_h3020669", "tngc_h3135769", "tngc_h3238091",
    "tngc_h3343359", "tngc_h3457081", "tngc_h3556542", "tngc_h3656685",
    "tngc_h3758330", "tngc_h3863281", "tngc_h3960854", "tngc_h4054274",
    "tngc_h4152102", "tngc_h4254230", "tngc_h4356618", "tngc_h4461296",
    "tngc_h4561713", "tngc_h4656216", "tngc_h4753637", "tngc_h476245",
    "tngc_h4854863", "tngc_h4959833", "tngc_h5059214", "tngc_h5160063",
    "tngc_h5251697", "tngc_h5348819", "tngc_h5432141", "tngc_h5524229",
    "tngc_h5608717", "tngc_h5693289", "tngc_h5787144", "tngc_h5873398",
    "tngc_h5956970", "tngc_h6043040", "tngc_h6130348", "tngc_h6225917",
    "tngc_h6325415", "tngc_h6412656", "tngc_h6499612", "tngc_h6574070",
    "tngc_h6664769", "tngc_h6748564", "tngc_h6834499", "tngc_h6913365",
    "tngc_h692426", "tngc_h6991026", "tngc_h7065334", "tngc_h7146294",
    "tngc_h7235867", "tngc_h7325028", "tngc_h7403396", "tngc_h7474466",
    "tngc_h7547375", "tngc_h7630798", "tngc_h7706133", "tngc_h7778424",
    "tngc_h7860333", "tngc_h7935722", "tngc_h8012756", "tngc_h8094210",
    "tngc_h8175593", "tngc_h8241267", "tngc_h8311356", "tngc_h8384388",
    "tngc_h8460952", "tngc_h8560074", "tngc_h8629805", "tngc_h8714627",
    "tngc_h8790231", "tngc_h880597", "tngc_h8874396", "tngc_h8943467",
    "tngc_h9009954", "tngc_h9083738", "tngc_h9158821", "tngc_h9229180",
    "tngc_h9298035", "tngc_h9363765", "tngc_h9439759", "tngc_h9513551",
    "tngc_h9574391", "tngc_h9644244", "tngc_h9720881", "tngc_h9819553",
    "tngc_h9890449", "tngc_h9956048",
];

/// Returns `true` when `raw_id` is one of the 362 ICM clusters (352 TNG-Cluster + 10 SIMBA-100)
/// with a live 400 kpc `cgs-bricked/1` pack in `tanmay-starslab/icm-cells-0`.
pub(crate) fn is_icm_cells_live_raw_id(raw_id: &str) -> bool {
    ICM_CELLS_LIVE_RAW_IDS.binary_search(&raw_id).is_ok()
}

/// Embedded catalog HF path lookup (relative to `HF_ALLOWED_PREFIX`) for fallback when
/// `base_url` is omitted from `POST /api/hosted/raycast`.
#[derive(Debug, Clone)]
struct CatalogHfEntry {
    base_url: Option<String>,
    cells_url: Option<String>,
}

/// What the dataset registry states about a hosted object's gas and the files do not carry.
#[derive(Debug, Clone, Default, Deserialize)]
pub(crate) struct HostedGasRecord {
    /// Smoothing kernel or grid cells; datasets of moving-mesh cells have none.
    pub(crate) gas_kernel: Option<cgs_core::kernel_ray::GasKernel>,
    /// Whether star-forming gas sits on an effective equation of state, and how it is recognised.
    pub(crate) sf_gas: Option<cgs_core::snapshot::SfGasRecord>,
}

/// The record of a hosted bundle or pack, by its URL: the object's dataset in
/// `data/dataset_registry.json`, with the object's own `object_overrides` first.
pub(crate) fn hosted_gas_record(url: &str) -> HostedGasRecord {
    type Records = std::collections::HashMap<String, HostedGasRecord>;
    static BY_ID: std::sync::OnceLock<Records> = std::sync::OnceLock::new();
    #[derive(Deserialize)]
    struct Registry {
        datasets: Vec<Dataset>,
    }
    #[derive(Deserialize)]
    struct Dataset {
        scale: String,
        suite: String,
        #[serde(flatten)]
        gas: HostedGasRecord,
        #[serde(default)]
        object_overrides: Records,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Object {
        id: String,
        scale: String,
        suite: String,
        raw_id: String,
    }
    let by_id = BY_ID.get_or_init(|| {
        let registry: Registry = serde_json::from_str(include_str!("../../../data/dataset_registry.json"))
            .expect("embedded dataset_registry.json must be valid JSON");
        let objects: Vec<Object> = serde_json::from_str(include_str!("../../../ui/src/data/catalog_901.json"))
            .expect("embedded catalog_901.json must be valid JSON");
        let mut own = Records::new();
        let mut suites = std::collections::HashMap::new();
        for d in registry.datasets {
            own.extend(d.object_overrides);
            suites.insert((d.scale, d.suite), d.gas);
        }
        objects
            .into_iter()
            .filter_map(|o| {
                let suite = suites.get(&(o.scale, o.suite))?.clone();
                let own = own.remove(&o.id).unwrap_or_default();
                Some((o.raw_id, HostedGasRecord {
                    gas_kernel: own.gas_kernel.or(suite.gas_kernel),
                    sf_gas: own.sf_gas.or(suite.sf_gas),
                }))
            })
            .collect()
    });
    let folder = url.trim_end_matches('/');
    let folder = match folder.rsplit_once('/') {
        Some((dir, file)) if file.contains(".cgs") => dir,
        _ => folder,
    };
    folder.rsplit('/').next().and_then(|id| by_id.get(id)).cloned().unwrap_or_default()
}

/// [`HostedGasRecord::gas_kernel`] of a hosted bundle or pack.
pub(crate) fn hosted_gas_kernel(url: &str) -> Option<cgs_core::kernel_ray::GasKernel> {
    hosted_gas_record(url).gas_kernel
}

/// Load a downloaded hosted CGS1 bundle: its cells in the state a local file gets, with what the
/// registry states about them. `label` is its URL.
pub(crate) fn load_hosted_cgs1(
    path: &std::path::Path,
    label: &str,
) -> Result<GasSnapshot, cgs_core::SnapshotError> {
    let record = hosted_gas_record(label);
    let mut snap = GasSnapshot::load_cgs1_file_with(path, record.sf_gas)?;
    snap.meta.gas_kernel = snap.meta.gas_kernel.or(record.gas_kernel);
    Ok(snap)
}

fn catalog_hf_entries(
) -> &'static std::collections::HashMap<(AtlasScale, String), CatalogHfEntry> {
    static MAP: std::sync::OnceLock<
        std::collections::HashMap<(AtlasScale, String), CatalogHfEntry>,
    > = std::sync::OnceLock::new();
    MAP.get_or_init(|| {
        #[derive(Deserialize)]
        struct Row {
            #[serde(default)]
            scale: String,
            #[serde(rename = "rawId", default)]
            raw_id: String,
            #[serde(rename = "baseUrl", default)]
            base_url: Option<String>,
            #[serde(rename = "cellsUrl", default)]
            cells_url: Option<String>,
        }
        let clean_hf = |u: Option<String>| -> Option<String> {
            let s = u?.trim().trim_end_matches('/').to_string();
            let suffix = s.strip_prefix(HF_ALLOWED_PREFIX)?;
            if suffix.is_empty()
                || suffix.contains(['?', '#', '%', '\0', '\r', '\n'])
                || suffix.contains("..")
            {
                return None;
            }
            Some(suffix.to_string())
        };
        let rows: Vec<Row> =
            serde_json::from_str(include_str!("../../../ui/src/data/catalog_901.json"))
                .expect("embedded catalog_901.json must be valid JSON");
        let mut map = std::collections::HashMap::with_capacity(rows.len());
        for row in rows {
            let Some(scale) = AtlasScale::from_slug(&row.scale) else {
                continue;
            };
            let raw_id = row.raw_id.trim();
            if raw_id.is_empty() {
                continue;
            }
            let base_url = clean_hf(row.base_url);
            let cells_url = clean_hf(row.cells_url);
            if base_url.is_some() || cells_url.is_some() {
                map.insert(
                    (scale, raw_id.to_string()),
                    CatalogHfEntry {
                        base_url,
                        cells_url,
                    },
                );
            }
        }
        map
    })
}

/// Legacy `data/gal` placeholder and normalized `/portals/{cgm|icm|igm|ism}/...` local-portal
/// paths emitted by `ui/src/data/catalog.ts` act as fallback-only hints so `resolve_option_b_candidate_urls`
/// falls through to allowlisted HF candidates without treating them as remote candidate URLs.
fn is_local_portal_base_url_hint(raw_base: &str) -> bool {
    if raw_base.trim_end_matches('/') == "data/gal" {
        return true;
    }
    if raw_base.contains(['\r', '\n', '\0', '?', '#', '%', '\\'])
        || raw_base.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return false;
    }
    let Some(rest) = raw_base.strip_prefix("/portals/") else {
        return false;
    };
    let trimmed = rest.trim_end_matches('/');
    let mut parts = trimmed.split('/');
    let Some(portal) = parts.next() else {
        return false;
    };
    if !matches!(portal, "cgm" | "icm" | "igm" | "ism") {
        return false;
    }
    let mut has_subpath = false;
    for seg in parts {
        if seg.is_empty() || seg == "." || seg == ".." {
            return false;
        }
        has_subpath = true;
    }
    has_subpath && safe_join_relative(std::path::Path::new("/"), trimmed).is_some()
}

/// Resolve ordered, deduplicated Option B CGS1 bundle candidate URLs strictly under `allowed_prefix`.
pub(crate) fn resolve_option_b_candidate_urls(
    state: &AppState,
    object_id: &str,
    raw_id: &str,
    scale: Option<&str>,
    base_url: Option<&str>,
    bundle_url: Option<&str>,
) -> Result<Vec<String>, String> {
    let prefix = allowed_hf_prefix(state);
    let mut out: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut push_confined = |candidate: &str| {
        if candidate.contains(['\r', '\n', '\0']) || candidate.ends_with('/') {
            return false;
        }
        if let Some(clean) = confined_upstream_url(candidate, prefix) {
            if seen.insert(clean.clone()) {
                out.push(clean);
            }
            return true;
        }
        false
    };

    if let Some(raw_bundle) = bundle_url.map(str::trim).filter(|s| !s.is_empty()) {
        if !push_confined(raw_bundle) {
            return Err(format!(
                "Invalid bundle_url: must be a file URL under {prefix}"
            ));
        }
        return Ok(out);
    }

    let atlas_scale = parse_scale(scale, object_id);
    let icm_live_cells_url = (atlas_scale == AtlasScale::Icm)
        .then(|| {
            if is_tng300_icm_live_cells_raw_id(raw_id) {
                Some(format!(
                    "{prefix}tng-illustris-z0-web-0/resolve/main/{raw_id}/gas.cgs1"
                ))
            } else if is_icm_cells_live_raw_id(raw_id) {
                Some(format!(
                    "{prefix}icm-cells-0/resolve/main/{raw_id}/gas.cgs1"
                ))
            } else {
                None
            }
        })
        .flatten();

    let ism_the_well_live_url = (atlas_scale == AtlasScale::Ism
        && is_ism_the_well_live_raw_id(raw_id))
    .then(|| format!("{prefix}ism-the-well-web-0/resolve/main/{raw_id}/gas.cgs1"));

    if let Some(raw_base) = base_url.map(str::trim).filter(|s| !s.is_empty()) {
        // Legacy `data/gal` placeholder and normalized `/portals/{cgm|icm|igm|ism}/...`
        // local-portal paths produced by `ui/src/data/catalog.ts` act as fallback-only hints;
        // fall through to the allowlisted HF catalog/registry candidates without adding them.
        if !is_local_portal_base_url_hint(raw_base) {
            let trimmed_base = raw_base.trim_end_matches('/');
            let confined_ok = !raw_base.contains(['\r', '\n', '\0', '?', '#', '%', '\\'])
                && !raw_base.chars().any(|c| c.is_control() || c.is_whitespace())
                && trimmed_base.len() > prefix.trim_end_matches('/').len()
                && confined_upstream_url(&format!("{trimmed_base}/gas.cgs1"), prefix).is_some();
            if !confined_ok {
                return Err(format!("Invalid base_url: must be under {prefix}"));
            }
            // ICM catalog entries set baseUrl to icm-atlas-web-{0,1} (sightlines/metadata only);
            // prefer the live cell repo (tng-illustris-z0-web-0 for TNG300-1 gas.cgs1,
            // icm-cells-0 for TNG-Cluster and SIMBA-100 cgs-bricked/1 packs) before falling
            // back to icm-atlas-web-{0,1}, while still letting any explicit non-icm-atlas-web
            // override win first.
            let is_icm_web_base = trimmed_base.starts_with(&format!("{prefix}icm-atlas-web-0/"))
                || trimmed_base.starts_with(&format!("{prefix}icm-atlas-web-1/"));
            if let Some(ref url) = icm_live_cells_url {
                if is_icm_web_base {
                    let _ = push_confined(url);
                }
            }
            if let Some(ref url) = ism_the_well_live_url {
                if trimmed_base.starts_with(&format!("{prefix}ism-atlas-3d/")) {
                    let _ = push_confined(url);
                }
            }
            let _ = push_confined(&format!("{trimmed_base}/gas.cgs1"));
            let _ = push_confined(&format!("{trimmed_base}/cells.cgs1"));
        }
    }

    if let Some(ref url) = icm_live_cells_url {
        let _ = push_confined(url);
    }
    if let Some(ref url) = ism_the_well_live_url {
        let _ = push_confined(url);
    }

    // Fall back to the embedded catalog entry (allowlisted HF paths only) when `base_url` is omitted.
    let catalog_entry = catalog_hf_entries().get(&(atlas_scale, raw_id.to_string()));
    if let Some(entry) = catalog_entry {
        for suffix in entry.cells_url.iter().chain(entry.base_url.iter()) {
            let _ = push_confined(&format!("{prefix}{suffix}/gas.cgs1"));
            let _ = push_confined(&format!("{prefix}{suffix}/cells.cgs1"));
        }
    }

    if let Some(entry) = state.registry.get(atlas_scale) {
        let trimmed_hf = entry.hf_base_url.trim_end_matches('/');
        if trimmed_hf.starts_with(prefix) {
            if raw_id == entry.default_object_id {
                let _ = push_confined(&format!("{trimmed_hf}/gas.cgs1"));
            }
            let _ = push_confined(&format!("{trimmed_hf}/{raw_id}/gas.cgs1"));
            let _ = push_confined(&format!("{trimmed_hf}/{raw_id}/cells.cgs1"));
        }
        if atlas_scale == AtlasScale::Cgm && catalog_entry.is_none() {
            for repo in &entry.hf_shard_repos {
                let name = repo.rsplit('/').next().unwrap_or(repo);
                let _ = push_confined(&format!("{prefix}{name}/resolve/main/{raw_id}/gas.cgs1"));
            }
        }
    }

    // Well-known default CGM TNG50 benchmark repo fallback if registry base was customized
    if raw_id == "488530" {
        let _ = push_confined(&format!("{prefix}tng50-sub488530-viz/resolve/main/gas.cgs1"));
        let _ = push_confined(&format!(
            "{prefix}tng50-sub488530-viz/resolve/main/488530/gas.cgs1"
        ));
    }

    Ok(out)
}

fn apply_instrument_shorthand(
    synth: &mut SynthesisConfig,
    instrument: Option<&str>,
    synthesis_was_omitted: bool,
) {
    let Some(inst) = instrument.map(str::trim).filter(|s| !s.is_empty()) else {
        return;
    };
    let lower = inst.to_ascii_lowercase();
    if synthesis_was_omitted || synth.resolving_power.is_none() {
        if lower.contains("cos") {
            synth.resolving_power = Some(18_000.0);
        } else if lower.contains("stis") {
            synth.resolving_power = Some(45_800.0);
        } else if lower.contains("hires") {
            synth.resolving_power = Some(45_000.0);
        } else if lower.contains("uves") {
            synth.resolving_power = Some(50_000.0);
        } else if lower.contains("espresso") {
            synth.resolving_power = Some(140_000.0);
        }
    }
    if synthesis_was_omitted || synth.resolving_power_xray.is_none() {
        if lower.contains("xrism") || lower.contains("resolve") {
            synth.resolving_power_xray = Some(1_200.0);
        } else if lower.contains("athena") || lower.contains("x-ifu") || lower.contains("xifu") {
            synth.resolving_power_xray = Some(2_800.0);
        } else if lower.contains("lem") {
            synth.resolving_power_xray = Some(3_000.0);
        } else if lower.contains("chandra") || lower.contains("letg") {
            synth.resolving_power_xray = Some(1_000.0);
        }
    }
}

fn validate_hosted_ray_inputs(req: &HostedRayCastRequest) -> Result<(), String> {
    if let Some(ref ray) = req.ray {
        validate_ray_spec(ray)?;
        let dir_norm =
            (ray.direction[0].powi(2) + ray.direction[1].powi(2) + ray.direction[2].powi(2)).sqrt();
        if !dir_norm.is_finite() || dir_norm <= 1e-12 {
            return Err("ray.direction must be a non-zero finite vector".to_string());
        }
    }
    if req.p0.is_some() != req.p1.is_some() {
        return Err("Both p0 and p1 must be provided for two-point raycast".to_string());
    }
    if let (Some(p0), Some(p1)) = (req.p0, req.p1) {
        if !p0.iter().all(|v| v.is_finite()) || !p1.iter().all(|v| v.is_finite()) {
            return Err("p0 and p1 must contain finite coordinates".to_string());
        }
        let len = ((p1[0] - p0[0]).powi(2) + (p1[1] - p0[1]).powi(2) + (p1[2] - p0[2]).powi(2))
            .sqrt();
        if !len.is_finite() || len <= 1e-6 {
            return Err("p0 and p1 must define a non-zero ray segment".to_string());
        }
    }
    if let Some(impact_b) = req.impact_b {
        if !impact_b.is_finite() || !(0.0..=MAX_HOSTED_IMPACT_B).contains(&impact_b) {
            return Err(format!(
                "impact_b must be a finite number in [0, {MAX_HOSTED_IMPACT_B}], got {impact_b}"
            ));
        }
    }
    if let Some(azimuth_deg) = req.azimuth_deg {
        if !azimuth_deg.is_finite() || !(-360.0..=360.0).contains(&azimuth_deg) {
            return Err(format!(
                "azimuth_deg must be a finite angle in [-360, 360], got {azimuth_deg}"
            ));
        }
    }
    if let Some(inclination_deg) = req.inclination_deg {
        if !inclination_deg.is_finite() || !(-180.0..=180.0).contains(&inclination_deg) {
            return Err(format!(
                "inclination_deg must be a finite angle in [-180, 180], got {inclination_deg}"
            ));
        }
    }
    if let Some(box_size) = req.box_size {
        if !box_size.is_finite() || box_size <= 0.0 {
            return Err(format!(
                "box_size must be a finite positive number, got {box_size}"
            ));
        }
    }
    if let Some(num_samples) = req.num_samples {
        if num_samples == 0 {
            return Err("num_samples must be >= 1".to_string());
        }
    }
    Ok(())
}

pub(crate) fn build_hosted_ray_spec(
    req: &HostedRayCastRequest,
    snap: &GasSnapshot,
) -> Result<RaySpec, String> {
    validate_hosted_ray_inputs(req)?;
    if let (Some(p0), Some(p1)) = (req.p0, req.p1) {
        let dx = p1[0] - p0[0];
        let dy = p1[1] - p0[1];
        let dz = p1[2] - p0[2];
        let len = (dx * dx + dy * dy + dz * dz).sqrt();
        let ray = RaySpec {
            origin_kpc: p0,
            direction: [dx / len, dy / len, dz / len],
            length_kpc: len,
            num_samples: Some(req.num_samples.unwrap_or(256).clamp(32, 2048)),
            step_kpc: None,
            redshift: req.ray.as_ref().and_then(|r| r.redshift),
            hubble_flow: req.ray.as_ref().is_some_and(|r| r.hubble_flow),
        };
        validate_ray_spec(&ray)?;
        return Ok(ray);
    }
    if let Some(ref ray) = req.ray {
        return Ok(ray.clone());
    }

    let impact_b = req.impact_b.unwrap_or(0.25);
    let azimuth_deg = req.azimuth_deg.unwrap_or(0.0);
    let inclination_deg = req.inclination_deg.unwrap_or(60.0);
    let scale_str = req.scale.as_deref().unwrap_or("CGM");
    let box_kpc = req
        .box_size
        .unwrap_or_else(|| {
            let extent = snap.meta.view_extent_kpc();
            if extent.is_finite() && extent > 0.0 {
                extent
            } else {
                400.0
            }
        });
    let length_kpc = default_ray_length_kpc(scale_str, snap.meta.rvir_kpc, box_kpc);
    let ray = build_ray_from_angles(
        box_kpc,
        length_kpc,
        impact_b,
        azimuth_deg,
        inclination_deg,
        req.num_samples.unwrap_or(256),
    );
    validate_ray_spec(&ray)?;
    Ok(ray)
}

fn ion_matches_filter(ion_id: &str, filter: &[String]) -> bool {
    let norm = ion_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect::<String>()
        .to_ascii_lowercase();
    filter.iter().any(|f| {
        let f_norm = f
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .collect::<String>()
            .to_ascii_lowercase();
        !f_norm.is_empty() && norm == f_norm
    })
}

async fn try_oracle_upstream_proxy(
    state: &AppState,
    req: &HostedRayCastRequest,
) -> Result<Option<serde_json::Value>, String> {
    let Some(ref raw_oracle) = state.oracle_raycast_url else {
        return Ok(None);
    };
    if req.prefer_local.unwrap_or(false) {
        return Ok(None);
    }
    let trimmed = raw_oracle.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Ok(None);
    }
    let endpoint = if trimmed.ends_with("/api/hosted/raycast") {
        trimmed.to_string()
    } else {
        format!("{trimmed}/api/hosted/raycast")
    };

    let body_bytes = serde_json::to_vec(req)
        .map_err(|e| format!("Failed serializing Oracle upstream request: {e}"))?;
    let mut http_req = state
        .http_client
        .post(&endpoint)
        .timeout(Duration::from_secs(60))
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .body(body_bytes);
    if let Some(ref tok) = state.oracle_raycast_token {
        http_req = http_req.bearer_auth(tok);
    }
    let resp = http_req
        .send()
        .await
        .map_err(|e| format!("Oracle upstream unreachable ({endpoint}): {e}"))?;
    let status = resp.status();
    if !status.is_success() {
        return Err(format!("Oracle upstream returned HTTP {status}"));
    }
    let resp_bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Failed reading Oracle upstream response body: {e}"))?;
    let mut val: serde_json::Value = serde_json::from_slice(&resp_bytes)
        .map_err(|e| format!("Oracle upstream returned invalid JSON: {e}"))?;
    let has_spectra = val
        .get("spectra")
        .and_then(|s| s.as_array())
        .is_some_and(|a| !a.is_empty());
    let is_synthetic = val
        .get("synthetic")
        .and_then(|b| b.as_bool())
        .unwrap_or(false);
    let procedural_upstream = val
        .get("data_provenance")
        .and_then(|v| v.as_str())
        .is_some_and(|v| v != crate::routes_spectra::DATA_PROVENANCE_SIMULATION_CELLS);
    if !has_spectra || is_synthetic || procedural_upstream {
        return Err("Oracle upstream did not return real non-synthetic spectra".to_string());
    }
    // An upstream older than the `lines` field ignores it; answer locally instead of
    // returning a response without the lines that were asked for.
    if req.lines.is_some() && val.get("line_spectra").and_then(|l| l.as_array()).is_none() {
        return Err("Oracle upstream did not return the requested line_spectra".to_string());
    }
    if let Some(obj) = val.as_object_mut() {
        obj.entry("available".to_string())
            .or_insert(serde_json::Value::Bool(true));
        obj.entry("source".to_string())
            .or_insert(serde_json::Value::String("hosted_option_b".to_string()));
        obj.insert(
            "data_provenance".to_string(),
            serde_json::Value::String(
                crate::routes_spectra::DATA_PROVENANCE_SIMULATION_CELLS.to_string(),
            ),
        );
        obj.insert(
            "oracle_proxied".to_string(),
            serde_json::Value::Bool(true),
        );
        obj.entry("cache_status".to_string())
            .or_insert(serde_json::Value::String("ORACLE".to_string()));
    }
    Ok(Some(val))
}

/// Size limits of the hosted bundle path. A bundle is streamed to disk (never buffered) and read
/// with a buffered reader, so the real limits are disk and the resident size of the parsed cells
/// plus the KD-tree; both are checked before anything big is allocated.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct HostedLimits {
    /// Largest bundle file accepted (`CGS_HOSTED_MAX_BUNDLE_MB`, default 16 GiB, never above the
    /// disk-cache quota `CGS_CACHE_MAX_MB`, which would evict it again at once).
    pub max_bundle_bytes: usize,
    /// Largest estimated resident size of one loaded bundle (`CGS_HOSTED_MAX_RESIDENT_MB`,
    /// default a quarter of RAM): one loaded plus one cached stay under half of RAM.
    pub max_resident_bytes: usize,
}

const MIB: usize = 1024 * 1024;

impl HostedLimits {
    pub(crate) fn resolve(
        bundle_mb: Option<usize>,
        resident_mb: Option<usize>,
        ram_total_bytes: u64,
        disk_quota_bytes: u64,
    ) -> Self {
        let bundle = bundle_mb.unwrap_or(16 * 1024).saturating_mul(MIB);
        let quota = usize::try_from(disk_quota_bytes).unwrap_or(usize::MAX);
        let resident = resident_mb.map(|mb| mb.saturating_mul(MIB)).unwrap_or_else(|| {
            usize::try_from(ram_total_bytes / 4)
                .unwrap_or(usize::MAX)
                .max(MAX_HF_BODY_BYTES)
        });
        Self {
            max_bundle_bytes: bundle.min(quota).max(MAX_HF_BODY_BYTES),
            max_resident_bytes: resident,
        }
    }
}

pub(crate) fn hosted_limits(disk_quota_bytes: u64) -> HostedLimits {
    static RAM: std::sync::OnceLock<u64> = std::sync::OnceLock::new();
    let ram = *RAM.get_or_init(|| {
        // 0 when the platform cannot report memory, as sysinfo 0.33 did silently
        let Ok(mut sys) = sysinfo::System::new() else {
            return 0;
        };
        sys.refresh_memory();
        sys.total_memory()
    });
    let env_mb = |k: &str| std::env::var(k).ok().and_then(|v| v.trim().parse::<usize>().ok()).filter(|&n| n > 0);
    HostedLimits::resolve(
        env_mb("CGS_HOSTED_MAX_BUNDLE_MB"),
        env_mb("CGS_HOSTED_MAX_RESIDENT_MB"),
        ram,
        disk_quota_bytes,
    )
}

/// Resident estimate of a parsed bundle: the larger of the object-cache figure (112 B per gas
/// cell) and file bytes plus a ~64 B/cell KD-tree, plus 28 B per star.
pub(crate) fn resident_estimate(cells: u64, stars: u64, file_bytes: u64, kernel_tree: bool) -> u64 {
    let tree = if kernel_tree { cells.saturating_mul(crate::KERNEL_TREE_BYTES as u64) } else { 0 };
    cells
        .saturating_mul(112)
        .max(file_bytes.saturating_add(cells.saturating_mul(64)))
        .saturating_add(stars.saturating_mul(28))
        .saturating_add(tree)
}

/// Loads of bundles above this estimate run one at a time so two cannot add up to an OOM.
const BIG_LOAD_BYTES: u64 = 1024 * MIB as u64;
static BIG_LOAD_SEM: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);

/// Lock that lets one request at a time load a given cached bundle, so rays that arrive together
/// share one parsed copy instead of each holding their own.
fn bundle_load_lock(path: &std::path::Path) -> Arc<tokio::sync::Mutex<()>> {
    static LOCKS: Mutex<BTreeMap<PathBuf, Weak<tokio::sync::Mutex<()>>>> = Mutex::new(BTreeMap::new());
    let mut locks = LOCKS.lock().unwrap_or_else(|e| e.into_inner());
    locks.retain(|_, lock| lock.strong_count() > 0);
    if let Some(lock) = locks.get(path).and_then(Weak::upgrade) {
        return lock;
    }
    let lock = Arc::new(tokio::sync::Mutex::new(()));
    locks.insert(path.to_path_buf(), Arc::downgrade(&lock));
    lock
}

async fn load_or_fetch_hosted_bundle(
    state: &AppState,
    candidates: &[String],
    prefer_local: bool,
) -> Result<(Arc<LoadedSnapshot>, String, String), (StatusCode, Vec<String>, String, Option<u64>)> {
    let prefix = allowed_hf_prefix(state);
    let hf_cache_root = state.cache.root().join("hf");
    let mut checked = Vec::with_capacity(candidates.len());
    let mut network_err: Option<String> = None;
    let mut corrupt_err: Option<String> = None;
    let mut too_large: Option<String> = None;
    let mut retry_after: Option<u64> = None;
    let mut last_err = String::new();
    let limits = hosted_limits(state.cache.max_bytes());
    let cache_root = state.cache.root().to_path_buf();
    let evict_corrupt = |path: &std::path::Path| {
        remove_confined_if_exists(&cache_root, path);
        if let Some(side) = cgs_core::atlas::cache_meta_sidecar_path(path) {
            remove_confined_if_exists(&cache_root, &side);
        }
    };

    for (i, url) in candidates.iter().enumerate() {
        checked.push(url.clone());
        // After a failed download only files already on disk are looked at: the failed file may well
        // exist, and more requests would only load a host that limits them.
        let prefer_local = prefer_local || retry_after.is_some();
        let Some(suffix) = url.strip_prefix(prefix) else {
            last_err = format!("Candidate URL outside allowed prefix: {url}");
            continue;
        };
        let Some(cache_path) = safe_join_relative(&hf_cache_root, suffix) else {
            last_err = format!("Invalid cache path for {url}");
            continue;
        };

        // Fast-path: already parsed and KD-tree indexed in memory LRU cache
        let mem_key = format!("hosted-option-b:{url}");
        if let Ok(mut guard) = state.object_cache.write() {
            if let Some(loaded) = guard.get(&mem_key) {
                state.inc_object_cache_hit();
                return Ok((Arc::clone(loaded), url.clone(), "MEMORY-HIT".to_string()));
            }
        }

        // Enforce strict cache-only behavior when `prefer_local: true`: never hit network on miss
        // or on a 0-byte corrupt bundle (which DiskCache status checks treat as a miss/evict).
        if prefer_local {
            let check_root = cache_root.clone();
            let check_path = cache_path.clone();
            let local_len =
                tokio::task::spawn_blocking(move || confined_file_len(&check_root, &check_path))
                    .await;
            match local_len {
                Ok(Ok(Some(0))) => {
                    let msg = format!(
                        "{url}: Invalid Option B CGS1 bundle: cached file is empty (0 bytes)"
                    );
                    evict_corrupt(&cache_path);
                    corrupt_err.get_or_insert_with(|| msg.clone());
                    last_err = msg;
                    continue;
                }
                Ok(Ok(Some(_))) => {}
                Ok(Ok(None)) => {
                    last_err = format!("{url}: not in local SSD cache (prefer_local=true)");
                    continue;
                }
                Ok(Err(e)) => {
                    let status = if e.kind() == std::io::ErrorKind::PermissionDenied {
                        StatusCode::FORBIDDEN
                    } else {
                        StatusCode::BAD_REQUEST
                    };
                    last_err = format!(
                        "{url}: HTTP {} (Unsafe HF cache path: {e})",
                        status.as_u16()
                    );
                    continue;
                }
                Err(e) => {
                    let msg = format!("{url}: local cache check panicked: {e}");
                    network_err.get_or_insert_with(|| msg.clone());
                    last_err = msg;
                    continue;
                }
            }
        }

        // Download or hit confined DiskCache
        // Offline with a copy of a later candidate on disk: no waiting, use that.
        let on_disk = |u: &String| {
            u.strip_prefix(prefix).and_then(|s| safe_join_relative(&hf_cache_root, s)).is_some_and(|p| p.is_file())
        };
        let tries = if candidates[i + 1..].iter().any(on_disk) { 1 } else { 3 };
        let fetched = fetch_bundle_to_disk(state, url, &cache_path, prefer_local, limits.max_bundle_bytes, tries).await;
        let cache_header = match fetched {
            Ok(hdr) => hdr.to_string(),
            Err((status, msg, wait @ Some(_))) => {
                // a refusal by our own breaker must not hide the failure that opened it
                if network_err.is_none() || !msg.contains("circuit breaker open") {
                    network_err = Some(format!("{url}: HTTP {} ({msg})", status.as_u16()));
                }
                retry_after = wait;
                continue;
            }
            Err((status, msg, None)) => {
                if status == StatusCode::PAYLOAD_TOO_LARGE && too_large.is_none() {
                    too_large = Some(format!("{url}: {msg}"));
                }
                if status == StatusCode::SERVICE_UNAVAILABLE
                    || status == StatusCode::BAD_GATEWAY
                    || status == StatusCode::GATEWAY_TIMEOUT
                    || status.is_server_error()
                {
                    network_err.get_or_insert_with(|| format!("{url}: HTTP {} ({msg})", status.as_u16()));
                }
                last_err = format!("{url}: HTTP {} ({msg})", status.as_u16());
                continue;
            }
        };

        let load_lock = bundle_load_lock(&cache_path);
        let _one_load = load_lock.lock().await;
        if let Ok(mut guard) = state.object_cache.write() {
            if let Some(loaded) = guard.get(&mem_key) {
                state.inc_object_cache_hit();
                return Ok((Arc::clone(loaded), url.clone(), cache_header));
            }
        }

        // Refuse before allocating: the header gives the cell count, so a bundle whose parsed
        // size would blow the memory budget is a clear 413, not an OOM kill.
        let probe_root = cache_root.clone();
        let probe_path = cache_path.clone();
        let probe = tokio::task::spawn_blocking(move || {
            let confined = ensure_confined_cache_file(&probe_root, &probe_path)
                .map_err(|e| (false, format!("Unsafe HF cache path: {e}")))?;
            let len = std::fs::symlink_metadata(&confined)
                .ok()
                .filter(|m| !m.file_type().is_symlink() && m.is_file())
                .map(|m| m.len())
                .unwrap_or(0);
            GasSnapshot::inspect_cgs1_header(&confined)
                .map(|h| (len, h))
                .map_err(|e| (true, format!("Invalid Option B CGS1 bundle: {e}")))
        })
        .await;
        let est = match probe {
            Ok(Ok((len, h))) => resident_estimate(h.num_cells, h.num_stars, len, hosted_gas_kernel(url).is_some_and(|g| g.has_tree())),
            Ok(Err((is_corrupt, e))) => {
                let msg = format!("{url}: {e}");
                if is_corrupt {
                    evict_corrupt(&cache_path);
                    corrupt_err.get_or_insert_with(|| msg.clone());
                }
                last_err = msg;
                continue;
            }
            Err(e) => {
                let msg = format!("{url}: CGS1 header worker panicked: {e}");
                network_err.get_or_insert_with(|| msg.clone());
                last_err = msg;
                continue;
            }
        };
        if est > limits.max_resident_bytes as u64 {
            last_err = format!(
                "{url}: bundle needs about {} MiB resident, over the {} MiB budget \
                 (raise CGS_HOSTED_MAX_RESIDENT_MB on a host with more RAM)",
                est / MIB as u64,
                limits.max_resident_bytes / MIB
            );
            too_large.get_or_insert_with(|| last_err.clone());
            continue;
        }
        let _big_load = if est > BIG_LOAD_BYTES {
            BIG_LOAD_SEM.acquire().await.ok()
        } else {
            None
        };

        // Load real CGS1 gas cells and build KD-tree on blocking pool
        let load_root = cache_root.clone();
        let load_path = cache_path.clone();
        let source_label = format!("hf-option-b:{url}");
        let loaded_res = tokio::task::spawn_blocking(move || {
            let confined = ensure_confined_cache_file(&load_root, &load_path)
                .map_err(|e| (false, format!("Unsafe HF cache path: {e}")))?;
            let snap = load_hosted_cgs1(&confined, &source_label)
                .map_err(|e| (true, format!("Invalid Option B CGS1 bundle: {e}")))?;
            if snap.is_empty() {
                return Err((true, "Option B CGS1 bundle contains zero gas cells".to_string()));
            }
            if snap.meta.format == SimFormat::Synthetic {
                return Err((
                    true,
                    "Refusing Option B bundle marked as Synthetic rather than real simulation cells"
                        .to_string(),
                ));
            }
            let index = SpatialIndex::build(&snap);
            Ok::<Arc<LoadedSnapshot>, (bool, String)>(Arc::new(LoadedSnapshot {
                snapshot: snap,
                index,
                source: source_label,
                version: 0,
            }))
        })
        .await;

        match loaded_res {
            Ok(Ok(loaded)) => {
                let est_bytes = crate::estimate_loaded_snapshot_bytes(&loaded);
                if let Ok(mut guard) = state.object_cache.write() {
                    let _evictions = guard.insert(mem_key, Arc::clone(&loaded), est_bytes);
                    state.inc_object_cache_miss();
                }
                return Ok((loaded, url.clone(), cache_header));
            }
            Ok(Err((is_corrupt, e))) => {
                let msg = format!("{url}: {e}");
                if is_corrupt {
                    evict_corrupt(&cache_path);
                    corrupt_err.get_or_insert_with(|| msg.clone());
                }
                last_err = msg;
                continue;
            }
            Err(e) => {
                let msg = format!("{url}: CGS1 load worker panicked: {e}");
                network_err.get_or_insert_with(|| msg.clone());
                last_err = msg;
                continue;
            }
        }
    }

    // Preserve higher-priority failure details when later fallback candidates 404/miss.
    let status = if let Some(msg) = too_large {
        last_err = msg;
        StatusCode::PAYLOAD_TOO_LARGE
    } else if let Some(msg) = network_err {
        last_err = msg;
        StatusCode::SERVICE_UNAVAILABLE
    } else if let Some(msg) = corrupt_err {
        last_err = msg;
        StatusCode::BAD_GATEWAY
    } else {
        StatusCode::NOT_FOUND
    };
    if last_err.is_empty() {
        last_err = "No candidate Option B CGS1 bundle URLs resolved for this object".to_string();
    }
    Err((status, checked, last_err, retry_after.filter(|_| status == StatusCode::SERVICE_UNAVAILABLE)))
}

fn out_of_coverage_response(
    object_id: String,
    bundle_url: String,
    oracle_note: Option<String>,
    support_radius_kpc: f64,
    requested_path_kpc: f64,
) -> Response {
    (
        StatusCode::UNPROCESSABLE_ENTITY,
        Json(HostedRayCastUnavailable {
            available: false,
            source: "hosted_option_b_unavailable",
            object_id,
            fallback_reason: format!(
                "Requested sightline lies outside the hosted bundle's ~{support_radius_kpc:.0} kpc gas-cell cutout (0.0 of {requested_path_kpc:.1} kpc covered)."
            ),
            checked_urls: vec![bundle_url],
            oracle_note,
            error: format!(
                "ray_out_of_coverage: sightline has no overlap with hosted cutout (support radius {support_radius_kpc:.1} kpc)"
            ),
            retry_after_s: None,
        }),
    )
        .into_response()
}

/// `POST /api/hosted/raycast`
///
/// Resolves an object's Hugging Face Option B (`CGS1`) gas bundle (or optional
/// `CGS_ORACLE_RAYCAST_URL` upstream), downloads & caches it via `DiskCache`,
/// loads the real gas cells, and runs the real Rust `cgs-core` `cast_ray` +
/// CLOUDY + SPICE pipeline.
pub(crate) async fn hosted_raycast_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(mut req): Json<HostedRayCastRequest>,
) -> Response {
    let bad = |msg: String| {
        (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response()
    };

    let raw_id = match normalize_hosted_object_id(&req.object_id) {
        Ok(id) => id,
        Err(msg) => return bad(msg),
    };
    let object_id = req.object_id.trim().to_string();

    let synthesis_was_omitted = req.synthesis.is_none();
    let mut synthesis = req.synthesis.clone().unwrap_or_default();
    if let Some(snr) = req.snr {
        if !snr.is_finite() || snr < 0.0 {
            return bad(format!("snr must be a finite non-negative number, got {snr}"));
        }
        synthesis.snr = Some(snr);
    }
    if let Some(b) = req.b_turb_kms {
        synthesis.b_turb_kms = b;
    }
    apply_instrument_shorthand(&mut synthesis, req.instrument.as_deref(), synthesis_was_omitted);
    if let Err(msg) = validate_synthesis_config(&synthesis) {
        return bad(msg);
    }
    synthesis.num_pixels = synthesis.num_pixels.min(MAX_NUM_PIXELS);
    req.synthesis = Some(synthesis.clone());

    if let Some(ref attr) = req.attribution {
        if let Err(msg) = validate_attribution_request(attr) {
            return bad(msg);
        }
    }
    if let Err(msg) = validate_hosted_ray_inputs(&req) {
        return bad(msg);
    }

    let model = match resolve_ionization_model(req.model.as_deref()) {
        Ok(m) => m,
        Err(resp) => return *resp,
    };
    // Name the model in the forwarded request: an upstream with another default must not
    // answer a model-less request with its own.
    req.model = Some(model.id().to_string());
    let hi_model = match resolve_hi_model(req.hi_model.as_deref()) {
        Ok(h) => h,
        Err(resp) => return *resp,
    };
    let estimator = match parse_estimator(req.estimator.as_deref()) {
        Ok(e) => e,
        Err(msg) => return bad(msg),
    };
    let spice = match absorbers_for(req.include_absorbers, req.spice.clone()) {
        Ok(s) => s,
        Err(resp) => return *resp,
    };
    let lines = match crate::routes_spectra::resolve_requested_lines(
        req.lines.as_deref(),
        req.line_list.as_deref(),
        model,
    ) {
        Ok(l) => l,
        Err(resp) => return *resp,
    };

    // Validate candidate URLs early so malformed explicit `bundle_url` returns 400 immediately
    let candidates = match resolve_option_b_candidate_urls(
        &state,
        &object_id,
        &raw_id,
        req.scale.as_deref(),
        req.base_url.as_deref(),
        req.bundle_url.as_deref(),
    ) {
        Ok(c) => c,
        Err(msg) => return bad(msg),
    };

    // 1. Optional Oracle upstream proxy (`CGS_ORACLE_RAYCAST_URL`)
    let oracle_note = match try_oracle_upstream_proxy(&state, &req).await {
        Ok(Some(json_val)) => return (StatusCode::OK, Json(json_val)).into_response(),
        Ok(None) => None,
        Err(note) => Some(note),
    };

    // 2. Download / cache / load real HF Option B CGS1 gas bundle
    let prefer_local = req.prefer_local.unwrap_or(false);
    let (loaded, bundle_url, cache_status, bricked_stats) =
        match load_or_fetch_hosted_bundle(&state, &candidates, prefer_local).await {
            Ok((l, u, c)) => (l, u, c, None),
            Err((status, checked_urls, detail, retry_after_s)) => {
                // No usable single-file bundle (missing, or over the size/memory budget): a
                // bricked real-cell pack in the same folder serves the sightline by range reads.
                let bricked = if !prefer_local
                    && matches!(status, StatusCode::NOT_FOUND | StatusCode::PAYLOAD_TOO_LARGE)
                {
                    crate::bricked_cells::try_load(&state, &req, &candidates, hi_model, estimator).await
                } else {
                    Ok(None)
                };
                match bricked {
                    Ok(Some(b)) => (b.loaded, b.url, "BRICKED".to_string(), Some(b.stats)),
                    Err(e) => {
                        return (
                            StatusCode::BAD_GATEWAY,
                            Json(serde_json::json!({ "error": format!("bricked real-cell read failed: {e}") })),
                        )
                            .into_response();
                    }
                    Ok(None) => {
                let fallback_reason = if status == StatusCode::PAYLOAD_TOO_LARGE {
                    format!(
                        "The Option B bundle for {object_id} is larger than this server's size or memory budget ({detail})."
                    )
                } else if let Some(s) = retry_after_s {
                    format!("Hugging Face did not deliver the gas cells of {object_id} ({detail}). Try again in {s} s.")
                } else if status == StatusCode::SERVICE_UNAVAILABLE {
                    format!(
                        "Hugging Face Option B bundle for {object_id} is not in local cache and upstream is currently unreachable ({detail})."
                    )
                } else if status == StatusCode::BAD_GATEWAY {
                    format!(
                        "The Option B bundle for {object_id} is corrupt or invalid ({detail})."
                    )
                } else {
                    format!(
                        "No gas cells are published for {object_id}. Open a local HDF5 cutout to cast rays."
                    )
                };
                let mut resp = (
                    status,
                    Json(HostedRayCastUnavailable {
                        available: false,
                        source: "hosted_option_b_unavailable",
                        object_id,
                        fallback_reason,
                        checked_urls,
                        oracle_note,
                        error: detail,
                        retry_after_s,
                    }),
                )
                    .into_response();
                if let Some(s) = retry_after_s {
                    resp.headers_mut().insert(header::RETRY_AFTER, s.into());
                }
                return resp;
                    }
                }
            }
        };
    let ray_spec = match build_hosted_ray_spec(&req, &loaded.snapshot) {
        Ok(r) => r,
        Err(msg) => return bad(msg),
    };
    let gas_kernel = loaded.snapshot.meta.gas_kernel.as_ref();
    if let Err(resp) = resolve_estimator(req.estimator.as_deref(), gas_kernel, ray_spec.step_kpc.is_some()) {
        return *resp;
    }
    let requested_path_kpc = ray_spec.length_kpc;
    let support = loaded.index.support();
    let dir_norm = (ray_spec.direction[0].powi(2)
        + ray_spec.direction[1].powi(2)
        + ray_spec.direction[2].powi(2))
    .sqrt();
    if !dir_norm.is_finite() || dir_norm <= 0.0 {
        return bad("ray.direction must be a non-zero finite vector".to_string());
    }
    let unit_dir = [
        ray_spec.direction[0] / dir_norm,
        ray_spec.direction[1] / dir_norm,
        ray_spec.direction[2] / dir_norm,
    ];
    if loaded
        .index
        .clip_to_support(ray_spec.origin_kpc, unit_dir, requested_path_kpc)
        .is_none()
    {
        return out_of_coverage_response(
            object_id,
            bundle_url,
            oracle_note,
            support.support_radius,
            requested_path_kpc,
        );
    }

    // 3. Execute real Rust `cgs-core` `cast_ray` + CLOUDY + SPICE on blocking pool
    let counters = state.counters.clone();
    let ion_filter = req.ions.clone();
    let include_samples = req.include_samples;
    let include_flux_true = req.include_flux_true;
    let include_flux_lsf = req.include_flux_lsf;
    let attribution_req = req.attribution.clone();
    let synthesis_in = synthesis;
    let support_radius_kpc = support.support_radius;
    let object_id_worker = object_id.clone();
    let bundle_url_worker = bundle_url.clone();

    let res = tokio::task::spawn_blocking(move || {
        let t_total = std::time::Instant::now();
        let mut rc: RayCastResult =
            loaded
                .index
                .cast_ray_with_estimator(&loaded.snapshot, &ray_spec, hi_model, estimator);
        let covered_path_kpc = rc.multi_messenger.covered_path_kpc;
        if rc.samples.is_empty() || !covered_path_kpc.is_finite() || covered_path_kpc <= 0.0 {
            return Ok(None);
        }
        let z_red = ray_spec.redshift.unwrap_or(loaded.snapshot.meta.redshift);
        apply_ionization_model_to_raycast(&mut rc, &loaded.snapshot, z_red, model, hi_model);

        let t_voigt = std::time::Instant::now();
        let mut synthesis = synthesis_in;
        if !(synthesis.redshift.is_finite() && synthesis.redshift > 0.0)
            && z_red.is_finite()
            && z_red > 0.0
        {
            synthesis.redshift = z_red;
        }
        let mut raw_spectra = synthesize_all_16_ions(&rc.samples, &synthesis);
        let line_spectra = crate::routes_spectra::synthesize_requested_lines(
            lines.as_ref(),
            model,
            &rc.samples,
            &loaded.snapshot,
            z_red,
            &synthesis,
            (include_flux_true, include_flux_lsf),
        );
        if let Some(ref filter) = ion_filter {
            if !filter.is_empty() {
                raw_spectra.retain(|s| {
                    let spec = s.ion.spec();
                    ion_matches_filter(spec.name, filter)
                        || ion_matches_filter(&format!("{:?}", s.ion), filter)
                });
            }
        }
        let mut spectra = attach_kinematics(raw_spectra, &synthesis);
        let spec_refs: Vec<&IonSpectrum> = spectra.iter().map(|s| &s.spectrum).collect();
        let kin_refs: Vec<&SpectrumKinematics> = spectra.iter().map(|s| &s.kinematics).collect();
        let mut diag = flag_sightline_anomalies_with_model(
            &loaded.snapshot,
            &rc.samples,
            &spec_refs,
            Some(&kin_refs),
            ray_spec.redshift,
            model,
        );
        diag.provenance.column_estimator = rc.estimator.id.clone();
        let attribution = attribution_req.as_ref().map(|a| {
            a.run(&rc.samples, &synthesis)
        });
        let voigt_ms = t_voigt.elapsed().as_secs_f64() * 1000.0;
        let total_ms = t_total.elapsed().as_secs_f64() * 1000.0;

        counters.set_last_raycast_ms(rc.elapsed_ms);
        counters.set_last_voigt_ms(voigt_ms);
        counters.add_raycasts(1);

        trim_unrequested_flux_arrays(&mut spectra, include_flux_true, include_flux_lsf);
        let mut anomalies = diag.anomalies;
        let requested_path_kpc = ray_spec.length_kpc;
        let coverage_fraction = if requested_path_kpc > 0.0 {
            (covered_path_kpc / requested_path_kpc).clamp(0.0, 1.0)
        } else {
            0.0
        };
        let partial_flag = partial_cutout_coverage_anomaly(
            requested_path_kpc,
            covered_path_kpc,
            support_radius_kpc,
        );
        let partial_coverage = partial_flag.is_some();
        if let Some(flag) = partial_flag {
            anomalies.push(flag);
        }
        let absorbers = spice.map(|cfg| {
            let report = spice_extract_ions_with_report(&rc.samples, &ALL_IONS, &cfg);
            if let Some(flag) =
                spice_non_finite_anomaly(report.non_finite_cells_skipped, cfg.non_finite_cells)
            {
                anomalies.push(flag);
            }
            report.absorbers
        });

        Ok::<Option<HostedRayCastResponse>, String>(Some(HostedRayCastResponse {
            available: true,
            source: "hosted_option_b".to_string(),
            object_id: object_id_worker,
            snapshot_source: bundle_url_worker.clone(),
            bundle_url: bundle_url_worker,
            cache_status,
            oracle_proxied: false,
            synthetic: false,
            data_provenance: crate::routes_spectra::DATA_PROVENANCE_SIMULATION_CELLS,
            model: model.id(),
            model_label: model.label(),
            hi_source: loaded.snapshot.hi_source_for(hi_model),
            cold_phase: loaded.snapshot.cold_phase(),
            estimator: rc.estimator,
            abundance_source: loaded.snapshot.abundance_source(),
            raycast_ms: rc.elapsed_ms,
            voigt_ms,
            total_ms,
            total_nh_cm2: rc.total_nh_cm2,
            column_densities_cm2: rc.column_densities_cm2,
            num_cells_intersected: rc.samples.len(),
            samples: if include_samples {
                rc.samples
            } else {
                Vec::new()
            },
            los_profile: rc.los_profile,
            spectra,
            provenance: Some(diag.provenance),
            anomalies,
            multi_messenger: Some(rc.multi_messenger),
            attribution,
            noise_seed: synthesis.noise_seed.to_string(),
            absorbers,
            bricked: bricked_stats,
            coverage: Some(HostedRayCoverage {
                requested_path_kpc,
                covered_path_kpc,
                coverage_fraction,
                support_radius_kpc,
                partial_coverage,
            }),
            line_spectra,
        }))
    })
    .await;

    match res {
        Ok(Ok(Some(payload))) => crate::binary_payload::respond(&headers, payload),
        Ok(Ok(None)) => out_of_coverage_response(
            object_id,
            bundle_url,
            oracle_note,
            support.support_radius,
            requested_path_kpc,
        ),
        Ok(Err(e)) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Hosted raycast worker failed: {e}") })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Hosted raycast worker failed: {e}") })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        body::Body,
        http::Request,
        routing::{get, post},
        Router,
    };
    use http_body_util::BodyExt;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tower::ServiceExt;

    fn make_real_arepo_cgs1_bytes() -> Vec<u8> {
        let mut snap = GasSnapshot::generate_synthetic_cgm(400, 7);
        snap.meta.format = SimFormat::ArepoTng;
        snap.meta.name = "tng50_sub488530_optionb".to_string();
        snap.meta.box_size_kpc = 400.0;
        snap.meta.rvir_kpc = 200.0;
        snap.meta.redshift = 0.0;
        snap.to_cgs1_bytes().expect("serialize real CGS1 fixture")
    }

    async fn post_json(app: &Router, uri: &str, body: serde_json::Value) -> (StatusCode, serde_json::Value) {
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(uri)
                    .header("content-type", "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        let status = resp.status();
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap_or_else(|e| {
            panic!("expected JSON response (status={status}): {e}; body={}", String::from_utf8_lossy(&bytes))
        });
        (status, json)
    }

    #[test]
    fn hosted_limits_defaults_and_overrides() {
        const GIB: u64 = 1 << 30;
        // 64 GiB RAM, 100 GiB disk quota: 16 GiB bundles, a quarter of RAM resident.
        let l = HostedLimits::resolve(None, None, 64 * GIB, 100 * GIB);
        assert_eq!(l.max_bundle_bytes as u64, 16 * GIB);
        assert_eq!(l.max_resident_bytes as u64, 16 * GIB);
        // The default 4 GiB disk quota caps the bundle (it would be evicted at once otherwise).
        let l = HostedLimits::resolve(None, None, 64 * GIB, 4 * GIB);
        assert_eq!(l.max_bundle_bytes as u64, 4 * GIB);
        // A tiny quota never goes below the old 512 MiB cap; tiny RAM keeps the old 512 MiB floor.
        let l = HostedLimits::resolve(None, None, GIB, 1);
        assert_eq!(l.max_bundle_bytes, MAX_HF_BODY_BYTES);
        assert_eq!(l.max_resident_bytes, MAX_HF_BODY_BYTES);
        // Explicit settings win.
        let l = HostedLimits::resolve(Some(9000), Some(2000), GIB, 100 * GIB);
        assert_eq!(l.max_bundle_bytes, 9000 * MIB);
        assert_eq!(l.max_resident_bytes, 2000 * MIB);
    }

    #[test]
    fn resident_estimate_covers_the_largest_fire2_object() {
        // m10v: 101.8 M cells, 84 B/cell on disk: about 8.6 GB file, 15 GB resident with the KD-tree.
        let est = resident_estimate(101_785_186, 0, 101_785_186 * 84, false);
        assert!(est > 14_000_000_000 && est < 16_000_000_000, "{est}");
        // A TNG50 bundle (330 MB, 3.9 M cells) stays far below the old 512 MiB figure x2.
        assert!(resident_estimate(3_937_260, 0, 330_730_112, false) < 700_000_000);
    }

    #[tokio::test]
    async fn hosted_raycast_refuses_a_bundle_over_the_memory_budget_with_413() {
        // Sparse forgery: claims 150 M cells, so the estimate is far over the 600 MiB budget
        // and the loader must refuse from the header alone, without allocating or parsing.
        std::env::set_var("CGS_HOSTED_MAX_RESIDENT_MB", "600");
        let tmp = crate::test_temp::unique_test_dir("cgs-hosted-raycast-budget");
        let cache_dir = tmp.join("cache");
        let f = cache_dir
            .join("hf/tng50-sub488530-viz/resolve/main/gas.cgs1");
        std::fs::create_dir_all(f.parent().unwrap()).unwrap();
        let mut hdr = Vec::new();
        hdr.extend_from_slice(b"CGS1");
        hdr.extend_from_slice(&4u32.to_le_bytes());
        hdr.extend_from_slice(&150_000_000u64.to_le_bytes());
        for v in [0.0f64, 400.0, 0.0, 0.0, 0.0, 200.0] {
            hdr.extend_from_slice(&v.to_le_bytes());
        }
        hdr.extend_from_slice(&0u32.to_le_bytes()); // code id
        hdr.extend_from_slice(&0u32.to_le_bytes()); // flags
        let mut fh = std::fs::File::create(&f).unwrap();
        std::io::Write::write_all(&mut fh, &hdr).unwrap();
        // Sparse tail so the header probe finds a structurally complete file.
        fh.set_len(hdr.len() as u64 + 150_000_000 * 48 + 9 * 8 + 8).unwrap(); // columns, basis, star count
        drop(fh);

        let app = crate::build_router(AppState::new(tmp.join("ui"), cache_dir));
        let (status, body) = post_json(
            &app,
            "/api/hosted/raycast",
            serde_json::json!({"object_id": "cgm-488530", "p0": [20.0, -150.0, 0.0], "p1": [20.0, 150.0, 0.0],
                               "scale": "CGM", "suite": "TNG50-1", "prefer_local": true}),
        )
        .await;
        assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE, "body={body}");
        assert_eq!(body["available"], false);
        assert!(body["error"].as_str().unwrap().contains("CGS_HOSTED_MAX_RESIDENT_MB"), "{body}");
    }

    #[tokio::test]
    async fn hosted_raycast_serves_cached_hf_option_b_cgs1_and_hits_memory_cache() {
        let tmp = crate::test_temp::unique_test_dir("cgs-hosted-raycast-cache");
        let cache_dir = tmp.join("cache");
        let cgs_bytes = make_real_arepo_cgs1_bytes();

        // Pre-populate confined DiskCache under HF_ALLOWED_PREFIX path for cgm-488530
        let cached_file = cache_dir
            .join("hf")
            .join("tng50-sub488530-viz")
            .join("resolve")
            .join("main")
            .join("gas.cgs1");
        std::fs::create_dir_all(cached_file.parent().unwrap()).unwrap();
        std::fs::write(&cached_file, &cgs_bytes).unwrap();

        let state = AppState::new(tmp.join("ui"), cache_dir);
        let app = crate::build_router(state);

        let payload = serde_json::json!({
            "object_id": "cgm-488530",
            "p0": [20.0, -150.0, 0.0],
            "p1": [20.0, 150.0, 0.0],
            "scale": "CGM",
            "suite": "TNG50-1",
            "snr": 30.0,
            "include_absorbers": true,
            "prefer_local": true
        });

        let (status1, body1) = post_json(&app, "/api/hosted/raycast", payload.clone()).await;
        assert_eq!(status1, StatusCode::OK, "body={body1}");
        assert_eq!(body1["available"], true);
        assert_eq!(body1["source"], "hosted_option_b");
        assert_eq!(body1["synthetic"], false);
        assert_eq!(body1["data_provenance"], "simulation_cells");
        assert_eq!(body1["oracle_proxied"], false);
        assert_eq!(body1["cache_status"], "HIT");
        assert_eq!(
            body1["bundle_url"],
            "https://huggingface.co/datasets/tanmay-starslab/tng50-sub488530-viz/resolve/main/gas.cgs1"
        );
        assert_eq!(body1["spectra"].as_array().unwrap().len(), 16);
        assert!(body1["num_cells_intersected"].as_u64().unwrap() > 0);
        assert!(body1["absorbers"].is_array());
        assert_eq!(body1["provenance"]["snapshot_format"], "ArepoTng");

        // Second raycast on same object hits in-memory KD-tree cache
        let (status2, body2) = post_json(&app, "/api/hosted/raycast", payload).await;
        assert_eq!(status2, StatusCode::OK);
        assert_eq!(body2["cache_status"], "MEMORY-HIT");
        assert_eq!(body2["source"], "hosted_option_b");
        assert_eq!(body2["synthetic"], false);
    }

    #[tokio::test]
    async fn rays_that_arrive_together_load_the_bundle_once() {
        let tmp = crate::test_temp::unique_test_dir("cgs-hosted-raycast-one-load");
        let cache_dir = tmp.join("cache");
        let f = cache_dir.join("hf/tng50-sub488530-viz/resolve/main/gas.cgs1");
        std::fs::create_dir_all(f.parent().unwrap()).unwrap();
        std::fs::write(&f, make_real_arepo_cgs1_bytes()).unwrap();
        let state = AppState::new(tmp.join("ui"), cache_dir);
        let app = crate::build_router(state.clone());

        let mut set = tokio::task::JoinSet::new();
        for i in 0..8 {
            let app = app.clone();
            set.spawn(async move {
                let x = 20.0 + i as f64;
                let ray = serde_json::json!({"object_id": "cgm-488530", "p0": [x, -150.0, 0.0], "p1": [x, 150.0, 0.0],
                                             "scale": "CGM", "suite": "TNG50-1", "prefer_local": true});
                post_json(&app, "/api/hosted/raycast", ray).await
            });
        }
        while let Some(r) = set.join_next().await {
            let (status, body) = r.unwrap();
            assert_eq!(status, StatusCode::OK, "body={body}");
        }
        assert_eq!(state.counters.object_cache_misses.load(Ordering::Relaxed), 1);
    }

    #[tokio::test]
    async fn hosted_raycast_synthesises_requested_lines_and_refuses_what_the_model_lacks() {
        let tmp = crate::test_temp::unique_test_dir("cgs-hosted-raycast-lines");
        let cache_dir = tmp.join("cache");
        let cached_file = cache_dir
            .join("hf")
            .join("tng50-sub488530-viz")
            .join("resolve")
            .join("main")
            .join("gas.cgs1");
        std::fs::create_dir_all(cached_file.parent().unwrap()).unwrap();
        std::fs::write(&cached_file, make_real_arepo_cgs1_bytes()).unwrap();
        let app = crate::build_router(AppState::new(tmp.join("ui"), cache_dir));
        let payload = |extra: serde_json::Value| {
            let mut p = serde_json::json!({
                "object_id": "cgm-488530",
                "p0": [20.0, -150.0, 0.0],
                "p1": [20.0, 150.0, 0.0],
                "scale": "CGM",
                "suite": "TNG50-1",
                "include_absorbers": false,
                "prefer_local": true
            });
            for (k, v) in extra.as_object().unwrap() {
                p[k] = v.clone();
            }
            p
        };

        // Without `lines` the response has no `line_spectra` key at all.
        let (status, plain) = post_json(&app, "/api/hosted/raycast", payload(serde_json::json!({}))).await;
        assert_eq!(status, StatusCode::OK, "{plain}");
        assert!(plain.get("line_spectra").is_none());
        assert_eq!(plain["spectra"][0]["b_turb_kms"], 0.0);
        let (_, turbulent) =
            post_json(&app, "/api/hosted/raycast", payload(serde_json::json!({ "b_turb_kms": 5.0, "lines": ["OVI_1037"] }))).await;
        assert_eq!(turbulent["spectra"][0]["b_turb_kms"], 5.0);
        assert_eq!(turbulent["line_spectra"][0]["b_turb_kms"], 5.0);
        let (status, _) = post_json(&app, "/api/hosted/raycast", payload(serde_json::json!({ "b_turb_kms": -1.0 }))).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);

        let (status, body) = post_json(
            &app,
            "/api/hosted/raycast",
            payload(serde_json::json!({
                "model": "c23-fg20",
                "lines": ["OVI_1037", "SII_1259", "HI_1025"],
                "line_list": "halosight-v1",
                "ions": ["OVI"],
                "include_flux_true": false,
                "synthesis": { "v_min_kms": -300.0, "v_max_kms": 300.0, "num_pixels": 301,
                    "b_turb_kms": 5.0, "resolving_power": 20000.0, "snr": 20.0,
                    "noise_seed": 7, "run_voigt_fit": false }
            })),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert_eq!(body["model"], "c23-fg20");
        let lines = body["line_spectra"].as_array().expect("line_spectra");
        let ids: Vec<&str> = lines.iter().map(|l| l["line_id"].as_str().unwrap()).collect();
        assert_eq!(ids, ["OVI_1037", "SII_1259", "HI_1025"], "request order");
        for l in lines {
            assert_eq!(l["ion_model"], "c23-fg20");
            assert_eq!(l["line_list"], "halosight-v1");
            assert_eq!(l["velocity_kms"].as_array().unwrap().len(), 301);
            assert!(l.get("flux_true").is_none(), "include_flux_true=false applies to lines");
            assert_eq!(l["flux_observed"].as_array().unwrap().len(), 301);
            assert!(l["atomic_source"].as_str().unwrap().contains("Morton 2003"));
        }
        assert_eq!(lines[0]["density_source"], "engine_ion");
        assert_eq!(lines[1]["density_source"], "stage_table");
        assert_eq!(lines[1]["abundance_source"], "solar_scaled");
        assert_eq!(lines[2]["abundance_source"], "hydrogen");
        // The `ions` filter still trims the 16; the doublet partner has the engine's column.
        let spectra = body["spectra"].as_array().unwrap();
        assert_eq!(spectra.len(), 1);
        assert_eq!(lines[0]["log10_n_cm2"], spectra[0]["log10_n_cm2"]);

        // A stage only c23 holds is a 400 under c17 that says so; nothing is switched.
        let (status, err) = post_json(
            &app,
            "/api/hosted/raycast",
            payload(serde_json::json!({ "model": "c17-fg11", "lines": ["SII_1259"] })),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{err}");
        let msg = err["error"].as_str().unwrap();
        assert!(msg.contains("SII_1259") && msg.contains("model=c23-fg20"), "{msg}");
        // The same model can still give a line of an engine ion.
        let (status, c17) = post_json(
            &app,
            "/api/hosted/raycast",
            payload(serde_json::json!({ "model": "c17-fg11", "lines": ["OVI_1037"] })),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{c17}");
        assert_eq!(c17["line_spectra"][0]["ion_model"], "c17-fg11");
        for bad in [
            serde_json::json!({ "lines": ["OVI_1038"] }),
            serde_json::json!({ "lines": ["OVI_1037"], "line_list": "trident" }),
            serde_json::json!({ "lines": vec!["OVI_1037"; 65] }),
            serde_json::json!({ "lines": ["CII_1335"] }),
        ] {
            let (status, err) = post_json(&app, "/api/hosted/raycast", payload(bad.clone())).await;
            assert_eq!(status, StatusCode::BAD_REQUEST, "{bad}: {err}");
            assert!(err["error"].is_string());
        }
    }

    #[tokio::test]
    async fn hosted_raycast_attribution_returns_cell_shares_and_profiles_on_request() {
        let tmp = crate::test_temp::unique_test_dir("cgs-hosted-raycast-attr");
        let cache_dir = tmp.join("cache");
        let cached_file = cache_dir
            .join("hf")
            .join("tng50-sub488530-viz")
            .join("resolve")
            .join("main")
            .join("gas.cgs1");
        std::fs::create_dir_all(cached_file.parent().unwrap()).unwrap();
        std::fs::write(&cached_file, make_real_arepo_cgs1_bytes()).unwrap();
        let app = crate::build_router(AppState::new(tmp.join("ui"), cache_dir));
        let base = serde_json::json!({
            "object_id": "cgm-488530",
            "p0": [20.0, -150.0, 0.0],
            "p1": [20.0, 150.0, 0.0],
            "scale": "CGM",
            "suite": "TNG50-1",
            "prefer_local": true,
            "include_flux_true": false,
            "include_flux_lsf": false
        });
        let (st0, plain) = post_json(&app, "/api/hosted/raycast", base.clone()).await;
        assert_eq!(st0, StatusCode::OK, "body={plain}");
        assert!(plain.get("attribution").is_none());

        let mut req = base;
        req["attribution"] = serde_json::json!({"ion": "HI", "v_lo_kms": -400.0, "v_hi_kms": 400.0, "cell_profiles": true});
        let (st, body) = post_json(&app, "/api/hosted/raycast", req.clone()).await;
        assert_eq!(st, StatusCode::OK, "body={body}");
        assert_eq!(body["data_provenance"], "simulation_cells");
        let a = &body["attribution"];
        let cells = a["cells"].as_array().unwrap();
        assert!(!cells.is_empty());
        let n = a["velocity_kms"].as_array().unwrap().len();
        let frac: f64 = cells.iter().map(|c| c["fraction"].as_f64().unwrap()).sum();
        assert!(frac > 0.0 && frac <= 1.0 + 1e-9, "{frac}");
        for c in cells {
            assert_eq!(c["profile"].as_array().unwrap().len(), n);
            assert!(c["s_kpc"].as_f64().unwrap().is_finite());
        }
        // Profiles stay opt-in: the default response omits them.
        req["attribution"]["cell_profiles"] = serde_json::json!(false);
        let (_, lean) = post_json(&app, "/api/hosted/raycast", req).await;
        assert!(lean["attribution"]["cells"][0].get("profile").is_none());
    }

    #[tokio::test]
    async fn hosted_raycast_downloads_from_mock_hf_caches_and_supports_ion_filter_and_404_fallback() {
        let cgs_bytes = Arc::new(make_real_arepo_cgs1_bytes());
        let dl_hits = Arc::new(AtomicUsize::new(0));
        let bytes_route = Arc::clone(&cgs_bytes);
        let hits_route = Arc::clone(&dl_hits);

        let mock_hf = Router::new().route(
            "/datasets/tanmay-starslab/tng50-mwm31-web-3/resolve/main/342447/gas.cgs1",
            get(move || {
                let b = Arc::clone(&bytes_route);
                let h = Arc::clone(&hits_route);
                async move {
                    h.fetch_add(1, Ordering::SeqCst);
                    (
                        StatusCode::OK,
                        [(axum::http::header::CONTENT_TYPE, "application/octet-stream")],
                        (*b).clone(),
                    )
                }
            }),
        );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let srv = tokio::spawn(async move {
            let _ = axum::serve(listener, mock_hf).await;
        });

        let prefix = format!("http://{addr}/datasets/tanmay-starslab/");
        let base_url = format!("{prefix}tng50-mwm31-web-3/resolve/main/342447/");
        let tmp = crate::test_temp::unique_test_dir("cgs-hosted-raycast-mock-http");
        let mut state = AppState::new(tmp.join("ui"), tmp.join("cache"))
            .with_hosted_raycast_prefix(&prefix);
        state.hosted_http_client = reqwest::Client::new();
        let app = crate::build_router(state);

        // 0. With prefer_local: true, an uncached bundle must NOT trigger a network download
        let (status0, body0) = post_json(
            &app,
            "/api/hosted/raycast",
            serde_json::json!({
                "object_id": "cgm-342447",
                "base_url": base_url,
                "p0": [10.0, -100.0, 0.0],
                "p1": [10.0, 100.0, 0.0],
                "prefer_local": true
            }),
        )
        .await;
        assert_eq!(status0, StatusCode::NOT_FOUND, "body={body0}");
        assert_eq!(body0["available"], false);
        assert_eq!(dl_hits.load(Ordering::SeqCst), 0);

        // 1. Live download + angular ray + ion filter + instrument shorthand
        let (status, body) = post_json(
            &app,
            "/api/hosted/raycast",
            serde_json::json!({
                "object_id": "cgm-342447",
                "base_url": base_url,
                "impact_b": 0.2,
                "azimuth_deg": 45.0,
                "inclination_deg": 75.0,
                "ions": ["HI", "OVI"],
                "instrument": "COS-G130M",
                "snr": 25.0
            }),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "body={body}");
        assert_eq!(body["source"], "hosted_option_b");
        assert_eq!(body["synthetic"], false);
        assert_eq!(body["cache_status"], "MISS");
        assert_eq!(body["spectra"].as_array().unwrap().len(), 2);
        assert_eq!(dl_hits.load(Ordering::SeqCst), 1);

        // 2. Second request must NOT re-download from mock HF
        let (status2, body2) = post_json(
            &app,
            "/api/hosted/raycast",
            serde_json::json!({
                "object_id": "cgm-342447",
                "base_url": base_url,
                "p0": [10.0, -100.0, 0.0],
                "p1": [10.0, 100.0, 0.0]
            }),
        )
        .await;
        assert_eq!(status2, StatusCode::OK, "body={body2}");
        assert_eq!(body2["cache_status"], "MEMORY-HIT");
        assert_eq!(dl_hits.load(Ordering::SeqCst), 1);

        // 3. Missing Option B bundle returns clean structured 404 fallback reason
        let missing_base = format!("{prefix}tng50-mwm31-web-3/resolve/main/999999/");
        let (status3, body3) = post_json(
            &app,
            "/api/hosted/raycast",
            serde_json::json!({
                "object_id": "cgm-999999",
                "base_url": missing_base,
                "p0": [10.0, -100.0, 0.0],
                "p1": [10.0, 100.0, 0.0]
            }),
        )
        .await;
        assert_eq!(status3, StatusCode::NOT_FOUND, "body={body3}");
        assert_eq!(body3["available"], false);
        assert_eq!(body3["source"], "hosted_option_b_unavailable");
        assert!(body3["fallback_reason"].as_str().unwrap().contains("No gas cells are published"));
        assert!(!body3["checked_urls"].as_array().unwrap().is_empty());

        srv.abort();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn hosted_raycast_works_with_symlinked_cache_root_and_still_blocks_inner_symlink_escape() {
        use std::os::unix::fs::symlink;

        let cgs_bytes = Arc::new(make_real_arepo_cgs1_bytes());
        let bytes_route = Arc::clone(&cgs_bytes);

        let mock_hf = Router::new()
            .route(
                "/datasets/tanmay-starslab/tng50-mwm31-web-3/resolve/main/342447/gas.cgs1",
                get(move || {
                    let b = Arc::clone(&bytes_route);
                    async move {
                        (
                            StatusCode::OK,
                            [(axum::http::header::CONTENT_TYPE, "application/octet-stream")],
                            (*b).clone(),
                        )
                    }
                }),
            )
            .route(
                "/datasets/tanmay-starslab/evil-repo/resolve/main/999998/gas.cgs1",
                get(|| async {
                    (
                        StatusCode::OK,
                        [(axum::http::header::CONTENT_TYPE, "application/octet-stream")],
                        Vec::<u8>::new(),
                    )
                }),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let srv = tokio::spawn(async move {
            let _ = axum::serve(listener, mock_hf).await;
        });

        let tmp = crate::test_temp::unique_test_dir("cgs-hosted-raycast-symlink-root");
        let real_cache = tmp.join("scratch/cgs-cache");
        let link_cache = tmp.join("home/.cache/huggingface");
        let outside_dir = tmp.join("outside");
        std::fs::create_dir_all(&real_cache).unwrap();
        std::fs::create_dir_all(link_cache.parent().unwrap()).unwrap();
        std::fs::create_dir_all(&outside_dir).unwrap();
        symlink(&real_cache, &link_cache).unwrap();

        let prefix = format!("http://{addr}/datasets/tanmay-starslab/");
        let base_url = format!("{prefix}tng50-mwm31-web-3/resolve/main/342447/");
        let state = AppState::new(tmp.join("ui"), &link_cache)
            .with_hosted_raycast_prefix(&prefix);
        let mut state = state;
        state.hosted_http_client = reqwest::Client::new();
        let app = crate::build_router(state.clone());

        // 1. Live POST /api/hosted/raycast succeeds when cache root itself is a symlink
        let (status, body) = post_json(
            &app,
            "/api/hosted/raycast",
            serde_json::json!({
                "object_id": "cgm-342447",
                "base_url": base_url,
                "p0": [10.0, -100.0, 0.0],
                "p1": [10.0, 100.0, 0.0],
                "ions": ["HI"]
            }),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "body={body}");
        assert_eq!(body["source"], "hosted_option_b");
        assert_eq!(body["cache_status"], "MISS");

        // Clear memory cache to exercise disk HIT path through the symlinked cache root
        if let Ok(mut guard) = state.object_cache.write() {
            guard.clear();
        }
        let (status_hit, body_hit) = post_json(
            &app,
            "/api/hosted/raycast",
            serde_json::json!({
                "object_id": "cgm-342447",
                "base_url": base_url,
                "p0": [10.0, -100.0, 0.0],
                "p1": [10.0, 100.0, 0.0],
                "ions": ["HI"]
            }),
        )
        .await;
        assert_eq!(status_hit, StatusCode::OK, "body={body_hit}");
        assert_eq!(body_hit["cache_status"], "HIT");

        // 2. An escaping symlink placed inside the symlinked cache root is still rejected
        let evil_dir = real_cache.join("hf/evil-repo/resolve/main/999998");
        std::fs::create_dir_all(&evil_dir).unwrap();
        let outside_bundle = outside_dir.join("evil.cgs1");
        std::fs::write(&outside_bundle, &*cgs_bytes).unwrap();
        symlink(&outside_bundle, evil_dir.join("gas.cgs1")).unwrap();

        let (status_evil, body_evil) = post_json(
            &app,
            "/api/hosted/raycast",
            serde_json::json!({
                "object_id": "cgm-999998",
                "bundle_url": format!("{prefix}evil-repo/resolve/main/999998/gas.cgs1"),
                "p0": [10.0, -100.0, 0.0],
                "p1": [10.0, 100.0, 0.0],
                "ions": ["HI"]
            }),
        )
        .await;
        assert_eq!(
            status_evil,
            StatusCode::NOT_FOUND,
            "load_or_fetch_hosted_bundle wraps inner 403 into 404; body={body_evil}"
        );
        let err_msg = body_evil["error"].as_str().unwrap_or("");
        assert!(
            err_msg.contains("HTTP 403") && err_msg.contains("Unsafe HF cache path"),
            "expected HTTP 403 Unsafe HF cache path rejection, got: {body_evil}"
        );

        srv.abort();
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn hosted_raycast_rejects_untrusted_bundle_urls_and_invalid_inputs() {
        let tmp = crate::test_temp::unique_test_dir("cgs-hosted-raycast-validation");
        let state = AppState::new(tmp.join("ui"), tmp.join("cache"));
        let app = crate::build_router(state);

        // Disallowed host
        let (st1, _) = post_json(
            &app,
            "/api/hosted/raycast",
            serde_json::json!({
                "object_id": "cgm-488530",
                "bundle_url": "https://evil.example/datasets/tanmay-starslab/gas.cgs1"
            }),
        )
        .await;
        assert_eq!(st1, StatusCode::BAD_REQUEST);

        // Path traversal in object_id
        let (st2, _) = post_json(
            &app,
            "/api/hosted/raycast",
            serde_json::json!({ "object_id": "../etc/passwd" }),
        )
        .await;
        assert_eq!(st2, StatusCode::BAD_REQUEST);

        // Only p0 without p1
        let (st3, _) = post_json(
            &app,
            "/api/hosted/raycast",
            serde_json::json!({ "object_id": "cgm-488530", "p0": [0.0, 0.0, 0.0] }),
        )
        .await;
        assert_eq!(st3, StatusCode::BAD_REQUEST);

        // Zero-length p0 == p1
        let (st4, _) = post_json(
            &app,
            "/api/hosted/raycast",
            serde_json::json!({
                "object_id": "cgm-488530",
                "p0": [10.0, 10.0, 10.0],
                "p1": [10.0, 10.0, 10.0]
            }),
        )
        .await;
        assert_eq!(st4, StatusCode::BAD_REQUEST);

        // Verify instrument shorthand overrides default R when synthesis is omitted
        let mut synth = SynthesisConfig::default();
        apply_instrument_shorthand(&mut synth, Some("ESPRESSO"), true);
        assert_eq!(synth.resolving_power, Some(140_000.0));
        let mut synth_explicit = SynthesisConfig {
            resolving_power: Some(30_000.0),
            ..SynthesisConfig::default()
        };
        apply_instrument_shorthand(&mut synth_explicit, Some("ESPRESSO"), false);
        assert_eq!(synth_explicit.resolving_power, Some(30_000.0));
    }

    #[tokio::test]
    async fn hosted_raycast_supports_oracle_upstream_proxy_and_local_fallthrough() {
        // An upstream older than `lines`: it echoes the model it was sent and never returns
        // `line_spectra`.
        let oracle_ok = Router::new().route(
            "/api/hosted/raycast",
            post(|Json(sent): Json<serde_json::Value>| async move {
                (
                    StatusCode::OK,
                    Json(serde_json::json!({
                        "available": true,
                        "source": "hosted_option_b",
                        "object_id": "cgm-488530",
                        "synthetic": false,
                        "model": sent["model"],
                        "spectra": [{ "ion": "HI", "velocity_kms": [0.0], "flux_lsf": [0.9] }]
                    })),
                )
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let srv = tokio::spawn(async move {
            let _ = axum::serve(listener, oracle_ok).await;
        });

        let tmp = crate::test_temp::unique_test_dir("cgs-hosted-raycast-oracle");
        let state = AppState::new(tmp.join("ui"), tmp.join("cache"))
            .with_oracle_raycast_url(format!("http://{addr}"));
        let app = crate::build_router(state);

        let (status, body) = post_json(
            &app,
            "/api/hosted/raycast",
            serde_json::json!({
                "object_id": "cgm-488530",
                "p0": [20.0, -100.0, 0.0],
                "p1": [20.0, 100.0, 0.0]
            }),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "body={body}");
        assert_eq!(body["oracle_proxied"], true);
        assert_eq!(body["source"], "hosted_option_b");
        assert_eq!(body["cache_status"], "ORACLE");
        assert_eq!(body["data_provenance"], "simulation_cells");
        // The request named no model: the default is spelled out for the upstream, which may
        // have another default.
        assert_eq!(body["model"], "c23-fg20");

        // Asked for lines, the old upstream's answer has none: it is not passed on. The
        // cached bundle answers instead, with the lines.
        let cached_file = tmp
            .join("cache")
            .join("hf")
            .join("tng50-sub488530-viz")
            .join("resolve")
            .join("main")
            .join("gas.cgs1");
        std::fs::create_dir_all(cached_file.parent().unwrap()).unwrap();
        std::fs::write(&cached_file, make_real_arepo_cgs1_bytes()).unwrap();
        let (status, body) = post_json(
            &app,
            "/api/hosted/raycast",
            serde_json::json!({
                "object_id": "cgm-488530",
                "p0": [20.0, -150.0, 0.0],
                "p1": [20.0, 150.0, 0.0],
                "scale": "CGM",
                "suite": "TNG50-1",
                "lines": ["OVI_1037"]
            }),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "body={body}");
        assert_eq!(body["oracle_proxied"], false, "an answer without the lines is not passed on");
        assert_eq!(body["line_spectra"].as_array().map(Vec::len), Some(1));

        srv.abort();
    }

    /// The same cells served as a CGS1 bundle (object 222) and as a bricked pack (object 111, no
    /// `gas.cgs1`, ranges only) give the same sightline, and the pack download is a fraction.
    #[tokio::test]
    async fn bricked_pack_matches_full_bundle_over_http_ranges() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(60_000, 11);
        snap.meta.format = SimFormat::ArepoTng;
        snap.meta.name = "bricked_fixture".to_string();
        snap.meta.redshift = 0.0;
        let tmp = crate::test_temp::unique_test_dir("cgs-bricked-http");
        let packdir = tmp.join("pack");
        cgs_core::bricked::write_pack(&snap, &packdir, 1024).unwrap();
        let mut files: std::collections::HashMap<String, Arc<Vec<u8>>> = Default::default();
        for f in [
            cgs_core::bricked::DATA_FILE,
            cgs_core::bricked::INDEX_FILE,
            cgs_core::bricked::META_FILE,
        ] {
            for id in ["111", "m11i", "tigress_r8_4pc_s0280_midplane"] {
                files.insert(
                    format!("/datasets/tanmay-starslab/tng50-mwm31-web-3/resolve/main/{id}/{f}"),
                    Arc::new(std::fs::read(packdir.join(f)).unwrap()),
                );
            }
        }
        for id in ["222", "m11e", "tigress_r8_4pc_s0240_midplane"] {
            files.insert(
                format!("/datasets/tanmay-starslab/tng50-mwm31-web-3/resolve/main/{id}/gas.cgs1"),
                Arc::new(snap.to_cgs1_bytes().unwrap()),
            );
        }
        let files = Arc::new(files);
        let range_bytes = Arc::new(AtomicUsize::new(0));
        let (f2, rb2) = (Arc::clone(&files), Arc::clone(&range_bytes));
        let mock = Router::new().fallback(move |uri: axum::http::Uri, h: HeaderMap| {
            let (files, rb) = (Arc::clone(&f2), Arc::clone(&rb2));
            async move {
                let Some(b) = files.get(uri.path()) else {
                    return StatusCode::NOT_FOUND.into_response();
                };
                let Some(r) = h.get("range").and_then(|v| v.to_str().ok()) else {
                    return (StatusCode::OK, (**b).clone()).into_response();
                };
                let (a, e) = r.trim_start_matches("bytes=").split_once('-').unwrap();
                let (a, e): (usize, usize) = (a.parse().unwrap(), e.parse().unwrap());
                rb.fetch_add(e + 1 - a, Ordering::SeqCst);
                (
                    StatusCode::PARTIAL_CONTENT,
                    [("content-range", format!("bytes {a}-{e}/{}", b.len()))],
                    b[a..=e].to_vec(),
                )
                    .into_response()
            }
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let srv = tokio::spawn(async move {
            let _ = axum::serve(listener, mock).await;
        });
        let prefix = format!("http://{addr}/datasets/tanmay-starslab/");
        let mut state = AppState::new(tmp.join("ui"), tmp.join("cache")).with_hosted_raycast_prefix(&prefix);
        state.hosted_http_client = reqwest::Client::new();
        let app = crate::build_router(state);
        let base = |id: &str| format!("{prefix}tng50-mwm31-web-3/resolve/main/{id}/");
        let ask = |id: &str| {
            serde_json::json!({
                "object_id": format!("cgm-{id}"), "base_url": base(id),
                "p0": [30.0, -150.0, 5.0], "p1": [30.0, 150.0, 5.0], "include_samples": true,
                "ions": ["HI", "OVI"]
            })
        };
        let (s_full, full) = post_json(&app, "/api/hosted/raycast", ask("222")).await;
        let (s_pack, pack) = post_json(&app, "/api/hosted/raycast", ask("111")).await;
        assert_eq!(s_full, StatusCode::OK, "{full}");
        assert_eq!(s_pack, StatusCode::OK, "{pack}");
        assert_eq!(pack["cache_status"], "BRICKED");
        assert_eq!(pack["data_provenance"], "simulation_cells");
        assert_eq!(full["column_densities_cm2"], pack["column_densities_cm2"]);
        assert_eq!(full["total_nh_cm2"], pack["total_nh_cm2"]);
        assert_eq!(full["num_cells_intersected"], pack["num_cells_intersected"]);
        assert!(full["num_cells_intersected"].as_u64().unwrap() > 10);
        for (a, b) in full["samples"].as_array().unwrap().iter().zip(pack["samples"].as_array().unwrap()) {
            for k in ["s_kpc", "dl_kpc", "v_los_kms", "nh_cm3", "ion_densities"] {
                assert_eq!(a[k], b[k], "sample field {k}");
            }
        }
        assert_eq!(full["spectra"], pack["spectra"]);
        let st = &pack["bricked"];
        let total = files.values().map(|v| v.len()).max().unwrap();
        assert!(st["bytes_downloaded"].as_u64().unwrap() < total as u64 / 2, "{st}");
        assert_eq!(st["bytes_downloaded"].as_u64().unwrap() as usize, range_bytes.load(Ordering::SeqCst));
        // a second ray over the same bricks is served from the brick cache
        let before = range_bytes.load(Ordering::SeqCst);
        let (_, again) = post_json(&app, "/api/hosted/raycast", ask("111")).await;
        assert_eq!(again["bricked"]["bytes_downloaded"], 0);
        assert_eq!(range_bytes.load(Ordering::SeqCst), before);
        assert_eq!(full["estimator"]["id"], "nearest_cell");

        // Under the id of a FIRE-2 object the same files take its kernel record from the registry.
        let (_, full) = post_json(&app, "/api/hosted/raycast", ask("m11e")).await;
        let (_, pack) = post_json(&app, "/api/hosted/raycast", ask("m11i")).await;
        assert_eq!(pack["cache_status"], "BRICKED", "{pack}");
        for reply in [&full, &pack] {
            assert_eq!(reply["estimator"]["id"], "kernel_integral", "{reply}");
            assert_eq!(reply["provenance"]["column_estimator"], "kernel_integral");
        }
        assert_eq!(full["num_cells_intersected"], pack["num_cells_intersected"]);
        let (a, b) = (full["total_nh_cm2"].as_f64().unwrap(), pack["total_nh_cm2"].as_f64().unwrap());
        assert!((a / b - 1.0).abs() < 1e-12, "{a} {b}");

        // Grid suites are recorded as cubic cells; the brick corridor must hold every box the ray crosses.
        let (_, full) = post_json(&app, "/api/hosted/raycast", ask("tigress_r8_4pc_s0240_midplane")).await;
        let (_, pack) = post_json(&app, "/api/hosted/raycast", ask("tigress_r8_4pc_s0280_midplane")).await;
        assert_eq!(pack["cache_status"], "BRICKED", "{pack}");
        for reply in [&full, &pack] {
            assert_eq!(reply["estimator"]["id"], "grid_cell_intersection", "{reply}");
        }
        assert!(full["num_cells_intersected"].as_u64().unwrap() > 0);
        assert_eq!(full["num_cells_intersected"], pack["num_cells_intersected"]);
        let (a, b) = (full["total_nh_cm2"].as_f64().unwrap(), pack["total_nh_cm2"].as_f64().unwrap());
        assert!((a / b - 1.0).abs() < 1e-12, "{a} {b}");
        srv.abort();
    }

    /// Mimics Hugging Face's serving of a pack: small files answer 307 to a relative
    /// `/api/resolve-cache/...` URL, the big file answers 302 to an absolute CDN URL on another
    /// path, and only the CDN hop honours `Range` (206 + `Content-Range`). The redirects must be
    /// followed with the `Range` header kept.
    #[tokio::test]
    async fn bricked_pack_served_through_hf_style_redirects() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(30_000, 5);
        snap.meta.format = SimFormat::ArepoTng;
        snap.meta.name = "bricked_redirects".to_string();
        let tmp = crate::test_temp::unique_test_dir("cgs-bricked-redirect");
        let packdir = tmp.join("pack");
        cgs_core::bricked::write_pack(&snap, &packdir, 1024).unwrap();
        let mut files: std::collections::HashMap<String, Arc<Vec<u8>>> = Default::default();
        for f in [cgs_core::bricked::DATA_FILE, cgs_core::bricked::INDEX_FILE, cgs_core::bricked::META_FILE] {
            files.insert(f.to_string(), Arc::new(std::fs::read(packdir.join(f)).unwrap()));
        }
        let files = Arc::new(files);
        let f2 = Arc::clone(&files);
        let mock = Router::new().fallback(move |uri: axum::http::Uri, h: HeaderMap| {
            let files = Arc::clone(&f2);
            async move {
                let path = uri.path().to_string();
                let loc = |l: String| (StatusCode::TEMPORARY_REDIRECT, [("location", l)]).into_response();
                if let Some(name) = path.strip_prefix("/datasets/tanmay-starslab/r/resolve/main/p/") {
                    if name.ends_with(".json") {
                        return loc(format!("/api/resolve-cache/{name}?etag=%22x%22"));
                    }
                    let host = h.get("host").and_then(|v| v.to_str().ok()).unwrap().to_string();
                    return (StatusCode::FOUND, [("location", format!("http://{host}/cdn/{name}?sig=abc"))]).into_response();
                }
                let name = path.strip_prefix("/api/resolve-cache/").or_else(|| path.strip_prefix("/cdn/"));
                let Some(b) = name.and_then(|n| files.get(n)) else { return StatusCode::NOT_FOUND.into_response() };
                let Some(r) = h.get("range").and_then(|v| v.to_str().ok()) else {
                    return (StatusCode::OK, (**b).clone()).into_response();
                };
                let (a, e) = r.trim_start_matches("bytes=").split_once('-').unwrap();
                let (a, e): (usize, usize) = (a.parse().unwrap(), e.parse().unwrap());
                (StatusCode::PARTIAL_CONTENT, [("content-range", format!("bytes {a}-{e}/{}", b.len()))], b[a..=e].to_vec()).into_response()
            }
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let srv = tokio::spawn(async move { let _ = axum::serve(listener, mock).await; });
        let prefix = format!("http://{addr}/datasets/tanmay-starslab/");
        let mut state = AppState::new(tmp.join("ui"), tmp.join("cache")).with_hosted_raycast_prefix(&prefix);
        state.hosted_http_client = reqwest::Client::new();
        let app = crate::build_router(state);
        let (s, body) = post_json(&app, "/api/hosted/raycast", serde_json::json!({
            "object_id": "icm-p", "base_url": format!("{prefix}r/resolve/main/p"),
            "p0": [30.0, -150.0, 5.0], "p1": [30.0, 150.0, 5.0], "ions": ["HI", "OVI"]
        })).await;
        assert_eq!(s, StatusCode::OK, "{body}");
        assert_eq!(body["available"], true, "{body}");
        assert_eq!(body["cache_status"], "BRICKED", "{body}");
        assert_eq!(body["synthetic"], false);
        assert!(body["bricked"]["bytes_downloaded"].as_u64().unwrap() > 0, "{body}");
        srv.abort();
    }

    /// Bricked columns fetched from real Hugging Face (`CGS_BRICKED_HF_JSON`, a saved response body)
    /// must equal the same ray through the full bundle (`CGS_BRICKED_FULL`, CGS1 of the same cells).
    /// `CGS_BRICKED_RAY` = `x0,y0,z0,x1,y1,z1`. Skipped when unset.
    #[tokio::test]
    async fn bricked_hf_response_equals_full_bundle() {
        let (Ok(hf), Ok(full), Ok(ray)) = (
            std::env::var("CGS_BRICKED_HF_JSON"), std::env::var("CGS_BRICKED_FULL"), std::env::var("CGS_BRICKED_RAY"),
        ) else {
            return;
        };
        let hf: serde_json::Value = serde_json::from_slice(&std::fs::read(hf).unwrap()).unwrap();
        let r: Vec<f64> = ray.split(',').map(|v| v.parse().unwrap()).collect();
        let bytes = Arc::new(std::fs::read(&full).unwrap());
        let mock = Router::new().fallback(move |uri: axum::http::Uri| {
            let b = Arc::clone(&bytes);
            async move {
                if uri.path().ends_with("/222/gas.cgs1") { (StatusCode::OK, (*b).clone()).into_response() } else { StatusCode::NOT_FOUND.into_response() }
            }
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let srv = tokio::spawn(async move { let _ = axum::serve(listener, mock).await; });
        let prefix = format!("http://{addr}/datasets/tanmay-starslab/");
        let tmp = crate::test_temp::unique_test_dir("cgs-bricked-hfcmp");
        let mut state = AppState::new(tmp.join("ui"), tmp.join("cache")).with_hosted_raycast_prefix(&prefix);
        state.hosted_http_client = reqwest::Client::new();
        let app = crate::build_router(state);
        let (s, f) = post_json(&app, "/api/hosted/raycast", serde_json::json!({
            "object_id": "cgm-222", "base_url": format!("{prefix}r/resolve/main/222"),
            "p0": [r[0], r[1], r[2]], "p1": [r[3], r[4], r[5]], "ions": ["HI", "OVI"]
        })).await;
        assert_eq!(s, StatusCode::OK, "{f}");
        assert_eq!(f["cache_status"], "MISS", "{f}");
        assert_eq!(hf["cache_status"], "BRICKED");
        let (a, b) = (f["column_densities_cm2"].as_array().unwrap(), hf["column_densities_cm2"].as_array().unwrap());
        let mut max_rel = 0.0f64;
        for (x, y) in a.iter().zip(b) {
            let (x, y) = (x.as_f64().unwrap(), y.as_f64().unwrap());
            max_rel = max_rel.max((x - y).abs() / x.abs().max(1e-300));
        }
        eprintln!("COMPARE cells {} vs {}; total_nh {} vs {}; max rel diff of 16 columns {max_rel:e}; identical={}",
            f["num_cells_intersected"], hf["num_cells_intersected"], f["total_nh_cm2"], hf["total_nh_cm2"], f["column_densities_cm2"] == hf["column_densities_cm2"]);
        assert_eq!(f["column_densities_cm2"], hf["column_densities_cm2"]);
        assert_eq!(f["total_nh_cm2"], hf["total_nh_cm2"]);
        assert_eq!(f["num_cells_intersected"], hf["num_cells_intersected"]);
        srv.abort();
    }

    /// Real object over HTTP ranges: `CGS_BRICKED_PACK_DIR` (pack folder) and `CGS_BRICKED_FULL`
    /// (the same cells as CGS1). Prints latency and bytes per ray; skipped when unset.
    #[tokio::test]
    async fn bricked_real_object_matches_bundle_and_reports_latency() {
        let (Ok(pd), Ok(full)) = (std::env::var("CGS_BRICKED_PACK_DIR"), std::env::var("CGS_BRICKED_FULL")) else {
            return;
        };
        let mut files: std::collections::HashMap<String, Arc<Vec<u8>>> = Default::default();
        for f in [cgs_core::bricked::DATA_FILE, cgs_core::bricked::INDEX_FILE, cgs_core::bricked::META_FILE] {
            files.insert(format!("/datasets/tanmay-starslab/r/resolve/main/111/{f}"), Arc::new(std::fs::read(format!("{pd}/{f}")).unwrap()));
        }
        files.insert("/datasets/tanmay-starslab/r/resolve/main/222/gas.cgs1".into(), Arc::new(std::fs::read(&full).unwrap()));
        let files = Arc::new(files);
        let f2 = Arc::clone(&files);
        let mock = Router::new().fallback(move |uri: axum::http::Uri, h: HeaderMap| {
            let files = Arc::clone(&f2);
            async move {
                let Some(b) = files.get(uri.path()) else { return StatusCode::NOT_FOUND.into_response() };
                let Some(r) = h.get("range").and_then(|v| v.to_str().ok()) else {
                    return (StatusCode::OK, (**b).clone()).into_response();
                };
                let (a, e) = r.trim_start_matches("bytes=").split_once('-').unwrap();
                let (a, e): (usize, usize) = (a.parse().unwrap(), e.parse().unwrap());
                (StatusCode::PARTIAL_CONTENT, [("content-range", format!("bytes {a}-{e}/{}", b.len()))], b[a..=e].to_vec()).into_response()
            }
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let srv = tokio::spawn(async move { let _ = axum::serve(listener, mock).await; });
        let prefix = format!("http://{addr}/datasets/tanmay-starslab/");
        let tmp = crate::test_temp::unique_test_dir("cgs-bricked-real");
        let mut state = AppState::new(tmp.join("ui"), tmp.join("cache")).with_hosted_raycast_prefix(&prefix);
        state.hosted_http_client = reqwest::Client::new();
        let app = crate::build_router(state);
        let base = |id: &str| format!("{prefix}r/resolve/main/{id}/");
        let pack_total = files.iter().find(|(k, _)| k.ends_with("gas.cgsb")).map(|(_, v)| v.len()).unwrap();
        let mut warm = false;
        for (p0, p1) in [
            ([-300.0, 40.0, 0.0], [300.0, 40.0, 0.0]),
            ([0.0, -250.0, 120.0], [0.0, 250.0, -60.0]),
            ([150.0, 150.0, -300.0], [-100.0, 90.0, 300.0]),
            ([20.0, -10.0, -30.0], [20.0, -10.0, 10.0]),
            ([-300.0, 40.0, 0.0], [300.0, 40.0, 0.0]),
        ] {
            let ask = |id: &str| serde_json::json!({"object_id": format!("cgm-{id}"), "base_url": base(id), "p0": p0, "p1": p1, "include_samples": true});
            let t = std::time::Instant::now();
            let (sf, f) = post_json(&app, "/api/hosted/raycast", ask("222")).await;
            let t_full = t.elapsed().as_secs_f64() * 1000.0;
            let t = std::time::Instant::now();
            let (sp, p) = post_json(&app, "/api/hosted/raycast", ask("111")).await;
            let t_pack = t.elapsed().as_secs_f64() * 1000.0;
            assert_eq!((sf, sp), (StatusCode::OK, StatusCode::OK), "{f} {p}");
            for k in ["column_densities_cm2", "num_cells_intersected", "spectra"] {
                if k == "column_densities_cm2" {
                    for (a, b) in f[k].as_array().unwrap().iter().zip(p[k].as_array().unwrap()) {
                        let (a, b) = (a.as_f64().unwrap(), b.as_f64().unwrap());
                        assert!((a - b).abs() <= 1e-12 * a.abs().max(1e-300), "column {a} vs {b}");
                    }
                } else if k == "num_cells_intersected" {
                    assert_eq!(f[k], p[k]);
                }
            }
            let st = &p["bricked"];
            eprintln!(
                "ray {p0:?}->{p1:?} warm={warm}: cells {} | bricked {t_pack:.0} ms (raycast {:.0}, fetch {:.0}), {} bricks of {}, {:.2} MB in {} ranges ({:.1}% of pack), passes {} | full-bundle route {t_full:.0} ms (cached)",
                f["num_cells_intersected"], p["total_ms"].as_f64().unwrap(), st["fetch_ms"].as_f64().unwrap(),
                st["bricks_used"], st["bricks_total"], st["bytes_downloaded"].as_f64().unwrap() / 1e6, st["range_requests"],
                100.0 * st["bytes_downloaded"].as_f64().unwrap() / pack_total as f64, st["passes"]
            );
            warm = true;
        }
        srv.abort();
    }

    /// Every CGM catalog object, in every suite, must resolve to its own published `gas.cgs1` URL, so a
    /// suite missing from the baseUrl map (or a renamed repo) fails here instead of as a silent stand-in.
    #[test]
    fn every_catalog_cgm_object_resolves_to_its_own_hf_bundle() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../ui/src/data/catalog_901.json"
        );
        let catalog: Vec<serde_json::Value> =
            serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        let tmp = crate::test_temp::unique_test_dir("cgs-hosted-catalog-resolve");
        let state = AppState::new(tmp.join("ui"), tmp.join("cache"));
        let prefix = "https://huggingface.co/datasets/tanmay-starslab/";
        let (mut n, mut suites) = (0, HashSet::new());
        for o in catalog.iter().filter(|o| o["scale"] == "CGM") {
            let (id, raw) = (o["id"].as_str().unwrap(), o["rawId"].as_str().unwrap());
            let base = o["baseUrl"].as_str().unwrap_or("");
            let urls =
                resolve_option_b_candidate_urls(&state, id, raw, Some("CGM"), Some(base), None)
                    .unwrap_or_else(|e| panic!("{id}: {e}"));
            if raw == "488530" {
                // The catalog still points this one at local data/gal/; the viz repo is the published copy.
                let viz = format!("{prefix}tng50-sub488530-viz/resolve/main/gas.cgs1");
                assert!(urls.contains(&viz), "{urls:?}");
            } else {
                assert!(base.starts_with(prefix), "{id}: baseUrl {base}");
                assert!(base.ends_with(&format!("/{raw}/")), "{id}: baseUrl {base}");
                assert_eq!(urls.first(), Some(&format!("{base}gas.cgs1")), "{id}");
            }
            suites.insert(o["suite"].as_str().unwrap().to_string());
            n += 1;
        }
        assert_eq!(n, 519, "CGM catalog size changed; update this audit");
        assert!(suites.len() >= 14, "suites in catalog: {suites:?}");
    }

    /// All 20 TNG300-1 ICM catalog objects must resolve first to their live `gas.cgs1` bundle in
    /// `tng-illustris-z0-web-0` (both with `catalog_901.json` `baseUrl` and without `base_url`),
    /// while TNG-Cluster and SIMBA-100 ICM clusters must resolve first to `icm-cells-0`.
    #[test]
    fn every_catalog_tng300_icm_object_resolves_to_tng_illustris_bundle() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../ui/src/data/catalog_901.json"
        );
        let catalog: Vec<serde_json::Value> =
            serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        let tmp = crate::test_temp::unique_test_dir("cgs-hosted-tng300-icm-resolve");
        let state = AppState::new(tmp.join("ui"), tmp.join("cache"));
        let prefix = "https://huggingface.co/datasets/tanmay-starslab/";
        let mut n = 0;
        for o in catalog
            .iter()
            .filter(|o| o["scale"] == "ICM" && o["suite"] == "TNG300-1")
        {
            let (id, raw) = (o["id"].as_str().unwrap(), o["rawId"].as_str().unwrap());
            let base = o["baseUrl"].as_str().unwrap();
            let want = format!("{prefix}tng-illustris-z0-web-0/resolve/main/{raw}/gas.cgs1");

            let with_base =
                resolve_option_b_candidate_urls(&state, id, raw, Some("ICM"), Some(base), None)
                    .unwrap_or_else(|e| panic!("{id}: {e}"));
            assert_eq!(with_base.first(), Some(&want), "{id} with baseUrl: {with_base:?}");
            assert!(
                !with_base.iter().any(|u| u.contains("icm-cells-0")),
                "{id} must not reference icm-cells-0: {with_base:?}"
            );

            let without_base =
                resolve_option_b_candidate_urls(&state, id, raw, Some("ICM"), None, None)
                    .unwrap_or_else(|e| panic!("{id}: {e}"));
            assert_eq!(
                without_base.first(),
                Some(&want),
                "{id} without baseUrl: {without_base:?}"
            );
            n += 1;
        }
        assert_eq!(n, 20, "expected 20 TNG300-1 ICM catalog entries");

        // Explicit custom base_url override (e.g. local mock server) still takes priority.
        let custom_base = format!("{prefix}custom-override/resolve/main/tng300_sub1338052/");
        let custom_urls = resolve_option_b_candidate_urls(
            &state,
            "icm-tng300_sub1338052",
            "tng300_sub1338052",
            Some("ICM"),
            Some(&custom_base),
            None,
        )
        .unwrap();
        assert_eq!(
            custom_urls.first(),
            Some(&format!("{prefix}custom-override/resolve/main/tng300_sub1338052/gas.cgs1"))
        );

        // Unregistered/non-live ICM cluster IDs stay on icm-atlas-web-0 only.
        let unknown_urls = resolve_option_b_candidate_urls(
            &state,
            "icm-tngc_not_live",
            "tngc_not_live",
            Some("ICM"),
            None,
            None,
        )
        .unwrap();
        assert!(
            !unknown_urls
                .iter()
                .any(|u| u.contains("tng-illustris-z0-web-0") || u.contains("icm-cells-0")),
            "unexpected bundle candidate {unknown_urls:?}"
        );
    }

    /// All 362 TNG-Cluster (352) + SIMBA-100 (10) ICM catalog objects must resolve first to
    /// `tanmay-starslab/icm-cells-0` (both with `icm-atlas-web-{0,1}` `baseUrl`, without
    /// `base_url`, and when addressed by unprefixed `rawId`), while custom `base_url` overrides
    /// still win first.
    #[test]
    fn every_catalog_icm_cells_object_resolves_to_icm_cells_0() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../ui/src/data/catalog_901.json"
        );
        let catalog: Vec<serde_json::Value> =
            serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        let tmp = crate::test_temp::unique_test_dir("cgs-hosted-icm-cells-resolve");
        let state = AppState::new(tmp.join("ui"), tmp.join("cache"));
        let prefix = "https://huggingface.co/datasets/tanmay-starslab/";
        let mut n_tngc = 0usize;
        let mut n_simba = 0usize;
        for o in catalog.iter().filter(|o| {
            o["scale"] == "ICM" && matches!(o["suite"].as_str(), Some("TNG-Cluster" | "SIMBA-100"))
        }) {
            let (id, raw) = (o["id"].as_str().unwrap(), o["rawId"].as_str().unwrap());
            let base = o["baseUrl"].as_str().unwrap();
            let cells = o["cellsUrl"].as_str().unwrap();
            let want = format!("{prefix}icm-cells-0/resolve/main/{raw}/gas.cgs1");
            assert_eq!(cells, format!("{prefix}icm-cells-0/resolve/main/{raw}/"), "{id}");

            let with_base =
                resolve_option_b_candidate_urls(&state, id, raw, Some("ICM"), Some(base), None)
                    .unwrap_or_else(|e| panic!("{id}: {e}"));
            assert_eq!(with_base.first(), Some(&want), "{id} with baseUrl: {with_base:?}");
            assert!(
                !with_base.iter().any(|u| u.contains("tng-illustris-z0-web-0")),
                "{id} must not reference tng-illustris-z0-web-0: {with_base:?}"
            );

            let without_base =
                resolve_option_b_candidate_urls(&state, id, raw, Some("ICM"), None, None)
                    .unwrap_or_else(|e| panic!("{id}: {e}"));
            assert_eq!(without_base.first(), Some(&want), "{id} without baseUrl: {without_base:?}");

            let unprefixed =
                resolve_option_b_candidate_urls(&state, raw, raw, None, None, None)
                    .unwrap_or_else(|e| panic!("{raw}: {e}"));
            assert_eq!(unprefixed.first(), Some(&want), "{raw} unprefixed: {unprefixed:?}");

            match o["suite"].as_str() {
                Some("TNG-Cluster") => n_tngc += 1,
                Some("SIMBA-100") => n_simba += 1,
                _ => unreachable!(),
            }
        }
        assert_eq!((n_tngc, n_simba), (352, 10));

        let custom_base = format!("{prefix}custom-override/resolve/main/tngc_h0/");
        let custom_urls = resolve_option_b_candidate_urls(
            &state,
            "icm-tngc_h0",
            "tngc_h0",
            Some("ICM"),
            Some(&custom_base),
            None,
        )
        .unwrap();
        assert_eq!(
            custom_urls.first(),
            Some(&format!("{prefix}custom-override/resolve/main/tngc_h0/gas.cgs1"))
        );
    }

    #[tokio::test]
    async fn icm_cells_bricked_packs_serve_raycast_over_icm_atlas_web_0() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(30_000, 77);
        snap.meta.format = SimFormat::ArepoTng;
        snap.meta.name = "icm_cells_fixture".to_string();
        let tmp = crate::test_temp::unique_test_dir("cgs-icm-cells-raycast");
        let packdir = tmp.join("pack");
        cgs_core::bricked::write_pack(&snap, &packdir, 512).unwrap();

        let mut files: std::collections::HashMap<String, Arc<Vec<u8>>> = Default::default();
        for raw in ["tngc_h0", "simba100_c10_h12"] {
            for f in [
                cgs_core::bricked::DATA_FILE,
                cgs_core::bricked::INDEX_FILE,
                cgs_core::bricked::META_FILE,
            ] {
                files.insert(
                    format!("/datasets/tanmay-starslab/icm-cells-0/resolve/main/{raw}/{f}"),
                    Arc::new(std::fs::read(packdir.join(f)).unwrap()),
                );
            }
        }
        let files = Arc::new(files);
        let f2 = Arc::clone(&files);
        let mock = Router::new().fallback(move |uri: axum::http::Uri, h: HeaderMap| {
            let files = Arc::clone(&f2);
            async move {
                let Some(b) = files.get(uri.path()) else {
                    return StatusCode::NOT_FOUND.into_response();
                };
                let Some(r) = h.get("range").and_then(|v| v.to_str().ok()) else {
                    return (StatusCode::OK, (**b).clone()).into_response();
                };
                let (a, e) = r.trim_start_matches("bytes=").split_once('-').unwrap();
                let (a, e): (usize, usize) = (a.parse().unwrap(), e.parse().unwrap());
                (
                    StatusCode::PARTIAL_CONTENT,
                    [("content-range", format!("bytes {a}-{e}/{}", b.len()))],
                    b[a..=e].to_vec(),
                )
                    .into_response()
            }
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let srv = tokio::spawn(async move {
            let _ = axum::serve(listener, mock).await;
        });
        let prefix = format!("http://{addr}/datasets/tanmay-starslab/");
        let mut state = AppState::new(tmp.join("ui"), tmp.join("cache")).with_hosted_raycast_prefix(&prefix);
        state.hosted_http_client = reqwest::Client::new();
        let app = crate::build_router(state);

        for (id, raw) in [
            ("icm-tngc_h0", "tngc_h0"),
            ("icm-simba100_c10_h12", "simba100_c10_h12"),
        ] {
            let web_base = format!("{prefix}icm-atlas-web-0/resolve/main/{raw}/");
            let (st, body) = post_json(
                &app,
                "/api/hosted/raycast",
                serde_json::json!({
                    "object_id": id,
                    "base_url": web_base,
                    "scale": "ICM",
                    "p0": [20.0, -150.0, 0.0],
                    "p1": [20.0, 150.0, 0.0],
                    "ions": ["HI", "OVI"]
                }),
            )
            .await;
            assert_eq!(st, StatusCode::OK, "{id}: {body}");
            assert_eq!(body["available"], true, "{id}: {body}");
            assert_eq!(body["source"], "hosted_option_b", "{id}: {body}");
            assert_eq!(body["cache_status"], "BRICKED", "{id}: {body}");
            assert_eq!(body["synthetic"], false, "{id}: {body}");
            assert!(
                body["bundle_url"].as_str().unwrap().contains("icm-cells-0/"),
                "{id}: {}",
                body["bundle_url"]
            );
            assert!(
                body["bricked"]["bytes_downloaded"].as_u64().unwrap() > 0,
                "{id}: {}",
                body["bricked"]
            );
        }
        srv.abort();
    }

    #[tokio::test]
    async fn hosted_raycast_rejects_out_of_coverage_icm_rays_and_flags_partial_cutout_coverage() {
        let tmp = crate::test_temp::unique_test_dir("cgs-hosted-raycast-coverage");
        let cache_dir = tmp.join("cache");
        let cgs_bytes = make_real_arepo_cgs1_bytes();

        // Populate local cache for tng300_sub1338052 under tng-illustris-z0-web-0
        let cached_file = cache_dir
            .join("hf")
            .join("tng-illustris-z0-web-0")
            .join("resolve")
            .join("main")
            .join("tng300_sub1338052")
            .join("gas.cgs1");
        std::fs::create_dir_all(cached_file.parent().unwrap()).unwrap();
        std::fs::write(&cached_file, &cgs_bytes).unwrap();

        let app = crate::build_router(AppState::new(tmp.join("ui"), cache_dir));
        let icm_base = "https://huggingface.co/datasets/tanmay-starslab/icm-atlas-web-0/resolve/main/tng300_sub1338052/";

        // 1. Explicit ray at b = 1 Mpc (matching catalog 8 Mpc boxSize with impactB = 0.25) misses
        //    the ~250 kpc cutout completely -> must return 422 available: false (never empty 200 OK).
        let (st_miss_ray, body_miss_ray) = post_json(
            &app,
            "/api/hosted/raycast",
            serde_json::json!({
                "object_id": "icm-tng300_sub1338052",
                "base_url": icm_base,
                "scale": "ICM",
                "box_size": 8000.0,
                "ray": {
                    "origin_kpc": [1000.0, -372.0, 0.0],
                    "direction": [0.0, 1.0, 0.0],
                    "length_kpc": 744.0
                },
                "prefer_local": true
            }),
        )
        .await;
        assert_eq!(st_miss_ray, StatusCode::UNPROCESSABLE_ENTITY, "body={body_miss_ray}");
        assert_eq!(body_miss_ray["available"], false);
        assert_eq!(body_miss_ray["source"], "hosted_option_b_unavailable");
        assert!(
            body_miss_ray["fallback_reason"]
                .as_str()
                .unwrap()
                .contains("outside the hosted bundle"),
            "body={body_miss_ray}"
        );

        // 2. Angular ICM request with impact_b = 0.25 and box_size = 8000.0 -> b = 1 Mpc -> also rejected.
        let (st_miss_ang, body_miss_ang) = post_json(
            &app,
            "/api/hosted/raycast",
            serde_json::json!({
                "object_id": "icm-tng300_sub1338052",
                "base_url": icm_base,
                "scale": "ICM",
                "box_size": 8000.0,
                "impact_b": 0.25,
                "prefer_local": true
            }),
        )
        .await;
        assert_eq!(st_miss_ang, StatusCode::UNPROCESSABLE_ENTITY, "body={body_miss_ang}");
        assert_eq!(body_miss_ang["available"], false);
        assert_eq!(body_miss_ang["source"], "hosted_option_b_unavailable");

        // 3. Partial-coverage ray crossing the cutout center from -1000 to +1000 kpc -> succeeds with
        //    explicit coverage metadata and PartialCutoutCoverage warning flag.
        let (st_partial, body_partial) = post_json(
            &app,
            "/api/hosted/raycast",
            serde_json::json!({
                "object_id": "icm-tng300_sub1338052",
                "base_url": icm_base,
                "scale": "ICM",
                "box_size": 8000.0,
                "p0": [20.0, -1000.0, 0.0],
                "p1": [20.0, 1000.0, 0.0],
                "prefer_local": true
            }),
        )
        .await;
        assert_eq!(st_partial, StatusCode::OK, "body={body_partial}");
        assert_eq!(body_partial["available"], true);
        assert_eq!(body_partial["coverage"]["partial_coverage"], true);
        assert!(
            body_partial["coverage"]["coverage_fraction"].as_f64().unwrap() < 0.5,
            "coverage={}",
            body_partial["coverage"]
        );
        assert!(
            body_partial["anomalies"]
                .as_array()
                .unwrap()
                .iter()
                .any(|a| a["kind"] == "PartialCutoutCoverage"),
            "anomalies={}",
            body_partial["anomalies"]
        );

        // 4. Fully covered sightline inside the cutout -> partial_coverage: false, no coverage warning.
        let (st_ok, body_ok) = post_json(
            &app,
            "/api/hosted/raycast",
            serde_json::json!({
                "object_id": "icm-tng300_sub1338052",
                "base_url": icm_base,
                "scale": "ICM",
                "box_size": 8000.0,
                "p0": [20.0, -150.0, 0.0],
                "p1": [20.0, 150.0, 0.0],
                "prefer_local": true
            }),
        )
        .await;
        assert_eq!(st_ok, StatusCode::OK, "body={body_ok}");
        assert_eq!(body_ok["available"], true);
        assert_eq!(body_ok["coverage"]["partial_coverage"], false);
        assert!(
            !body_ok["anomalies"]
                .as_array()
                .unwrap()
                .iter()
                .any(|a| a["kind"] == "PartialCutoutCoverage"),
            "anomalies={}",
            body_ok["anomalies"]
        );
    }

    #[tokio::test]
    async fn hosted_raycast_omitted_base_url_resolves_cgm_shards_icm_and_rejects_unknown_cleanly() {
        let tmp = crate::test_temp::unique_test_dir("cgs-hosted-omit-base-url");
        let state = AppState::new(tmp.join("ui"), tmp.join("cache"));
        let prefix = "https://huggingface.co/datasets/tanmay-starslab/";

        // (a) cgm-m12w (and every catalog CGM shard object) resolves cleanly when base_url is omitted
        let m12w_urls =
            resolve_option_b_candidate_urls(&state, "cgm-m12w", "m12w", None, None, None).unwrap();
        assert_eq!(
            m12w_urls.first(),
            Some(&format!("{prefix}fire2-core-web-0/resolve/main/m12w/gas.cgs1")),
            "{m12w_urls:?}"
        );
        let m12w_unprefixed =
            resolve_option_b_candidate_urls(&state, "m12w", "m12w", None, None, None).unwrap();
        assert_eq!(m12w_unprefixed, m12w_urls);

        // Verify all 519 catalog CGM objects resolve to their expected HF bundle without base_url
        let catalog: Vec<serde_json::Value> = serde_json::from_str(include_str!(
            "../../../ui/src/data/catalog_901.json"
        ))
        .unwrap();
        let mut cgm_checked = 0usize;
        for o in catalog.iter().filter(|o| o["scale"] == "CGM") {
            cgm_checked += 1;
            let (id, raw) = (o["id"].as_str().unwrap(), o["rawId"].as_str().unwrap());
            let urls =
                resolve_option_b_candidate_urls(&state, id, raw, None, None, None).unwrap();
            if raw == "488530" {
                assert_eq!(
                    urls.first(),
                    Some(&format!("{prefix}tng50-sub488530-viz/resolve/main/gas.cgs1")),
                    "{id}: {urls:?}"
                );
            } else {
                let base = o["baseUrl"].as_str().unwrap();
                assert_eq!(urls.first(), Some(&format!("{base}gas.cgs1")), "{id}: {urls:?}");
            }
        }
        assert_eq!(cgm_checked, 519);

        // (b) icm-tngc_h0 & icm-tng300_sub1338052 still resolve cleanly with omitted base_url
        let tngc_urls =
            resolve_option_b_candidate_urls(&state, "icm-tngc_h0", "tngc_h0", None, None, None)
                .unwrap();
        assert_eq!(
            tngc_urls.first(),
            Some(&format!("{prefix}icm-cells-0/resolve/main/tngc_h0/gas.cgs1")),
            "{tngc_urls:?}"
        );
        assert!(
            !tngc_urls.iter().any(|u| u.contains("tng-illustris-z0-web-0")),
            "{tngc_urls:?}"
        );

        let tng300_urls = resolve_option_b_candidate_urls(
            &state,
            "icm-tng300_sub1338052",
            "tng300_sub1338052",
            None,
            None,
            None,
        )
        .unwrap();
        assert_eq!(
            tng300_urls.first(),
            Some(&format!(
                "{prefix}tng-illustris-z0-web-0/resolve/main/tng300_sub1338052/gas.cgs1"
            )),
            "{tng300_urls:?}"
        );
        assert!(
            !tng300_urls.iter().any(|u| u.contains("icm-cells-0")),
            "{tng300_urls:?}"
        );

        // Live HTTP POST /api/hosted/raycast for cgm-m12w with base_url omitted succeeds via mock HF
        let cgs_bytes = Arc::new(make_real_arepo_cgs1_bytes());
        let bytes_route = Arc::clone(&cgs_bytes);
        let mock_hf = Router::new().route(
            "/datasets/tanmay-starslab/fire2-core-web-0/resolve/main/m12w/gas.cgs1",
            get(move || {
                let b = Arc::clone(&bytes_route);
                async move {
                    (
                        StatusCode::OK,
                        [(axum::http::header::CONTENT_TYPE, "application/octet-stream")],
                        (*b).clone(),
                    )
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let srv = tokio::spawn(async move {
            let _ = axum::serve(listener, mock_hf).await;
        });

        let mock_prefix = format!("http://{addr}/datasets/tanmay-starslab/");
        let mut mock_state =
            AppState::new(tmp.join("ui2"), tmp.join("cache2")).with_hosted_raycast_prefix(&mock_prefix);
        mock_state.hosted_http_client = reqwest::Client::new();
        let app = crate::build_router(mock_state);

        let (st_m12w, body_m12w) = post_json(
            &app,
            "/api/hosted/raycast",
            serde_json::json!({
                "object_id": "cgm-m12w",
                "p0": [10.0, -100.0, 0.0],
                "p1": [10.0, 100.0, 0.0],
                "ions": ["HI"]
            }),
        )
        .await;
        assert_eq!(st_m12w, StatusCode::OK, "body={body_m12w}");
        assert_eq!(body_m12w["available"], true);
        assert_eq!(
            body_m12w["bundle_url"],
            format!("{mock_prefix}fire2-core-web-0/resolve/main/m12w/gas.cgs1")
        );

        // (c) Unknown object ID still returns a clean structured 404 error (and invalid ID returns 400)
        let (st_unknown, body_unknown) = post_json(
            &app,
            "/api/hosted/raycast",
            serde_json::json!({
                "object_id": "cgm-unknown_nonexistent_halo",
                "p0": [10.0, -100.0, 0.0],
                "p1": [10.0, 100.0, 0.0]
            }),
        )
        .await;
        assert_eq!(st_unknown, StatusCode::NOT_FOUND, "body={body_unknown}");
        assert_eq!(body_unknown["available"], false);
        assert_eq!(body_unknown["source"], "hosted_option_b_unavailable");
        assert!(
            body_unknown["error"].as_str().is_some_and(|s| !s.is_empty()),
            "body={body_unknown}"
        );
        let checked = body_unknown["checked_urls"].as_array().unwrap();
        assert!(!checked.is_empty());
        assert!(
            checked
                .iter()
                .all(|u| u.as_str().unwrap_or("").starts_with(&mock_prefix)),
            "checked_urls must stay under allowlisted prefix: {checked:?}"
        );

        let (st_bad, body_bad) = post_json(
            &app,
            "/api/hosted/raycast",
            serde_json::json!({
                "object_id": "../evil",
                "p0": [10.0, -100.0, 0.0],
                "p1": [10.0, 100.0, 0.0]
            }),
        )
        .await;
        assert_eq!(st_bad, StatusCode::BAD_REQUEST, "body={body_bad}");
        assert!(body_bad["error"].as_str().is_some_and(|s| !s.is_empty()));

        srv.abort();
    }

    /// All live CC-BY-4.0 3D ISM & MHD bundles (`supernova_explosion_64_t29`,
    /// `supernova_explosion_64_t58`, `turbulence_gravity_cooling_rho4p45_Z1_T100_t49`,
    /// `turbulence_gravity_cooling_rho44p5_Z0p1_T100_t49`,
    /// `turbulence_gravity_cooling_rho0p445_Z1_T1000_t49`,
    /// `wibking_mhd570_solar_circle`, `wibking_hydro1000_solar_circle`,
    /// `cosmicgrain_cg10_z0`, `bundle_dhandha_m57_s1000`, and `bundle_dhandha_s57_s1000`) from
    /// `tanmay-starslab/ism-the-well-web-0` must resolve cleanly (prefixed `ism-`, unprefixed,
    /// and with `scale: "ISM"`), never fall back to the retired `ism-atlas-3d` presets,
    /// and respect explicit custom `base_url` overrides.
    #[test]
    fn every_ism_the_well_bundle_resolves_to_ism_the_well_web_0() {
        let tmp = crate::test_temp::unique_test_dir("cgs-hosted-ism-the-well-resolve");
        let state = AppState::new(tmp.join("ui"), tmp.join("cache"));
        let prefix = "https://huggingface.co/datasets/tanmay-starslab/";
        for raw in [
            "supernova_explosion_64_t29",
            "supernova_explosion_64_t58",
            "turbulence_gravity_cooling_rho4p45_Z1_T100_t49",
            "turbulence_gravity_cooling_rho44p5_Z0p1_T100_t49",
            "turbulence_gravity_cooling_rho0p445_Z1_T1000_t49",
            "wibking_mhd570_solar_circle",
            "wibking_hydro1000_solar_circle",
            "cosmicgrain_cg10_z0",
            "bundle_dhandha_m57_s1000",
            "bundle_dhandha_s57_s1000",
        ] {
            let want = format!("{prefix}ism-the-well-web-0/resolve/main/{raw}/gas.cgs1");
            let prefixed_id = format!("ism-{raw}");

            for (obj_id, scale) in [
                (prefixed_id.as_str(), Some("ISM")),
                (prefixed_id.as_str(), None),
                (raw, Some("ISM")),
                (raw, None),
            ] {
                let urls = resolve_option_b_candidate_urls(&state, obj_id, raw, scale, None, None)
                    .unwrap_or_else(|e| panic!("{obj_id}: {e}"));
                assert_eq!(urls.first(), Some(&want), "{obj_id} ({scale:?}): {urls:?}");
            }

            let custom_base = format!("{prefix}custom-override/resolve/main/{raw}/");
            let custom_urls = resolve_option_b_candidate_urls(
                &state,
                &prefixed_id,
                raw,
                Some("ISM"),
                Some(&custom_base),
                None,
            )
            .unwrap();
            assert_eq!(
                custom_urls.first(),
                Some(&format!("{prefix}custom-override/resolve/main/{raw}/gas.cgs1"))
            );
            assert!(custom_urls.contains(&want));
        }

        // The synthetic presets of ism-atlas-3d were retired from the app: nothing resolves there any more.
        for raw in ["RTML_50pc", "CloudCrush_200pc"] {
            let urls = resolve_option_b_candidate_urls(
                &state,
                &format!("ism-{raw}"),
                raw,
                Some("ISM"),
                None,
                None,
            )
            .unwrap();
            assert!(!urls.iter().any(|u| u.contains("ism-atlas-3d")), "{raw}: {urls:?}");
        }
    }

    /// ISM families hosted outside `ism-the-well-web-0` resolve first to their own repo through the catalog
    /// `baseUrl` (prefixed or unprefixed id, with or without scale); the atlas default repo is only a later fallback.
    /// DREAMS has no cell bundle: its only catalog candidate sits in its own repo (and answers 404).
    #[test]
    fn ism_families_in_other_repos_resolve_to_their_own_repo() {
        let tmp = crate::test_temp::unique_test_dir("cgs-ism-family-repos");
        let state = AppState::new(tmp.join("ui"), tmp.join("cache"));
        let prefix = allowed_hf_prefix(&state);
        for (raw, repo) in [
            ("tigress_r8_4pc_s0240_midplane", "ism-tigress-web-0"),
            ("starforge_m2e4_r10_s0600", "ism-starforge-web-0"),
            ("silcc_s10_ks_rand_s0500", "ism-silcc-web-0"),
            ("fire2_m12i_solar_circle", "ism-fire2-web-0"),
        ] {
            let want = format!("{prefix}{repo}/resolve/main/{raw}/gas.cgs1");
            let prefixed_id = format!("ism-{raw}");
            for (obj_id, scale) in [
                (prefixed_id.as_str(), Some("ISM")),
                (prefixed_id.as_str(), None),
                (raw, Some("ISM")),
                (raw, None),
            ] {
                let urls = resolve_option_b_candidate_urls(&state, obj_id, raw, scale, None, None)
                    .unwrap_or_else(|e| panic!("{obj_id}: {e}"));
                assert_eq!(urls.first(), Some(&want), "{obj_id} ({scale:?}): {urls:?}");
            }
        }
        let raw = "dreams_cdm_sb5_box_0000";
        let urls = resolve_option_b_candidate_urls(&state, &format!("cgm-{raw}"), raw, Some("CGM"), None, None).unwrap();
        assert_eq!(
            urls.first(),
            Some(&format!("{prefix}dreams-cdm-sb5-optb-0/resolve/main/{raw}/gas.cgs1")),
            "{urls:?}"
        );
    }

    #[tokio::test]
    async fn r4_hosted_raycast_rejects_extreme_angles_impact_b_box_size_and_empty_direction() {
        let tmp = crate::test_temp::unique_test_dir("cgs-r4-hosted-raycast-params");
        let app = crate::build_router(AppState::new(tmp.join("ui"), tmp.join("cache")));
        let snap = GasSnapshot::generate_synthetic_cgm(16, 3);

        for bad_body in [
            serde_json::json!({ "object_id": "cgm-488530", "impact_b": -0.01 }),
            serde_json::json!({ "object_id": "cgm-488530", "impact_b": 1.6 }),
            serde_json::json!({ "object_id": "cgm-488530", "impact_b": 100.0 }),
            serde_json::json!({ "object_id": "cgm-488530", "impact_b": 1e20 }),
            serde_json::json!({ "object_id": "cgm-488530", "azimuth_deg": 361.0 }),
            serde_json::json!({ "object_id": "cgm-488530", "azimuth_deg": -361.0 }),
            serde_json::json!({ "object_id": "cgm-488530", "azimuth_deg": 1e20 }),
            serde_json::json!({ "object_id": "cgm-488530", "inclination_deg": 181.0 }),
            serde_json::json!({ "object_id": "cgm-488530", "inclination_deg": -181.0 }),
            serde_json::json!({ "object_id": "cgm-488530", "inclination_deg": 1e20 }),
            serde_json::json!({ "object_id": "cgm-488530", "box_size": 0.0 }),
            serde_json::json!({ "object_id": "cgm-488530", "box_size": -10.0 }),
            serde_json::json!({ "object_id": "cgm-488530", "num_samples": 0 }),
            serde_json::json!({
                "object_id": "cgm-488530",
                "ray": { "origin_kpc": [0.0, 0.0, 0.0], "direction": [0.0, 0.0, 0.0], "length_kpc": 100.0 }
            }),
            serde_json::json!({
                "object_id": "cgm-488530",
                "ray": { "origin_kpc": [0.0, 0.0, 0.0], "direction": [1e-20, 0.0, 0.0], "length_kpc": 100.0 }
            }),
            serde_json::json!({
                "object_id": "cgm-488530",
                "ray": { "origin_kpc": [0.0, 0.0, 0.0], "direction": [1e200, 0.0, 0.0], "length_kpc": 100.0 }
            }),
            serde_json::json!({
                "object_id": "cgm-488530",
                "p0": [1e200, 0.0, 0.0],
                "p1": [-1e200, 0.0, 0.0]
            }),
        ] {
            let (st, body) = post_json(&app, "/api/hosted/raycast", bad_body.clone()).await;
            assert_eq!(st, StatusCode::BAD_REQUEST, "input={bad_body} body={body}");
            assert!(body["error"].as_str().is_some_and(|s| !s.is_empty()), "body={body}");
        }

        // Direct non-finite checks (NaN/Inf cannot appear in strict JSON bodies).
        let base_req: HostedRayCastRequest =
            serde_json::from_value(serde_json::json!({ "object_id": "cgm-488530" })).unwrap();
        for bad_val in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            let mut r = base_req.clone();
            r.impact_b = Some(bad_val);
            assert!(build_hosted_ray_spec(&r, &snap).is_err());
            let mut r = base_req.clone();
            r.azimuth_deg = Some(bad_val);
            assert!(build_hosted_ray_spec(&r, &snap).is_err());
            let mut r = base_req.clone();
            r.inclination_deg = Some(bad_val);
            assert!(build_hosted_ray_spec(&r, &snap).is_err());
            let mut r = base_req.clone();
            r.box_size = Some(bad_val);
            assert!(build_hosted_ray_spec(&r, &snap).is_err());
            let mut r = base_req.clone();
            r.p0 = Some([bad_val, 0.0, 0.0]);
            r.p1 = Some([0.0, 10.0, 0.0]);
            assert!(build_hosted_ray_spec(&r, &snap).is_err());
        }
    }

    #[tokio::test]
    async fn r4_hosted_raycast_rejects_traversal_unknown_object_id_and_ssrf_base_url() {
        let tmp = crate::test_temp::unique_test_dir("cgs-r4-hosted-raycast-ssrf");
        let app = crate::build_router(AppState::new(tmp.join("ui"), tmp.join("cache")));
        let long_id = "a".repeat(129);

        for bad_id in [
            "",
            "   ",
            "cgm-",
            ".",
            "cgm-.",
            "..",
            "cgm-..",
            "%2e%2e",
            "cgm-%2e%2e%2fetc",
            "cgm-488530&x=1",
            "cgm-488530\u{0007}",
            long_id.as_str(),
        ] {
            let (st, body) = post_json(
                &app,
                "/api/hosted/raycast",
                serde_json::json!({ "object_id": bad_id, "prefer_local": true }),
            )
            .await;
            assert_eq!(st, StatusCode::BAD_REQUEST, "object_id={bad_id:?} body={body}");
            assert!(body["error"].as_str().is_some_and(|s| !s.is_empty()));
        }

        for bad_base in [
            "https://evil.example/repo/",
            "http://169.254.169.254/latest/meta-data/",
            "//evil.example/repo/",
            "https://huggingface.co/datasets/tanmay-starslab/../other/",
            "https://huggingface.co/datasets/tanmay-starslab/%2e%2e/other/",
            "https://huggingface.co/datasets/tanmay-starslab/repo?q=1",
            "https://huggingface.co/datasets/tanmay-starslab/repo#frag",
            "https://huggingface.co/datasets/tanmay-starslab/",
            "https://huggingface.co/datasets/tanmay-starslab-evil/repo/",
            "https://huggingface.co/datasets/tanmay-starslab/repo\\..\\evil",
            "../../../etc/passwd",
            "data/gal/../evil",
            "/portals/cgm/../evil",
            "/portals/evil/",
            "/portals/evil/data/",
            "/portals/cgm/%2e%2e/evil",
            "/portals/cgm/data?q=1",
            "/portals/cgm/data#frag",
            "/portals/cgm/data\\..\\evil",
            "/portals/cgm/data evil",
            "/portals/cgm/",
            "/portals/cgm/./data/",
        ] {
            let (st, body) = post_json(
                &app,
                "/api/hosted/raycast",
                serde_json::json!({
                    "object_id": "cgm-488530",
                    "base_url": bad_base,
                    "prefer_local": true
                }),
            )
            .await;
            assert_eq!(st, StatusCode::BAD_REQUEST, "base_url={bad_base:?} body={body}");
            assert!(body["error"].as_str().is_some_and(|s| !s.is_empty()));
        }

        let (st_unknown, body_unknown) = post_json(
            &app,
            "/api/hosted/raycast",
            serde_json::json!({
                "object_id": "cgm-no_such_halo_r4",
                "prefer_local": true
            }),
        )
        .await;
        assert_eq!(st_unknown, StatusCode::NOT_FOUND, "body={body_unknown}");
        assert_eq!(body_unknown["available"], false);
        assert_eq!(body_unknown["source"], "hosted_option_b_unavailable");
    }

    #[tokio::test]
    async fn r4_hosted_raycast_evicts_corrupt_partial_and_synthetic_cached_cgs1() {
        let valid = make_real_arepo_cgs1_bytes();
        let mut synthetic_snap = GasSnapshot::generate_synthetic_cgm(32, 9);
        synthetic_snap.meta.format = SimFormat::Synthetic;
        let synthetic_bytes = synthetic_snap.to_cgs1_bytes().unwrap();

        let cases: Vec<(&str, Vec<u8>)> = vec![
            ("partial", valid[..24].to_vec()),
            ("garbage", b"NOT_A_CGS1_FILE".to_vec()),
            ("empty", Vec::new()),
            ("synthetic", synthetic_bytes),
        ];

        for (label, bytes) in cases {
            let tmp = crate::test_temp::unique_test_dir(&format!("cgs-r4-corrupt-{label}"));
            let cache_dir = tmp.join("cache");
            let cached_file = cache_dir
                .join("hf")
                .join("tng50-sub488530-viz")
                .join("resolve")
                .join("main")
                .join("gas.cgs1");
            std::fs::create_dir_all(cached_file.parent().unwrap()).unwrap();
            std::fs::write(&cached_file, &bytes).unwrap();
            let sidecar = cgs_core::atlas::cache_meta_sidecar_path(&cached_file).unwrap();
            std::fs::write(&sidecar, br#"{"etag":"\"deadbeef\""}"#).unwrap();

            let app = crate::build_router(AppState::new(tmp.join("ui"), cache_dir));
            let (st, body) = post_json(
                &app,
                "/api/hosted/raycast",
                serde_json::json!({
                    "object_id": "cgm-488530",
                    "p0": [20.0, -150.0, 0.0],
                    "p1": [20.0, 150.0, 0.0],
                    "scale": "CGM",
                    "prefer_local": true
                }),
            )
            .await;
            assert_eq!(st, StatusCode::BAD_GATEWAY, "case={label} body={body}");
            assert_eq!(body["available"], false, "case={label} body={body}");
            assert_eq!(body["source"], "hosted_option_b_unavailable");
            assert!(
                body["fallback_reason"]
                    .as_str()
                    .unwrap_or("")
                    .contains("corrupt or invalid"),
                "case={label} body={body}"
            );
            assert!(
                !body["error"]
                    .as_str()
                    .unwrap_or("")
                    .contains("not in local SSD cache"),
                "case={label} should preserve corrupt detail instead of fallback miss: body={body}"
            );
            assert!(!cached_file.exists(), "case={label}: corrupt gas.cgs1 must be evicted");
            assert!(!sidecar.exists(), "case={label}: sidecar must be evicted with corrupt bundle");
        }
    }

    #[tokio::test]
    async fn r4_hosted_raycast_accepts_normalized_local_portal_base_url_hints() {
        let tmp = crate::test_temp::unique_test_dir("cgs-r4-local-portal-hints");
        let cache_dir = tmp.join("cache");
        let cached_488530 = cache_dir
            .join("hf")
            .join("tng50-sub488530-viz")
            .join("resolve")
            .join("main")
            .join("gas.cgs1");
        std::fs::create_dir_all(cached_488530.parent().unwrap()).unwrap();
        std::fs::write(&cached_488530, make_real_arepo_cgs1_bytes()).unwrap();

        let state = AppState::new(tmp.join("ui"), cache_dir);
        let prefix = allowed_hf_prefix(&state);
        for (obj_id, raw_id, scale, portal_base) in [
            ("cgm-488530", "488530", "CGM", "/portals/cgm/data/"),
            ("cgm-342447", "342447", "CGM", "/portals/cgm/data/gal/342447/"),
            ("ism-supernova_explosion_64_t29", "supernova_explosion_64_t29", "ISM", "/portals/ism/data/"),
            ("icm-tngc_h14258311", "tngc_h14258311", "ICM", "/portals/icm/data/"),
            ("icm-tngc_h0", "tngc_h0", "ICM", "/portals/icm/data/gal/tngc_h0/"),
            ("igm-simba100_cosmic_web", "simba100_cosmic_web", "IGM", "/portals/igm/data/"),
        ] {
            let urls = resolve_option_b_candidate_urls(
                &state,
                obj_id,
                raw_id,
                Some(scale),
                Some(portal_base),
                None,
            )
            .unwrap_or_else(|e| panic!("{obj_id} ({portal_base}) failed: {e}"));
            assert!(!urls.is_empty(), "{obj_id} ({portal_base}) resolved empty candidates");
            assert!(
                urls.iter().all(|u| u.starts_with(prefix)),
                "{obj_id} ({portal_base}) leaked non-HF candidate: {urls:?}"
            );
        }

        let app = crate::build_router(state);
        let (st, body) = post_json(
            &app,
            "/api/hosted/raycast",
            serde_json::json!({
                "object_id": "cgm-488530",
                "base_url": "/portals/cgm/data/",
                "scale": "CGM",
                "p0": [20.0, -150.0, 0.0],
                "p1": [20.0, 150.0, 0.0],
                "prefer_local": true
            }),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "body={body}");
        assert_eq!(body["source"], "hosted_option_b", "body={body}");
        assert_eq!(body["synthetic"], false, "body={body}");
    }

    /// Stand-in for huggingface.co: logs the path of every request and answers with `reply(n, path)`
    /// (`n` counts from 0). The state asks it for the same candidates, in the same order, as the
    /// real host is asked for `cgm-488530`.
    async fn hf_stand_in(
        reply: impl Fn(usize, &str) -> Response + Clone + Send + Sync + 'static,
    ) -> (AppState, Arc<Mutex<Vec<String>>>) {
        let log = Arc::new(Mutex::new(Vec::<String>::new()));
        let seen = Arc::clone(&log);
        let app = Router::new().fallback(move |uri: axum::http::Uri| {
            let n = {
                let mut l = seen.lock().unwrap();
                l.push(uri.path().trim_start_matches("/datasets/tanmay-starslab/").to_string());
                l.len() - 1
            };
            let r = reply(n, uri.path());
            async move { r }
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let prefix = format!("http://{}/datasets/tanmay-starslab/", listener.local_addr().unwrap());
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let tmp = crate::test_temp::unique_test_dir("cgs-hf-stand-in");
        let mut state = AppState::new(tmp.join("ui"), tmp.join("cache")).with_hosted_raycast_prefix(&prefix);
        let mut registry = cgs_core::atlas::AtlasRegistry::new();
        for a in &mut registry.atlases {
            a.hf_base_url = a.hf_base_url.replace(HF_ALLOWED_PREFIX, &prefix);
        }
        state.registry = Arc::new(registry);
        state.hosted_http_client =
            crate::routes_hosted::build_hosted_http_client_with_read_timeout(std::time::Duration::from_millis(300));
        (state, log)
    }

    /// The hosted ray of the worked example.
    async fn cast_488530(state: &AppState) -> (StatusCode, serde_json::Value) {
        let app = crate::build_router(state.clone());
        let body = serde_json::json!({ "object_id": "cgm-488530", "p0": [50, 0, -200], "p1": [50, 0, 200], "ions": ["CIV"] });
        post_json(&app, "/api/hosted/raycast", body).await
    }

    /// A reply that announces `bytes` in full, sends the first half and then ends or stalls.
    fn half_reply(bytes: &[u8], stall: bool) -> Response {
        use futures_util::StreamExt;
        let first = futures_util::stream::iter([Ok::<_, std::io::Error>(bytes[..bytes.len() / 2].to_vec())]);
        let body = if stall {
            Body::from_stream(first.chain(futures_util::stream::pending()))
        } else {
            Body::from_stream(first)
        };
        let mut r = body.into_response();
        r.headers_mut().insert("content-length", bytes.len().to_string().parse().unwrap());
        r
    }

    const CELLS_488530: &str = "tng50-sub488530-viz/resolve/main/gas.cgs1";

    #[tokio::test]
    async fn rate_limited_download_asks_once_and_says_how_long_to_wait() {
        let (state, log) = hf_stand_in(|_, _| {
            (StatusCode::TOO_MANY_REQUESTS, [("ratelimit", "\"resolvers\";r=0;t=143")]).into_response()
        })
        .await;
        for _ in 0..2 {
            let (st, body) = cast_488530(&state).await;
            assert_eq!(st, StatusCode::SERVICE_UNAVAILABLE, "{body}");
            let wait = body["retry_after_s"].as_u64().unwrap();
            assert!((130..=143).contains(&wait), "{body}");
            assert!(body["fallback_reason"].as_str().unwrap().ends_with(&format!("Try again in {wait} s.")), "{body}");
            assert!(body["error"].as_str().unwrap().contains(CELLS_488530), "{body}");
            // no burst: neither the other candidates nor the second call reach the host
            assert_eq!(*log.lock().unwrap(), [CELLS_488530]);
        }
    }

    #[tokio::test]
    async fn short_upstream_failure_is_waited_out_on_the_same_file() {
        let bytes = Arc::new(make_real_arepo_cgs1_bytes());
        for mode in ["429", "503", "cut", "stall"] {
            let b = Arc::clone(&bytes);
            let (state, log) = hf_stand_in(move |n, _| match (n, mode) {
                (0, "429") => (StatusCode::TOO_MANY_REQUESTS, [("retry-after", "1")]).into_response(),
                (0, "503") => StatusCode::SERVICE_UNAVAILABLE.into_response(),
                (0, "cut") => half_reply(&b, false),
                (0, "stall") => half_reply(&b, true),
                _ => (*b).clone().into_response(),
            })
            .await;
            let t = std::time::Instant::now();
            let (st, body) = cast_488530(&state).await;
            assert_eq!(st, StatusCode::OK, "{mode}: {body}");
            assert!(t.elapsed().as_secs_f64() >= 1.0, "{mode}: no wait before the second try");
            assert!(body["bundle_url"].as_str().unwrap().ends_with(CELLS_488530), "{mode}: {body}");
            assert_eq!(*log.lock().unwrap(), [CELLS_488530; 2], "{mode}");
        }
    }

    #[tokio::test]
    async fn failed_download_still_uses_a_later_candidate_on_disk_without_waiting() {
        let (state, log) = hf_stand_in(|_, _| StatusCode::INTERNAL_SERVER_ERROR.into_response()).await;
        let file = state.cache.root().join("hf/tng50-mwm31-web-0/resolve/main/488530/gas.cgs1");
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, make_real_arepo_cgs1_bytes()).unwrap();
        let (st, body) = cast_488530(&state).await;
        assert_eq!((st, body["cache_status"].as_str()), (StatusCode::OK, Some("HIT")), "{body}");
        assert_eq!(*log.lock().unwrap(), [CELLS_488530]);
    }

    #[tokio::test]
    async fn refused_series_leaves_the_probe_of_another_download_alone() {
        let (mut state, log) = hf_stand_in(|_, _| StatusCode::OK.into_response()).await;
        state.circuit_breaker = crate::cache::CircuitBreakerRegistry::new(1, std::time::Duration::from_millis(50));
        state.circuit_breaker.record_failure("127.0.0.1");
        tokio::time::sleep(std::time::Duration::from_millis(60)).await;
        let probe = state.circuit_breaker.allow_request("127.0.0.1").expect("half-open probe");
        let (st, body) = cast_488530(&state).await;
        assert_eq!(st, StatusCode::SERVICE_UNAVAILABLE, "{body}");
        assert!(log.lock().unwrap().is_empty());
        probe.record_success();
        assert_eq!(state.circuit_breaker.state("127.0.0.1"), crate::cache::CircuitState::Closed);
    }

    #[tokio::test]
    async fn blocked_redirects_are_not_repeated_and_still_stop_after_three_files() {
        let (state, log) =
            hf_stand_in(|_, _| (StatusCode::FOUND, [("location", "http://127.0.0.1:1/x")]).into_response()).await;
        let (st, body) = cast_488530(&state).await;
        assert_eq!((st, body["retry_after_s"].as_u64()), (StatusCode::SERVICE_UNAVAILABLE, Some(60)), "{body}");
        assert!(body["error"].as_str().unwrap().contains("redirect"), "{body}");
        let asked = log.lock().unwrap().clone();
        assert_eq!(asked.len(), 3, "{asked:?}");
    }

    #[tokio::test]
    async fn lasting_upstream_failure_ends_after_three_tries() {
        let (state, log) = hf_stand_in(|_, _| StatusCode::INTERNAL_SERVER_ERROR.into_response()).await;
        let (st, body) = cast_488530(&state).await;
        assert_eq!((st, body["retry_after_s"].as_u64()), (StatusCode::SERVICE_UNAVAILABLE, Some(5)), "{body}");
        assert_eq!(*log.lock().unwrap(), [CELLS_488530; 3]);
        // one failed download is one failure, so other files can still be asked for
        assert_eq!(state.circuit_breaker.open_for("127.0.0.1"), None);
    }
}
