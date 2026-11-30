//! IllustrisTNG Synthetic Absorption Line Spectral Almanac (SALSA / `temet`)
//! Server API Routes, Authenticated Fetcher, Local HDF5 Bridge & Atomic Write-Through Cache.
//!
//! Endpoints mounted under `/api/tng/spectra/*`:
//! - `GET  /api/tng/spectra/catalog` — Full static SALSA registry & supported modes.
//! - `GET  /api/tng/spectra/files` — List available SALSA HDF5 files (TNG API + local cache).
//! - `POST /api/tng/spectra/fetch` — Fetch single spectrum (`index`, `random`, or nearest sightline)
//!   with atomic write-through disk cache.
//! - `POST /api/tng/spectra/sightlines` — Sightline geometry & precomputed line metrics for a cutout/halo
//!   (O(1) 4x4 tiled `n1000d2-fullbox` or local HDF5 random grids).
//! - `POST /api/tng/spectra/load-local` — Inspect, match, or extract from a local SALSA HDF5 file
//!   via `scripts/tng_spectra_bridge.py` in `spawn_blocking`.
//! - `GET  /api/tng/spectra/cache` — Inspect cached SALSA spectra and HDF5 files on disk.
//!
//! Security & Reliability Invariants:
//! - User's TNG API key (`x-tng-api-key` or `api-key` header, or `TNG_API_KEY` env) is NEVER
//!   logged, persisted to disk, or echoed in error messages.
//! - Redirects are followed manually (up to 5 hops) only to allowlisted hosts (`*.tng-project.org`,
//!   `*.mpcdf.mpg.de`, or loopback in tests). `api-key` is NEVER sent to non-`tng-project.org`
//!   hosts or signed-token redirects.
//! - Outbound JSON responses are stream-capped at 16 MiB and bounded by `request_timeout`.
//! - All blocking filesystem and Python HDF5 bridge subprocess work runs in `tokio::task::spawn_blocking`.
//! - Every numeric float in API responses is strictly verified finite (no NaN/Inf).

use axum::{
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::io::temet_spectra::{
    build_abs_spectra_api_path, build_abs_spectra_filename, match_uniform_fullbox_rays,
    parse_salsa_filename, parse_temet_spectrum_json, salsa_epoch_by_redshift,
    salsa_epoch_by_tng_snapshot, salsa_instrument_spec, salsa_ion_spec, salsa_registry_catalog,
    salsa_sightline_config_spec, salsa_simulation_spec, temet_payload_to_ion_spectra,
    temet_ray_to_cutout_rayspec, CutoutRayGeometry, ParsedSalsaFilename, SalsaEpochSpec,
    SalsaInstrumentSpec, SalsaIntegralFieldSpec, SalsaIonSpec, SalsaSightlineConfigSpec,
    SalsaSimulationSpec, TemetConvertedLine, SALSA_FULLBOX_TILES_PER_DIM, TNG_LITTLE_H,
};
use cgs_core::ENGINE_VERSION;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, UNIX_EPOCH};

use crate::tng_api::{redact_secret, sanitize_api_key, TngApiConfig};
use crate::{resolve_python_executable, AppState};

/// Maximum allowed upstream JSON response size (16 MiB stream cap).
pub const MAX_SPECTRUM_JSON_BYTES: usize = 16 * 1024 * 1024;
const MAX_REDIRECT_HOPS: usize = 5;
const MAX_SIGHTLINES_LIMIT: usize = 512;
const DEFAULT_SIGHTLINES_LIMIT: usize = 32;
const DEFAULT_MAX_B_KPC: f64 = 250.0;
const DEFAULT_CUTOUT_HALF_KPC: f64 = 250.0;
const X_TNG_API_KEY_HEADER: &str = "x-tng-api-key";
const RAW_API_KEY_HEADER: &str = "api-key";

static SPECTRA_TMP_COUNTER: AtomicU64 = AtomicU64::new(1);

// ============================================================================
// 1. Public API Request & Response Types
// ============================================================================

/// Full static IllustrisTNG SALSA catalog returned by `GET /api/tng/spectra/catalog`.
#[derive(Debug, Clone, Serialize)]
pub struct TngSpectraCatalog {
    pub simulations: Vec<SalsaSimulationSpec>,
    pub redshifts: Vec<SalsaEpochSpec>,
    pub instruments: Vec<SalsaInstrumentSpec>,
    pub ions: Vec<SalsaIonSpec>,
    pub sightline_configs: Vec<SalsaSightlineConfigSpec>,
    pub integral_fields: Vec<SalsaIntegralFieldSpec>,
    pub supported_modes: Vec<&'static str>,
    pub has_server_key: bool,
    pub api_base: String,
}

/// Query parameters for `GET /api/tng/spectra/files`.
#[derive(Debug, Clone, Deserialize, Default)]
pub struct TngSpectraFilesQuery {
    pub sim: String,
    pub snap: Option<u32>,
    pub redshift: Option<f64>,
    pub z_tag: Option<String>,
    pub config: Option<String>,
    pub instrument: Option<String>,
    pub ion: Option<String>,
    #[serde(default)]
    pub include_integrals: bool,
    /// `"auto"` (default: query TNG API + annotate local cache), `"remote"`, or `"cache"`.
    pub source: Option<String>,
}

/// One discovered SALSA HDF5 file entry in `GET /api/tng/spectra/files`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TngSpectraFileEntry {
    pub filename: String,
    pub sim: String,
    pub z_tag: String,
    pub redshift: f64,
    pub snapshot: Option<u32>,
    pub config: String,
    pub instrument: String,
    pub ion: String,
    pub ext: String,
    pub is_integral: bool,
    pub url: Option<String>,
    pub size_bytes: Option<u64>,
    pub cached_locally: bool,
    pub local_path: Option<String>,
}

/// Response payload for `GET /api/tng/spectra/files`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TngSpectraFilesResponse {
    pub sim: String,
    pub source: String,
    pub total_files: usize,
    pub files: Vec<TngSpectraFileEntry>,
}

/// Sightline index selector for `POST /api/tng/spectra/fetch`.
#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
pub enum SpectrumIndexSelector {
    Number(usize),
    Keyword(String),
}

/// Request body for `POST /api/tng/spectra/fetch`.
#[derive(Debug, Clone, Deserialize)]
pub struct TngSpectraFetchRequest {
    pub sim: String,
    pub snap: Option<u32>,
    pub redshift: Option<f64>,
    pub z_tag: Option<String>,
    pub config: Option<String>,
    pub instrument: Option<String>,
    pub ion: String,
    /// Sightline index (`42`), `"random"`, `"nearest"`, or `null` (uses nearest if `subhalo_pos_ckpc_h` set).
    pub index: Option<SpectrumIndexSelector>,
    /// Optional subhalo position `[x, y, z]` in `ckpc/h` for nearest-sightline matching and cutout geometry.
    pub subhalo_pos_ckpc_h: Option<[f64; 3]>,
    pub box_size_ckpc_h: Option<f64>,
    pub little_h: Option<f64>,
    pub max_b_kpc: Option<f64>,
    pub cutout_half_extent_kpc: Option<f64>,
    /// Optional local SALSA HDF5 file path; bypasses TNG API and extracts via Python bridge.
    pub local_path: Option<String>,
    #[serde(default)]
    pub bypass_cache: bool,
}

/// Physical unit documentation embedded in `TngSpectrumPayload`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TngSpectrumUnits {
    pub wave: String,
    pub velocity: String,
    pub flux: String,
    pub tau: String,
    pub ew: String,
    pub column_density: String,
    pub dv90: String,
    pub ray_pos: String,
    pub b_kpc: String,
}

impl Default for TngSpectrumUnits {
    fn default() -> Self {
        Self {
            wave: "Angstrom (observed vacuum)".to_string(),
            velocity: "km/s".to_string(),
            flux: "normalized (continuum=1)".to_string(),
            tau: "dimensionless".to_string(),
            ew: "Angstrom (rest-frame)".to_string(),
            column_density: "log10(cm^-2)".to_string(),
            dv90: "km/s".to_string(),
            ray_pos: "ckpc/h".to_string(),
            b_kpc: "kpc (physical)".to_string(),
        }
    }
}

/// Normalized single-spectrum payload returned by `POST /api/tng/spectra/fetch`
/// and `POST /api/tng/spectra/load-local` (`action = "extract"`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TngSpectrumPayload {
    pub source: String,
    pub cache_hit: bool,
    pub cache_path: Option<String>,
    pub sim: String,
    pub snapshot: Option<u32>,
    pub redshift: f64,
    pub z_tag: String,
    pub config: String,
    pub instrument: String,
    pub ion: String,
    pub ray_index: Option<usize>,
    pub count: Option<usize>,
    pub wave_obs_a: Vec<f64>,
    pub flux: Vec<f64>,
    pub lines: Vec<TemetConvertedLine>,
    pub ray_pos_ckpc_h: Option<[f64; 3]>,
    pub ray_dir: Option<[f64; 3]>,
    pub ray_total_dl_ckpc_h: Option<f64>,
    pub cutout_geometry: Option<CutoutRayGeometry>,
    pub units: TngSpectrumUnits,
}

/// Request body for `POST /api/tng/spectra/sightlines`.
#[derive(Debug, Clone, Deserialize)]
pub struct TngSpectraSightlinesRequest {
    pub sim: String,
    pub snap: Option<u32>,
    pub redshift: Option<f64>,
    pub z_tag: Option<String>,
    pub config: Option<String>,
    pub instrument: Option<String>,
    pub ion: Option<String>,
    pub subhalo_pos_ckpc_h: [f64; 3],
    pub box_size_ckpc_h: Option<f64>,
    pub little_h: Option<f64>,
    pub max_b_kpc: Option<f64>,
    pub limit: Option<usize>,
    pub cutout_half_extent_kpc: Option<f64>,
    /// Optional local SALSA HDF5 file (required for random grids `n50d2-rndzoomhalos` / `n2000d2-rndfullbox`).
    pub local_path: Option<String>,
}

/// Precomputed per-line summary attached to a sightline match (when available from HDF5 or cache).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SightlineLineMetrics {
    pub ew_obs_a: Option<f64>,
    pub ew_rest_a: Option<f64>,
    pub n_cm2: Option<f64>,
    pub log10_n_cm2: Option<f64>,
    pub v90_kms: Option<f64>,
}

/// One matched sightline in `POST /api/tng/spectra/sightlines`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TngSightlineEntry {
    pub ray_index: usize,
    pub b_kpc: f64,
    pub azimuth_deg: f64,
    pub ray_pos_ckpc_h: [f64; 3],
    pub cutout_geometry: CutoutRayGeometry,
    pub cached: bool,
    pub lines: BTreeMap<String, SightlineLineMetrics>,
}

/// Response payload for `POST /api/tng/spectra/sightlines`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TngSpectraSightlinesResponse {
    pub sim: String,
    pub snapshot: Option<u32>,
    pub redshift: f64,
    pub z_tag: String,
    pub config: String,
    pub matching_mode: String,
    pub box_size_ckpc_h: f64,
    pub little_h: f64,
    pub subhalo_pos_ckpc_h: [f64; 3],
    pub max_b_kpc: f64,
    pub total_matched: usize,
    pub sightlines: Vec<TngSightlineEntry>,
}

/// Request body for `POST /api/tng/spectra/load-local`.
#[derive(Debug, Clone, Deserialize)]
pub struct TngSpectraLoadLocalRequest {
    pub path: String,
    /// `"inspect"`, `"extract"`, or `"match_subhalo"`.
    /// Defaults to `"extract"` if `index` is set, `"match_subhalo"` if `subhalo_pos_ckpc_h` is set,
    /// otherwise `"inspect"`.
    pub action: Option<String>,
    pub index: Option<usize>,
    pub subhalo_pos_ckpc_h: Option<[f64; 3]>,
    pub box_size_ckpc_h: Option<f64>,
    pub little_h: Option<f64>,
    pub max_b_kpc: Option<f64>,
    pub limit: Option<usize>,
    pub cutout_half_extent_kpc: Option<f64>,
}

/// One cached single-spectrum JSON entry in `GET /api/tng/spectra/cache`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CachedTngSpectrumEntry {
    pub sim: String,
    pub snap: Option<u32>,
    pub config: String,
    pub instrument: String,
    pub ion: String,
    pub ray_index: usize,
    pub size_bytes: u64,
    pub modified_unix_s: u64,
    pub path: String,
}

/// One cached SALSA HDF5 archive in `GET /api/tng/spectra/cache`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CachedTngHdf5Entry {
    pub filename: String,
    pub parsed: Option<ParsedSalsaFilename>,
    pub size_bytes: u64,
    pub modified_unix_s: u64,
    pub path: String,
}

/// Response payload for `GET /api/tng/spectra/cache`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TngSpectraCacheResponse {
    pub cache_dir: String,
    pub total_files: usize,
    pub total_bytes: u64,
    pub spectra_entries: Vec<CachedTngSpectrumEntry>,
    pub hdf5_files: Vec<CachedTngHdf5Entry>,
}

// ============================================================================
// 2. Internal Error Type & Validation Helpers
// ============================================================================

pub struct ApiError {
    status: StatusCode,
    message: String,
}

impl ApiError {
    fn new(status: StatusCode, message: impl Into<String>) -> Self {
        Self {
            status,
            message: message.into(),
        }
    }

    fn bad_request(msg: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, msg)
    }

    fn unauthorized(msg: impl Into<String>) -> Self {
        Self::new(StatusCode::UNAUTHORIZED, msg)
    }

    fn not_found(msg: impl Into<String>) -> Self {
        Self::new(StatusCode::NOT_FOUND, msg)
    }

    fn bad_gateway(msg: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_GATEWAY, msg)
    }

    fn internal(msg: impl Into<String>) -> Self {
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, msg)
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.status, Json(json!({ "error": self.message }))).into_response()
    }
}

fn header_utf8(headers: &HeaderMap, name: &str) -> Option<String> {
    headers
        .get(name)
        .and_then(|v| std::str::from_utf8(v.as_bytes()).ok())
        .map(|s| s.to_string())
}

/// Resolve the user's TNG API key from `x-tng-api-key`, `api-key`, or `TngApiConfig.server_api_key`.
/// Never logs or persists the returned key.
fn resolve_tng_api_key(headers: &HeaderMap, cfg: &TngApiConfig) -> Option<String> {
    if let Some(raw) = header_utf8(headers, X_TNG_API_KEY_HEADER) {
        if let Some(clean) = sanitize_api_key(&raw) {
            return Some(clean);
        }
    }
    if let Some(raw) = header_utf8(headers, RAW_API_KEY_HEADER) {
        if let Some(clean) = sanitize_api_key(&raw) {
            return Some(clean);
        }
    }
    cfg.server_api_key.clone()
}

fn validate_safe_token(value: &str, field: &str, allow_dot: bool) -> Result<String, ApiError> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.len() > 64 {
        return Err(ApiError::bad_request(format!(
            "Invalid `{field}`: must be 1..=64 characters"
        )));
    }
    if trimmed.contains("..") {
        return Err(ApiError::bad_request(format!(
            "Invalid `{field}`: path traversal is not allowed"
        )));
    }
    let ok = trimmed.bytes().all(|b| {
        b.is_ascii_alphanumeric() || b == b'-' || (allow_dot && b == b'.')
    });
    if !ok {
        return Err(ApiError::bad_request(format!(
            "Invalid `{field}`: contains disallowed characters"
        )));
    }
    Ok(trimmed.to_string())
}

fn validate_vec3_finite(v: [f64; 3], field: &str) -> Result<[f64; 3], ApiError> {
    if v.iter().all(|x| x.is_finite()) {
        Ok(v)
    } else {
        Err(ApiError::bad_request(format!(
            "`{field}` coordinates must all be finite numbers"
        )))
    }
}

fn resolve_epoch(
    snap: Option<u32>,
    redshift: Option<f64>,
    z_tag: Option<&str>,
) -> Result<(Option<u32>, f64, String), ApiError> {
    if let Some(s) = snap {
        if let Some(ep) = salsa_epoch_by_tng_snapshot(s) {
            return Ok((Some(ep.tng_snapshot), ep.redshift, ep.z_tag.to_string()));
        }
        if let Some(z) = redshift {
            if !z.is_finite() || z < 0.0 {
                return Err(ApiError::bad_request("`redshift` must be finite and >= 0"));
            }
            let tag = z_tag
                .map(|t| validate_safe_token(t, "z_tag", true))
                .transpose()?
                .unwrap_or_else(|| format!("{z:.1}"));
            return Ok((Some(s), z, tag));
        }
        return Err(ApiError::bad_request(format!(
            "Snapshot {s} is not a standard SALSA epoch; provide `redshift` explicitly or use one of the 14 published SALSA snapshots"
        )));
    }

    if let Some(z) = redshift {
        if !z.is_finite() || z < 0.0 {
            return Err(ApiError::bad_request("`redshift` must be finite and >= 0"));
        }
        if let Some(ep) = salsa_epoch_by_redshift(z) {
            return Ok((Some(ep.tng_snapshot), ep.redshift, ep.z_tag.to_string()));
        }
        let tag = z_tag
            .map(|t| validate_safe_token(t, "z_tag", true))
            .transpose()?
            .unwrap_or_else(|| format!("{z:.1}"));
        return Ok((None, z, tag));
    }

    if let Some(raw_tag) = z_tag {
        let tag = validate_safe_token(raw_tag, "z_tag", true)?;
        let z: f64 = tag
            .parse()
            .map_err(|_| ApiError::bad_request(format!("Invalid `z_tag`: {tag}")))?;
        if !z.is_finite() || z < 0.0 {
            return Err(ApiError::bad_request("`z_tag` must parse to a finite non-negative redshift"));
        }
        if let Some(ep) = salsa_epoch_by_redshift(z) {
            return Ok((Some(ep.tng_snapshot), ep.redshift, ep.z_tag.to_string()));
        }
        return Ok((None, z, tag));
    }

    // Default to z = 0.0 (snapshot 99)
    Ok((Some(99), 0.0, "0.0".to_string()))
}

fn resolve_sim_name(sim: &str) -> Result<String, ApiError> {
    let clean = validate_safe_token(sim, "sim", false)?;
    if let Some(spec) = salsa_simulation_spec(&clean) {
        return Ok(spec.name.to_string());
    }
    Ok(clean)
}

fn resolve_config_name(sim: &str, config: Option<&str>) -> Result<String, ApiError> {
    if let Some(raw) = config {
        let clean = validate_safe_token(raw, "config", false)?;
        if let Some(spec) = salsa_sightline_config_spec(&clean) {
            return Ok(spec.key.to_string());
        }
        return Ok(clean);
    }
    if let Some(sim_spec) = salsa_simulation_spec(sim) {
        if let Some(first) = sim_spec.sightline_configs.first() {
            return Ok((*first).to_string());
        }
    }
    Ok("n1000d2-fullbox".to_string())
}

fn resolve_instrument_name(instrument: Option<&str>) -> Result<String, ApiError> {
    let Some(raw) = instrument else {
        return Ok("idealized".to_string());
    };
    let clean = validate_safe_token(raw, "instrument", false)?;
    if let Some(spec) = salsa_instrument_spec(&clean) {
        return Ok(spec.key.to_string());
    }
    Ok(clean)
}

fn resolve_ion_name(ion: &str) -> Result<String, ApiError> {
    let clean = validate_safe_token(ion, "ion", false)?;
    if let Some(spec) = salsa_ion_spec(&clean) {
        return Ok(spec.key.to_string());
    }
    Ok(clean)
}

fn resolve_box_and_h(
    sim: &str,
    box_size_ckpc_h: Option<f64>,
    little_h: Option<f64>,
) -> Result<(f64, f64), ApiError> {
    let sim_spec = salsa_simulation_spec(sim);
    let box_size = match box_size_ckpc_h {
        Some(v) if v.is_finite() && v > 0.0 => v,
        Some(_) => {
            return Err(ApiError::bad_request(
                "`box_size_ckpc_h` must be finite and > 0",
            ))
        }
        None => sim_spec.map(|s| s.box_size_ckpc_h).unwrap_or(35_000.0),
    };
    let h = match little_h {
        Some(v) if v.is_finite() && v > 0.0 => v,
        Some(_) => return Err(ApiError::bad_request("`little_h` must be finite and > 0")),
        None => sim_spec.map(|s| s.little_h).unwrap_or(TNG_LITTLE_H),
    };
    Ok((box_size, h))
}

// ============================================================================
// 3. Strict Finite-Float Validation (No NaN/Inf in JSON)
// ============================================================================

fn check_slice_finite(vals: &[f64], label: &str) -> Result<(), String> {
    if vals.iter().all(|v| v.is_finite()) {
        Ok(())
    } else {
        Err(format!("Non-finite float detected in `{label}`"))
    }
}

fn check_cutout_geom_finite(geom: &CutoutRayGeometry) -> Result<(), String> {
    if !geom.b_kpc.is_finite()
        || !geom.azimuth_deg.is_finite()
        || !geom.full_ray_length_kpc.is_finite()
        || !geom.p0_kpc.iter().all(|v| v.is_finite())
        || !geom.p1_kpc.iter().all(|v| v.is_finite())
        || !geom.ray_spec.origin_kpc.iter().all(|v| v.is_finite())
        || !geom.ray_spec.direction.iter().all(|v| v.is_finite())
        || !geom.ray_spec.length_kpc.is_finite()
    {
        return Err("Non-finite float detected in `cutout_geometry`".to_string());
    }
    Ok(())
}

fn validate_spectrum_payload_finite(payload: &TngSpectrumPayload) -> Result<(), String> {
    if !payload.redshift.is_finite() {
        return Err("Non-finite `redshift`".to_string());
    }
    check_slice_finite(&payload.wave_obs_a, "wave_obs_a")?;
    check_slice_finite(&payload.flux, "flux")?;
    if let Some(pos) = payload.ray_pos_ckpc_h {
        check_slice_finite(&pos, "ray_pos_ckpc_h")?;
    }
    if let Some(dir) = payload.ray_dir {
        check_slice_finite(&dir, "ray_dir")?;
    }
    if let Some(dl) = payload.ray_total_dl_ckpc_h {
        if !dl.is_finite() {
            return Err("Non-finite `ray_total_dl_ckpc_h`".to_string());
        }
    }
    if let Some(geom) = &payload.cutout_geometry {
        check_cutout_geom_finite(geom)?;
    }
    for line in &payload.lines {
        if !line.lambda0_a.is_finite()
            || !line.ew_rest_a.is_finite()
            || !line.log10_n_cm2.is_finite()
            || !line.dv90_kms.is_finite()
            || !line.v_centroid_kms.is_finite()
        {
            return Err(format!(
                "Non-finite scalar metric in line `{}`",
                line.line_name
            ));
        }
        check_slice_finite(&line.velocity_kms, "line.velocity_kms")?;
        check_slice_finite(&line.tau, "line.tau")?;
        check_slice_finite(&line.flux_true, "line.flux_true")?;
        check_slice_finite(&line.flux_lsf, "line.flux_lsf")?;
        if let Some(spec) = &line.ion_spectrum {
            check_slice_finite(&spec.velocity_kms, "ion_spectrum.velocity_kms")?;
            check_slice_finite(&spec.tau, "ion_spectrum.tau")?;
            check_slice_finite(&spec.flux_true, "ion_spectrum.flux_true")?;
            check_slice_finite(&spec.flux_lsf, "ion_spectrum.flux_lsf")?;
            if !spec.ew_angstrom.is_finite()
                || !spec.log10_n_cm2.is_finite()
                || !spec.v_centroid_kms.is_finite()
                || !spec.dv90_kms.is_finite()
            {
                return Err(format!(
                    "Non-finite scalar in `ion_spectrum` for `{}`",
                    line.line_name
                ));
            }
        }
    }
    Ok(())
}

fn validate_sightlines_response_finite(resp: &TngSpectraSightlinesResponse) -> Result<(), String> {
    if !resp.redshift.is_finite()
        || !resp.box_size_ckpc_h.is_finite()
        || !resp.little_h.is_finite()
        || !resp.max_b_kpc.is_finite()
        || !resp.subhalo_pos_ckpc_h.iter().all(|v| v.is_finite())
    {
        return Err("Non-finite float in sightlines header".to_string());
    }
    for s in &resp.sightlines {
        if !s.b_kpc.is_finite()
            || !s.azimuth_deg.is_finite()
            || !s.ray_pos_ckpc_h.iter().all(|v| v.is_finite())
        {
            return Err(format!("Non-finite float in sightline {}", s.ray_index));
        }
        check_cutout_geom_finite(&s.cutout_geometry)?;
        for m in s.lines.values() {
            for v in [m.ew_obs_a, m.ew_rest_a, m.n_cm2, m.log10_n_cm2, m.v90_kms]
                .into_iter()
                .flatten()
            {
                if !v.is_finite() {
                    return Err(format!("Non-finite line metric in sightline {}", s.ray_index));
                }
            }
        }
    }
    Ok(())
}

// ============================================================================
// 4. Write-Through Disk Cache Helpers (Atomic Temp + Rename, Blocking-Safe)
// ============================================================================

/// Root directory for cached TNG SALSA spectra (`<cache_root>/tng-spectra`).
pub fn tng_spectra_cache_dir(state: &AppState) -> PathBuf {
    state.cache.root().join("tng-spectra")
}

/// Deterministic cache path keyed by `(sim, snap, config, instrument, ion, index)`.
#[allow(clippy::too_many_arguments)]
pub fn spectrum_cache_path(
    cache_root: &Path,
    sim: &str,
    snap: Option<u32>,
    z_tag: &str,
    config: &str,
    instrument: &str,
    ion: &str,
    index: usize,
) -> PathBuf {
    let epoch_dir = match snap {
        Some(s) => format!("snap_{s:03}"),
        None => format!("z_{z_tag}"),
    };
    cache_root
        .join(sim)
        .join(epoch_dir)
        .join(config)
        .join(instrument)
        .join(ion)
        .join(format!("spec_{index}.json"))
}

fn read_cached_spectrum_blocking(path: &Path) -> Option<TngSpectrumPayload> {
    let raw = std::fs::read_to_string(path).ok()?;
    let mut payload: TngSpectrumPayload = serde_json::from_str(&raw).ok()?;
    validate_spectrum_payload_finite(&payload).ok()?;
    payload.source = "disk_cache".to_string();
    payload.cache_hit = true;
    payload.cache_path = Some(path.display().to_string());
    Some(payload)
}

fn write_cached_spectrum_atomic_blocking(
    path: &Path,
    payload: &TngSpectrumPayload,
) -> Result<(), String> {
    use std::io::Write;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create TNG spectra cache directory: {e}"))?;
    }
    let json_bytes = serde_json::to_vec(payload)
        .map_err(|e| format!("Failed to serialize TNG spectrum payload for cache: {e}"))?;

    let seq = SPECTRA_TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let fname = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("spec.json");
    let tmp_path = path.with_file_name(format!(".{fname}.{}.{seq}.tmp", std::process::id()));

    let mut file = std::fs::File::create(&tmp_path)
        .map_err(|e| format!("Failed creating cache temp file: {e}"))?;
    if let Err(e) = file.write_all(&json_bytes).and_then(|()| file.sync_all()) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(format!("Failed writing cache temp file: {e}"));
    }
    drop(file);

    if let Err(e) = std::fs::rename(&tmp_path, path) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(format!("Failed committing cache file atomically: {e}"));
    }
    Ok(())
}

fn scan_spectra_cache_blocking(cache_dir: &Path) -> TngSpectraCacheResponse {
    let mut spectra_entries = Vec::new();
    let mut hdf5_files = Vec::new();
    let mut total_bytes: u64 = 0;

    fn walk(
        root: &Path,
        dir: &Path,
        spectra_entries: &mut Vec<CachedTngSpectrumEntry>,
        hdf5_files: &mut Vec<CachedTngHdf5Entry>,
        total_bytes: &mut u64,
    ) {
        let Ok(rd) = std::fs::read_dir(dir) else {
            return;
        };
        for entry in rd.flatten() {
            let path = entry.path();
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            if meta.is_dir() {
                walk(root, &path, spectra_entries, hdf5_files, total_bytes);
                continue;
            }
            if !meta.is_file() {
                continue;
            }
            let Some(fname) = path.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            if fname.starts_with('.') && fname.ends_with(".tmp") {
                continue;
            }
            let size = meta.len();
            let modified_unix_s = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);

            let lower = fname.to_ascii_lowercase();
            if lower.ends_with(".hdf5") || lower.ends_with(".h5") {
                *total_bytes = total_bytes.saturating_add(size);
                hdf5_files.push(CachedTngHdf5Entry {
                    filename: fname.to_string(),
                    parsed: parse_salsa_filename(fname),
                    size_bytes: size,
                    modified_unix_s,
                    path: path.display().to_string(),
                });
            } else if lower.ends_with(".json") && fname.starts_with("spec_") {
                if let Ok(rel) = path.strip_prefix(root) {
                    let comps: Vec<&str> = rel
                        .components()
                        .filter_map(|c| c.as_os_str().to_str())
                        .collect();
                    // Expected layout: {sim}/{snap_NNN|z_X.Y}/{config}/{instrument}/{ion}/spec_{index}.json
                    if comps.len() == 6 {
                        let idx_str = fname
                            .trim_start_matches("spec_")
                            .trim_end_matches(".json");
                        if let Ok(ray_index) = idx_str.parse::<usize>() {
                            let snap = comps[1]
                                .strip_prefix("snap_")
                                .and_then(|s| s.parse::<u32>().ok());
                            *total_bytes = total_bytes.saturating_add(size);
                            spectra_entries.push(CachedTngSpectrumEntry {
                                sim: comps[0].to_string(),
                                snap,
                                config: comps[2].to_string(),
                                instrument: comps[3].to_string(),
                                ion: comps[4].to_string(),
                                ray_index,
                                size_bytes: size,
                                modified_unix_s,
                                path: path.display().to_string(),
                            });
                        }
                    }
                }
            }
        }
    }

    if cache_dir.exists() {
        walk(
            cache_dir,
            cache_dir,
            &mut spectra_entries,
            &mut hdf5_files,
            &mut total_bytes,
        );
    }

    spectra_entries.sort_by(|a, b| {
        a.sim
            .cmp(&b.sim)
            .then_with(|| a.snap.cmp(&b.snap))
            .then_with(|| a.config.cmp(&b.config))
            .then_with(|| a.instrument.cmp(&b.instrument))
            .then_with(|| a.ion.cmp(&b.ion))
            .then_with(|| a.ray_index.cmp(&b.ray_index))
    });
    hdf5_files.sort_by(|a, b| a.filename.cmp(&b.filename));

    let total_files = spectra_entries.len() + hdf5_files.len();
    TngSpectraCacheResponse {
        cache_dir: cache_dir.display().to_string(),
        total_files,
        total_bytes,
        spectra_entries,
        hdf5_files,
    }
}

// ============================================================================
// 5. Outbound HTTP Client (Allowlisted Hosts, Safe Redirects, 16 MiB Stream Cap)
// ============================================================================

fn is_loopback_host(host_lower: &str) -> bool {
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
    let ah = a.host_str().map(|h| h.to_ascii_lowercase());
    let bh = b.host_str().map(|h| h.to_ascii_lowercase());
    a.scheme() == b.scheme()
        && ah.is_some()
        && ah == bh
        && a.port_or_known_default() == b.port_or_known_default()
}

fn url_has_signed_token(url: &reqwest::Url) -> bool {
    url.query_pairs()
        .any(|(k, v)| k.eq_ignore_ascii_case("token") && !v.is_empty())
}

fn validate_redirect_target(
    current: &reqwest::Url,
    location: &str,
    allowed_base: &reqwest::Url,
) -> Result<reqwest::Url, ApiError> {
    let trimmed = location.trim();
    if trimmed.is_empty() || trimmed.bytes().any(|b| b.is_ascii_control()) {
        return Err(ApiError::bad_gateway(
            "Upstream returned an invalid redirect Location header",
        ));
    }
    let next = current
        .join(trimmed)
        .map_err(|_| ApiError::bad_gateway("Upstream returned an unparseable redirect URL"))?;
    let host = next
        .host_str()
        .ok_or_else(|| ApiError::bad_gateway("Redirect target missing host"))?
        .to_ascii_lowercase();

    let same_origin = is_same_origin(&next, allowed_base);
    let official_https = next.scheme() == "https" && is_tng_official_host(&host);
    let both_loopback = allowed_base
        .host_str()
        .is_some_and(|h| is_loopback_host(&h.to_ascii_lowercase()))
        && is_loopback_host(&host)
        && (next.scheme() == "http" || next.scheme() == "https");

    if !same_origin && !official_https && !both_loopback {
        return Err(ApiError::bad_gateway(
            "Refused redirect to non-allowlisted upstream host",
        ));
    }
    Ok(next)
}

fn build_no_redirect_client(timeout: Duration) -> Result<reqwest::Client, ApiError> {
    reqwest::Client::builder()
        .user_agent(format!("cosmic-gas-studio/{ENGINE_VERSION}"))
        .redirect(reqwest::redirect::Policy::none())
        .timeout(timeout)
        .build()
        .map_err(|e| ApiError::internal(format!("Failed to build HTTP client: {e}")))
}

/// Perform an authenticated GET to the TNG Web API with manual allowlisted redirect
/// handling, strict `api-key` stripping on cross-host/signed redirects, and a hard
/// `max_bytes` streaming body cap.
async fn fetch_tng_json_capped(
    cfg: &TngApiConfig,
    relative_path: &str,
    api_key: Option<&str>,
    max_bytes: usize,
) -> Result<String, ApiError> {
    let base = cfg.api_base.trim_end_matches('/');
    let allowed_base = reqwest::Url::parse(base)
        .map_err(|_| ApiError::internal("Invalid configured TNG API base URL"))?;

    // `relative_path` may start with `/api/...` while `api_base` already ends in `/api`.
    let rel = if base.ends_with("/api") {
        relative_path.strip_prefix("/api").unwrap_or(relative_path)
    } else {
        relative_path
    };
    let initial_url = format!("{base}{}", if rel.starts_with('/') { rel.to_string() } else { format!("/{rel}") });
    let mut current = reqwest::Url::parse(&initial_url)
        .map_err(|_| ApiError::bad_request("Failed to construct TNG spectra API URL"))?;

    let client = build_no_redirect_client(cfg.request_timeout)?;

    for hop in 0..=MAX_REDIRECT_HOPS {
        let host = current
            .host_str()
            .unwrap_or("tng-project.org")
            .to_ascii_lowercase();
        let same_origin = is_same_origin(&current, &allowed_base);
        let may_send_key = api_key.is_some()
            && (same_origin || (current.scheme() == "https" && is_tng_project_host(&host)));
        let send_key_first = may_send_key && (hop == 0 || !url_has_signed_token(&current));

        let send_once = |with_key: bool| {
            let mut req = client.get(current.clone());
            if with_key {
                if let Some(k) = api_key {
                    req = req.header("api-key", k);
                }
            }
            req.send()
        };

        let mut resp = send_once(send_key_first).await.map_err(|e| {
            let clean = redact_secret(&e.to_string(), api_key);
            if e.is_timeout() {
                ApiError::new(
                    StatusCode::GATEWAY_TIMEOUT,
                    format!("IllustrisTNG SALSA API timed out: {clean}"),
                )
            } else {
                ApiError::bad_gateway(format!("IllustrisTNG SALSA API unreachable: {clean}"))
            }
        })?;

        let mut status = resp.status();
        // On redirect hops, retry once without/with key if the signed endpoint rejects the first attempt.
        if hop > 0
            && (status == reqwest::StatusCode::UNAUTHORIZED
                || status == reqwest::StatusCode::FORBIDDEN)
        {
            if send_key_first {
                drop(resp);
                resp = send_once(false).await.map_err(|e| {
                    let clean = redact_secret(&e.to_string(), api_key);
                    ApiError::bad_gateway(format!("IllustrisTNG SALSA API unreachable: {clean}"))
                })?;
                status = resp.status();
            } else if may_send_key {
                drop(resp);
                resp = send_once(true).await.map_err(|e| {
                    let clean = redact_secret(&e.to_string(), api_key);
                    ApiError::bad_gateway(format!("IllustrisTNG SALSA API unreachable: {clean}"))
                })?;
                status = resp.status();
            }
        }

        if status.is_redirection() {
            let Some(loc) = resp
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
            else {
                return Err(ApiError::bad_gateway(
                    "Upstream redirect missing Location header",
                ));
            };
            current = validate_redirect_target(&current, loc, &allowed_base)?;
            continue;
        }

        if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
            let axum_status = if api_key.is_none() {
                StatusCode::UNAUTHORIZED
            } else {
                StatusCode::from_u16(status.as_u16()).unwrap_or(StatusCode::UNAUTHORIZED)
            };
            return Err(ApiError::new(
                axum_status,
                format!(
                    "IllustrisTNG API authentication failed (HTTP {}). Provide a valid TNG API key via `x-tng-api-key` or `api-key` header.",
                    status.as_u16()
                ),
            ));
        }

        if status == reqwest::StatusCode::NOT_FOUND {
            return Err(ApiError::not_found(
                "Requested TNG SALSA spectrum or catalog file was not found (HTTP 404).",
            ));
        }

        if !status.is_success() {
            return Err(ApiError::bad_gateway(format!(
                "IllustrisTNG SALSA API returned unexpected status HTTP {}",
                status.as_u16()
            )));
        }

        // Enforce Content-Length cap before reading body.
        if let Some(cl) = resp.content_length() {
            if cl > max_bytes as u64 {
                return Err(ApiError::new(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    format!(
                        "Upstream TNG SALSA response ({cl} bytes) exceeds {} MiB safety cap",
                        max_bytes / (1024 * 1024)
                    ),
                ));
            }
        }

        // Stream chunks with strict byte ceiling.
        let mut buf: Vec<u8> = Vec::new();
        while let Some(chunk) = resp.chunk().await.map_err(|e| {
            let clean = redact_secret(&e.to_string(), api_key);
            ApiError::bad_gateway(format!("Error streaming TNG SALSA response: {clean}"))
        })? {
            if buf.len().saturating_add(chunk.len()) > max_bytes {
                return Err(ApiError::new(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    format!(
                        "Upstream TNG SALSA response exceeded {} MiB safety cap",
                        max_bytes / (1024 * 1024)
                    ),
                ));
            }
            buf.extend_from_slice(&chunk);
        }

        return String::from_utf8(buf)
            .map_err(|_| ApiError::bad_gateway("Upstream TNG SALSA response was not valid UTF-8"));
    }

    Err(ApiError::bad_gateway(
        "IllustrisTNG SALSA API exceeded maximum redirect hops",
    ))
}

// ============================================================================
// 6. Local HDF5 Path Validation & Python Bridge Invocation (`spawn_blocking`)
// ============================================================================

fn locate_tng_spectra_bridge_script() -> Option<PathBuf> {
    if let Ok(env_path) = std::env::var("CGS_TNG_SPECTRA_BRIDGE") {
        let p = PathBuf::from(env_path.trim());
        if p.is_file() {
            return Some(p);
        }
    }
    let mut candidates = vec![
        PathBuf::from("scripts/tng_spectra_bridge.py"),
        PathBuf::from("../scripts/tng_spectra_bridge.py"),
        PathBuf::from("../../scripts/tng_spectra_bridge.py"),
    ];
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    candidates.push(manifest_dir.join("../../scripts/tng_spectra_bridge.py"));
    candidates.into_iter().find(|c| c.is_file())
}

fn validate_local_hdf5_path_blocking(raw_path: &str) -> Result<PathBuf, ApiError> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return Err(ApiError::bad_request("`path` must not be empty"));
    }
    if trimmed.bytes().any(|b| b == 0 || b.is_ascii_control()) {
        return Err(ApiError::bad_request(
            "`path` contains disallowed control characters",
        ));
    }
    let path = PathBuf::from(trimmed);
    if path
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err(ApiError::bad_request(
            "`path` must not contain parent directory (`..`) traversal components",
        ));
    }
    let canonical = std::fs::canonicalize(&path).map_err(|_| {
        ApiError::not_found(format!("Local SALSA HDF5 file not found: {trimmed}"))
    })?;
    let ext = canonical
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if ext != "hdf5" && ext != "h5" {
        return Err(ApiError::bad_request(
            "Local SALSA file must have `.hdf5` or `.h5` extension",
        ));
    }
    let meta = std::fs::metadata(&canonical)
        .map_err(|_| ApiError::not_found("Local SALSA HDF5 file is not accessible"))?;
    if !meta.is_file() {
        return Err(ApiError::bad_request("Local SALSA path must be a regular file"));
    }
    Ok(canonical)
}

fn run_spectra_bridge_blocking(args: &[String]) -> Result<String, ApiError> {
    let bridge = locate_tng_spectra_bridge_script().ok_or_else(|| {
        ApiError::internal(
            "Unable to locate `scripts/tng_spectra_bridge.py` (set `CGS_TNG_SPECTRA_BRIDGE` if running outside repo root)",
        )
    })?;
    let python = resolve_python_executable();
    let output = std::process::Command::new(&python)
        .arg(&bridge)
        .args(args)
        .output()
        .map_err(|e| {
            ApiError::internal(format!(
                "Failed to spawn Python SALSA HDF5 bridge ({python}): {e}"
            ))
        })?;

    if output.stdout.len() > MAX_SPECTRUM_JSON_BYTES {
        return Err(ApiError::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            format!(
                "Local HDF5 bridge output exceeded {} MiB safety cap",
                MAX_SPECTRUM_JSON_BYTES / (1024 * 1024)
            ),
        ));
    }

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let err_msg = serde_json::from_str::<Value>(stderr.trim())
            .ok()
            .and_then(|v| v.get("error").and_then(|e| e.as_str()).map(String::from))
            .unwrap_or_else(|| stderr.trim().to_string());
        let msg = if err_msg.is_empty() {
            format!("SALSA HDF5 bridge exited with status {}", output.status)
        } else {
            err_msg
        };
        if msg.contains("out of bounds") {
            return Err(ApiError::bad_request(msg));
        }
        return Err(ApiError::bad_request(format!(
            "SALSA HDF5 bridge error: {msg}"
        )));
    }

    String::from_utf8(output.stdout)
        .map_err(|_| ApiError::internal("SALSA HDF5 bridge emitted non-UTF-8 output"))
}

// ============================================================================
// 7. Payload Normalization Helpers
// ============================================================================

#[allow(clippy::too_many_arguments)]
fn normalize_raw_spectrum_json(
    raw_json: &str,
    source: &str,
    cache_hit: bool,
    cache_path: Option<String>,
    fallback_sim: &str,
    fallback_snap: Option<u32>,
    fallback_redshift: f64,
    fallback_z_tag: &str,
    config: &str,
    fallback_instrument: &str,
    fallback_ion: &str,
    fallback_index: Option<usize>,
    subhalo_pos_ckpc_h: Option<[f64; 3]>,
    box_size_ckpc_h: f64,
    little_h: f64,
    cutout_half_extent_kpc: f64,
) -> Result<TngSpectrumPayload, ApiError> {
    let mut parsed = parse_temet_spectrum_json(raw_json)
        .map_err(|e| ApiError::bad_gateway(format!("Invalid SALSA spectrum payload: {e}")))?;

    if parsed.sim_name.is_empty() {
        parsed.sim_name = fallback_sim.to_string();
    }
    if parsed.snapshot.is_none() {
        parsed.snapshot = fallback_snap;
    }
    if parsed.redshift == 0.0 && fallback_redshift > 0.0 {
        parsed.redshift = fallback_redshift;
    }
    if parsed.instrument.is_empty() {
        parsed.instrument = fallback_instrument.to_string();
    }
    if parsed.ray_index.is_none() {
        parsed.ray_index = fallback_index;
    }

    let lines = temet_payload_to_ion_spectra(&parsed);

    let cutout_geometry = match (subhalo_pos_ckpc_h, parsed.ray_pos_ckpc_h) {
        (Some(sub_pos), Some(ray_pos)) => {
            let ray_dir = parsed.ray_dir.unwrap_or([0.0, 0.0, 1.0]);
            let ray_dl = parsed.ray_total_dl_ckpc_h.unwrap_or(box_size_ckpc_h);
            Some(temet_ray_to_cutout_rayspec(
                ray_pos,
                ray_dir,
                ray_dl,
                sub_pos,
                box_size_ckpc_h,
                parsed.redshift,
                little_h,
                cutout_half_extent_kpc,
            ))
        }
        _ => None,
    };

    let z_tag = salsa_epoch_by_redshift(parsed.redshift)
        .map(|e| e.z_tag.to_string())
        .unwrap_or_else(|| fallback_z_tag.to_string());

    let ion = if !fallback_ion.is_empty() {
        fallback_ion.to_string()
    } else {
        lines
            .first()
            .map(|l| l.ion_key.clone())
            .unwrap_or_default()
    };

    let payload = TngSpectrumPayload {
        source: source.to_string(),
        cache_hit,
        cache_path,
        sim: parsed.sim_name,
        snapshot: parsed.snapshot,
        redshift: parsed.redshift,
        z_tag,
        config: config.to_string(),
        instrument: parsed.instrument,
        ion,
        ray_index: parsed.ray_index,
        count: parsed.count,
        wave_obs_a: parsed.wave_obs_a,
        flux: parsed.flux,
        lines,
        ray_pos_ckpc_h: parsed.ray_pos_ckpc_h,
        ray_dir: parsed.ray_dir,
        ray_total_dl_ckpc_h: parsed.ray_total_dl_ckpc_h,
        cutout_geometry,
        units: TngSpectrumUnits::default(),
    };

    validate_spectrum_payload_finite(&payload)
        .map_err(|e| ApiError::bad_gateway(format!("Rejected non-finite SALSA spectrum data: {e}")))?;

    Ok(payload)
}

type RawFileEntry = (String, Option<String>, Option<u64>);

/// Parse TNG Web API `/api/{sim}/files/abs_spectra/` JSON listings in any of its formats:
/// - `{"files": ["abs_spectra_...hdf5", ...]}` or `{"files": [{"name": "...", "url": "...", "size": 123}]}`
/// - `[{"name": "...", "url": "..."}]` or `["abs_spectra_...hdf5", ...]`
/// - `{"abs_spectra_...hdf5": "https://..."}`
fn parse_tng_files_listing(raw: &str) -> Result<Vec<RawFileEntry>, ApiError> {
    let val: Value = serde_json::from_str(raw)
        .map_err(|e| ApiError::bad_gateway(format!("Invalid TNG files listing JSON: {e}")))?;

    let mut out = Vec::new();
    let extract_item = |item: &Value, dst: &mut Vec<RawFileEntry>| {
        if let Some(s) = item.as_str() {
            let fname = s.rsplit('/').next().unwrap_or(s).trim();
            if !fname.is_empty() {
                let url = if s.starts_with("http://") || s.starts_with("https://") || s.starts_with('/') {
                    Some(s.to_string())
                } else {
                    None
                };
                dst.push((fname.to_string(), url, None));
            }
        } else if let Some(obj) = item.as_object() {
            let name = obj
                .get("name")
                .or_else(|| obj.get("filename"))
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let url = obj
                .get("url")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string());
            let size = obj
                .get("size")
                .or_else(|| obj.get("size_bytes"))
                .and_then(|v| v.as_u64());
            if let Some(n) = name {
                let fname = n.rsplit('/').next().unwrap_or(n);
                dst.push((fname.to_string(), url, size));
            } else if let Some(u) = url {
                let fname = u.rsplit('/').next().unwrap_or(&u).split('?').next().unwrap_or("");
                if !fname.is_empty() {
                    dst.push((fname.to_string(), Some(u), size));
                }
            }
        }
    };

    match &val {
        Value::Array(arr) => {
            for item in arr {
                extract_item(item, &mut out);
            }
        }
        Value::Object(map) => {
            if let Some(Value::Array(arr)) = map.get("files").or_else(|| map.get("results")) {
                for item in arr {
                    extract_item(item, &mut out);
                }
            } else {
                for (k, v) in map {
                    if let Some(url) = v.as_str() {
                        let fname = k.rsplit('/').next().unwrap_or(k).trim();
                        if !fname.is_empty() {
                            out.push((fname.to_string(), Some(url.to_string()), None));
                        }
                    } else if let Some(arr) = v.as_array() {
                        for item in arr {
                            extract_item(item, &mut out);
                        }
                    }
                }
            }
        }
        _ => {
            return Err(ApiError::bad_gateway(
                "Unexpected JSON structure from TNG files listing",
            ));
        }
    }

    Ok(out)
}

#[allow(clippy::too_many_arguments)]
fn matches_file_filters(
    parsed: &ParsedSalsaFilename,
    snap_filter: Option<u32>,
    z_filter: Option<f64>,
    z_tag_filter: Option<&str>,
    config_filter: Option<&str>,
    instrument_filter: Option<&str>,
    ion_filter: Option<&str>,
    include_integrals: bool,
) -> bool {
    if parsed.is_integral && !include_integrals {
        return false;
    }
    if let Some(snap) = snap_filter {
        let ep_snap = salsa_epoch_by_redshift(parsed.redshift).map(|e| e.tng_snapshot);
        if ep_snap != Some(snap) {
            return false;
        }
    }
    if let Some(z) = z_filter {
        if (parsed.redshift - z).abs() > 0.02 {
            return false;
        }
    }
    if let Some(zt) = z_tag_filter {
        if !parsed.z_tag.eq_ignore_ascii_case(zt) {
            return false;
        }
    }
    if let Some(cfg) = config_filter {
        if !parsed.config.eq_ignore_ascii_case(cfg) {
            return false;
        }
    }
    if let Some(inst) = instrument_filter {
        if !parsed.instrument.eq_ignore_ascii_case(inst) {
            return false;
        }
    }
    if let Some(ion) = ion_filter {
        if !parsed.ion.eq_ignore_ascii_case(ion) {
            return false;
        }
    }
    true
}

// ============================================================================
// 8. Axum Route Handlers
// ============================================================================

/// `GET /api/tng/spectra/catalog`
///
/// Returns the full IllustrisTNG SALSA registry (simulations, redshifts, instruments,
/// ions, sightline configs, LOS integral fields, and supported workflow modes).
pub async fn tng_spectra_catalog_handler(State(state): State<AppState>) -> Json<TngSpectraCatalog> {
    let reg = salsa_registry_catalog();
    Json(TngSpectraCatalog {
        simulations: reg.simulations,
        redshifts: reg.redshifts,
        instruments: reg.instruments,
        ions: reg.ions,
        sightline_configs: reg.sightline_configs,
        integral_fields: reg.integral_fields,
        supported_modes: vec![
            "cutout_only",
            "cutout_plus_tng_spectra",
            "tng_spectra_only",
            "local_hdf5",
        ],
        has_server_key: state.tng_api.has_server_key(),
        api_base: state.tng_api.api_base.clone(),
    })
}

/// `GET /api/tng/spectra/files`
///
/// Lists available SALSA HDF5 files for a simulation, filtered by optional snapshot/redshift,
/// config, instrument, and ion. Queries the TNG Web API using the user's `x-tng-api-key` or
/// `api-key` header (or server key) and annotates locally cached HDF5 files.
pub async fn tng_spectra_files_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<TngSpectraFilesQuery>,
) -> Result<Json<TngSpectraFilesResponse>, ApiError> {
    let sim = resolve_sim_name(&query.sim)?;
    if let Some(z) = query.redshift {
        if !z.is_finite() || z < 0.0 {
            return Err(ApiError::bad_request("`redshift` must be finite and >= 0"));
        }
    }
    let z_tag_filter = query
        .z_tag
        .as_deref()
        .map(|t| validate_safe_token(t, "z_tag", true))
        .transpose()?;
    let config_filter = query
        .config
        .as_deref()
        .map(|c| validate_safe_token(c, "config", false))
        .transpose()?;
    let instrument_filter = query
        .instrument
        .as_deref()
        .map(|i| validate_safe_token(i, "instrument", false))
        .transpose()?;
    let ion_filter = query
        .ion
        .as_deref()
        .map(|i| validate_safe_token(i, "ion", false))
        .transpose()?;

    let source_mode = query
        .source
        .as_deref()
        .unwrap_or("auto")
        .trim()
        .to_ascii_lowercase();
    if !matches!(source_mode.as_str(), "auto" | "remote" | "cache") {
        return Err(ApiError::bad_request(
            "`source` must be one of `auto`, `remote`, or `cache`",
        ));
    }

    // Scan local cache off the Tokio runtime.
    let cache_dir = tng_spectra_cache_dir(&state);
    let cache_scan = tokio::task::spawn_blocking(move || scan_spectra_cache_blocking(&cache_dir))
        .await
        .map_err(|e| ApiError::internal(format!("Cache scan task failed: {e}")))?;

    let mut local_by_name: BTreeMap<String, CachedTngHdf5Entry> = BTreeMap::new();
    for hf in cache_scan.hdf5_files {
        local_by_name.insert(hf.filename.clone(), hf);
    }

    let mut files: Vec<TngSpectraFileEntry> = Vec::new();
    let mut seen_names: HashSet<String> = HashSet::new();

    if source_mode != "cache" {
        let api_key = resolve_tng_api_key(&headers, &state.tng_api);
        if api_key.is_none() {
            return Err(ApiError::unauthorized(
                "IllustrisTNG API key required to query remote SALSA files. Pass `x-tng-api-key` or `api-key` header, set `TNG_API_KEY`, or pass `source=cache` to list cached files only.",
            ));
        }

        let rel_path = format!("/api/{sim}/files/abs_spectra/");
        let raw_json = fetch_tng_json_capped(
            &state.tng_api,
            &rel_path,
            api_key.as_deref(),
            MAX_SPECTRUM_JSON_BYTES,
        )
        .await?;

        let raw_entries = parse_tng_files_listing(&raw_json)?;
        for (fname, url, size_bytes) in raw_entries {
            let Some(parsed) = parse_salsa_filename(&fname) else {
                continue;
            };
            if !parsed.sim.eq_ignore_ascii_case(&sim) {
                continue;
            }
            if !matches_file_filters(
                &parsed,
                query.snap,
                query.redshift,
                z_tag_filter.as_deref(),
                config_filter.as_deref(),
                instrument_filter.as_deref(),
                ion_filter.as_deref(),
                query.include_integrals,
            ) {
                continue;
            }
            let local_hit = local_by_name.get(&fname);
            let snapshot = salsa_epoch_by_redshift(parsed.redshift).map(|e| e.tng_snapshot);
            seen_names.insert(fname.clone());
            files.push(TngSpectraFileEntry {
                filename: fname,
                sim: parsed.sim,
                z_tag: parsed.z_tag,
                redshift: parsed.redshift,
                snapshot,
                config: parsed.config,
                instrument: parsed.instrument,
                ion: parsed.ion,
                ext: parsed.ext,
                is_integral: parsed.is_integral,
                url,
                size_bytes: size_bytes.or_else(|| local_hit.map(|h| h.size_bytes)),
                cached_locally: local_hit.is_some(),
                local_path: local_hit.map(|h| h.path.clone()),
            });
        }
    }

    // Include matching locally cached HDF5 files when `source=cache` or `source=auto`.
    if source_mode != "remote" {
        for (fname, hf) in &local_by_name {
            if seen_names.contains(fname) {
                continue;
            }
            let Some(parsed) = &hf.parsed else {
                continue;
            };
            if !parsed.sim.eq_ignore_ascii_case(&sim) {
                continue;
            }
            if !matches_file_filters(
                parsed,
                query.snap,
                query.redshift,
                z_tag_filter.as_deref(),
                config_filter.as_deref(),
                instrument_filter.as_deref(),
                ion_filter.as_deref(),
                query.include_integrals,
            ) {
                continue;
            }
            let snapshot = salsa_epoch_by_redshift(parsed.redshift).map(|e| e.tng_snapshot);
            files.push(TngSpectraFileEntry {
                filename: fname.clone(),
                sim: parsed.sim.clone(),
                z_tag: parsed.z_tag.clone(),
                redshift: parsed.redshift,
                snapshot,
                config: parsed.config.clone(),
                instrument: parsed.instrument.clone(),
                ion: parsed.ion.clone(),
                ext: parsed.ext.clone(),
                is_integral: parsed.is_integral,
                url: None,
                size_bytes: Some(hf.size_bytes),
                cached_locally: true,
                local_path: Some(hf.path.clone()),
            });
        }
    }

    files.sort_by(|a, b| a.filename.cmp(&b.filename));
    let total_files = files.len();

    Ok(Json(TngSpectraFilesResponse {
        sim,
        source: source_mode,
        total_files,
        files,
    }))
}

/// `POST /api/tng/spectra/fetch`
///
/// Fetches a single SALSA spectrum by numeric index, `"random"`, or nearest sightline to
/// `subhalo_pos_ckpc_h`, using either a local HDF5 file or the TNG Web API with an atomic
/// write-through disk cache.
pub async fn tng_spectra_fetch_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<TngSpectraFetchRequest>,
) -> Result<Json<TngSpectrumPayload>, ApiError> {
    let sim = resolve_sim_name(&req.sim)?;
    let (snap, redshift, z_tag) = resolve_epoch(req.snap, req.redshift, req.z_tag.as_deref())?;
    let config = resolve_config_name(&sim, req.config.as_deref())?;
    let instrument = resolve_instrument_name(req.instrument.as_deref())?;
    let ion = resolve_ion_name(&req.ion)?;
    let (box_size, little_h) = resolve_box_and_h(&sim, req.box_size_ckpc_h, req.little_h)?;

    let subhalo_pos = req
        .subhalo_pos_ckpc_h
        .map(|p| validate_vec3_finite(p, "subhalo_pos_ckpc_h"))
        .transpose()?;
    let max_b_kpc = req.max_b_kpc.unwrap_or(DEFAULT_MAX_B_KPC);
    if !max_b_kpc.is_finite() || max_b_kpc <= 0.0 {
        return Err(ApiError::bad_request("`max_b_kpc` must be finite and > 0"));
    }
    let cutout_half_kpc = req
        .cutout_half_extent_kpc
        .unwrap_or(DEFAULT_CUTOUT_HALF_KPC);
    if !cutout_half_kpc.is_finite() || cutout_half_kpc <= 0.0 {
        return Err(ApiError::bad_request(
            "`cutout_half_extent_kpc` must be finite and > 0",
        ));
    }

    // Resolve index selection: numeric, "random", or nearest sightline.
    enum ResolvedIndex {
        Concrete(usize),
        Random,
    }

    let resolved_index = match &req.index {
        Some(SpectrumIndexSelector::Number(n)) => ResolvedIndex::Concrete(*n),
        Some(SpectrumIndexSelector::Keyword(kw)) => {
            let k = kw.trim();
            if k.eq_ignore_ascii_case("random") {
                ResolvedIndex::Random
            } else if k.eq_ignore_ascii_case("nearest") {
                let sub = subhalo_pos.ok_or_else(|| {
                    ApiError::bad_request(
                        "`index: \"nearest\"` requires `subhalo_pos_ckpc_h`",
                    )
                })?;
                if let Some(local_path) = req.local_path.as_deref() {
                    let lp = local_path.to_string();
                    let nearest_idx = tokio::task::spawn_blocking(move || {
                        let canonical = validate_local_hdf5_path_blocking(&lp)?;
                        let args = vec![
                            "--match-subhalo".to_string(),
                            canonical.display().to_string(),
                            "--pos".to_string(),
                            format!("{},{},{}", sub[0], sub[1], sub[2]),
                            "--box-size".to_string(),
                            format!("{box_size}"),
                            "--max-b-kpc".to_string(),
                            format!("{max_b_kpc}"),
                            "--limit".to_string(),
                            "1".to_string(),
                            "--little-h".to_string(),
                            format!("{little_h}"),
                        ];
                        let out = run_spectra_bridge_blocking(&args)?;
                        let v: Value = serde_json::from_str(&out).map_err(|e| {
                            ApiError::internal(format!("Invalid bridge JSON: {e}"))
                        })?;
                        v.get("matches")
                            .and_then(|m| m.as_array())
                            .and_then(|a| a.first())
                            .and_then(|first| first.get("ray_index"))
                            .and_then(|id| id.as_u64())
                            .map(|id| id as usize)
                            .ok_or_else(|| {
                                ApiError::not_found(format!(
                                    "No sightlines found within {max_b_kpc} kpc of subhalo"
                                ))
                            })
                    })
                    .await
                    .map_err(|e| ApiError::internal(format!("Bridge task panicked: {e}")))??;
                    ResolvedIndex::Concrete(nearest_idx)
                } else if config == "n1000d2-fullbox" {
                    let matches = match_uniform_fullbox_rays(
                        sub,
                        box_size,
                        redshift,
                        little_h,
                        max_b_kpc,
                        1_000,
                        SALSA_FULLBOX_TILES_PER_DIM,
                        false,
                        1,
                    );
                    let first = matches.first().ok_or_else(|| {
                        ApiError::not_found(format!(
                            "No n1000d2-fullbox sightlines within {max_b_kpc} kpc of subhalo"
                        ))
                    })?;
                    ResolvedIndex::Concrete(first.ray_index)
                } else {
                    return Err(ApiError::bad_request(format!(
                        "Nearest sightline matching for `{config}` requires `local_path` to a SALSA HDF5 file"
                    )));
                }
            } else if let Ok(n) = k.parse::<usize>() {
                ResolvedIndex::Concrete(n)
            } else {
                return Err(ApiError::bad_request(format!(
                    "Invalid `index`: expected non-negative integer, \"random\", or \"nearest\", got `{k}`"
                )));
            }
        }
        None => {
            if let Some(sub) = subhalo_pos {
                if config == "n1000d2-fullbox" && req.local_path.is_none() {
                    let matches = match_uniform_fullbox_rays(
                        sub,
                        box_size,
                        redshift,
                        little_h,
                        max_b_kpc,
                        1_000,
                        SALSA_FULLBOX_TILES_PER_DIM,
                        false,
                        1,
                    );
                    let first = matches.first().ok_or_else(|| {
                        ApiError::not_found(format!(
                            "No n1000d2-fullbox sightlines within {max_b_kpc} kpc of subhalo"
                        ))
                    })?;
                    ResolvedIndex::Concrete(first.ray_index)
                } else if let Some(local_path) = req.local_path.as_deref() {
                    let lp = local_path.to_string();
                    let nearest_idx = tokio::task::spawn_blocking(move || {
                        let canonical = validate_local_hdf5_path_blocking(&lp)?;
                        let args = vec![
                            "--match-subhalo".to_string(),
                            canonical.display().to_string(),
                            "--pos".to_string(),
                            format!("{},{},{}", sub[0], sub[1], sub[2]),
                            "--box-size".to_string(),
                            format!("{box_size}"),
                            "--max-b-kpc".to_string(),
                            format!("{max_b_kpc}"),
                            "--limit".to_string(),
                            "1".to_string(),
                            "--little-h".to_string(),
                            format!("{little_h}"),
                        ];
                        let out = run_spectra_bridge_blocking(&args)?;
                        let v: Value = serde_json::from_str(&out).map_err(|e| {
                            ApiError::internal(format!("Invalid bridge JSON: {e}"))
                        })?;
                        v.get("matches")
                            .and_then(|m| m.as_array())
                            .and_then(|a| a.first())
                            .and_then(|first| first.get("ray_index"))
                            .and_then(|id| id.as_u64())
                            .map(|id| id as usize)
                            .ok_or_else(|| {
                                ApiError::not_found(format!(
                                    "No sightlines found within {max_b_kpc} kpc of subhalo"
                                ))
                            })
                    })
                    .await
                    .map_err(|e| ApiError::internal(format!("Bridge task panicked: {e}")))??;
                    ResolvedIndex::Concrete(nearest_idx)
                } else {
                    return Err(ApiError::bad_request(
                        "Specify `index` (integer or \"random\") or provide `local_path` for random-grid nearest matching",
                    ));
                }
            } else {
                ResolvedIndex::Random
            }
        }
    };

    // Local HDF5 extraction branch (zero network).
    if let Some(local_path) = req.local_path.as_deref() {
        let idx = match resolved_index {
            ResolvedIndex::Concrete(n) => n,
            ResolvedIndex::Random => 0,
        };
        let lp = local_path.to_string();
        let raw_json = tokio::task::spawn_blocking(move || {
            let canonical = validate_local_hdf5_path_blocking(&lp)?;
            let args = vec![
                "--extract".to_string(),
                canonical.display().to_string(),
                "--index".to_string(),
                idx.to_string(),
            ];
            run_spectra_bridge_blocking(&args)
        })
        .await
        .map_err(|e| ApiError::internal(format!("Local HDF5 extraction task panicked: {e}")))??;

        let payload = normalize_raw_spectrum_json(
            &raw_json,
            "local_hdf5",
            false,
            None,
            &sim,
            snap,
            redshift,
            &z_tag,
            &config,
            &instrument,
            &ion,
            Some(idx),
            subhalo_pos,
            box_size,
            little_h,
            cutout_half_kpc,
        )?;
        return Ok(Json(payload));
    }

    // Write-through disk cache check for concrete indices.
    let cache_root = tng_spectra_cache_dir(&state);
    if !req.bypass_cache {
        if let ResolvedIndex::Concrete(idx) = resolved_index {
            let cpath = spectrum_cache_path(
                &cache_root,
                &sim,
                snap,
                &z_tag,
                &config,
                &instrument,
                &ion,
                idx,
            );
            let cached =
                tokio::task::spawn_blocking(move || read_cached_spectrum_blocking(&cpath))
                    .await
                    .map_err(|e| ApiError::internal(format!("Cache read task failed: {e}")))?;
            if let Some(mut hit) = cached {
                // Recompute cutout_geometry if caller passed subhalo_pos_ckpc_h;
                // otherwise explicitly clear it so a prior caller's geometry is never leaked.
                if let (Some(sub_pos), Some(ray_pos)) = (subhalo_pos, hit.ray_pos_ckpc_h) {
                    let ray_dir = hit.ray_dir.unwrap_or([0.0, 0.0, 1.0]);
                    let ray_dl = hit.ray_total_dl_ckpc_h.unwrap_or(box_size);
                    let geom = temet_ray_to_cutout_rayspec(
                        ray_pos,
                        ray_dir,
                        ray_dl,
                        sub_pos,
                        box_size,
                        hit.redshift,
                        little_h,
                        cutout_half_kpc,
                    );
                    check_cutout_geom_finite(&geom).map_err(|e| {
                        ApiError::bad_gateway(format!(
                            "Rejected non-finite SALSA spectrum data: {e}"
                        ))
                    })?;
                    hit.cutout_geometry = Some(geom);
                } else {
                    hit.cutout_geometry = None;
                }
                return Ok(Json(hit));
            }
        }
    }

    // Fetch from TNG Web API.
    let api_key = resolve_tng_api_key(&headers, &state.tng_api);
    let idx_param = match resolved_index {
        ResolvedIndex::Concrete(n) => n.to_string(),
        ResolvedIndex::Random => "random".to_string(),
    };
    let api_path = build_abs_spectra_api_path(
        &sim,
        &z_tag,
        &config,
        &instrument,
        &ion,
        "json",
        Some(&idx_param),
    );

    let raw_json = fetch_tng_json_capped(
        &state.tng_api,
        &api_path,
        api_key.as_deref(),
        MAX_SPECTRUM_JSON_BYTES,
    )
    .await?;

    let fallback_idx = match resolved_index {
        ResolvedIndex::Concrete(n) => Some(n),
        ResolvedIndex::Random => None,
    };

    let mut payload = normalize_raw_spectrum_json(
        &raw_json,
        "tng_api",
        false,
        None,
        &sim,
        snap,
        redshift,
        &z_tag,
        &config,
        &instrument,
        &ion,
        fallback_idx,
        subhalo_pos,
        box_size,
        little_h,
        cutout_half_kpc,
    )?;

    // Write-through atomic cache persistence when a concrete ray_index is known.
    if let Some(concrete_idx) = payload.ray_index {
        let cpath = spectrum_cache_path(
            &cache_root,
            &sim,
            snap,
            &z_tag,
            &config,
            &instrument,
            &ion,
            concrete_idx,
        );
        let cpath_str = cpath.display().to_string();
        let mut payload_for_disk = payload.clone();
        payload_for_disk.cutout_geometry = None;
        let write_res = tokio::task::spawn_blocking(move || {
            write_cached_spectrum_atomic_blocking(&cpath, &payload_for_disk)
        })
        .await
        .map_err(|e| ApiError::internal(format!("Cache write task failed: {e}")))?;

        match write_res {
            Ok(()) => payload.cache_path = Some(cpath_str),
            Err(e) => {
                tracing::warn!(error = %e, "Failed to persist TNG SALSA spectrum to write-through cache");
            }
        }
    }

    Ok(Json(payload))
}

/// `POST /api/tng/spectra/sightlines`
///
/// Returns sightline geometry and precomputed column densities / metadata for a cutout/halo:
/// - For `n1000d2-fullbox` without a local HDF5 file: uses O(1) 4x4 tiled uniform grid math
///   and enriches matches with any cached per-line metrics on disk.
/// - For `n50d2-rndzoomhalos`, `n2000d2-rndfullbox`, or when `local_path` (or a cached HDF5
///   archive) is available: delegates vectorized periodic matching to `scripts/tng_spectra_bridge.py`
///   inside `spawn_blocking`.
pub async fn tng_spectra_sightlines_handler(
    State(state): State<AppState>,
    Json(req): Json<TngSpectraSightlinesRequest>,
) -> Result<Json<TngSpectraSightlinesResponse>, ApiError> {
    let sim = resolve_sim_name(&req.sim)?;
    let (snap, redshift, z_tag) = resolve_epoch(req.snap, req.redshift, req.z_tag.as_deref())?;
    let config = resolve_config_name(&sim, req.config.as_deref())?;
    let instrument = resolve_instrument_name(req.instrument.as_deref())?;
    let ion = req
        .ion
        .as_deref()
        .map(resolve_ion_name)
        .transpose()?;
    let sub_pos = validate_vec3_finite(req.subhalo_pos_ckpc_h, "subhalo_pos_ckpc_h")?;
    let (box_size, little_h) = resolve_box_and_h(&sim, req.box_size_ckpc_h, req.little_h)?;

    let max_b_kpc = req.max_b_kpc.unwrap_or(DEFAULT_MAX_B_KPC);
    if !max_b_kpc.is_finite() || max_b_kpc <= 0.0 {
        return Err(ApiError::bad_request("`max_b_kpc` must be finite and > 0"));
    }
    let limit = req
        .limit
        .unwrap_or(DEFAULT_SIGHTLINES_LIMIT)
        .clamp(1, MAX_SIGHTLINES_LIMIT);
    let cutout_half_kpc = req
        .cutout_half_extent_kpc
        .unwrap_or(DEFAULT_CUTOUT_HALF_KPC);
    if !cutout_half_kpc.is_finite() || cutout_half_kpc <= 0.0 {
        return Err(ApiError::bad_request(
            "`cutout_half_extent_kpc` must be finite and > 0",
        ));
    }

    // Check if caller supplied `local_path`, or if a matching HDF5 archive is already cached on disk.
    let cache_root = tng_spectra_cache_dir(&state);
    let resolved_local_hdf5: Option<PathBuf> = if let Some(lp) = req.local_path.as_deref() {
        let lp_owned = lp.to_string();
        let canonical =
            tokio::task::spawn_blocking(move || validate_local_hdf5_path_blocking(&lp_owned))
                .await
                .map_err(|e| ApiError::internal(format!("Path validation task failed: {e}")))??;
        Some(canonical)
    } else if let Some(ion_key) = ion.as_deref() {
        let expected_fname =
            build_abs_spectra_filename(&sim, &z_tag, &config, &instrument, ion_key, "hdf5");
        let candidate = cache_root.join(&expected_fname);
        tokio::task::spawn_blocking(move || candidate.is_file().then_some(candidate))
            .await
            .map_err(|e| ApiError::internal(format!("Cache lookup task failed: {e}")))?
    } else {
        None
    };

    if let Some(hdf5_path) = resolved_local_hdf5 {
        let hdf5_str = hdf5_path.display().to_string();
        let raw_json = tokio::task::spawn_blocking(move || {
            let args = vec![
                "--match-subhalo".to_string(),
                hdf5_str,
                "--pos".to_string(),
                format!("{},{},{}", sub_pos[0], sub_pos[1], sub_pos[2]),
                "--box-size".to_string(),
                format!("{box_size}"),
                "--max-b-kpc".to_string(),
                format!("{max_b_kpc}"),
                "--limit".to_string(),
                limit.to_string(),
                "--little-h".to_string(),
                format!("{little_h}"),
                "--cutout-half-kpc".to_string(),
                format!("{cutout_half_kpc}"),
            ];
            run_spectra_bridge_blocking(&args)
        })
        .await
        .map_err(|e| ApiError::internal(format!("Bridge match task failed: {e}")))??;

        let val: Value = serde_json::from_str(&raw_json)
            .map_err(|e| ApiError::internal(format!("Invalid bridge match JSON: {e}")))?;

        let resp_redshift = val
            .get("redshift")
            .and_then(|v| v.as_f64())
            .filter(|v| v.is_finite())
            .unwrap_or(redshift);
        let resp_box = val
            .get("box_size_ckpc_h")
            .and_then(|v| v.as_f64())
            .filter(|v| v.is_finite() && *v > 0.0)
            .unwrap_or(box_size);
        let resp_h = val
            .get("little_h")
            .and_then(|v| v.as_f64())
            .filter(|v| v.is_finite() && *v > 0.0)
            .unwrap_or(little_h);

        let mut sightlines = Vec::new();
        if let Some(arr) = val.get("matches").and_then(|v| v.as_array()) {
            for item in arr {
                let Some(ray_index) = item.get("ray_index").and_then(|v| v.as_u64()) else {
                    continue;
                };
                let b_kpc = item.get("b_kpc").and_then(|v| v.as_f64()).unwrap_or(0.0);
                let azimuth_deg = item
                    .get("azimuth_deg")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(0.0);
                let ray_pos = item
                    .get("ray_pos_ckpc_h")
                    .and_then(|v| v.as_array())
                    .filter(|a| a.len() == 3)
                    .and_then(|a| {
                        Some([a[0].as_f64()?, a[1].as_f64()?, a[2].as_f64()?])
                    })
                    .unwrap_or([0.0, 0.0, 0.0]);

                let cutout_geometry = temet_ray_to_cutout_rayspec(
                    ray_pos,
                    [0.0, 0.0, 1.0],
                    resp_box,
                    sub_pos,
                    resp_box,
                    resp_redshift,
                    resp_h,
                    cutout_half_kpc,
                );

                let mut lines = BTreeMap::new();
                if let Some(lines_obj) = item.get("lines").and_then(|v| v.as_object()) {
                    for (ln, lv) in lines_obj {
                        lines.insert(
                            ln.clone(),
                            SightlineLineMetrics {
                                ew_obs_a: lv.get("ew_obs_a").and_then(|v| v.as_f64()),
                                ew_rest_a: lv.get("ew_rest_a").and_then(|v| v.as_f64()),
                                n_cm2: lv.get("n_cm2").and_then(|v| v.as_f64()),
                                log10_n_cm2: lv.get("log10_n_cm2").and_then(|v| v.as_f64()),
                                v90_kms: lv.get("v90_kms").and_then(|v| v.as_f64()),
                            },
                        );
                    }
                }

                sightlines.push(TngSightlineEntry {
                    ray_index: ray_index as usize,
                    b_kpc,
                    azimuth_deg,
                    ray_pos_ckpc_h: ray_pos,
                    cutout_geometry,
                    cached: true,
                    lines,
                });
            }
        }

        let response = TngSpectraSightlinesResponse {
            sim,
            snapshot: snap,
            redshift: resp_redshift,
            z_tag,
            config,
            matching_mode: "local_hdf5_bridge".to_string(),
            box_size_ckpc_h: resp_box,
            little_h: resp_h,
            subhalo_pos_ckpc_h: sub_pos,
            max_b_kpc,
            total_matched: sightlines.len(),
            sightlines,
        };
        validate_sightlines_response_finite(&response)
            .map_err(|e| ApiError::bad_gateway(format!("Rejected non-finite sightline data: {e}")))?;
        return Ok(Json(response));
    }

    // O(1) 4x4 tiled full-box uniform grid matching for `n1000d2-fullbox`.
    if config == "n1000d2-fullbox" {
        let matches = match_uniform_fullbox_rays(
            sub_pos,
            box_size,
            redshift,
            little_h,
            max_b_kpc,
            1_000,
            SALSA_FULLBOX_TILES_PER_DIM,
            false,
            limit,
        );

        let sim_c = sim.clone();
        let z_tag_c = z_tag.clone();
        let cfg_c = config.clone();
        let inst_c = instrument.clone();
        let ion_c = ion.clone();

        let sightlines = tokio::task::spawn_blocking(move || {
            matches
                .into_iter()
                .map(|m| {
                    let cutout_geometry = temet_ray_to_cutout_rayspec(
                        m.ray_pos_ckpc_h,
                        [0.0, 0.0, 1.0],
                        box_size,
                        sub_pos,
                        box_size,
                        redshift,
                        little_h,
                        cutout_half_kpc,
                    );
                    let mut cached = false;
                    let mut lines = BTreeMap::new();
                    if let Some(ion_key) = ion_c.as_deref() {
                        let cpath = spectrum_cache_path(
                            &cache_root,
                            &sim_c,
                            snap,
                            &z_tag_c,
                            &cfg_c,
                            &inst_c,
                            ion_key,
                            m.ray_index,
                        );
                        if let Some(spec) = read_cached_spectrum_blocking(&cpath) {
                            cached = true;
                            for cl in spec.lines {
                                lines.insert(
                                    cl.line_name,
                                    SightlineLineMetrics {
                                        ew_obs_a: Some(cl.ew_rest_a * (1.0 + spec.redshift)),
                                        ew_rest_a: Some(cl.ew_rest_a),
                                        n_cm2: if cl.log10_n_cm2 > 0.0 {
                                            Some(10_f64.powf(cl.log10_n_cm2))
                                        } else {
                                            None
                                        },
                                        log10_n_cm2: Some(cl.log10_n_cm2),
                                        v90_kms: Some(cl.dv90_kms),
                                    },
                                );
                            }
                        }
                    }
                    TngSightlineEntry {
                        ray_index: m.ray_index,
                        b_kpc: m.b_kpc,
                        azimuth_deg: m.azimuth_deg,
                        ray_pos_ckpc_h: m.ray_pos_ckpc_h,
                        cutout_geometry,
                        cached,
                        lines,
                    }
                })
                .collect::<Vec<_>>()
        })
        .await
        .map_err(|e| ApiError::internal(format!("Sightline assembly task failed: {e}")))?;

        let response = TngSpectraSightlinesResponse {
            sim,
            snapshot: snap,
            redshift,
            z_tag,
            config,
            matching_mode: "uniform_4x4_tile_o1".to_string(),
            box_size_ckpc_h: box_size,
            little_h,
            subhalo_pos_ckpc_h: sub_pos,
            max_b_kpc,
            total_matched: sightlines.len(),
            sightlines,
        };
        validate_sightlines_response_finite(&response)
            .map_err(|e| ApiError::bad_gateway(format!("Rejected non-finite sightline data: {e}")))?;
        return Ok(Json(response));
    }

    Err(ApiError::bad_request(format!(
        "Sightline config `{config}` uses random ray positions (`ray_pos`); provide `local_path` to a local/cached SALSA HDF5 file to match sightlines."
    )))
}

/// `POST /api/tng/spectra/load-local`
///
/// Loads, inspects, matches, or extracts from a user-supplied local SALSA HDF5 file via
/// `scripts/tng_spectra_bridge.py` in `tokio::task::spawn_blocking`.
pub async fn tng_spectra_load_local_handler(
    Json(req): Json<TngSpectraLoadLocalRequest>,
) -> Result<Json<Value>, ApiError> {
    let action = match req.action.as_deref() {
        Some(a) => a.trim().to_ascii_lowercase(),
        None if req.index.is_some() => "extract".to_string(),
        None if req.subhalo_pos_ckpc_h.is_some() => "match_subhalo".to_string(),
        None => "inspect".to_string(),
    };

    if !matches!(action.as_str(), "inspect" | "extract" | "match_subhalo") {
        return Err(ApiError::bad_request(
            "`action` must be one of `inspect`, `extract`, or `match_subhalo`",
        ));
    }

    let raw_path = req.path.clone();
    let canonical =
        tokio::task::spawn_blocking(move || validate_local_hdf5_path_blocking(&raw_path))
            .await
            .map_err(|e| ApiError::internal(format!("Path validation task failed: {e}")))??;

    match action.as_str() {
        "inspect" => {
            let path_str = canonical.display().to_string();
            let raw_json = tokio::task::spawn_blocking(move || {
                run_spectra_bridge_blocking(&["--inspect".to_string(), path_str])
            })
            .await
            .map_err(|e| ApiError::internal(format!("Bridge inspect task failed: {e}")))??;
            let val: Value = serde_json::from_str(&raw_json)
                .map_err(|e| ApiError::internal(format!("Invalid bridge inspect JSON: {e}")))?;
            Ok(Json(val))
        }
        "extract" => {
            let idx = req.index.ok_or_else(|| {
                ApiError::bad_request("`action: \"extract\"` requires `index`")
            })?;
            let subhalo_pos = req
                .subhalo_pos_ckpc_h
                .map(|p| validate_vec3_finite(p, "subhalo_pos_ckpc_h"))
                .transpose()?;
            let cutout_half_kpc = req
                .cutout_half_extent_kpc
                .unwrap_or(DEFAULT_CUTOUT_HALF_KPC);
            if !cutout_half_kpc.is_finite() || cutout_half_kpc <= 0.0 {
                return Err(ApiError::bad_request(
                    "`cutout_half_extent_kpc` must be finite and > 0",
                ));
            }

            let path_str = canonical.display().to_string();
            let fname = canonical
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_string();
            let raw_json = tokio::task::spawn_blocking(move || {
                run_spectra_bridge_blocking(&[
                    "--extract".to_string(),
                    path_str,
                    "--index".to_string(),
                    idx.to_string(),
                ])
            })
            .await
            .map_err(|e| ApiError::internal(format!("Bridge extract task failed: {e}")))??;

            let raw_val: Value = serde_json::from_str(&raw_json)
                .map_err(|e| ApiError::internal(format!("Invalid bridge extract JSON: {e}")))?;
            if raw_val.get("file_kind").and_then(|v| v.as_str()) == Some("los_integral") {
                return Ok(Json(raw_val));
            }

            let parsed_fname = parse_salsa_filename(&fname);
            let sim_hint = parsed_fname
                .as_ref()
                .map(|p| p.sim.as_str())
                .unwrap_or("local");
            let z_tag_hint = parsed_fname
                .as_ref()
                .map(|p| p.z_tag.as_str())
                .unwrap_or("0.0");
            let config_hint = parsed_fname
                .as_ref()
                .map(|p| p.config.as_str())
                .unwrap_or("local");
            let inst_hint = parsed_fname
                .as_ref()
                .map(|p| p.instrument.as_str())
                .unwrap_or("idealized");
            let ion_hint = parsed_fname
                .as_ref()
                .map(|p| p.ion.as_str())
                .unwrap_or("");
            let (box_size, little_h) =
                resolve_box_and_h(sim_hint, req.box_size_ckpc_h, req.little_h)?;

            let payload = normalize_raw_spectrum_json(
                &raw_json,
                "local_hdf5",
                false,
                None,
                sim_hint,
                None,
                0.0,
                z_tag_hint,
                config_hint,
                inst_hint,
                ion_hint,
                Some(idx),
                subhalo_pos,
                box_size,
                little_h,
                cutout_half_kpc,
            )?;
            serde_json::to_value(payload)
                .map(Json)
                .map_err(|e| ApiError::internal(format!("Serialization error: {e}")))
        }
        "match_subhalo" => {
            let sub_pos = req
                .subhalo_pos_ckpc_h
                .ok_or_else(|| {
                    ApiError::bad_request(
                        "`action: \"match_subhalo\"` requires `subhalo_pos_ckpc_h`",
                    )
                })
                .and_then(|p| validate_vec3_finite(p, "subhalo_pos_ckpc_h"))?;
            let max_b_kpc = req.max_b_kpc.unwrap_or(DEFAULT_MAX_B_KPC);
            if !max_b_kpc.is_finite() || max_b_kpc <= 0.0 {
                return Err(ApiError::bad_request("`max_b_kpc` must be finite and > 0"));
            }
            let limit = req
                .limit
                .unwrap_or(DEFAULT_SIGHTLINES_LIMIT)
                .clamp(1, MAX_SIGHTLINES_LIMIT);
            let cutout_half_kpc = req
                .cutout_half_extent_kpc
                .unwrap_or(DEFAULT_CUTOUT_HALF_KPC);
            if !cutout_half_kpc.is_finite() || cutout_half_kpc <= 0.0 {
                return Err(ApiError::bad_request(
                    "`cutout_half_extent_kpc` must be finite and > 0",
                ));
            }

            let path_str = canonical.display().to_string();
            let mut args = vec![
                "--match-subhalo".to_string(),
                path_str,
                "--pos".to_string(),
                format!("{},{},{}", sub_pos[0], sub_pos[1], sub_pos[2]),
                "--max-b-kpc".to_string(),
                format!("{max_b_kpc}"),
                "--limit".to_string(),
                limit.to_string(),
                "--cutout-half-kpc".to_string(),
                format!("{cutout_half_kpc}"),
            ];
            if let Some(bs) = req.box_size_ckpc_h {
                if !bs.is_finite() || bs <= 0.0 {
                    return Err(ApiError::bad_request(
                        "`box_size_ckpc_h` must be finite and > 0",
                    ));
                }
                args.push("--box-size".to_string());
                args.push(format!("{bs}"));
            }
            if let Some(lh) = req.little_h {
                if !lh.is_finite() || lh <= 0.0 {
                    return Err(ApiError::bad_request("`little_h` must be finite and > 0"));
                }
                args.push("--little-h".to_string());
                args.push(format!("{lh}"));
            }

            let raw_json =
                tokio::task::spawn_blocking(move || run_spectra_bridge_blocking(&args))
                    .await
                    .map_err(|e| ApiError::internal(format!("Bridge match task failed: {e}")))??;
            let val: Value = serde_json::from_str(&raw_json)
                .map_err(|e| ApiError::internal(format!("Invalid bridge match JSON: {e}")))?;
            Ok(Json(val))
        }
        _ => unreachable!(),
    }
}

/// `GET /api/tng/spectra/cache`
///
/// Inspects cached TNG SALSA spectra JSON slices and HDF5 archives on disk.
pub async fn tng_spectra_cache_handler(
    State(state): State<AppState>,
) -> Result<Json<TngSpectraCacheResponse>, ApiError> {
    let cache_dir = tng_spectra_cache_dir(&state);
    let report = tokio::task::spawn_blocking(move || scan_spectra_cache_blocking(&cache_dir))
        .await
        .map_err(|e| ApiError::internal(format!("Cache scan task failed: {e}")))?;
    Ok(Json(report))
}

// ============================================================================
// 9. Loopback Mock-Upstream Axum Integration Tests (Zero External Network)
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use crate::build_router;
    use axum::{
        body::Body,
        extract::Query as AxumQuery,
        http::{header, Request},
        routing::get,
        Router,
    };
    use http_body_util::BodyExt;
    use std::sync::atomic::AtomicUsize;
    use std::sync::Arc;
    use tower::ServiceExt;

    struct MockCounters {
        files_hits: AtomicUsize,
        spectrum_hits: AtomicUsize,
        last_api_key: std::sync::Mutex<Option<String>>,
    }

    #[derive(Deserialize)]
    struct MockIndexQuery {
        index: Option<String>,
    }

    async fn spawn_mock_tng_server() -> (String, Arc<MockCounters>) {
        let counters = Arc::new(MockCounters {
            files_hits: AtomicUsize::new(0),
            spectrum_hits: AtomicUsize::new(0),
            last_api_key: std::sync::Mutex::new(None),
        });

        let c_files = Arc::clone(&counters);
        let c_spec = Arc::clone(&counters);
        let c_big = Arc::clone(&counters);
        let c_404 = Arc::clone(&counters);

        let app = Router::new()
            .route(
                "/api/TNG50-1/files/abs_spectra/",
                get(move |headers: HeaderMap| {
                    let c = Arc::clone(&c_files);
                    async move {
                        let key = headers
                            .get("api-key")
                            .and_then(|v| v.to_str().ok())
                            .map(str::to_string);
                        if key.as_deref() != Some("test-secret-key") {
                            return (
                                StatusCode::UNAUTHORIZED,
                                Json(json!({"detail": "Invalid API key"})),
                            )
                                .into_response();
                        }
                        c.files_hits.fetch_add(1, Ordering::SeqCst);
                        *c.last_api_key.lock().unwrap() = key;
                        Json(json!({
                            "files": [
                                {
                                    "name": "abs_spectra_TNG50-1_z0.7_n1000d2-fullbox_DESI_MgII.hdf5",
                                    "url": "https://www.tng-project.org/api/TNG50-1/files/abs_spectra_TNG50-1_z0.7_n1000d2-fullbox_DESI_MgII.hdf5",
                                    "size": 1048576
                                },
                                {
                                    "name": "abs_spectra_TNG50-1_z0.0_n1000d2-fullbox_COS-G130M_OVI.hdf5",
                                    "url": "https://www.tng-project.org/api/TNG50-1/files/abs_spectra_TNG50-1_z0.0_n1000d2-fullbox_COS-G130M_OVI.hdf5",
                                    "size": 2097152
                                }
                            ]
                        }))
                        .into_response()
                    }
                }),
            )
            .route(
                "/api/TNG50-1/files/abs_spectra_TNG50-1_z0.7_n1000d2-fullbox_DESI_MgII.json",
                get(move |headers: HeaderMap, AxumQuery(q): AxumQuery<MockIndexQuery>| {
                    let c = Arc::clone(&c_spec);
                    async move {
                        let key = headers
                            .get("api-key")
                            .and_then(|v| v.to_str().ok())
                            .map(str::to_string);
                        if key.as_deref() != Some("test-secret-key") {
                            return (
                                StatusCode::UNAUTHORIZED,
                                Json(json!({"detail": "Auth required"})),
                            )
                                .into_response();
                        }
                        c.spectrum_hits.fetch_add(1, Ordering::SeqCst);
                        let idx: usize = q
                            .index
                            .as_deref()
                            .and_then(|s| s.parse::<usize>().ok())
                            .unwrap_or(777);
                        // Synthetic MgII 2796 profile at z = 0.7 (obs center ~ 4753.8 Å)
                        let wave = vec![4752.0, 4753.0, 4753.8, 4754.6, 4755.6];
                        let flux = vec![1.0, 0.72, 0.35, 0.74, 1.0];
                        let tau = vec![0.0, 0.33, 1.05, 0.30, 0.0];
                        Json(json!({
                            "simName": "TNG50-1",
                            "redshift": 0.7,
                            "snapshot": 59,
                            "instrument": "DESI",
                            "ray_index": idx,
                            "count": 1000000,
                            "lineNames": ["MgII_2796"],
                            "wave": wave,
                            "flux": flux,
                            "tau_MgII_2796": tau,
                            "EW_MgII_2796": 0.85,
                            "N_MgII_2796": 3.16227766e13,
                            "v90_MgII_2796": 62.5,
                            "ray_pos": [17500.0, 17500.0, 0.0],
                            "ray_dir": [0.0, 0.0, 1.0],
                            "ray_total_dl": 35000.0
                        }))
                        .into_response()
                    }
                }),
            )
            .route(
                "/api/TNG50-1/files/abs_spectra_TNG50-1_z0.0_n1000d2-fullbox_idealized_OVII.json",
                get(move || {
                    let _ = &c_big;
                    async move {
                        // Oversized payload (> 16 MiB)
                        let big = "a".repeat(MAX_SPECTRUM_JSON_BYTES + 1024);
                        (StatusCode::OK, big).into_response()
                    }
                }),
            )
            .route(
                "/api/TNG50-1/files/abs_spectra_TNG50-1_z6.0_n1000d2-fullbox_idealized_FeI.json",
                get(move || {
                    let _ = &c_404;
                    async move {
                        (StatusCode::NOT_FOUND, Json(json!({"detail": "Not found"})))
                            .into_response()
                    }
                }),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind loopback mock");
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (format!("http://{addr}/api"), counters)
    }

    fn make_test_app(api_base: String) -> (Router, PathBuf) {
        let seq = SPECTRA_TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
        let cache_dir = std::env::temp_dir().join(format!(
            "cgs-tng-spectra-test-{}-{seq}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&cache_dir);
        std::fs::create_dir_all(&cache_dir).unwrap();

        let cfg = TngApiConfig {
            api_base,
            server_api_key: None,
            request_timeout: Duration::from_secs(10),
            download_timeout: Duration::from_secs(30),
            retry_delays_ms: vec![],
        };
        let state = AppState::new(PathBuf::from("nonexistent_ui"), cache_dir.clone())
            .with_tng_api_config(cfg);
        (build_router(state), cache_dir)
    }

    async fn read_json_body(resp: axum::response::Response) -> (StatusCode, Value) {
        let status = resp.status();
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        (status, val)
    }

    #[tokio::test]
    async fn test_catalog_endpoint_returns_full_salsa_registry() {
        let (app, cache_dir) = make_test_app("http://127.0.0.1:1/api".to_string());
        let resp = app
            .oneshot(
                Request::builder()
                    .uri("/api/tng/spectra/catalog")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let (status, body) = read_json_body(resp).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["simulations"].as_array().unwrap().len(), 4);
        assert_eq!(body["redshifts"].as_array().unwrap().len(), 14);
        assert_eq!(body["instruments"].as_array().unwrap().len(), 9);
        assert_eq!(body["ions"].as_array().unwrap().len(), 22);
        assert_eq!(body["sightline_configs"].as_array().unwrap().len(), 3);
        assert!(body["supported_modes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v == "tng_spectra_only"));
        let _ = std::fs::remove_dir_all(&cache_dir);
    }

    #[tokio::test]
    async fn test_files_endpoint_requires_key_and_filters_results() {
        let (mock_base, counters) = spawn_mock_tng_server().await;
        let (app, cache_dir) = make_test_app(mock_base);

        // Missing API key -> 401
        let resp_unauth = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/tng/spectra/files?sim=TNG50-1")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let (st_unauth, body_unauth) = read_json_body(resp_unauth).await;
        assert_eq!(st_unauth, StatusCode::UNAUTHORIZED);
        assert!(body_unauth["error"]
            .as_str()
            .unwrap()
            .contains("API key"));

        // Valid `api-key` header + ion filter -> 200 with filtered file
        let resp_ok = app
            .oneshot(
                Request::builder()
                    .uri("/api/tng/spectra/files?sim=TNG50-1&snap=59&ion=MgII")
                    .header("api-key", "test-secret-key")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let (st_ok, body_ok) = read_json_body(resp_ok).await;
        assert_eq!(st_ok, StatusCode::OK);
        assert_eq!(body_ok["total_files"], 1);
        assert_eq!(
            body_ok["files"][0]["filename"],
            "abs_spectra_TNG50-1_z0.7_n1000d2-fullbox_DESI_MgII.hdf5"
        );
        assert_eq!(counters.files_hits.load(Ordering::SeqCst), 1);

        let _ = std::fs::remove_dir_all(&cache_dir);
    }

    #[tokio::test]
    async fn test_fetch_single_spectrum_write_through_cache_hit_and_cache_inspect() {
        let (mock_base, counters) = spawn_mock_tng_server().await;
        let (app, cache_dir) = make_test_app(mock_base);

        let req_body = json!({
            "sim": "TNG50-1",
            "snap": 59,
            "config": "n1000d2-fullbox",
            "instrument": "DESI",
            "ion": "MgII",
            "index": 42,
            "subhalo_pos_ckpc_h": [17500.0, 17500.0, 1000.0]
        });

        // 1st request -> hits mock upstream & writes atomic cache file
        let resp1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/spectra/fetch")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("x-tng-api-key", "test-secret-key")
                    .body(Body::from(req_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        let (st1, b1) = read_json_body(resp1).await;
        assert_eq!(st1, StatusCode::OK, "body: {b1}");
        assert_eq!(b1["source"], "tng_api");
        assert_eq!(b1["cache_hit"], false);
        assert_eq!(b1["ray_index"], 42);
        assert_eq!(b1["lines"][0]["line_name"], "MgII_2796");
        assert!((b1["lines"][0]["ew_rest_a"].as_f64().unwrap() - 0.5).abs() < 1e-6);
        assert!((b1["lines"][0]["log10_n_cm2"].as_f64().unwrap() - 13.5).abs() < 1e-3);
        assert!(b1["cutout_geometry"]["b_kpc"].as_f64().unwrap() < 1e-6);
        assert_eq!(counters.spectrum_hits.load(Ordering::SeqCst), 1);

        // 2nd request -> served from disk cache (even without API key header!), zero upstream hits
        let resp2 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/spectra/fetch")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(req_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        let (st2, b2) = read_json_body(resp2).await;
        assert_eq!(st2, StatusCode::OK);
        assert_eq!(b2["source"], "disk_cache");
        assert_eq!(b2["cache_hit"], true);
        assert_eq!(b2["ray_index"], 42);
        assert_eq!(counters.spectrum_hits.load(Ordering::SeqCst), 1);

        // Inspect `/api/tng/spectra/cache` -> lists the cached spectrum
        let resp_cache = app
            .oneshot(
                Request::builder()
                    .uri("/api/tng/spectra/cache")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let (st_c, bc) = read_json_body(resp_cache).await;
        assert_eq!(st_c, StatusCode::OK);
        assert_eq!(bc["total_files"], 1);
        assert_eq!(bc["spectra_entries"][0]["sim"], "TNG50-1");
        assert_eq!(bc["spectra_entries"][0]["snap"], 59);
        assert_eq!(bc["spectra_entries"][0]["ray_index"], 42);

        let _ = std::fs::remove_dir_all(&cache_dir);
    }

    #[tokio::test]
    async fn test_fetch_nearest_sightline_and_sightlines_4x4_tile_matching() {
        let (mock_base, _counters) = spawn_mock_tng_server().await;
        let (app, cache_dir) = make_test_app(mock_base);

        // Center of TNG50-1 box (17500, 17500) -> grid cell (ix=500, iy=500)
        // In 4x4 tile layout (tile_n=250): tx=2, ty=2 -> tile_idx=10 -> global_idx = 10 * 62500 = 625000
        let sl_req = json!({
            "sim": "TNG50-1",
            "snap": 59,
            "config": "n1000d2-fullbox",
            "instrument": "DESI",
            "ion": "MgII",
            "subhalo_pos_ckpc_h": [17500.0, 17500.0, 10000.0],
            "max_b_kpc": 50.0,
            "limit": 5
        });
        let resp_sl = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/spectra/sightlines")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(sl_req.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        let (st_sl, b_sl) = read_json_body(resp_sl).await;
        assert_eq!(st_sl, StatusCode::OK, "body: {b_sl}");
        assert_eq!(b_sl["matching_mode"], "uniform_4x4_tile_o1");
        assert_eq!(b_sl["sightlines"][0]["ray_index"], 625_000);
        assert!(b_sl["sightlines"][0]["b_kpc"].as_f64().unwrap() < 1e-6);

        // Fetch nearest sightline automatically resolves to 625000
        let fetch_nearest = json!({
            "sim": "TNG50-1",
            "snap": 59,
            "config": "n1000d2-fullbox",
            "instrument": "DESI",
            "ion": "MgII",
            "index": "nearest",
            "subhalo_pos_ckpc_h": [17500.0, 17500.0, 10000.0]
        });
        let resp_f = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/spectra/fetch")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("api-key", "test-secret-key")
                    .body(Body::from(fetch_nearest.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        let (st_f, b_f) = read_json_body(resp_f).await;
        assert_eq!(st_f, StatusCode::OK, "body: {b_f}");
        assert_eq!(b_f["ray_index"], 625_000);

        let _ = std::fs::remove_dir_all(&cache_dir);
    }

    #[tokio::test]
    async fn test_error_handling_401_404_and_oversized_response() {
        let (mock_base, _counters) = spawn_mock_tng_server().await;
        let (app, cache_dir) = make_test_app(mock_base);

        // 401 unauthorized (wrong key)
        let bad_auth = json!({
            "sim": "TNG50-1",
            "snap": 59,
            "instrument": "DESI",
            "ion": "MgII",
            "index": 1
        });
        let resp_401 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/spectra/fetch")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("api-key", "wrong-key")
                    .body(Body::from(bad_auth.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        let (st_401, body_401) = read_json_body(resp_401).await;
        assert_eq!(st_401, StatusCode::UNAUTHORIZED);
        assert!(!body_401.to_string().contains("wrong-key"));

        // 404 not found
        let not_found_req = json!({
            "sim": "TNG50-1",
            "snap": 13,
            "instrument": "idealized",
            "ion": "FeI",
            "index": 1
        });
        let resp_404 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/spectra/fetch")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("api-key", "test-secret-key")
                    .body(Body::from(not_found_req.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_404.status(), StatusCode::NOT_FOUND);

        // Oversized (> 16 MiB) -> 413 Payload Too Large
        let big_req = json!({
            "sim": "TNG50-1",
            "snap": 99,
            "instrument": "idealized",
            "ion": "OVII",
            "index": 0
        });
        let resp_big = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/spectra/fetch")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("api-key", "test-secret-key")
                    .body(Body::from(big_req.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_big.status(), StatusCode::PAYLOAD_TOO_LARGE);

        let _ = std::fs::remove_dir_all(&cache_dir);
    }

    #[tokio::test]
    async fn test_load_local_hdf5_bridge_inspect_match_and_extract() {
        let python = resolve_python_executable();
        let has_h5py = std::process::Command::new(&python)
            .args(["-c", "import h5py, numpy"])
            .status()
            .is_ok_and(|s| s.success());
        if !has_h5py {
            if std::env::var("CGS_REQUIRE_H5").ok().as_deref() == Some("1") {
                panic!("CGS_REQUIRE_H5=1 but h5py/numpy not available in {python}");
            }
            return;
        }

        let (app, cache_dir) = make_test_app("http://127.0.0.1:1/api".to_string());
        let h5_path = cache_dir.join("abs_spectra_TNG-Cluster_z0.1_n50d2-rndzoomhalos_COS-G130M_OVI.hdf5");

        // Create a tiny valid synthetic SALSA HDF5 fixture via Python
        let py_create = format!(
            r#"
import h5py, numpy as np
with h5py.File({:?}, "w") as f:
    f.attrs["simName"] = "TNG-Cluster"
    f.attrs["redshift"] = 0.1
    f.attrs["snapshot"] = 91
    f.attrs["instrument"] = "COS-G130M"
    f.attrs["lineNames"] = np.array([b"OVI_1031"])
    f.attrs["count"] = 3
    f.create_dataset("wave", data=np.array([1134.5, 1135.1, 1135.7], dtype=np.float64))
    f.create_dataset("flux", data=np.array([[1.0, 0.4, 1.0], [1.0, 0.8, 1.0], [1.0, 0.9, 1.0]], dtype=np.float32))
    f.create_dataset("tau_OVI_1031", data=np.array([[0.0, 0.9, 0.0], [0.0, 0.2, 0.0], [0.0, 0.1, 0.0]], dtype=np.float32))
    f.create_dataset("EW_OVI_1031", data=np.array([0.44, 0.11, 0.05], dtype=np.float32))
    f.create_dataset("N_OVI_1031", data=np.array([1e14, 2e13, 1e13], dtype=np.float32))
    f.create_dataset("v90_OVI_1031", data=np.array([75.0, 42.0, 30.0], dtype=np.float32))
    f.create_dataset("ray_pos", data=np.array([[1000.0, 1000.0, 0.0], [1050.0, 1000.0, 0.0], [5000.0, 5000.0, 0.0]], dtype=np.float32))
    f.create_dataset("ray_dir", data=np.array([0.0, 0.0, 1.0], dtype=np.float64))
    f.create_dataset("ray_total_dl", data=np.float64(680000.0))
"#,
            h5_path.display().to_string()
        );
        let st = std::process::Command::new(&python)
            .args(["-c", &py_create])
            .status()
            .expect("create synthetic HDF5");
        assert!(st.success());

        // 1. Inspect via `/api/tng/spectra/load-local`
        let inspect_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/spectra/load-local")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({"path": h5_path.display().to_string(), "action": "inspect"})
                            .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        let (st_i, bi) = read_json_body(inspect_resp).await;
        assert_eq!(st_i, StatusCode::OK, "inspect body: {bi}");
        assert_eq!(bi["file_kind"], "abs_spectra");
        assert_eq!(bi["sim_name"], "TNG-Cluster");
        assert_eq!(bi["n_spec"], 3);

        // 2. Match random-grid sightlines via `/api/tng/spectra/sightlines`
        let sl_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/spectra/sightlines")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "sim": "TNG-Cluster",
                            "snap": 91,
                            "config": "n50d2-rndzoomhalos",
                            "subhalo_pos_ckpc_h": [1000.0, 1000.0, 1000.0],
                            "max_b_kpc": 100.0,
                            "local_path": h5_path.display().to_string()
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        let (st_s, bs) = read_json_body(sl_resp).await;
        assert_eq!(st_s, StatusCode::OK, "sightlines body: {bs}");
        assert_eq!(bs["matching_mode"], "local_hdf5_bridge");
        assert_eq!(bs["total_matched"], 2);
        assert_eq!(bs["sightlines"][0]["ray_index"], 0);
        assert!((bs["sightlines"][0]["lines"]["OVI_1031"]["log10_n_cm2"].as_f64().unwrap() - 14.0).abs() < 1e-4);

        // 3. Extract spectrum index 0 via `/api/tng/spectra/load-local`
        let ex_resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/spectra/load-local")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "path": h5_path.display().to_string(),
                            "action": "extract",
                            "index": 0,
                            "subhalo_pos_ckpc_h": [1000.0, 1000.0, 1000.0]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        let (st_e, be) = read_json_body(ex_resp).await;
        assert_eq!(st_e, StatusCode::OK, "extract body: {be}");
        assert_eq!(be["source"], "local_hdf5");
        assert_eq!(be["ray_index"], 0);
        assert_eq!(be["lines"][0]["line_name"], "OVI_1031");
        assert!((be["lines"][0]["ew_rest_a"].as_f64().unwrap() - 0.4).abs() < 1e-4);
        assert!((be["lines"][0]["dv90_kms"].as_f64().unwrap() - 75.0).abs() < 1e-4);

        let _ = std::fs::remove_dir_all(&cache_dir);
    }

    #[tokio::test]
    async fn test_redirect_strips_api_key_on_signed_token_and_blocks_disallowed_host() {
        let saw_key_on_signed = Arc::new(AtomicUsize::new(0));
        let saw_signed_hit = Arc::new(AtomicUsize::new(0));
        let k_flag = Arc::clone(&saw_key_on_signed);
        let h_flag = Arc::clone(&saw_signed_hit);

        let mock = Router::new()
            .route(
                "/api/TNG50-1/files/abs_spectra_TNG50-1_z0.0_n1000d2-fullbox_idealized_HI.json",
                get(|| async move {
                    (
                        StatusCode::FOUND,
                        [(header::LOCATION, "/signed/slice.json?token=abc123")],
                    )
                        .into_response()
                }),
            )
            .route(
                "/signed/slice.json",
                get(move |headers: HeaderMap| {
                    let k = Arc::clone(&k_flag);
                    let h = Arc::clone(&h_flag);
                    async move {
                        h.fetch_add(1, Ordering::SeqCst);
                        if headers.contains_key("api-key") {
                            k.fetch_add(1, Ordering::SeqCst);
                        }
                        Json(json!({
                            "simName": "TNG50-1",
                            "redshift": 0.0,
                            "snapshot": 99,
                            "instrument": "idealized",
                            "ray_index": 7,
                            "lineNames": ["HI_1215"],
                            "wave": [1215.0, 1215.67, 1216.3],
                            "flux": [1.0, 0.2, 1.0],
                            "tau_HI_1215": [0.0, 1.6, 0.0],
                            "EW_HI_1215": 0.35
                        }))
                        .into_response()
                    }
                }),
            )
            .route(
                "/api/TNG50-1/files/abs_spectra_TNG50-1_z0.0_n1000d2-fullbox_idealized_CIV.json",
                get(|| async move {
                    (
                        StatusCode::FOUND,
                        [(header::LOCATION, "https://evil.example.com/steal")],
                    )
                        .into_response()
                }),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, mock).await;
        });

        let (app, cache_dir) = make_test_app(format!("http://{addr}/api"));

        // Signed-token redirect succeeds AND strips `api-key`
        let resp_ok = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/spectra/fetch")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("x-tng-api-key", "super-secret-key")
                    .body(Body::from(
                        json!({
                            "sim": "TNG50-1",
                            "snap": 99,
                            "instrument": "idealized",
                            "ion": "HI",
                            "index": 7
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_ok.status(), StatusCode::OK);
        assert_eq!(saw_signed_hit.load(Ordering::SeqCst), 1);
        assert_eq!(saw_key_on_signed.load(Ordering::SeqCst), 0);

        // Redirect to disallowed external host is refused with 502 Bad Gateway
        let resp_bad = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/spectra/fetch")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("x-tng-api-key", "super-secret-key")
                    .body(Body::from(
                        json!({
                            "sim": "TNG50-1",
                            "snap": 99,
                            "instrument": "idealized",
                            "ion": "CIV",
                            "index": 7
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        let (st_bad, body_bad) = read_json_body(resp_bad).await;
        assert_eq!(st_bad, StatusCode::BAD_GATEWAY);
        assert!(body_bad["error"]
            .as_str()
            .unwrap()
            .contains("non-allowlisted"));

        let _ = std::fs::remove_dir_all(&cache_dir);
    }

    #[tokio::test]
    async fn test_validation_rejects_traversal_non_hdf5_and_random_grid_without_local_file() {
        let (app, cache_dir) = make_test_app("http://127.0.0.1:1/api".to_string());

        // Path traversal in `sim`
        let r1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/tng/spectra/files?sim=..%2Fetc&source=cache")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r1.status(), StatusCode::BAD_REQUEST);

        // Non-HDF5 local file rejected
        let r2 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/spectra/load-local")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(json!({"path": "/etc/passwd"}).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r2.status(), StatusCode::BAD_REQUEST);

        // Random-grid sightlines without local HDF5 returns actionable 400
        let r3 = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/spectra/sightlines")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "sim": "TNG-Cluster",
                            "snap": 91,
                            "config": "n50d2-rndzoomhalos",
                            "subhalo_pos_ckpc_h": [1000.0, 1000.0, 1000.0]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        let (st3, b3) = read_json_body(r3).await;
        assert_eq!(st3, StatusCode::BAD_REQUEST);
        assert!(b3["error"].as_str().unwrap().contains("local_path"));

        // Non-finite redshift tags in filenames are rejected by parse_salsa_filename
        assert!(parse_salsa_filename(
            "abs_spectra_TNG50-1_zNaN_n1000d2-fullbox_COS-G130M_OVI.hdf5"
        )
        .is_none());
        assert!(parse_salsa_filename(
            "abs_spectra_TNG50-1_zinf_n1000d2-fullbox_COS-G130M_OVI.hdf5"
        )
        .is_none());
        assert!(
            parse_salsa_filename("integral_TNG50-1_zNaN_n1000d2-fullbox_frm.hdf5").is_none()
        );

        let _ = std::fs::remove_dir_all(&cache_dir);
    }

    #[tokio::test]
    async fn test_load_local_rejects_parent_dir_traversal_and_symlink_extension_bypass() {
        let (app, cache_dir) = make_test_app("http://127.0.0.1:1/api".to_string());
        let sub_dir = cache_dir.join("sub");
        std::fs::create_dir_all(&sub_dir).unwrap();
        let dummy_h5 = cache_dir.join("real.hdf5");
        std::fs::write(&dummy_h5, b"not-a-real-hdf5").unwrap();

        // 1. Relative `..` traversal rejected with 400
        let r_rel = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/spectra/load-local")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(json!({"path": "../real.hdf5"}).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r_rel.status(), StatusCode::BAD_REQUEST);

        // 2. Embedded `..` traversal resolving to an existing `.hdf5` file still rejected with 400
        let traversal_path = format!("{}/../real.hdf5", sub_dir.display());
        let r_emb = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/spectra/load-local")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(json!({"path": traversal_path}).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r_emb.status(), StatusCode::BAD_REQUEST);

        // 3. Symlink `evil.hdf5 -> secret.txt` rejected with 400 after canonicalization
        #[cfg(unix)]
        {
            let secret_txt = cache_dir.join("secret.txt");
            std::fs::write(&secret_txt, b"top secret").unwrap();
            let evil_link = cache_dir.join("evil.hdf5");
            std::os::unix::fs::symlink(&secret_txt, &evil_link).unwrap();

            let r_sym = app
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/tng/spectra/load-local")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            json!({"path": evil_link.display().to_string()}).to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r_sym.status(), StatusCode::BAD_REQUEST);
        }

        let _ = std::fs::remove_dir_all(&cache_dir);
    }

    #[tokio::test]
    async fn test_cached_spectrum_does_not_leak_cutout_geometry_and_aligns_snap_none_key() {
        let upstream_hits = Arc::new(AtomicUsize::new(0));
        let hits_clone = Arc::clone(&upstream_hits);

        let mock = Router::new().route(
            "/api/TNG50-1/files/abs_spectra_TNG50-1_z0.15_n1000d2-fullbox_idealized_OVI.json",
            get(move || {
                let c = Arc::clone(&hits_clone);
                async move {
                    c.fetch_add(1, Ordering::SeqCst);
                    Json(json!({
                        "simName": "TNG50-1",
                        "redshift": 0.15,
                        "snapshot": 87,
                        "instrument": "idealized",
                        "ray_index": 42,
                        "ray_pos": [1050.0, 1000.0, 0.0],
                        "ray_dir": [0.0, 0.0, 1.0],
                        "ray_total_dl": 35000.0,
                        "lineNames": ["OVI_1031"],
                        "wave": [1186.0, 1186.7, 1187.4],
                        "flux": [1.0, 0.5, 1.0],
                        "tau_OVI_1031": [0.0, 0.7, 0.0],
                        "EW_OVI_1031": 0.25
                    }))
                }
            }),
        );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, mock).await;
        });

        let (app, cache_dir) = make_test_app(format!("http://{addr}/api"));

        // 1. First fetch WITH subhalo_pos_ckpc_h and non-standard z_tag (snap=None in request,
        //    snapshot=87 in upstream JSON).
        let resp1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/spectra/fetch")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("x-tng-api-key", "test-key")
                    .body(Body::from(
                        json!({
                            "sim": "TNG50-1",
                            "z_tag": "0.15",
                            "instrument": "idealized",
                            "ion": "OVI",
                            "index": 42,
                            "subhalo_pos_ckpc_h": [1000.0, 1000.0, 1000.0]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        let (st1, b1) = read_json_body(resp1).await;
        assert_eq!(st1, StatusCode::OK, "resp1: {b1}");
        assert_eq!(b1["cache_hit"], false);
        assert!(b1["cutout_geometry"].is_object());
        let b_kpc_1 = b1["cutout_geometry"]["b_kpc"].as_f64().unwrap();
        assert_eq!(upstream_hits.load(Ordering::SeqCst), 1);

        // Verify persisted disk cache file does NOT store cutout_geometry.
        let disk_path = b1["cache_path"].as_str().unwrap();
        let disk_json: Value =
            serde_json::from_str(&std::fs::read_to_string(disk_path).unwrap()).unwrap();
        assert!(
            disk_json["cutout_geometry"].is_null(),
            "persisted cache file must not store cutout_geometry: {disk_json}"
        );

        // 2. Second fetch WITHOUT subhalo_pos_ckpc_h must hit disk cache (same snap=None key)
        //    and MUST NOT leak the prior caller's cutout_geometry.
        let resp2 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/spectra/fetch")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("x-tng-api-key", "test-key")
                    .body(Body::from(
                        json!({
                            "sim": "TNG50-1",
                            "z_tag": "0.15",
                            "instrument": "idealized",
                            "ion": "OVI",
                            "index": 42
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        let (st2, b2) = read_json_body(resp2).await;
        assert_eq!(st2, StatusCode::OK, "resp2: {b2}");
        assert_eq!(b2["cache_hit"], true);
        assert!(
            b2["cutout_geometry"].is_null(),
            "cache hit without subhalo_pos_ckpc_h must not leak cutout_geometry: {b2}"
        );
        assert_eq!(upstream_hits.load(Ordering::SeqCst), 1);

        // 3. Third fetch WITH a different subhalo_pos_ckpc_h hits cache and recomputes geometry.
        let resp3 = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/spectra/fetch")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("x-tng-api-key", "test-key")
                    .body(Body::from(
                        json!({
                            "sim": "TNG50-1",
                            "z_tag": "0.15",
                            "instrument": "idealized",
                            "ion": "OVI",
                            "index": 42,
                            "subhalo_pos_ckpc_h": [1250.0, 1000.0, 1000.0]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        let (st3, b3) = read_json_body(resp3).await;
        assert_eq!(st3, StatusCode::OK, "resp3: {b3}");
        assert_eq!(b3["cache_hit"], true);
        assert!(b3["cutout_geometry"].is_object());
        let b_kpc_3 = b3["cutout_geometry"]["b_kpc"].as_f64().unwrap();
        assert!(
            (b_kpc_3 - b_kpc_1).abs() > 1.0,
            "recomputed b_kpc ({b_kpc_3}) should differ from first caller ({b_kpc_1})"
        );
        assert_eq!(upstream_hits.load(Ordering::SeqCst), 1);

        let _ = std::fs::remove_dir_all(&cache_dir);
    }
}
