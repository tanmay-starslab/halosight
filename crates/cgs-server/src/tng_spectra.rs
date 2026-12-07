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
//! - `POST /api/tng/spectra/download-archive` — Bounded async streaming download of a SALSA HDF5
//!   archive (or `dm`/`frm` integral HDF5) with atomic `.part` -> `.hdf5` commit.
//! - `GET  /api/tng/spectra/download-archive/{job_id}` — Live progress polling for archive downloads.
//! - `POST /api/tng/spectra/export-sightlines` — Multi-sightline geometry & column-density CSV/JSON export.
//!
//! Security & Reliability Invariants:
//! - User's TNG API key (`x-tng-api-key` or `api-key` header, or `TNG_API_KEY` env) is NEVER
//!   logged, persisted to disk, or echoed in error messages.
//! - Redirects are followed manually (up to 5 hops) only to allowlisted hosts (`*.tng-project.org`,
//!   `*.mpcdf.mpg.de`, or loopback in tests). `api-key` is NEVER sent to non-`tng-project.org`
//!   hosts or signed-token redirects.
//! - Outbound JSON responses are stream-capped at 16 MiB and bounded by `request_timeout`.
//! - Archive downloads are stream-capped (2 GiB default, configurable up to 32 GiB), written
//!   asynchronously via `tokio::fs`, and committed atomically from `.part` to `.hdf5`.
//! - All blocking filesystem and Python HDF5 bridge subprocess work runs in `tokio::task::spawn_blocking`.
//! - Every numeric float in API responses and exports is strictly verified finite (no NaN/Inf).

use axum::{
    extract::{Path as AxumPath, Query, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::io::temet_spectra::{
    build_abs_spectra_api_path, build_abs_spectra_filename, build_integral_api_path,
    build_integral_filename, match_uniform_fullbox_rays, parse_salsa_filename,
    parse_temet_spectrum_json, salsa_epoch_by_redshift, salsa_epoch_by_tng_snapshot,
    salsa_instrument_spec, salsa_integral_field_spec, salsa_ion_spec, salsa_registry_catalog,
    salsa_sightline_config_spec, salsa_simulation_spec, temet_payload_to_ion_spectra,
    temet_ray_to_cutout_rayspec, CutoutRayGeometry, ParsedSalsaFilename, SalsaEpochSpec,
    SalsaInstrumentSpec, SalsaIntegralFieldSpec, SalsaIonSpec, SalsaSightlineConfigSpec,
    SalsaSimulationSpec, TemetConvertedLine, SALSA_FULLBOX_TILES_PER_DIM, TNG_LITTLE_H,
};
use cgs_core::ENGINE_VERSION;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::io::AsyncWriteExt;

use crate::tng_api::{redact_secret, sanitize_api_key, TngApiConfig};
use crate::{resolve_python_executable, AppState};

/// Maximum allowed upstream JSON response size (16 MiB stream cap).
pub const MAX_SPECTRUM_JSON_BYTES: usize = 16 * 1024 * 1024;
/// Default byte cap for bulk HDF5 archive downloads (2 GiB).
pub const DEFAULT_MAX_ARCHIVE_BYTES: u64 = 2 * 1024 * 1024 * 1024;
/// Hard ceiling on caller-requested archive byte cap (32 GiB).
pub const HARD_MAX_ARCHIVE_BYTES: u64 = 32 * 1024 * 1024 * 1024;
/// Maximum number of concurrent in-flight archive downloads allowed at once.
pub const MAX_ACTIVE_ARCHIVE_DOWNLOADS: usize = 4;
const MAX_TRACKED_ARCHIVE_JOBS: usize = 256;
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ray_dir: Option<[f64; 3]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ray_total_dl_ckpc_h: Option<f64>,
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

/// Lifecycle state of an asynchronous SALSA HDF5 archive download job.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ArchiveDownloadStatus {
    Pending,
    Downloading,
    Completed,
    Failed,
}

/// Live progress snapshot returned by `POST /api/tng/spectra/download-archive`
/// and `GET /api/tng/spectra/download-archive/{job_id}`.
/// Never stores or leaks any TNG API key or signed redirect token.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TngArchiveDownloadJob {
    pub job_id: String,
    pub filename: String,
    pub sim: String,
    pub snapshot: Option<u32>,
    pub redshift: f64,
    pub z_tag: String,
    pub config: String,
    pub instrument: Option<String>,
    pub ion: Option<String>,
    pub integral_field: Option<String>,
    pub status: ArchiveDownloadStatus,
    pub bytes_downloaded: u64,
    pub total_bytes: Option<u64>,
    pub max_bytes: u64,
    pub cache_hit: bool,
    pub local_path: Option<String>,
    pub error: Option<String>,
    pub created_unix_s: u64,
    pub updated_unix_s: u64,
}

/// Request body for `POST /api/tng/spectra/download-archive`.
#[derive(Debug, Clone, Deserialize)]
pub struct TngSpectraDownloadArchiveRequest {
    pub sim: String,
    pub snap: Option<u32>,
    pub redshift: Option<f64>,
    pub z_tag: Option<String>,
    pub config: Option<String>,
    pub instrument: Option<String>,
    /// Ion key (e.g. `"MgII"`, `"OVI"`). Required unless `integral_field` is specified.
    pub ion: Option<String>,
    /// Optional LOS integral field (`"dm"` or `"frm"`) instead of an absorption spectrum archive.
    pub integral_field: Option<String>,
    /// Optional byte cap override (defaults to 2 GiB, max 32 GiB).
    pub max_bytes: Option<u64>,
    /// Re-download even if the HDF5 archive already exists in the local TNG spectra cache.
    #[serde(default)]
    pub overwrite: bool,
}

/// Result of attempting to register a new active archive download job.
pub enum StartArchiveJobOutcome {
    /// A new `Pending` job was registered and reserved an active download slot.
    Started(TngArchiveDownloadJob),
    /// An active download targeting the same destination path is already in flight.
    Coalesced(TngArchiveDownloadJob),
    /// Active concurrent downloads reached `MAX_ACTIVE_ARCHIVE_DOWNLOADS`.
    AtCapacity { active: usize, limit: usize },
}

#[derive(Default)]
struct TngArchiveDownloadState {
    jobs: HashMap<String, TngArchiveDownloadJob>,
    /// Maps destination path -> active `job_id` for all `Pending` / `Downloading` jobs.
    /// Strictly bounded in size by `max_active_downloads`.
    active_by_dest: HashMap<PathBuf, String>,
}

/// Thread-safe in-memory tracker for bulk SALSA HDF5 archive download jobs.
/// Enforces both per-destination in-flight deduplication and a hard cap on
/// concurrent active downloads so memory, sockets, and `.part` disk usage stay bounded.
#[derive(Clone)]
pub struct TngArchiveDownloadStore {
    inner: Arc<RwLock<TngArchiveDownloadState>>,
    next_id: Arc<AtomicU64>,
    max_active_downloads: usize,
}

impl Default for TngArchiveDownloadStore {
    fn default() -> Self {
        Self::new()
    }
}

fn unix_now_s() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn evict_terminal_jobs_to_bound(state: &mut TngArchiveDownloadState) {
    if state.jobs.len() <= MAX_TRACKED_ARCHIVE_JOBS {
        return;
    }
    let mut terminal: Vec<(String, u64)> = state
        .jobs
        .iter()
        .filter(|(_, j)| {
            matches!(
                j.status,
                ArchiveDownloadStatus::Completed | ArchiveDownloadStatus::Failed
            )
        })
        .map(|(k, j)| (k.clone(), j.updated_unix_s))
        .collect();
    terminal.sort_by_key(|(_, ts)| *ts);
    let to_remove = state.jobs.len().saturating_sub(MAX_TRACKED_ARCHIVE_JOBS);
    for (k, _) in terminal.into_iter().take(to_remove) {
        state.jobs.remove(&k);
    }
}

impl TngArchiveDownloadStore {
    pub fn new() -> Self {
        Self::with_max_active(MAX_ACTIVE_ARCHIVE_DOWNLOADS)
    }

    pub fn with_max_active(max_active_downloads: usize) -> Self {
        Self {
            inner: Arc::new(RwLock::new(TngArchiveDownloadState::default())),
            next_id: Arc::new(AtomicU64::new(1)),
            max_active_downloads: max_active_downloads.clamp(1, MAX_TRACKED_ARCHIVE_JOBS),
        }
    }

    pub fn allocate_job_id(&self) -> String {
        let seq = self.next_id.fetch_add(1, Ordering::Relaxed);
        format!("tng-arch-{}-{seq}", unix_now_s())
    }

    /// Atomically coalesce an already-active download for `dest_path`, reject if at
    /// concurrency capacity, or register a new `Pending` job and reserve an active slot.
    pub fn try_start_or_coalesce(
        &self,
        dest_path: PathBuf,
        build_job: impl FnOnce(String) -> TngArchiveDownloadJob,
    ) -> StartArchiveJobOutcome {
        let mut state = self
            .inner
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());

        if let Some(existing_id) = state.active_by_dest.get(&dest_path).cloned() {
            if let Some(existing_job) = state.jobs.get(&existing_id) {
                if matches!(
                    existing_job.status,
                    ArchiveDownloadStatus::Pending | ArchiveDownloadStatus::Downloading
                ) {
                    return StartArchiveJobOutcome::Coalesced(existing_job.clone());
                }
            }
            // Stale mapping: remove before continuing.
            state.active_by_dest.remove(&dest_path);
        }

        if state.active_by_dest.len() >= self.max_active_downloads {
            return StartArchiveJobOutcome::AtCapacity {
                active: state.active_by_dest.len(),
                limit: self.max_active_downloads,
            };
        }

        let job_id = self.allocate_job_id();
        let job = build_job(job_id.clone());
        state.active_by_dest.insert(dest_path, job_id.clone());
        state.jobs.insert(job_id, job.clone());
        evict_terminal_jobs_to_bound(&mut state);
        StartArchiveJobOutcome::Started(job)
    }

    pub fn insert(&self, job: TngArchiveDownloadJob) {
        let mut state = self
            .inner
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        state.jobs.insert(job.job_id.clone(), job);
        evict_terminal_jobs_to_bound(&mut state);
    }

    pub fn get(&self, job_id: &str) -> Option<TngArchiveDownloadJob> {
        self.inner
            .read()
            .ok()
            .and_then(|s| s.jobs.get(job_id).cloned())
    }

    pub fn list(&self) -> Vec<TngArchiveDownloadJob> {
        let mut jobs: Vec<TngArchiveDownloadJob> = self
            .inner
            .read()
            .map(|s| s.jobs.values().cloned().collect())
            .unwrap_or_default();
        jobs.sort_by(|a, b| {
            b.updated_unix_s
                .cmp(&a.updated_unix_s)
                .then_with(|| b.job_id.cmp(&a.job_id))
        });
        jobs
    }

    pub fn active_count(&self) -> usize {
        self.inner
            .read()
            .map(|s| s.active_by_dest.len())
            .unwrap_or(0)
    }

    pub fn len(&self) -> usize {
        self.inner.read().map(|s| s.jobs.len()).unwrap_or(0)
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    pub fn set_downloading(&self, job_id: &str, total_bytes: Option<u64>) {
        if let Ok(mut state) = self.inner.write() {
            if let Some(j) = state.jobs.get_mut(job_id) {
                j.status = ArchiveDownloadStatus::Downloading;
                if total_bytes.is_some() {
                    j.total_bytes = total_bytes;
                }
                j.updated_unix_s = unix_now_s();
            }
        }
    }

    pub fn update_progress(&self, job_id: &str, bytes_downloaded: u64) {
        if let Ok(mut state) = self.inner.write() {
            if let Some(j) = state.jobs.get_mut(job_id) {
                j.bytes_downloaded = bytes_downloaded;
                j.updated_unix_s = unix_now_s();
            }
        }
    }

    pub fn complete(
        &self,
        job_id: &str,
        dest_path: &Path,
        bytes_downloaded: u64,
        local_path: String,
    ) {
        let mut state = self
            .inner
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(j) = state.jobs.get_mut(job_id) {
            j.status = ArchiveDownloadStatus::Completed;
            j.bytes_downloaded = bytes_downloaded;
            if j.total_bytes.is_none() {
                j.total_bytes = Some(bytes_downloaded);
            }
            j.local_path = Some(local_path);
            j.error = None;
            j.updated_unix_s = unix_now_s();
        }
        if state
            .active_by_dest
            .get(dest_path)
            .is_some_and(|id| id == job_id)
        {
            state.active_by_dest.remove(dest_path);
        }
    }

    pub fn fail(&self, job_id: &str, dest_path: &Path, error_msg: String) {
        let mut state = self
            .inner
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(j) = state.jobs.get_mut(job_id) {
            j.status = ArchiveDownloadStatus::Failed;
            j.error = Some(error_msg);
            j.updated_unix_s = unix_now_s();
        }
        if state
            .active_by_dest
            .get(dest_path)
            .is_some_and(|id| id == job_id)
        {
            state.active_by_dest.remove(dest_path);
        }
    }

    /// Safety-net cleanup invoked by `ActiveArchiveJobGuard::drop` if a download task
    /// exits or panics without explicitly calling `complete` or `fail`.
    fn release_active_if_unfinished(&self, dest_path: &Path, job_id: &str) {
        let mut state = self
            .inner
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if state
            .active_by_dest
            .get(dest_path)
            .is_some_and(|id| id == job_id)
        {
            state.active_by_dest.remove(dest_path);
        }
        if let Some(j) = state.jobs.get_mut(job_id) {
            if matches!(
                j.status,
                ArchiveDownloadStatus::Pending | ArchiveDownloadStatus::Downloading
            ) {
                j.status = ArchiveDownloadStatus::Failed;
                j.error = Some("Archive download task terminated unexpectedly".to_string());
                j.updated_unix_s = unix_now_s();
            }
        }
    }
}

/// RAII drop guard ensuring an active archive download slot is always released even if
/// the background task panics or is aborted.
struct ActiveArchiveJobGuard {
    store: TngArchiveDownloadStore,
    dest_path: PathBuf,
    job_id: String,
}

impl Drop for ActiveArchiveJobGuard {
    fn drop(&mut self) {
        self.store
            .release_active_if_unfinished(&self.dest_path, &self.job_id);
    }
}

/// Request body for `POST /api/tng/spectra/export-sightlines`.
///
/// Either supply `sightlines` directly (pre-matched from `/api/tng/spectra/sightlines`)
/// OR supply `sim` + `subhalo_pos_ckpc_h` (and optional epoch/config/local_path) to match
/// and export in a single request.
#[derive(Debug, Clone, Deserialize)]
pub struct TngSpectraExportSightlinesRequest {
    /// Output format: `"csv"` (default) or `"json"`.
    pub format: Option<String>,
    /// Optional line filter (e.g. `"MgII_2796"`).
    pub line_name: Option<String>,
    /// Pre-matched sightlines to export directly (skips re-matching when provided).
    pub sightlines: Option<Vec<TngSightlineEntry>>,
    pub sim: Option<String>,
    pub snap: Option<u32>,
    pub redshift: Option<f64>,
    pub z_tag: Option<String>,
    pub config: Option<String>,
    pub instrument: Option<String>,
    pub ion: Option<String>,
    pub subhalo_pos_ckpc_h: Option<[f64; 3]>,
    pub box_size_ckpc_h: Option<f64>,
    pub little_h: Option<f64>,
    pub max_b_kpc: Option<f64>,
    pub limit: Option<usize>,
    pub cutout_half_extent_kpc: Option<f64>,
    pub local_path: Option<String>,
}

/// Per-line aggregate statistics across exported sightlines.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SightlineLineSummaryStats {
    pub line_name: String,
    pub n_sightlines_with_line: usize,
    pub ew_rest_a_median: Option<f64>,
    pub ew_rest_a_mean: Option<f64>,
    pub log10_n_cm2_median: Option<f64>,
    pub log10_n_cm2_mean: Option<f64>,
    pub v90_kms_median: Option<f64>,
    pub v90_kms_mean: Option<f64>,
}

/// Multi-sightline summary statistics included in JSON sightline exports.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TngSightlinesExportSummary {
    pub total_sightlines: usize,
    pub min_b_kpc: Option<f64>,
    pub median_b_kpc: Option<f64>,
    pub max_b_kpc: Option<f64>,
    pub per_line: Vec<SightlineLineSummaryStats>,
}

/// Structured JSON export payload returned by `POST /api/tng/spectra/export-sightlines`
/// when `format = "json"`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TngSightlinesExportJson {
    pub sim: String,
    pub snapshot: Option<u32>,
    pub redshift: f64,
    pub z_tag: String,
    pub config: String,
    pub matching_mode: String,
    pub summary: TngSightlinesExportSummary,
    pub sightlines: Vec<TngSightlineEntry>,
}

// ============================================================================
// 2. Internal Error Type & Validation Helpers
// ============================================================================

pub struct ApiError {
    status: StatusCode,
    message: String,
    extra: Option<serde_json::Map<String, Value>>,
}

impl ApiError {
    fn new(status: StatusCode, message: impl Into<String>) -> Self {
        Self {
            status,
            message: message.into(),
            extra: None,
        }
    }

    fn with_extra(mut self, key: impl Into<String>, value: Value) -> Self {
        self.extra
            .get_or_insert_with(serde_json::Map::new)
            .insert(key.into(), value);
        self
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
        let mut obj = serde_json::Map::new();
        obj.insert("error".to_string(), Value::String(self.message));
        if let Some(extra) = self.extra {
            for (k, v) in extra {
                if k != "error" {
                    obj.insert(k, v);
                }
            }
        }
        (self.status, Json(Value::Object(obj))).into_response()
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
            "Snapshot {s} is not a standard SALSA epoch; provide `redshift` explicitly or use one of the 15 published SALSA snapshots"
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
        if let Some(dir) = s.ray_dir {
            check_slice_finite(&dir, "sightline.ray_dir")?;
        }
        if let Some(dl) = s.ray_total_dl_ckpc_h {
            if !dl.is_finite() {
                return Err(format!(
                    "Non-finite `ray_total_dl_ckpc_h` in sightline {}",
                    s.ray_index
                ));
            }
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
            if fname.starts_with('.') && (fname.ends_with(".tmp") || fname.ends_with(".part")) {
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

fn is_url_token_terminator(b: u8) -> bool {
    b.is_ascii_whitespace()
        || matches!(
            b,
            b')' | b']' | b'}' | b'"' | b'\'' | b',' | b';' | b'>' | b'<'
        )
}

/// Strip query strings from any embedded `http://` / `https://` URLs and redact bare
/// `token=...` query parameters so signed redirect tokens never survive in error strings.
fn strip_url_query_strings(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let bytes = raw.as_bytes();
    let mut i = 0;

    while i < bytes.len() {
        let rest = &raw[i..];
        if rest.starts_with("http://") || rest.starts_with("https://") {
            // Find the end of this URL token.
            let mut end = i;
            while end < bytes.len() && !is_url_token_terminator(bytes[end]) {
                end += 1;
            }
            let url_slice = &raw[i..end];
            if let Some(q_idx) = url_slice.find('?') {
                out.push_str(&url_slice[..q_idx]);
                out.push_str("?<redacted>");
            } else {
                out.push_str(url_slice);
            }
            i = end;
            continue;
        }

        // Defense in depth: also redact bare `token=<value>` sequences even without a scheme.
        if bytes
            .get(i..i + 6)
            .is_some_and(|s| s.eq_ignore_ascii_case(b"token="))
        {
            out.push_str(&raw[i..i + 6]);
            out.push_str("<redacted>");
            i += 6;
            while i < bytes.len() && !is_url_token_terminator(bytes[i]) && bytes[i] != b'&' {
                i += 1;
            }
            continue;
        }

        // Advance by one UTF-8 character.
        let Some(ch) = rest.chars().next() else {
            break;
        };
        out.push(ch);
        i += ch.len_utf8();
    }

    out
}

/// Scrub the caller's TNG API key and any URL query strings (such as signed `?token=...`)
/// from an error message before storing it in `TngArchiveDownloadJob.error` or returning it.
fn sanitize_error_text(raw: &str, api_key: Option<&str>) -> String {
    let no_key = redact_secret(raw, api_key);
    strip_url_query_strings(&no_key)
}

/// Remove the request URL from a `reqwest::Error` via `without_url()` and scrub any
/// residual query-string tokens or API keys.
fn sanitize_reqwest_error(err: reqwest::Error, api_key: Option<&str>) -> String {
    let without_url = err.without_url().to_string();
    sanitize_error_text(&without_url, api_key)
}

static TNG_SPECTRA_HTTP: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();

fn shared_no_redirect_client() -> Result<&'static reqwest::Client, ApiError> {
    if let Some(client) = TNG_SPECTRA_HTTP.get() {
        return Ok(client);
    }
    let client = reqwest::Client::builder()
        .user_agent(format!("halosight/{ENGINE_VERSION}"))
        .redirect(reqwest::redirect::Policy::none())
        .dns_resolver(crate::security::global_ip_dns_resolver())
        .build()
        .map_err(|e| {
            ApiError::internal(format!(
                "Failed to build HTTP client: {}",
                e.without_url()
            ))
        })?;
    let _ = TNG_SPECTRA_HTTP.set(client);
    Ok(TNG_SPECTRA_HTTP
        .get()
        .expect("TNG_SPECTRA_HTTP initialized"))
}

fn build_loopback_no_redirect_client(timeout: Duration) -> Result<reqwest::Client, ApiError> {
    reqwest::Client::builder()
        .user_agent(format!("halosight/{ENGINE_VERSION}"))
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .timeout(timeout)
        .build()
        .map_err(|e| {
            ApiError::internal(format!(
                "Failed to build loopback HTTP client: {}",
                e.without_url()
            ))
        })
}

/// Normalize a SALSA / TNG workflow load mode string, accepting both canonical
/// snake_case (`cutout_only`, `spectra_only`, `cutout_and_spectra`) and
/// hyphenated/shorthand aliases (`cutout-only`, `spectra-only`, `both`).
pub fn normalize_salsa_load_mode(raw: &str) -> Option<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "cutout_only" | "cutout-only" | "cutout" => Some("cutout_only"),
        "spectra_only" | "spectra-only" | "spectra" => Some("spectra_only"),
        "cutout_and_spectra" | "cutout-and-spectra" | "cutout+spectra" | "both" => {
            Some("cutout_and_spectra")
        }
        _ => None,
    }
}

/// Structured classification of upstream TNG/SALSA HTTP error responses
/// (403, 404, 503, 504, 401, 429, 502) for retry/backoff and actionable UI feedback.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SalsaHttpErrorClassification {
    pub response_status: u16,
    pub category: &'static str,
    pub retryable: bool,
    pub user_message: &'static str,
    pub diagnostic_hint: &'static str,
}

/// Classify an upstream TNG/SALSA HTTP status code into an actionable error message,
/// diagnostic hint, and retryability decision.
pub fn classify_salsa_upstream_http_error(
    status: StatusCode,
    api_key_present: bool,
    hop: usize,
) -> SalsaHttpErrorClassification {
    match status.as_u16() {
        401 => SalsaHttpErrorClassification {
            response_status: 401,
            category: "auth_unauthorized",
            retryable: false,
            user_message: "IllustrisTNG SALSA API authentication failed (HTTP 401 Unauthorized). Provide a valid TNG API key via `x-tng-api-key` or `api-key` header.",
            diagnostic_hint: "Verify your TNG API key at tng-project.org/users/profile/ using Test Key or paste a fresh key.",
        },
        403 if !api_key_present => SalsaHttpErrorClassification {
            response_status: 401,
            category: "auth_missing_key",
            retryable: false,
            user_message: "IllustrisTNG SALSA API requires authentication (HTTP 403). Provide a valid TNG API key via `x-tng-api-key` or `api-key` header.",
            diagnostic_hint: "Paste your IllustrisTNG API key and enable 'Remember key locally' to persist it across sessions.",
        },
        403 if hop > 0 => SalsaHttpErrorClassification {
            response_status: 403,
            category: "redirect_forbidden",
            retryable: true,
            user_message: "IllustrisTNG SALSA data redirect worker returned HTTP 403 Forbidden (signed token expired or worker rate-limited).",
            diagnostic_hint: "Retry shortly or load a cached SALSA HDF5 archive from local SSD.",
        },
        403 => SalsaHttpErrorClassification {
            response_status: 403,
            category: "auth_forbidden",
            retryable: false,
            user_message: "IllustrisTNG SALSA API denied access (HTTP 403 Forbidden). Verify your TNG API key and simulation permissions.",
            diagnostic_hint: "Check your TNG API key at tng-project.org/users/profile/, or click 'Clear saved key' and re-enter it.",
        },
        404 => SalsaHttpErrorClassification {
            response_status: 404,
            category: "not_found",
            retryable: false,
            user_message: "Requested TNG SALSA spectrum or catalog file was not found (HTTP 404).",
            diagnostic_hint: "Verify the Simulation (TNG50-1, Eagle100-1, Simba100-1, TNG-Cluster), Redshift, Sightline Config, Instrument, and Ion combination.",
        },
        429 => SalsaHttpErrorClassification {
            response_status: 429,
            category: "rate_limited",
            retryable: true,
            user_message: "IllustrisTNG SALSA API rate limit reached (HTTP 429 Too Many Requests).",
            diagnostic_hint: "Automatic backoff retry will re-attempt; reduce request frequency or use local SSD cache.",
        },
        503 => SalsaHttpErrorClassification {
            response_status: 503,
            category: "service_unavailable",
            retryable: true,
            user_message: "IllustrisTNG SALSA upstream service is temporarily unavailable (HTTP 503).",
            diagnostic_hint: "The TNG/SALSA archive mirror is temporarily overloaded; retry shortly or load a locally cached SALSA HDF5 file.",
        },
        504 => SalsaHttpErrorClassification {
            response_status: 504,
            category: "gateway_timeout",
            retryable: true,
            user_message: "IllustrisTNG SALSA upstream gateway timed out (HTTP 504).",
            diagnostic_hint: "Upstream TNG/SALSA server timed out; retry shortly or load from local SSD cache.",
        },
        502 => SalsaHttpErrorClassification {
            response_status: 502,
            category: "bad_gateway",
            retryable: true,
            user_message: "IllustrisTNG SALSA upstream returned HTTP 502 Bad Gateway.",
            diagnostic_hint: "Transient upstream gateway failure; retry shortly.",
        },
        500 => SalsaHttpErrorClassification {
            response_status: 502,
            category: "internal_server_error",
            retryable: true,
            user_message: "IllustrisTNG SALSA upstream returned HTTP 500 Internal Server Error.",
            diagnostic_hint: "Transient upstream server error; automatic backoff retry will re-attempt or retry shortly.",
        },
        _ => SalsaHttpErrorClassification {
            response_status: 502,
            category: "upstream_error",
            retryable: false,
            user_message: "IllustrisTNG SALSA API returned an unexpected upstream HTTP error.",
            diagnostic_hint: "Check TNG API availability and request parameters, then retry.",
        },
    }
}

fn salsa_backoff_duration_with_jitter(base_delay_ms: u64) -> Duration {
    if base_delay_ms == 0 {
        return Duration::from_millis(0);
    }
    let jitter_span = (base_delay_ms / 4).max(1);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.subsec_nanos() as u64)
        .unwrap_or(0);
    Duration::from_millis(base_delay_ms.saturating_add(nanos % jitter_span))
}

/// Perform a single authenticated GET attempt to the TNG Web API with manual allowlisted
/// redirect handling and strict `api-key` stripping on cross-host or signed-token redirects.
/// Returns `Ok(Response)` or `Err((ApiError, retryable))`.
async fn send_tng_get_single_attempt(
    cfg: &TngApiConfig,
    relative_path: &str,
    api_key: Option<&str>,
    timeout: Duration,
) -> Result<reqwest::Response, (ApiError, bool, Option<Duration>)> {
    let base = cfg.api_base.trim_end_matches('/');
    let allowed_base = reqwest::Url::parse(base).map_err(|_| {
        (
            ApiError::internal("Invalid configured TNG API base URL"),
            false,
            None,
        )
    })?;

    // `relative_path` may start with `/api/...` while `api_base` already ends in `/api`.
    let rel = if base.ends_with("/api") {
        relative_path.strip_prefix("/api").unwrap_or(relative_path)
    } else {
        relative_path
    };
    let initial_url = format!(
        "{base}{}",
        if rel.starts_with('/') {
            rel.to_string()
        } else {
            format!("/{rel}")
        }
    );
    let mut current = reqwest::Url::parse(&initial_url).map_err(|_| {
        (
            ApiError::bad_request("Failed to construct TNG spectra API URL"),
            false,
            None,
        )
    })?;

    let client = shared_no_redirect_client().map_err(|e| (e, false, None))?;
    let loopback_base = crate::security::is_loopback_url(&allowed_base);
    let loopback_client = if loopback_base {
        Some(build_loopback_no_redirect_client(timeout).map_err(|e| (e, false, None))?)
    } else {
        None
    };

    for hop in 0..=MAX_REDIRECT_HOPS {
        let host = current
            .host_str()
            .unwrap_or("tng-project.org")
            .to_ascii_lowercase();
        let same_origin = is_same_origin(&current, &allowed_base);
        let may_send_key = api_key.is_some()
            && (same_origin || (current.scheme() == "https" && is_tng_project_host(&host)));
        let send_key_first = may_send_key && (hop == 0 || !url_has_signed_token(&current));

        let hop_client: &reqwest::Client =
            if loopback_base && crate::security::is_loopback_url(&current) {
                loopback_client.as_ref().unwrap_or(client)
            } else {
                client
            };

        let send_once = |with_key: bool| {
            let mut req = hop_client.get(current.clone()).timeout(timeout);
            if with_key {
                if let Some(k) = api_key {
                    req = req.header("api-key", k);
                }
            }
            req.send()
        };

        let mut resp = send_once(send_key_first).await.map_err(|e| {
            let is_timeout = e.is_timeout();
            let clean = sanitize_reqwest_error(e, api_key);
            if is_timeout {
                (
                    ApiError::new(
                        StatusCode::GATEWAY_TIMEOUT,
                        format!("IllustrisTNG SALSA API timed out: {clean}"),
                    )
                    .with_extra("error_category", json!("gateway_timeout"))
                    .with_extra(
                        "diagnostic_hint",
                        json!("Upstream TNG/SALSA server timed out; retry shortly or load from local SSD cache."),
                    ),
                    true,
                    None,
                )
            } else {
                (
                    ApiError::bad_gateway(format!("IllustrisTNG SALSA API unreachable: {clean}"))
                        .with_extra("error_category", json!("network"))
                        .with_extra(
                            "diagnostic_hint",
                            json!("Network or TLS error reaching tng-project.org; check connectivity and retry."),
                        ),
                    true,
                    None,
                )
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
                    let clean = sanitize_reqwest_error(e, api_key);
                    (
                        ApiError::bad_gateway(format!(
                            "IllustrisTNG SALSA API unreachable: {clean}"
                        )),
                        true,
                        None,
                    )
                })?;
                status = resp.status();
            } else if may_send_key {
                drop(resp);
                resp = send_once(true).await.map_err(|e| {
                    let clean = sanitize_reqwest_error(e, api_key);
                    (
                        ApiError::bad_gateway(format!(
                            "IllustrisTNG SALSA API unreachable: {clean}"
                        )),
                        true,
                        None,
                    )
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
                return Err((
                    ApiError::bad_gateway("Upstream redirect missing Location header"),
                    false,
                    None,
                ));
            };
            current = validate_redirect_target(&current, loc, &allowed_base)
                .map_err(|e| (e, false, None))?;
            continue;
        }

        if !status.is_success() {
            let status_u16 = status.as_u16();
            let retry_after = if matches!(status_u16, 429 | 503) {
                crate::tng_api::parse_retry_after_header(resp.headers())
            } else {
                None
            };
            let axum_raw = StatusCode::from_u16(status_u16).unwrap_or(StatusCode::BAD_GATEWAY);
            let cls = classify_salsa_upstream_http_error(axum_raw, api_key.is_some(), hop);
            let resp_status =
                StatusCode::from_u16(cls.response_status).unwrap_or(StatusCode::BAD_GATEWAY);
            let detail = crate::tng_api::read_upstream_error_detail(resp, api_key).await;
            let base_msg = if cls.category == "upstream_error" {
                format!("IllustrisTNG SALSA API returned unexpected status HTTP {status_u16}")
            } else {
                cls.user_message.to_string()
            };
            let msg = if detail.is_empty() {
                base_msg
            } else {
                format!("{base_msg}: {detail}")
            };
            let err = ApiError::new(resp_status, msg)
                .with_extra("error_category", json!(cls.category))
                .with_extra("diagnostic_hint", json!(cls.diagnostic_hint));
            return Err((err, cls.retryable, retry_after));
        }

        return Ok(resp);
    }

    Err((
        ApiError::bad_gateway("IllustrisTNG SALSA API exceeded maximum redirect hops"),
        false,
        None,
    ))
}

/// Perform an authenticated GET to the TNG Web API with manual allowlisted redirect
/// handling, strict `api-key` stripping on cross-host/signed redirects, and exponential
/// backoff retry on transient upstream errors (HTTP 429/500/502/503/504, timeouts, network
/// errors, and hop > 0 HTTP 403).
/// Returns the final 2xx `reqwest::Response` ready for bounded streaming.
async fn send_tng_get_following_allowlisted_redirects(
    cfg: &TngApiConfig,
    relative_path: &str,
    api_key: Option<&str>,
    timeout: Duration,
) -> Result<reqwest::Response, ApiError> {
    let total_attempts = 1 + cfg.retry_delays_ms.len();
    for attempt in 0..total_attempts {
        match send_tng_get_single_attempt(cfg, relative_path, api_key, timeout).await {
            Ok(resp) => return Ok(resp),
            Err((mut err, retryable, retry_after)) => {
                if retryable {
                    if let Some(&base_delay_ms) = cfg.retry_delays_ms.get(attempt) {
                        let delay = salsa_backoff_duration_with_jitter(base_delay_ms)
                            .max(retry_after.unwrap_or_default());
                        tracing::warn!(
                            attempt = attempt + 1,
                            total_attempts,
                            delay_ms = delay.as_millis() as u64,
                            status = err.status.as_u16(),
                            "Transient TNG SALSA upstream error; retrying from hop=0 after backoff"
                        );
                        tokio::time::sleep(delay).await;
                        continue;
                    }
                    if attempt > 0 {
                        err.message = format!("{} (after {} attempts)", err.message, attempt + 1);
                    }
                }
                return Err(err);
            }
        }
    }
    Err(ApiError::bad_gateway(
        "IllustrisTNG SALSA API request failed after retries",
    ))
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
    let mut resp = send_tng_get_following_allowlisted_redirects(
        cfg,
        relative_path,
        api_key,
        cfg.request_timeout,
    )
    .await?;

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
        let clean = sanitize_reqwest_error(e, api_key);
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

    String::from_utf8(buf)
        .map_err(|_| ApiError::bad_gateway("Upstream TNG SALSA response was not valid UTF-8"))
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
    let candidates = crate::api_helpers::script_candidates("tng_spectra_bridge.py");
    candidates.into_iter().find(|c| c.is_file())
}

fn validate_local_hdf5_path_blocking(
    raw_path: &str,
    allowed_roots: &[PathBuf],
) -> Result<PathBuf, ApiError> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return Err(ApiError::bad_request("`path` must not be empty"));
    }
    if trimmed.bytes().any(|b| b == 0 || b.is_ascii_control()) {
        return Err(ApiError::bad_request(
            "`path` contains disallowed control characters",
        ));
    }
    let canonical = crate::security::validate_confined_local_path(trimmed, allowed_roots, true)
        .map_err(|msg| {
            if msg.contains("not found or inaccessible") {
                ApiError::not_found(format!(
                    "Local SALSA HDF5 file '{}' not found",
                    crate::security::sanitized_path_label(Path::new(trimmed))
                ))
            } else {
                ApiError::bad_request(msg)
            }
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

const SPECTRA_BRIDGE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(60);
const SPECTRA_BRIDGE_MAX_STDERR_BYTES: usize = 64 * 1024;

fn run_spectra_bridge_blocking(args: &[String]) -> Result<String, ApiError> {
    let bridge = locate_tng_spectra_bridge_script().ok_or_else(|| {
        ApiError::internal(
            "Unable to locate `scripts/tng_spectra_bridge.py` (set `CGS_TNG_SPECTRA_BRIDGE` if running outside repo root)",
        )
    })?;
    let python = resolve_python_executable();
    let mut cmd = std::process::Command::new(&python);
    crate::security::prepare_isolated_std_subprocess(&mut cmd);
    cmd.arg(&bridge).args(args);
    let output = cgs_core::run_bounded_command_timeout(
        &mut cmd,
        SPECTRA_BRIDGE_TIMEOUT,
        MAX_SPECTRUM_JSON_BYTES,
        SPECTRA_BRIDGE_MAX_STDERR_BYTES,
    )
    .map_err(|e| match e {
        cgs_core::BoundedProbeError::Timeout => ApiError::new(
            StatusCode::GATEWAY_TIMEOUT,
            "SALSA HDF5 bridge execution timed out",
        ),
        cgs_core::BoundedProbeError::Spawn(_) => {
            ApiError::internal("Failed to spawn Python SALSA HDF5 bridge")
        }
        cgs_core::BoundedProbeError::Io(_) => {
            ApiError::internal("Failed reading output from Python SALSA HDF5 bridge")
        }
    })?;

    if output.stdout_truncated || output.stdout.len() > MAX_SPECTRUM_JSON_BYTES {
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

        let mut raw_entries = parse_tng_files_listing(&raw_json)?;
        if query.include_integrals {
            // LOS integrals are listed under `/files/abs_integrals/`, not `/files/abs_spectra/`.
            // Best effort: a missing or failing integrals listing must not break the spectra list.
            let int_path = format!("/api/{sim}/files/abs_integrals/");
            if let Ok(int_json) = fetch_tng_json_capped(
                &state.tng_api,
                &int_path,
                api_key.as_deref(),
                MAX_SPECTRUM_JSON_BYTES,
            )
            .await
            {
                raw_entries.extend(parse_tng_files_listing(&int_json).unwrap_or_default());
            }
        }
        for (fname, url, size_bytes) in raw_entries {
            if seen_names.contains(&fname) {
                continue;
            }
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

/// Query `/api/{sim}/files/abs_spectra/` as a best-effort live discovery fallback when a
/// specific `(sim, z, config, instrument, ion)` combination returns HTTP 404.
/// Returns up to 12 ranked hosted files so callers/UI can recover without raw 404 guesswork.
#[allow(clippy::too_many_arguments)]
async fn discover_available_files_for_404(
    cfg: &TngApiConfig,
    sim: &str,
    z_tag: &str,
    config: &str,
    instrument: &str,
    ion: &str,
    api_key: Option<&str>,
) -> Vec<TngSpectraFileEntry> {
    if api_key.is_none() {
        return Vec::new();
    }
    let rel_path = format!("/api/{sim}/files/abs_spectra/");
    let Ok(raw_json) = fetch_tng_json_capped(cfg, &rel_path, api_key, MAX_SPECTRUM_JSON_BYTES).await
    else {
        return Vec::new();
    };
    let Ok(raw_entries) = parse_tng_files_listing(&raw_json) else {
        return Vec::new();
    };

    let mut ranked: Vec<(u8, TngSpectraFileEntry)> = Vec::new();
    for (fname, url, size_bytes) in raw_entries {
        let Some(parsed) = parse_salsa_filename(&fname) else {
            continue;
        };
        if parsed.is_integral || !parsed.sim.eq_ignore_ascii_case(sim) {
            continue;
        }
        let same_ion = parsed.ion.eq_ignore_ascii_case(ion);
        let same_z = parsed.z_tag.eq_ignore_ascii_case(z_tag);
        let same_inst = parsed.instrument.eq_ignore_ascii_case(instrument);
        let same_cfg = parsed.config.eq_ignore_ascii_case(config);

        let rank: u8 = if same_ion && same_inst {
            0
        } else if same_ion && same_z {
            1
        } else if same_z && same_inst && same_cfg {
            2
        } else if same_ion {
            3
        } else if same_z {
            4
        } else {
            5
        };

        let snapshot = salsa_epoch_by_redshift(parsed.redshift).map(|e| e.tng_snapshot);
        ranked.push((
            rank,
            TngSpectraFileEntry {
                filename: fname,
                sim: parsed.sim,
                z_tag: parsed.z_tag,
                redshift: parsed.redshift,
                snapshot,
                config: parsed.config,
                instrument: parsed.instrument,
                ion: parsed.ion,
                ext: parsed.ext,
                is_integral: false,
                url,
                size_bytes,
                cached_locally: false,
                local_path: None,
            },
        ));
    }

    ranked.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.filename.cmp(&b.1.filename)));
    ranked.into_iter().take(12).map(|(_, e)| e).collect()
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
                    let allowed_roots =
                        crate::security::allowed_data_roots(Some(state.cache.root()), false);
                    let nearest_idx = tokio::task::spawn_blocking(move || {
                        let canonical = validate_local_hdf5_path_blocking(&lp, &allowed_roots)?;
                        let args = vec![
                            format!("--match-subhalo={}", canonical.display()),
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
                    let allowed_roots =
                        crate::security::allowed_data_roots(Some(state.cache.root()), false);
                    let nearest_idx = tokio::task::spawn_blocking(move || {
                        let canonical = validate_local_hdf5_path_blocking(&lp, &allowed_roots)?;
                        let args = vec![
                            format!("--match-subhalo={}", canonical.display()),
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
        let allowed_roots = crate::security::allowed_data_roots(Some(state.cache.root()), false);
        let raw_json = tokio::task::spawn_blocking(move || {
            let canonical = validate_local_hdf5_path_blocking(&lp, &allowed_roots)?;
            let args = vec![
                format!("--extract={}", canonical.display()),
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

    let raw_json = match fetch_tng_json_capped(
        &state.tng_api,
        &api_path,
        api_key.as_deref(),
        MAX_SPECTRUM_JSON_BYTES,
    )
    .await
    {
        Ok(body) => body,
        Err(err) if err.status == StatusCode::NOT_FOUND => {
            let requested_filename =
                build_abs_spectra_filename(&sim, &z_tag, &config, &instrument, &ion, "hdf5");
            if salsa_simulation_spec(&sim).is_none() {
                return Err(ApiError::not_found(format!(
                    "Simulation `{sim}` does not have published SALSA spectra on tng-project.org (requested `{requested_filename}`). Active SALSA simulations: TNG50-1, Eagle100-1, Simba100-1, TNG-Cluster."
                ))
                .with_extra("requested_filename", Value::String(requested_filename))
                .with_extra("available_files", json!([])));
            }

            let suggestions = discover_available_files_for_404(
                &state.tng_api,
                &sim,
                &z_tag,
                &config,
                &instrument,
                &ion,
                api_key.as_deref(),
            )
            .await;

            let msg = if suggestions.is_empty() {
                format!(
                    "SALSA file `{requested_filename}` is not hosted on tng-project.org (HTTP 404). Try `idealized` instrument or use Browse Hosted Files to pick an available combination."
                )
            } else {
                let preview: Vec<String> = suggestions
                    .iter()
                    .take(3)
                    .map(|f| format!("z={} {} {}", f.z_tag, f.instrument, f.ion))
                    .collect();
                format!(
                    "SALSA file `{requested_filename}` is not hosted on tng-project.org (HTTP 404). Available for {sim}: {} (pick one below or use Browse Hosted Files).",
                    preview.join(", ")
                )
            };

            let avail_val = serde_json::to_value(&suggestions).unwrap_or_else(|_| json!([]));
            return Err(ApiError::not_found(msg)
                .with_extra("requested_filename", Value::String(requested_filename))
                .with_extra("available_files", avail_val));
        }
        Err(err) => return Err(err),
    };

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
    let response = compute_tng_spectra_sightlines(&state, req).await?;
    Ok(Json(response))
}

async fn compute_tng_spectra_sightlines(
    state: &AppState,
    req: TngSpectraSightlinesRequest,
) -> Result<TngSpectraSightlinesResponse, ApiError> {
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
    let cache_root = tng_spectra_cache_dir(state);
    let resolved_local_hdf5: Option<PathBuf> = if let Some(lp) = req.local_path.as_deref() {
        let lp_owned = lp.to_string();
        let allowed_roots = crate::security::allowed_data_roots(Some(state.cache.root()), false);
        let canonical = tokio::task::spawn_blocking(move || {
            validate_local_hdf5_path_blocking(&lp_owned, &allowed_roots)
        })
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
                format!("--match-subhalo={hdf5_str}"),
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
                let ray_dir = item
                    .get("ray_dir")
                    .and_then(|v| v.as_array())
                    .filter(|a| a.len() == 3)
                    .and_then(|a| {
                        Some([a[0].as_f64()?, a[1].as_f64()?, a[2].as_f64()?])
                    })
                    .filter(|d| d.iter().all(|x| x.is_finite()));
                let ray_total_dl = item
                    .get("ray_total_dl")
                    .or_else(|| item.get("ray_total_dl_ckpc_h"))
                    .and_then(|v| v.as_f64())
                    .filter(|v| v.is_finite() && *v > 0.0);

                let cutout_geometry = temet_ray_to_cutout_rayspec(
                    ray_pos,
                    ray_dir.unwrap_or([0.0, 0.0, 1.0]),
                    ray_total_dl.unwrap_or(resp_box),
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
                    ray_dir: Some(cutout_geometry.ray_spec.direction),
                    ray_total_dl_ckpc_h: ray_total_dl,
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
        return Ok(response);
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
                        ray_dir: Some([0.0, 0.0, 1.0]),
                        ray_total_dl_ckpc_h: Some(box_size),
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
        return Ok(response);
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
    State(state): State<AppState>,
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
    let allowed_roots = crate::security::allowed_data_roots(Some(state.cache.root()), false);
    let canonical = tokio::task::spawn_blocking(move || {
        validate_local_hdf5_path_blocking(&raw_path, &allowed_roots)
    })
            .await
            .map_err(|e| ApiError::internal(format!("Path validation task failed: {e}")))??;

    match action.as_str() {
        "inspect" => {
            let path_str = canonical.display().to_string();
            let raw_json = tokio::task::spawn_blocking(move || {
                run_spectra_bridge_blocking(&[format!("--inspect={path_str}")])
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
                    format!("--extract={path_str}"),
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
                format!("--match-subhalo={path_str}"),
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
        _ => Err(ApiError::bad_request(format!("Unsupported action: {action}"))),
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
// 8b. Phase 4: Bulk HDF5 Archive Streaming Download & Multi-Sightline Export
// ============================================================================

fn validate_archive_filename(filename: &str) -> Result<(), ApiError> {
    if filename.is_empty()
        || filename.len() > 200
        || filename.contains('/')
        || filename.contains('\\')
        || filename.contains("..")
        || filename.bytes().any(|b| b == 0 || b.is_ascii_control())
    {
        return Err(ApiError::bad_request("Invalid archive filename"));
    }
    let lower = filename.to_ascii_lowercase();
    if !lower.ends_with(".hdf5") && !lower.ends_with(".h5") {
        return Err(ApiError::bad_request(
            "Archive filename must end with `.hdf5` or `.h5`",
        ));
    }
    Ok(())
}

fn validate_job_id(job_id: &str) -> Result<&str, ApiError> {
    let trimmed = job_id.trim();
    if trimmed.is_empty()
        || trimmed.len() > 64
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err(ApiError::bad_request("Invalid `job_id`"));
    }
    Ok(trimmed)
}

#[allow(clippy::too_many_arguments)]
async fn run_archive_download_job(
    state: AppState,
    job_id: String,
    api_path: String,
    filename: String,
    dest_path: PathBuf,
    api_key: Option<String>,
    max_bytes: u64,
) {
    let _active_guard = ActiveArchiveJobGuard {
        store: state.tng_archive_downloads.clone(),
        dest_path: dest_path.clone(),
        job_id: job_id.clone(),
    };

    let fail = |msg: String| {
        let clean = sanitize_error_text(&msg, api_key.as_deref());
        state.tng_archive_downloads.fail(&job_id, &dest_path, clean);
    };

    state.tng_archive_downloads.set_downloading(&job_id, None);

    let mut resp = match send_tng_get_following_allowlisted_redirects(
        &state.tng_api,
        &api_path,
        api_key.as_deref(),
        state.tng_api.download_timeout,
    )
    .await
    {
        Ok(r) => r,
        Err(e) => {
            if e.status == StatusCode::NOT_FOUND {
                fail(format!(
                    "SALSA archive `{filename}` is not hosted on tng-project.org (HTTP 404). Use Browse Hosted Files to verify available archives for this simulation and redshift."
                ));
            } else {
                fail(e.message);
            }
            return;
        }
    };

    let content_length = resp.content_length();
    state
        .tng_archive_downloads
        .set_downloading(&job_id, content_length);

    if let Some(cl) = content_length {
        if cl > max_bytes {
            fail(format!(
                "Upstream TNG SALSA archive ({cl} bytes) exceeds byte cap ({max_bytes} bytes)"
            ));
            return;
        }
    }

    if let Some(parent) = dest_path.parent() {
        if let Err(e) = tokio::fs::create_dir_all(parent).await {
            fail(format!("Failed to create TNG spectra cache directory: {e}"));
            return;
        }
    }

    let seq = SPECTRA_TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let part_path = dest_path.with_file_name(format!(
        ".{filename}.{}.{seq}.part",
        std::process::id()
    ));

    let mut file = match tokio::fs::File::create(&part_path).await {
        Ok(f) => f,
        Err(e) => {
            fail(format!("Failed to create temporary `.part` archive file: {e}"));
            return;
        }
    };

    let mut bytes_downloaded: u64 = 0;
    loop {
        match resp.chunk().await {
            Ok(Some(chunk)) => {
                let next_total = bytes_downloaded.saturating_add(chunk.len() as u64);
                if next_total > max_bytes {
                    drop(file);
                    let _ = tokio::fs::remove_file(&part_path).await;
                    fail(format!(
                        "Upstream TNG SALSA archive stream exceeded byte cap ({max_bytes} bytes)"
                    ));
                    return;
                }
                if let Err(e) = file.write_all(&chunk).await {
                    drop(file);
                    let _ = tokio::fs::remove_file(&part_path).await;
                    fail(format!("Failed writing archive chunk to disk: {e}"));
                    return;
                }
                bytes_downloaded = next_total;
                state
                    .tng_archive_downloads
                    .update_progress(&job_id, bytes_downloaded);
            }
            Ok(None) => break,
            Err(e) => {
                drop(file);
                let _ = tokio::fs::remove_file(&part_path).await;
                let clean = sanitize_reqwest_error(e, api_key.as_deref());
                fail(format!("Error streaming TNG SALSA archive: {clean}"));
                return;
            }
        }
    }

    if let Err(e) = file.flush().await {
        drop(file);
        let _ = tokio::fs::remove_file(&part_path).await;
        fail(format!("Failed flushing archive file: {e}"));
        return;
    }
    if let Err(e) = file.sync_all().await {
        drop(file);
        let _ = tokio::fs::remove_file(&part_path).await;
        fail(format!("Failed syncing archive file to disk: {e}"));
        return;
    }
    drop(file);

    if bytes_downloaded == 0 {
        let _ = tokio::fs::remove_file(&part_path).await;
        fail("Upstream TNG SALSA archive response was empty (0 bytes)".to_string());
        return;
    }

    if let Err(e) = tokio::fs::rename(&part_path, &dest_path).await {
        let _ = tokio::fs::remove_file(&part_path).await;
        fail(format!("Failed to commit archive file atomically: {e}"));
        return;
    }

    state.tng_archive_downloads.complete(
        &job_id,
        &dest_path,
        bytes_downloaded,
        dest_path.display().to_string(),
    );
    state.invalidate_stats_cache();
}

/// `POST /api/tng/spectra/download-archive`
///
/// Starts a bounded async streaming download of a TNG SALSA HDF5 archive (or companion
/// `dm`/`frm` LOS integral HDF5) into `<cache_root>/tng-spectra/`, writing atomically
/// via `.part` -> `.hdf5` without blocking Tokio worker threads. Returns a `job_id`
/// for polling progress via `GET /api/tng/spectra/download-archive/{job_id}`.
pub async fn tng_spectra_download_archive_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<TngSpectraDownloadArchiveRequest>,
) -> Result<(StatusCode, Json<TngArchiveDownloadJob>), ApiError> {
    let sim = resolve_sim_name(&req.sim)?;
    let (snap, redshift, z_tag) = resolve_epoch(req.snap, req.redshift, req.z_tag.as_deref())?;
    let config = resolve_config_name(&sim, req.config.as_deref())?;

    let max_bytes = req.max_bytes.unwrap_or(DEFAULT_MAX_ARCHIVE_BYTES);
    if max_bytes == 0 || max_bytes > HARD_MAX_ARCHIVE_BYTES {
        return Err(ApiError::bad_request(format!(
            "`max_bytes` must be in 1..={HARD_MAX_ARCHIVE_BYTES}"
        )));
    }

    let (filename, api_path, instrument_opt, ion_opt, integral_opt) =
        if let Some(raw_field) = req.integral_field.as_deref() {
            let clean = validate_safe_token(raw_field, "integral_field", false)?;
            let field = salsa_integral_field_spec(&clean)
                .map(|s| s.key.to_string())
                .unwrap_or(clean);
            let fname = build_integral_filename(&sim, &z_tag, &config, &field);
            let path = build_integral_api_path(&sim, &z_tag, &config, &field);
            (fname, path, None, None, Some(field))
        } else if let Some(raw_ion) = req.ion.as_deref() {
            let ion = resolve_ion_name(raw_ion)?;
            let instrument = resolve_instrument_name(req.instrument.as_deref())?;
            let fname =
                build_abs_spectra_filename(&sim, &z_tag, &config, &instrument, &ion, "hdf5");
            let path =
                build_abs_spectra_api_path(&sim, &z_tag, &config, &instrument, &ion, "hdf5", None);
            (fname, path, Some(instrument), Some(ion), None)
        } else {
            return Err(ApiError::bad_request(
                "Provide either `ion` (e.g. \"MgII\") or `integral_field` (\"dm\" or \"frm\")",
            ));
        };

    validate_archive_filename(&filename)?;

    let cache_dir = tng_spectra_cache_dir(&state);
    let dest_path = cache_dir.join(&filename);
    let now = unix_now_s();

    // Fast path: already cached on disk and caller did not request overwrite.
    if !req.overwrite {
        if let Ok(meta) = tokio::fs::metadata(&dest_path).await {
            if meta.is_file() && meta.len() > 0 {
                let size = meta.len();
                let job_id = state.tng_archive_downloads.allocate_job_id();
                let job = TngArchiveDownloadJob {
                    job_id,
                    filename,
                    sim,
                    snapshot: snap,
                    redshift,
                    z_tag,
                    config,
                    instrument: instrument_opt,
                    ion: ion_opt,
                    integral_field: integral_opt,
                    status: ArchiveDownloadStatus::Completed,
                    bytes_downloaded: size,
                    total_bytes: Some(size),
                    max_bytes,
                    cache_hit: true,
                    local_path: Some(dest_path.display().to_string()),
                    error: None,
                    created_unix_s: now,
                    updated_unix_s: now,
                };
                state.tng_archive_downloads.insert(job.clone());
                return Ok((StatusCode::OK, Json(job)));
            }
        }
    }

    let api_key = resolve_tng_api_key(&headers, &state.tng_api);

    let filename_for_job = filename.clone();
    let job = match state
        .tng_archive_downloads
        .try_start_or_coalesce(dest_path.clone(), |job_id| TngArchiveDownloadJob {
            job_id,
            filename: filename_for_job,
            sim,
            snapshot: snap,
            redshift,
            z_tag,
            config,
            instrument: instrument_opt,
            ion: ion_opt,
            integral_field: integral_opt,
            status: ArchiveDownloadStatus::Pending,
            bytes_downloaded: 0,
            total_bytes: None,
            max_bytes,
            cache_hit: false,
            local_path: None,
            error: None,
            created_unix_s: now,
            updated_unix_s: now,
        }) {
        StartArchiveJobOutcome::Started(job) => job,
        StartArchiveJobOutcome::Coalesced(existing) => {
            return Ok((StatusCode::ACCEPTED, Json(existing)));
        }
        StartArchiveJobOutcome::AtCapacity { active, limit } => {
            return Err(ApiError::new(
                StatusCode::TOO_MANY_REQUESTS,
                format!(
                    "Too many concurrent TNG archive downloads in flight ({active}/{limit}). Wait for an active download to finish and retry."
                ),
            ));
        }
    };

    let job_id = job.job_id.clone();
    let state_bg = state.clone();
    tokio::spawn(async move {
        run_archive_download_job(
            state_bg,
            job_id,
            api_path,
            filename,
            dest_path,
            api_key,
            max_bytes,
        )
        .await;
    });

    Ok((StatusCode::ACCEPTED, Json(job)))
}

/// Summary of active and recent SALSA / TNG archive download jobs.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TngArchiveDownloadStatusListResponse {
    pub active_count: usize,
    pub total_count: usize,
    pub jobs: Vec<TngArchiveDownloadJob>,
}

/// `GET /api/tng/spectra/archive/status`
///
/// Returns active and recent SALSA / TNG archive download jobs without ever
/// leaking any `api-key`.
pub async fn tng_spectra_archive_status_list_handler(
    State(state): State<AppState>,
) -> Json<TngArchiveDownloadStatusListResponse> {
    let jobs = state.tng_archive_downloads.list();
    let active_count = state.tng_archive_downloads.active_count();
    let total_count = jobs.len();
    Json(TngArchiveDownloadStatusListResponse {
        active_count,
        total_count,
        jobs,
    })
}

/// `GET /api/tng/spectra/download-archive/{job_id}`
///
/// Returns live progress (`bytes_downloaded`, `total_bytes`, `status`, `local_path`, `error`)
/// for an archive download job without ever leaking any `api-key`.
pub async fn tng_spectra_download_archive_status_handler(
    State(state): State<AppState>,
    AxumPath(job_id): AxumPath<String>,
) -> Result<Json<TngArchiveDownloadJob>, ApiError> {
    let clean_id = validate_job_id(&job_id)?;
    let job = state
        .tng_archive_downloads
        .get(clean_id)
        .ok_or_else(|| ApiError::not_found(format!("Archive download job `{clean_id}` not found")))?;
    Ok(Json(job))
}

fn validate_sightline_entries_finite(sightlines: &[TngSightlineEntry]) -> Result<(), String> {
    for s in sightlines {
        if !s.b_kpc.is_finite()
            || !s.azimuth_deg.is_finite()
            || !s.ray_pos_ckpc_h.iter().all(|v| v.is_finite())
        {
            return Err(format!("Non-finite float in sightline {}", s.ray_index));
        }
        if let Some(dir) = s.ray_dir {
            check_slice_finite(&dir, "sightline.ray_dir")?;
        }
        if let Some(dl) = s.ray_total_dl_ckpc_h {
            if !dl.is_finite() {
                return Err(format!(
                    "Non-finite `ray_total_dl_ckpc_h` in sightline {}",
                    s.ray_index
                ));
            }
        }
        check_cutout_geom_finite(&s.cutout_geometry)?;
        for (ln, m) in &s.lines {
            for v in [m.ew_obs_a, m.ew_rest_a, m.n_cm2, m.log10_n_cm2, m.v90_kms]
                .into_iter()
                .flatten()
            {
                if !v.is_finite() {
                    return Err(format!(
                        "Non-finite line metric in sightline {} line `{ln}`",
                        s.ray_index
                    ));
                }
            }
        }
    }
    Ok(())
}

fn finite_median(vals: &mut [f64]) -> Option<f64> {
    if vals.is_empty() || !vals.iter().all(|v| v.is_finite()) {
        return None;
    }
    vals.sort_by(|a, b| a.total_cmp(b));
    let n = vals.len();
    let med = if n % 2 == 1 {
        vals[n / 2]
    } else {
        0.5 * (vals[n / 2 - 1] + vals[n / 2])
    };
    med.is_finite().then_some(med)
}

fn finite_mean(vals: &[f64]) -> Option<f64> {
    if vals.is_empty() || !vals.iter().all(|v| v.is_finite()) {
        return None;
    }
    let mean = vals.iter().sum::<f64>() / (vals.len() as f64);
    mean.is_finite().then_some(mean)
}

fn compute_sightlines_export_summary(
    sightlines: &[TngSightlineEntry],
) -> TngSightlinesExportSummary {
    let mut bs: Vec<f64> = sightlines
        .iter()
        .map(|s| s.b_kpc)
        .filter(|v| v.is_finite())
        .collect();
    bs.sort_by(|a, b| a.total_cmp(b));
    let min_b_kpc = bs.first().copied();
    let max_b_kpc = bs.last().copied();
    let median_b_kpc = finite_median(&mut bs);

    #[derive(Default)]
    struct LineStatsAcc {
        count: usize,
        ews: Vec<f64>,
        logns: Vec<f64>,
        v90s: Vec<f64>,
    }

    let mut per_line_acc: BTreeMap<String, LineStatsAcc> = BTreeMap::new();
    for s in sightlines {
        for (ln, m) in &s.lines {
            let entry = per_line_acc.entry(ln.clone()).or_default();
            entry.count += 1;
            if let Some(v) = m.ew_rest_a.filter(|x| x.is_finite()) {
                entry.ews.push(v);
            }
            if let Some(v) = m.log10_n_cm2.filter(|x| x.is_finite()) {
                entry.logns.push(v);
            }
            if let Some(v) = m.v90_kms.filter(|x| x.is_finite()) {
                entry.v90s.push(v);
            }
        }
    }

    let per_line = per_line_acc
        .into_iter()
        .map(|(line_name, mut acc)| {
            let ew_rest_a_mean = finite_mean(&acc.ews);
            let ew_rest_a_median = finite_median(&mut acc.ews);
            let log10_n_cm2_mean = finite_mean(&acc.logns);
            let log10_n_cm2_median = finite_median(&mut acc.logns);
            let v90_kms_mean = finite_mean(&acc.v90s);
            let v90_kms_median = finite_median(&mut acc.v90s);
            SightlineLineSummaryStats {
                line_name,
                n_sightlines_with_line: acc.count,
                ew_rest_a_median,
                ew_rest_a_mean,
                log10_n_cm2_median,
                log10_n_cm2_mean,
                v90_kms_median,
                v90_kms_mean,
            }
        })
        .collect();

    TngSightlinesExportSummary {
        total_sightlines: sightlines.len(),
        min_b_kpc,
        median_b_kpc,
        max_b_kpc,
        per_line,
    }
}

fn validate_export_json_finite(doc: &TngSightlinesExportJson) -> Result<(), String> {
    if !doc.redshift.is_finite() {
        return Err("Non-finite `redshift` in export".to_string());
    }
    for v in [
        doc.summary.min_b_kpc,
        doc.summary.median_b_kpc,
        doc.summary.max_b_kpc,
    ]
    .into_iter()
    .flatten()
    {
        if !v.is_finite() {
            return Err("Non-finite impact-parameter summary statistic".to_string());
        }
    }
    for ls in &doc.summary.per_line {
        for v in [
            ls.ew_rest_a_median,
            ls.ew_rest_a_mean,
            ls.log10_n_cm2_median,
            ls.log10_n_cm2_mean,
            ls.v90_kms_median,
            ls.v90_kms_mean,
        ]
        .into_iter()
        .flatten()
        {
            if !v.is_finite() {
                return Err(format!(
                    "Non-finite summary statistic for line `{}`",
                    ls.line_name
                ));
            }
        }
    }
    validate_sightline_entries_finite(&doc.sightlines)
}

fn csv_escape_field(val: &str) -> String {
    if val.contains(',') || val.contains('"') || val.contains('\n') || val.contains('\r') {
        format!("\"{}\"", val.replace('"', "\"\""))
    } else {
        val.to_string()
    }
}

fn fmt_opt_finite(v: Option<f64>) -> Result<String, String> {
    match v {
        Some(x) if x.is_finite() => Ok(format!("{x:.6}")),
        Some(_) => Err("Non-finite float cannot be written to CSV".to_string()),
        None => Ok(String::new()),
    }
}

fn render_sightlines_csv(sightlines: &[TngSightlineEntry]) -> Result<String, String> {
    validate_sightline_entries_finite(sightlines)?;
    let mut out = String::from(
        "ray_index,b_kpc,azimuth_deg,ray_x_ckpc_h,ray_y_ckpc_h,ray_z_ckpc_h,p0_x_kpc,p0_y_kpc,p0_z_kpc,p1_x_kpc,p1_y_kpc,p1_z_kpc,cached,line_name,ew_obs_a,ew_rest_a,n_cm2,log10_n_cm2,v90_kms\n",
    );
    for s in sightlines {
        let p0 = s.cutout_geometry.p0_kpc;
        let p1 = s.cutout_geometry.p1_kpc;
        let prefix = format!(
            "{},{:.6},{:.6},{:.6},{:.6},{:.6},{:.6},{:.6},{:.6},{:.6},{:.6},{:.6},{}",
            s.ray_index,
            s.b_kpc,
            s.azimuth_deg,
            s.ray_pos_ckpc_h[0],
            s.ray_pos_ckpc_h[1],
            s.ray_pos_ckpc_h[2],
            p0[0],
            p0[1],
            p0[2],
            p1[0],
            p1[1],
            p1[2],
            s.cached,
        );
        if s.lines.is_empty() {
            out.push_str(&prefix);
            out.push_str(",,,,,,\n");
        } else {
            for (ln, m) in &s.lines {
                let ew_obs = fmt_opt_finite(m.ew_obs_a)?;
                let ew_rest = fmt_opt_finite(m.ew_rest_a)?;
                let n_cm2 = match m.n_cm2 {
                    Some(x) if x.is_finite() => format!("{x:.6e}"),
                    Some(_) => return Err("Non-finite `n_cm2` cannot be written to CSV".to_string()),
                    None => String::new(),
                };
                let log10_n = fmt_opt_finite(m.log10_n_cm2)?;
                let v90 = fmt_opt_finite(m.v90_kms)?;
                out.push_str(&prefix);
                out.push(',');
                out.push_str(&csv_escape_field(ln));
                out.push(',');
                out.push_str(&ew_obs);
                out.push(',');
                out.push_str(&ew_rest);
                out.push(',');
                out.push_str(&n_cm2);
                out.push(',');
                out.push_str(&log10_n);
                out.push(',');
                out.push_str(&v90);
                out.push('\n');
            }
        }
    }
    Ok(out)
}

/// `POST /api/tng/spectra/export-sightlines`
///
/// Exports matched sightline geometry and pre-computed column densities / observables
/// as clean CSV (`format = "csv"`, default) or structured JSON with summary statistics
/// (`format = "json"`), enforcing strict finite-float checks on every numeric field.
pub async fn tng_spectra_export_sightlines_handler(
    State(state): State<AppState>,
    Json(req): Json<TngSpectraExportSightlinesRequest>,
) -> Result<Response, ApiError> {
    let format = req
        .format
        .as_deref()
        .unwrap_or("csv")
        .trim()
        .to_ascii_lowercase();
    if format != "csv" && format != "json" {
        return Err(ApiError::bad_request(
            "`format` must be either `csv` or `json`",
        ));
    }

    let line_filter = req
        .line_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());

    let (sim, snapshot, redshift, z_tag, config, matching_mode, mut sightlines) =
        if let Some(entries) = req.sightlines {
            let sim = match req.sim.as_deref() {
                Some(s) => resolve_sim_name(s)?,
                None => "TNG50-1".to_string(),
            };
            let (snap, z, zt) = resolve_epoch(req.snap, req.redshift, req.z_tag.as_deref())?;
            let cfg = resolve_config_name(&sim, req.config.as_deref())?;
            validate_sightline_entries_finite(&entries).map_err(ApiError::bad_request)?;
            (sim, snap, z, zt, cfg, "provided".to_string(), entries)
        } else {
            let sim = req
                .sim
                .ok_or_else(|| {
                    ApiError::bad_request(
                        "Provide either `sightlines` or (`sim` and `subhalo_pos_ckpc_h`) to export",
                    )
                })?;
            let sub_pos = req.subhalo_pos_ckpc_h.ok_or_else(|| {
                ApiError::bad_request(
                    "Provide either `sightlines` or (`sim` and `subhalo_pos_ckpc_h`) to export",
                )
            })?;
            let matched = compute_tng_spectra_sightlines(
                &state,
                TngSpectraSightlinesRequest {
                    sim,
                    snap: req.snap,
                    redshift: req.redshift,
                    z_tag: req.z_tag,
                    config: req.config,
                    instrument: req.instrument,
                    ion: req.ion,
                    subhalo_pos_ckpc_h: sub_pos,
                    box_size_ckpc_h: req.box_size_ckpc_h,
                    little_h: req.little_h,
                    max_b_kpc: req.max_b_kpc,
                    limit: req.limit,
                    cutout_half_extent_kpc: req.cutout_half_extent_kpc,
                    local_path: req.local_path,
                },
            )
            .await?;
            (
                matched.sim,
                matched.snapshot,
                matched.redshift,
                matched.z_tag,
                matched.config,
                matched.matching_mode,
                matched.sightlines,
            )
        };

    if let Some(ref lf) = line_filter {
        for s in &mut sightlines {
            s.lines.retain(|k, _| k.eq_ignore_ascii_case(lf));
        }
    }

    let safe_sim = validate_safe_token(&sim, "sim", false)?;
    let safe_z_tag = validate_safe_token(&z_tag, "z_tag", true)?;

    if format == "csv" {
        let csv_body = render_sightlines_csv(&sightlines)
            .map_err(|e| ApiError::bad_request(format!("Rejected non-finite sightline data: {e}")))?;
        let disposition = format!(
            "attachment; filename=\"tng_salsa_sightlines_{safe_sim}_z{safe_z_tag}.csv\""
        );
        return Ok((
            StatusCode::OK,
            [
                (header::CONTENT_TYPE, "text/csv; charset=utf-8".to_string()),
                (header::CONTENT_DISPOSITION, disposition),
            ],
            csv_body,
        )
            .into_response());
    }

    let summary = compute_sightlines_export_summary(&sightlines);
    let doc = TngSightlinesExportJson {
        sim: safe_sim.clone(),
        snapshot,
        redshift,
        z_tag: safe_z_tag.clone(),
        config,
        matching_mode,
        summary,
        sightlines,
    };
    validate_export_json_finite(&doc)
        .map_err(|e| ApiError::bad_request(format!("Rejected non-finite export data: {e}")))?;

    let json_body = serde_json::to_string_pretty(&doc)
        .map_err(|e| ApiError::internal(format!("Failed to serialize sightlines export: {e}")))?;
    let disposition = format!(
        "attachment; filename=\"tng_salsa_sightlines_{safe_sim}_z{safe_z_tag}.json\""
    );
    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, "application/json".to_string()),
            (header::CONTENT_DISPOSITION, disposition),
        ],
        json_body,
    )
        .into_response())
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
            ..TngApiConfig::default()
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
        assert_eq!(body["redshifts"].as_array().unwrap().len(), 15);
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
    async fn test_non_parallel_salsa_per_ray_geometry_sightlines_and_extract() {
        let python = resolve_python_executable();
        let has_h5py = std::process::Command::new(&python)
            .args(["-c", "import h5py, numpy"])
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if !has_h5py {
            if std::env::var("CGS_REQUIRE_H5").ok().as_deref() == Some("1") {
                panic!("CGS_REQUIRE_H5=1 but h5py/numpy not available in {python}");
            }
            return;
        }

        let (app, cache_dir) = make_test_app("http://127.0.0.1:1/api".to_string());
        let h5_path = cache_dir
            .join("abs_spectra_TNG50-1_z0.5_n2000d2-rndfullbox_DESI_MgII.hdf5");

        let py_create = format!(
            r#"
import h5py, numpy as np
with h5py.File({:?}, "w") as f:
    f.attrs["simName"] = "TNG50-1"
    f.attrs["redshift"] = 0.5
    f.attrs["snapshot"] = 67
    f.attrs["instrument"] = "DESI"
    f.attrs["lineNames"] = np.array([b"MgII_2796"])
    f.attrs["count"] = 5
    f.create_dataset("wave", data=np.array([4194.0, 4194.53, 4195.0], dtype=np.float64))
    f.create_dataset("flux", data=np.full((5, 3), 0.8, dtype=np.float32))
    f.create_dataset("tau_MgII_2796", data=np.full((5, 3), 0.22, dtype=np.float32))
    f.create_dataset("EW_MgII_2796", data=np.array([0.3, 0.45, 0.6, 0.15, 0.25], dtype=np.float32))
    f.create_dataset("N_MgII_2796", data=np.array([1e13, 2e13, 3e13, 4e13, 5e13], dtype=np.float32))
    f.create_dataset("v90_MgII_2796", data=np.array([50.0, 60.0, 70.0, 80.0, 90.0], dtype=np.float32))
    f.create_dataset("ray_pos", data=np.array([
        [10500.0, 10000.0, 0.0],
        [9850.0, 10020.0, 10000.0],
        [10000.0, 5000.0, 10040.0],
        [9000.0, 9000.0, 10500.0],
        [0.0, 10020.0, 10000.0],
    ], dtype=np.float32))
    f.create_dataset("ray_dir", data=np.array([
        [0.0, 0.0, 1.0],
        [1.0, 0.0, 0.0],
        [0.0, 3.0, 0.0],
        [1.0, 1.0, 0.0],
        [1.0, 0.0, 0.0],
    ], dtype=np.float64))
    f.create_dataset("ray_total_dl", data=np.array([35000.0, 300.0, 10000.0, 5000.0, 300.0], dtype=np.float64))
"#,
            h5_path.display().to_string()
        );
        let st = std::process::Command::new(&python)
            .args(["-c", &py_create])
            .status()
            .expect("create non-parallel synthetic HDF5");
        assert!(st.success());

        let scale = 1.0 / (1.5 * TNG_LITTLE_H);

        // 1. POST /api/tng/spectra/sightlines must preserve per-ray ray_dir and ray_total_dl
        let sl_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/spectra/sightlines")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "sim": "TNG50-1",
                            "snap": 67,
                            "config": "n2000d2-rndfullbox",
                            "subhalo_pos_ckpc_h": [10000.0, 10000.0, 10000.0],
                            "max_b_kpc": 100.0,
                            "cutout_half_extent_kpc": 250.0,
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
        assert_eq!(bs["total_matched"], 2);

        // Match 0 -> Ray 1 (+x direction, short dl=300 ckpc/h; Ray 4 starting at x=0 is excluded)
        let s1 = &bs["sightlines"][0];
        assert_eq!(s1["ray_index"], 1);
        assert!((s1["b_kpc"].as_f64().unwrap() - 20.0 * scale).abs() < 1e-4);
        assert!((s1["azimuth_deg"].as_f64().unwrap() - 0.0).abs() < 1e-4);
        assert!((s1["cutout_geometry"]["azimuth_deg"].as_f64().unwrap() - 0.0).abs() < 1e-4);
        assert!((s1["ray_dir"][0].as_f64().unwrap() - 1.0).abs() < 1e-9);
        assert!(s1["ray_dir"][2].as_f64().unwrap().abs() < 1e-9);
        assert!((s1["ray_total_dl_ckpc_h"].as_f64().unwrap() - 300.0).abs() < 1e-9);
        assert!((s1["cutout_geometry"]["ray_spec"]["direction"][0].as_f64().unwrap() - 1.0).abs() < 1e-9);
        assert!((s1["cutout_geometry"]["ray_spec"]["length_kpc"].as_f64().unwrap() - 300.0 * scale).abs() < 1e-4);

        // Match 1 -> Ray 2 (normalized +y direction, dl=10000 ckpc/h -> clipped to 500 kpc)
        let s2 = &bs["sightlines"][1];
        assert_eq!(s2["ray_index"], 2);
        assert!((s2["b_kpc"].as_f64().unwrap() - 40.0 * scale).abs() < 1e-4);
        assert!((s2["azimuth_deg"].as_f64().unwrap() - 270.0).abs() < 1e-4);
        assert!((s2["cutout_geometry"]["azimuth_deg"].as_f64().unwrap() - 270.0).abs() < 1e-4);
        assert!((s2["ray_dir"][1].as_f64().unwrap() - 1.0).abs() < 1e-9);
        assert!((s2["ray_total_dl_ckpc_h"].as_f64().unwrap() - 10000.0).abs() < 1e-9);
        assert!((s2["cutout_geometry"]["ray_spec"]["direction"][1].as_f64().unwrap() - 1.0).abs() < 1e-9);
        assert!((s2["cutout_geometry"]["ray_spec"]["length_kpc"].as_f64().unwrap() - 500.0).abs() < 1e-4);

        // 2. POST /api/tng/spectra/load-local (action = "extract", index = 1) must preserve ray 1's geometry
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
                            "index": 1,
                            "subhalo_pos_ckpc_h": [10000.0, 10000.0, 10000.0],
                            "cutout_half_extent_kpc": 250.0
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        let (st_e, be) = read_json_body(ex_resp).await;
        assert_eq!(st_e, StatusCode::OK, "extract body: {be}");
        assert_eq!(be["ray_index"], 1);
        assert!((be["ray_dir"][0].as_f64().unwrap() - 1.0).abs() < 1e-9);
        assert!(be["ray_dir"][2].as_f64().unwrap().abs() < 1e-9);
        assert!((be["ray_total_dl_ckpc_h"].as_f64().unwrap() - 300.0).abs() < 1e-9);
        assert!((be["cutout_geometry"]["b_kpc"].as_f64().unwrap() - 20.0 * scale).abs() < 1e-4);
        assert!((be["cutout_geometry"]["ray_spec"]["direction"][0].as_f64().unwrap() - 1.0).abs() < 1e-9);
        assert!((be["cutout_geometry"]["ray_spec"]["length_kpc"].as_f64().unwrap() - 300.0 * scale).abs() < 1e-4);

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
        let non_hdf5_file = cache_dir.join("not_hdf5.txt");
        std::fs::write(&non_hdf5_file, "plain text").unwrap();
        let r2 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/spectra/load-local")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({"path": non_hdf5_file.to_string_lossy()}).to_string(),
                    ))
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

    async fn poll_archive_job_until_terminal(app: &Router, job_id: &str) -> Value {
        for _ in 0..200 {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("GET")
                        .uri(format!("/api/tng/spectra/download-archive/{job_id}"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            let (st, body) = read_json_body(resp).await;
            assert_eq!(st, StatusCode::OK, "poll status: {body}");
            let status = body["status"].as_str().unwrap_or("");
            if status == "completed" || status == "failed" {
                return body;
            }
            tokio::time::sleep(Duration::from_millis(15)).await;
        }
        panic!("archive download job `{job_id}` did not finish in time");
    }

    #[tokio::test]
    async fn test_download_archive_streaming_progress_atomic_commit_and_cache_hit() {
        let hits = Arc::new(AtomicUsize::new(0));
        let hits_c = Arc::clone(&hits);

        // Build a synthetic 64 KiB HDF5-like payload with the standard HDF5 magic header.
        let mut payload = vec![0x89u8, b'H', b'D', b'F', b'\r', b'\n', 0x1a, b'\n'];
        payload.resize(64 * 1024, 0x42);
        let payload_arc = Arc::new(payload);
        let payload_srv = Arc::clone(&payload_arc);

        let mock = Router::new().route(
            "/api/TNG50-1/files/abs_spectra_TNG50-1_z0.7_n1000d2-fullbox_DESI_MgII.hdf5",
            get(move |headers: HeaderMap| {
                let c = Arc::clone(&hits_c);
                let data = Arc::clone(&payload_srv);
                async move {
                    let key = headers
                        .get("api-key")
                        .and_then(|v| v.to_str().ok());
                    if key != Some("test-secret-key") {
                        return (
                            StatusCode::UNAUTHORIZED,
                            Json(json!({"detail": "Invalid API key"})),
                        )
                            .into_response();
                    }
                    c.fetch_add(1, Ordering::SeqCst);
                    (
                        StatusCode::OK,
                        [
                            (header::CONTENT_TYPE, "application/x-hdf5"),
                            (header::CONTENT_LENGTH, "65536"),
                        ],
                        (*data).clone(),
                    )
                        .into_response()
                }
            }),
        );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, mock).await;
        });

        let (app, cache_dir) = make_test_app(format!("http://{addr}/api"));

        // 1. Start streaming archive download
        let start_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/spectra/download-archive")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("x-tng-api-key", "test-secret-key")
                    .body(Body::from(
                        json!({
                            "sim": "TNG50-1",
                            "z_tag": "0.7",
                            "config": "n1000d2-fullbox",
                            "instrument": "DESI",
                            "ion": "MgII"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        let (st, start_body) = read_json_body(start_resp).await;
        assert_eq!(st, StatusCode::ACCEPTED, "start_body: {start_body}");
        let job_id = start_body["job_id"].as_str().unwrap().to_string();
        assert!(!job_id.is_empty());

        // 2. Poll progress until completed
        let done = poll_archive_job_until_terminal(&app, &job_id).await;
        assert_eq!(done["status"], "completed", "done: {done}");
        assert_eq!(done["bytes_downloaded"], 65536);
        assert_eq!(done["total_bytes"], 65536);
        assert!(done["error"].is_null());
        let local_path = done["local_path"].as_str().unwrap();
        assert!(local_path.ends_with(".hdf5"));
        let disk_bytes = std::fs::read(local_path).unwrap();
        assert_eq!(disk_bytes, *payload_arc);

        // Verify no leftover `.part` files exist in cache dir.
        let spectra_dir = cache_dir.join("tng-spectra");
        for entry in std::fs::read_dir(&spectra_dir).unwrap().flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            assert!(!name.ends_with(".part"), "leftover part file: {name}");
        }

        // Verify GET /api/tng/spectra/cache reports the downloaded HDF5 archive.
        let cache_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/tng/spectra/cache")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let (cst, cbody) = read_json_body(cache_resp).await;
        assert_eq!(cst, StatusCode::OK);
        assert_eq!(cbody["hdf5_files"].as_array().unwrap().len(), 1);
        assert_eq!(cbody["hdf5_files"][0]["size_bytes"], 65536);

        // 3. Second request without overwrite hits local cache immediately (no upstream hit)
        let second_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/spectra/download-archive")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "sim": "TNG50-1",
                            "z_tag": "0.7",
                            "config": "n1000d2-fullbox",
                            "instrument": "DESI",
                            "ion": "MgII"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        let (st2, body2) = read_json_body(second_resp).await;
        assert_eq!(st2, StatusCode::OK, "cache hit: {body2}");
        assert_eq!(body2["cache_hit"], true);
        assert_eq!(body2["status"], "completed");
        assert_eq!(hits.load(Ordering::SeqCst), 1);

        // 4. Unknown job_id returns 404
        let missing_resp = app
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/tng/spectra/download-archive/nonexistent-job-id")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(missing_resp.status(), StatusCode::NOT_FOUND);

        let _ = std::fs::remove_dir_all(&cache_dir);
    }

    #[tokio::test]
    async fn test_download_archive_byte_cap_rejection_content_length_and_streaming() {
        // Case A: Content-Length header exceeds `max_bytes`.
        let mock_cl = Router::new().route(
            "/api/TNG50-1/files/abs_spectra_TNG50-1_z0.0_n1000d2-fullbox_idealized_OVI.hdf5",
            get(|| async {
                let data = vec![0x55u8; 4096];
                (StatusCode::OK, [(header::CONTENT_LENGTH, "4096")], data)
            }),
        );
        let listener_cl = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr_cl = listener_cl.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener_cl, mock_cl).await;
        });

        let (app_cl, cache_dir_cl) = make_test_app(format!("http://{addr_cl}/api"));
        let resp_a = app_cl
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/spectra/download-archive")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "sim": "TNG50-1",
                            "z_tag": "0.0",
                            "instrument": "idealized",
                            "ion": "OVI",
                            "max_bytes": 1024
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        let (st_a, body_a) = read_json_body(resp_a).await;
        assert_eq!(st_a, StatusCode::ACCEPTED);
        let done_a =
            poll_archive_job_until_terminal(&app_cl, body_a["job_id"].as_str().unwrap()).await;
        assert_eq!(done_a["status"], "failed", "done_a: {done_a}");
        assert!(done_a["error"].as_str().unwrap().contains("byte cap"));
        assert!(done_a["local_path"].is_null());

        // Case B: Raw HTTP/1.1 Transfer-Encoding: chunked (no Content-Length) exceeding `max_bytes`.
        let listener_chunked = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr_chunked = listener_chunked.local_addr().unwrap();
        tokio::spawn(async move {
            use tokio::io::AsyncReadExt;
            if let Ok((mut sock, _)) = listener_chunked.accept().await {
                let mut req_buf = [0u8; 2048];
                let _ = sock.read(&mut req_buf).await;
                let hdr = "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nContent-Type: application/octet-stream\r\n\r\n";
                let _ = sock.write_all(hdr.as_bytes()).await;
                let chunk = vec![0x22u8; 600];
                let chunk_hdr = format!("{:x}\r\n", chunk.len());
                for _ in 0..3 {
                    if sock.write_all(chunk_hdr.as_bytes()).await.is_err() {
                        break;
                    }
                    if sock.write_all(&chunk).await.is_err() {
                        break;
                    }
                    if sock.write_all(b"\r\n").await.is_err() {
                        break;
                    }
                    let _ = sock.flush().await;
                }
                let _ = sock.write_all(b"0\r\n\r\n").await;
            }
        });

        let (app_b, cache_dir_b) = make_test_app(format!("http://{addr_chunked}/api"));
        let resp_b = app_b
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/spectra/download-archive")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "sim": "TNG50-1",
                            "z_tag": "0.0",
                            "instrument": "idealized",
                            "ion": "CIV",
                            "max_bytes": 1024
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        let (st_b, body_b) = read_json_body(resp_b).await;
        assert_eq!(st_b, StatusCode::ACCEPTED);
        let done_b =
            poll_archive_job_until_terminal(&app_b, body_b["job_id"].as_str().unwrap()).await;
        assert_eq!(done_b["status"], "failed", "done_b: {done_b}");
        assert!(done_b["error"].as_str().unwrap().contains("byte cap"));
        assert!(done_b["local_path"].is_null());

        // Verify neither `.hdf5` nor `.part` files remain on disk in either cache dir.
        for dir in [&cache_dir_cl, &cache_dir_b] {
            let spectra_dir = dir.join("tng-spectra");
            if spectra_dir.exists() {
                let leftover: Vec<_> = std::fs::read_dir(&spectra_dir)
                    .unwrap()
                    .flatten()
                    .collect();
                assert!(
                    leftover.is_empty(),
                    "expected no files left after byte-cap rejection, found {leftover:?}"
                );
            }
            let _ = std::fs::remove_dir_all(dir);
        }
    }

    #[tokio::test]
    async fn test_download_archive_redirect_strips_api_key_and_blocks_non_allowlisted() {
        let secret_key = "super-secret-archive-key-999";
        let target_saw_key = Arc::new(AtomicUsize::new(0));
        let target_saw_key_c = Arc::clone(&target_saw_key);

        // Secondary loopback server simulating a signed MPCDF/CDN redirect target.
        let target_app = Router::new().route(
            "/signed/archive.hdf5",
            get(move |headers: HeaderMap| {
                let saw = Arc::clone(&target_saw_key_c);
                async move {
                    if headers.contains_key("api-key") {
                        saw.fetch_add(1, Ordering::SeqCst);
                        return (StatusCode::BAD_REQUEST, "api-key leaked!").into_response();
                    }
                    (StatusCode::OK, vec![0x89u8, b'H', b'D', b'F', 1, 2, 3, 4]).into_response()
                }
            }),
        );
        let target_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let target_addr = target_listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(target_listener, target_app).await;
        });

        let redirect_good = format!("http://{target_addr}/signed/archive.hdf5?token=signedtok123");
        let primary_app = Router::new()
            .route(
                "/api/TNG50-1/files/abs_spectra_TNG50-1_z0.0_n1000d2-fullbox_idealized_HI.hdf5",
                get(move |headers: HeaderMap| {
                    let loc = redirect_good.clone();
                    async move {
                        assert_eq!(
                            headers.get("api-key").and_then(|v| v.to_str().ok()),
                            Some(secret_key)
                        );
                        (StatusCode::FOUND, [(header::LOCATION, loc)]).into_response()
                    }
                }),
            )
            .route(
                "/api/TNG50-1/files/abs_spectra_TNG50-1_z0.0_n1000d2-fullbox_idealized_FeII.hdf5",
                get(|| async {
                    (
                        StatusCode::FOUND,
                        [(header::LOCATION, "https://evil.example.com/steal.hdf5")],
                    )
                        .into_response()
                }),
            );

        let primary_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let primary_addr = primary_listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(primary_listener, primary_app).await;
        });

        let (app, cache_dir) = make_test_app(format!("http://{primary_addr}/api"));

        // 1. Signed cross-origin loopback redirect: must strip `api-key` and succeed.
        let r1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/spectra/download-archive")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("x-tng-api-key", secret_key)
                    .body(Body::from(
                        json!({
                            "sim": "TNG50-1",
                            "z_tag": "0.0",
                            "instrument": "idealized",
                            "ion": "HI"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        let (st1, b1) = read_json_body(r1).await;
        assert_eq!(st1, StatusCode::ACCEPTED);
        let done1 = poll_archive_job_until_terminal(&app, b1["job_id"].as_str().unwrap()).await;
        assert_eq!(done1["status"], "completed", "done1: {done1}");
        assert_eq!(done1["bytes_downloaded"], 8);
        assert_eq!(target_saw_key.load(Ordering::SeqCst), 0);

        // 2. Non-allowlisted redirect: must fail and NEVER leak `api-key`.
        let r2 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/spectra/download-archive")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("x-tng-api-key", secret_key)
                    .body(Body::from(
                        json!({
                            "sim": "TNG50-1",
                            "z_tag": "0.0",
                            "instrument": "idealized",
                            "ion": "FeII"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        let (st2, b2) = read_json_body(r2).await;
        assert_eq!(st2, StatusCode::ACCEPTED);
        let done2 = poll_archive_job_until_terminal(&app, b2["job_id"].as_str().unwrap()).await;
        assert_eq!(done2["status"], "failed", "done2: {done2}");
        let err_str = done2["error"].as_str().unwrap();
        assert!(err_str.contains("non-allowlisted"));
        assert!(!err_str.contains(secret_key));

        let _ = std::fs::remove_dir_all(&cache_dir);
    }

    #[tokio::test]
    async fn test_export_sightlines_csv_and_json_and_finite_float_checks() {
        let (mock_base, _counters) = spawn_mock_tng_server().await;
        let (app, cache_dir) = make_test_app(mock_base);

        // First fetch & cache the nearest sightline around subhalo [17500, 17500, 17500]
        // so that sightline matching enriches it with precomputed MgII_2796 metrics.
        let fetch_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/spectra/fetch")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("x-tng-api-key", "test-secret-key")
                    .body(Body::from(
                        json!({
                            "sim": "TNG50-1",
                            "z_tag": "0.7",
                            "config": "n1000d2-fullbox",
                            "instrument": "DESI",
                            "ion": "MgII",
                            "index": "nearest",
                            "subhalo_pos_ckpc_h": [17500.0, 17500.0, 17500.0],
                            "max_b_kpc": 100.0
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        let (fst, fbody) = read_json_body(fetch_resp).await;
        assert_eq!(fst, StatusCode::OK, "fetch failed: {fbody}");

        // 1. Export as CSV
        let csv_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/spectra/export-sightlines")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "format": "csv",
                            "sim": "TNG50-1",
                            "z_tag": "0.7",
                            "config": "n1000d2-fullbox",
                            "instrument": "DESI",
                            "ion": "MgII",
                            "subhalo_pos_ckpc_h": [17500.0, 17500.0, 17500.0],
                            "max_b_kpc": 80.0,
                            "limit": 8
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(csv_resp.status(), StatusCode::OK);
        let ct = csv_resp
            .headers()
            .get(header::CONTENT_TYPE)
            .unwrap()
            .to_str()
            .unwrap()
            .to_string();
        assert!(ct.starts_with("text/csv"), "ct: {ct}");
        let disp = csv_resp
            .headers()
            .get(header::CONTENT_DISPOSITION)
            .unwrap()
            .to_str()
            .unwrap()
            .to_string();
        assert!(disp.contains("tng_salsa_sightlines_TNG50-1_z0.7.csv"));
        let csv_bytes = csv_resp.into_body().collect().await.unwrap().to_bytes();
        let csv_text = String::from_utf8(csv_bytes.to_vec()).unwrap();
        let lines: Vec<&str> = csv_text.lines().collect();
        assert!(lines.len() >= 2, "expected header + rows, got: {csv_text}");
        assert_eq!(
            lines[0],
            "ray_index,b_kpc,azimuth_deg,ray_x_ckpc_h,ray_y_ckpc_h,ray_z_ckpc_h,p0_x_kpc,p0_y_kpc,p0_z_kpc,p1_x_kpc,p1_y_kpc,p1_z_kpc,cached,line_name,ew_obs_a,ew_rest_a,n_cm2,log10_n_cm2,v90_kms"
        );
        assert!(
            csv_text.contains("MgII_2796"),
            "expected MgII_2796 row in CSV: {csv_text}"
        );
        assert!(!csv_text.contains("NaN") && !csv_text.contains("inf"));

        // 2. Export as JSON with summary stats
        let json_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/spectra/export-sightlines")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "format": "json",
                            "sim": "TNG50-1",
                            "z_tag": "0.7",
                            "config": "n1000d2-fullbox",
                            "instrument": "DESI",
                            "ion": "MgII",
                            "subhalo_pos_ckpc_h": [17500.0, 17500.0, 17500.0],
                            "max_b_kpc": 80.0,
                            "limit": 8
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        let (jst, jbody) = read_json_body(json_resp).await;
        assert_eq!(jst, StatusCode::OK, "json export: {jbody}");
        assert!(jbody["summary"]["total_sightlines"].as_u64().unwrap() >= 1);
        assert!(jbody["summary"]["min_b_kpc"].as_f64().unwrap().is_finite());
        assert!(jbody["summary"]["median_b_kpc"].as_f64().unwrap().is_finite());
        assert!(jbody["summary"]["max_b_kpc"].as_f64().unwrap().is_finite());
        let per_line = jbody["summary"]["per_line"].as_array().unwrap();
        assert_eq!(per_line.len(), 1);
        assert_eq!(per_line[0]["line_name"], "MgII_2796");
        assert!(per_line[0]["log10_n_cm2_median"].as_f64().unwrap().is_finite());
        assert!(per_line[0]["ew_rest_a_median"].as_f64().unwrap().is_finite());

        // 3. Invalid format returns 400
        let bad_resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/spectra/export-sightlines")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "format": "xml",
                            "sightlines": []
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);

        // 4. Direct finite-float guard check (rejects NaN / Infinity)
        let mut bad_entry: TngSightlineEntry =
            serde_json::from_value(jbody["sightlines"][0].clone()).unwrap();
        bad_entry.b_kpc = f64::NAN;
        assert!(render_sightlines_csv(&[bad_entry.clone()]).is_err());
        bad_entry.b_kpc = 10.0;
        bad_entry.lines.insert(
            "OVI_1032".to_string(),
            SightlineLineMetrics {
                ew_obs_a: Some(f64::INFINITY),
                ew_rest_a: Some(0.2),
                n_cm2: Some(1e14),
                log10_n_cm2: Some(14.0),
                v90_kms: Some(50.0),
            },
        );
        assert!(render_sightlines_csv(&[bad_entry]).is_err());

        let _ = std::fs::remove_dir_all(&cache_dir);
    }

    #[tokio::test]
    async fn test_download_archive_deduplication_and_active_cap() {
        let (release_tx, release_rx) = tokio::sync::watch::channel(false);
        let hits = Arc::new(AtomicUsize::new(0));
        let hits_c = Arc::clone(&hits);
        let rx_c = release_rx.clone();

        let mock_app = Router::new().route(
            "/api/TNG50-1/files/{filename}",
            get(move |AxumPath(_filename): AxumPath<String>| {
                let hits = Arc::clone(&hits_c);
                let mut rx = rx_c.clone();
                async move {
                    hits.fetch_add(1, Ordering::SeqCst);
                    while !*rx.borrow() {
                        if rx.changed().await.is_err() {
                            break;
                        }
                    }
                    (StatusCode::OK, vec![0x89u8, b'H', b'D', b'F', 0, 1, 2, 3])
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, mock_app).await;
        });

        let (app, cache_dir) = make_test_app(format!("http://{addr}/api"));

        let post_ion = |app: Router, ion: &'static str| async move {
            let resp = app
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/tng/spectra/download-archive")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            json!({
                                "sim": "TNG50-1",
                                "z_tag": "0.0",
                                "instrument": "idealized",
                                "ion": ion
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            read_json_body(resp).await
        };

        // 1. Start MgII download (held in-flight by `release_tx`).
        let (st1, b1) = post_ion(app.clone(), "MgII").await;
        assert_eq!(st1, StatusCode::ACCEPTED, "b1: {b1}");
        let mgii_job_id = b1["job_id"].as_str().unwrap().to_string();

        // 2. Concurrent duplicate request for the SAME dest_path must coalesce to the same job_id.
        let (st_dup, b_dup) = post_ion(app.clone(), "MgII").await;
        assert_eq!(st_dup, StatusCode::ACCEPTED, "b_dup: {b_dup}");
        assert_eq!(b_dup["job_id"].as_str().unwrap(), mgii_job_id);

        // 3. Fill remaining active slots up to MAX_ACTIVE_ARCHIVE_DOWNLOADS (4 total).
        let (st2, b2) = post_ion(app.clone(), "OVI").await;
        assert_eq!(st2, StatusCode::ACCEPTED, "b2: {b2}");
        let ovi_job_id = b2["job_id"].as_str().unwrap().to_string();
        assert_ne!(ovi_job_id, mgii_job_id);

        let (st3, b3) = post_ion(app.clone(), "CIV").await;
        assert_eq!(st3, StatusCode::ACCEPTED, "b3: {b3}");
        let civ_job_id = b3["job_id"].as_str().unwrap().to_string();

        let (st4, b4) = post_ion(app.clone(), "HI").await;
        assert_eq!(st4, StatusCode::ACCEPTED, "b4: {b4}");
        let hi_job_id = b4["job_id"].as_str().unwrap().to_string();

        // Duplicate request for an already-active destination still coalesces even at capacity.
        let (st_ovi_dup, b_ovi_dup) = post_ion(app.clone(), "OVI").await;
        assert_eq!(st_ovi_dup, StatusCode::ACCEPTED, "b_ovi_dup: {b_ovi_dup}");
        assert_eq!(b_ovi_dup["job_id"].as_str().unwrap(), ovi_job_id);

        // 4. 5th distinct concurrent download must be rejected with 429 Too Many Requests.
        let (st5, b5) = post_ion(app.clone(), "FeII").await;
        assert_eq!(st5, StatusCode::TOO_MANY_REQUESTS, "b5: {b5}");

        // 5. Release all 4 held downloads and verify all complete cleanly.
        release_tx.send(true).unwrap();
        for jid in [&mgii_job_id, &ovi_job_id, &civ_job_id, &hi_job_id] {
            let done = poll_archive_job_until_terminal(&app, jid).await;
            assert_eq!(done["status"], "completed", "job {jid}: {done}");
        }
        // Only 4 upstream requests should have been issued (duplicates were coalesced, 5th rejected).
        assert_eq!(hits.load(Ordering::SeqCst), 4);

        // 6. Now that slots are free, FeII succeeds.
        let (st5_retry, b5_retry) = post_ion(app.clone(), "FeII").await;
        assert_eq!(st5_retry, StatusCode::ACCEPTED, "b5_retry: {b5_retry}");
        let done_feii =
            poll_archive_job_until_terminal(&app, b5_retry["job_id"].as_str().unwrap()).await;
        assert_eq!(done_feii["status"], "completed", "done_feii: {done_feii}");
        assert_eq!(hits.load(Ordering::SeqCst), 5);

        // 7. Verify TngArchiveDownloadStore stays strictly bounded at MAX_TRACKED_ARCHIVE_JOBS.
        let store = TngArchiveDownloadStore::new();
        for idx in 0..(MAX_TRACKED_ARCHIVE_JOBS + 50) {
            let jid = store.allocate_job_id();
            store.insert(TngArchiveDownloadJob {
                job_id: jid,
                filename: format!("f{idx}.hdf5"),
                sim: "TNG50-1".to_string(),
                snapshot: Some(99),
                redshift: 0.0,
                z_tag: "0.0".to_string(),
                config: "n1000d2-fullbox".to_string(),
                instrument: Some("idealized".to_string()),
                ion: Some("MgII".to_string()),
                integral_field: None,
                status: ArchiveDownloadStatus::Completed,
                bytes_downloaded: 8,
                total_bytes: Some(8),
                max_bytes: 1024,
                cache_hit: false,
                local_path: None,
                error: None,
                created_unix_s: idx as u64,
                updated_unix_s: idx as u64,
            });
        }
        assert_eq!(store.len(), MAX_TRACKED_ARCHIVE_JOBS);
        assert_eq!(store.active_count(), 0);

        let _ = std::fs::remove_dir_all(&cache_dir);
    }

    #[tokio::test]
    async fn test_download_archive_scrubs_signed_redirect_token_from_errors() {
        let secret_key = "api-key-super-secret-xyz";
        let signed_token = "supersecret";

        // Unit check on helper sanitization.
        let scrubbed = sanitize_error_text(
            "error sending request for url (https://data.mpcdf.mpg.de/signed/f.hdf5?token=supersecret&exp=123): eof",
            Some(secret_key),
        );
        assert!(!scrubbed.contains(signed_token), "scrubbed: {scrubbed}");
        assert!(!scrubbed.contains("token="), "scrubbed: {scrubbed}");

        // Case 1: Redirect to an immediately-closed loopback port (reqwest transport error).
        let dead_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let dead_addr = dead_listener.local_addr().unwrap();
        drop(dead_listener);

        // Case 2: Redirect to a raw TCP server that sends headers + partial body, then drops the
        // connection mid-stream (reqwest body streaming error on the redirected URL).
        let broken_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let broken_addr = broken_listener.local_addr().unwrap();
        tokio::spawn(async move {
            use tokio::io::AsyncReadExt;
            if let Ok((mut sock, _)) = broken_listener.accept().await {
                let mut req_buf = [0u8; 2048];
                let _ = sock.read(&mut req_buf).await;
                let resp = "HTTP/1.1 200 OK\r\nContent-Length: 10000\r\nContent-Type: application/octet-stream\r\n\r\npartialbytes";
                let _ = sock.write_all(resp.as_bytes()).await;
                let _ = sock.flush().await;
                // Abruptly close socket so reqwest fails while reading remaining chunks.
                drop(sock);
            }
        });

        let redirect_dead = format!("http://{dead_addr}/signed/dead.hdf5?token={signed_token}");
        let redirect_broken =
            format!("http://{broken_addr}/signed/broken.hdf5?token={signed_token}&exp=9999");

        let primary_app = Router::new()
            .route(
                "/api/TNG50-1/files/abs_spectra_TNG50-1_z0.0_n1000d2-fullbox_idealized_MgII.hdf5",
                get(move || {
                    let loc = redirect_dead.clone();
                    async move { (StatusCode::FOUND, [(header::LOCATION, loc)]).into_response() }
                }),
            )
            .route(
                "/api/TNG50-1/files/abs_spectra_TNG50-1_z0.0_n1000d2-fullbox_idealized_OVI.hdf5",
                get(move || {
                    let loc = redirect_broken.clone();
                    async move { (StatusCode::FOUND, [(header::LOCATION, loc)]).into_response() }
                }),
            );
        let primary_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let primary_addr = primary_listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(primary_listener, primary_app).await;
        });

        let (app, cache_dir) = make_test_app(format!("http://{primary_addr}/api"));

        for ion in ["MgII", "OVI"] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/tng/spectra/download-archive")
                        .header(header::CONTENT_TYPE, "application/json")
                        .header("x-tng-api-key", secret_key)
                        .body(Body::from(
                            json!({
                                "sim": "TNG50-1",
                                "z_tag": "0.0",
                                "instrument": "idealized",
                                "ion": ion
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            let (st, body) = read_json_body(resp).await;
            assert_eq!(st, StatusCode::ACCEPTED, "ion={ion} body={body}");
            let done =
                poll_archive_job_until_terminal(&app, body["job_id"].as_str().unwrap()).await;
            assert_eq!(done["status"], "failed", "ion={ion} done={done}");
            let err_str = done["error"].as_str().unwrap();
            assert!(!err_str.is_empty(), "ion={ion} expected non-empty error");
            assert!(
                !err_str.contains(signed_token),
                "ion={ion} leaked signed token in error: {err_str}"
            );
            assert!(
                !err_str.contains("token="),
                "ion={ion} leaked token param in error: {err_str}"
            );
            assert!(
                !err_str.contains(secret_key),
                "ion={ion} leaked api-key in error: {err_str}"
            );
        }

        // Verify no leftover `.part` files exist after streaming error.
        let spectra_dir = cache_dir.join("tng-spectra");
        if spectra_dir.exists() {
            let leftover: Vec<_> = std::fs::read_dir(&spectra_dir)
                .unwrap()
                .flatten()
                .collect();
            assert!(
                leftover.is_empty(),
                "expected no leftover files after failed archive downloads, found {leftover:?}"
            );
        }

        let _ = std::fs::remove_dir_all(&cache_dir);
    }

    #[tokio::test]
    async fn fetch_404_discovers_available_files_and_reports_requested_filename() {
        let listing = json!({
            "files": [
                "abs_spectra_TNG50-1_z0.1_n1000d2-fullbox_COS-G130M_OVI.hdf5",
                "abs_spectra_TNG50-1_z0.0_n1000d2-fullbox_idealized_OVI.hdf5",
                "abs_spectra_TNG50-1_z0.0_n1000d2-fullbox_COS-G130M_HI.hdf5",
                "integral_TNG50-1_z0.0_n1000d2-fullbox_dm.hdf5",
                "integral_TNG50-1_z0.0_n1000d2-fullbox_frm.hdf5"
            ]
        });
        let listing_clone = listing.clone();
        let upstream = Router::new().route(
            "/api/TNG50-1/files/abs_spectra/",
            get(move || {
                let body = listing_clone.clone();
                async move { (StatusCode::OK, Json(body)) }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, upstream).await;
        });

        let (app, cache_dir) = make_test_app(format!("http://{addr}/api"));

        // Request an unhosted combo (TNG50-1 z=0.0 COS-G130M OVI -> 404 on TNG)
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tng/spectra/fetch")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header("x-tng-api-key", "test-key-404")
                    .body(Body::from(
                        json!({
                            "sim": "TNG50-1",
                            "snap": 99,
                            "config": "n1000d2-fullbox",
                            "instrument": "COS-G130M",
                            "ion": "OVI",
                            "index": 0
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();

        let (st, body) = read_json_body(resp).await;
        assert_eq!(st, StatusCode::NOT_FOUND, "body={body}");
        assert_eq!(
            body["requested_filename"],
            "abs_spectra_TNG50-1_z0.0_n1000d2-fullbox_COS-G130M_OVI.hdf5"
        );
        let err_msg = body["error"].as_str().unwrap();
        assert!(
            err_msg.contains("abs_spectra_TNG50-1_z0.0_n1000d2-fullbox_COS-G130M_OVI.hdf5"),
            "err={err_msg}"
        );
        let avail = body["available_files"].as_array().unwrap();
        assert_eq!(avail.len(), 3, "only spectroscopic spectra suggested: {avail:?}");
        assert_eq!(
            avail[0]["filename"],
            "abs_spectra_TNG50-1_z0.1_n1000d2-fullbox_COS-G130M_OVI.hdf5"
        );
        assert_eq!(
            avail[1]["filename"],
            "abs_spectra_TNG50-1_z0.0_n1000d2-fullbox_idealized_OVI.hdf5"
        );

        // Verify GET /api/tng/spectra/files?sim=TNG50-1&include_integrals=true exposes DM & FRM
        let files_resp = app
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/tng/spectra/files?sim=TNG50-1&include_integrals=true")
                    .header("x-tng-api-key", "test-key-404")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let (fst, fbody) = read_json_body(files_resp).await;
        assert_eq!(fst, StatusCode::OK, "fbody={fbody}");
        assert_eq!(fbody["total_files"], 5);
        let files_arr = fbody["files"].as_array().unwrap();
        assert!(files_arr.iter().any(|f| f["is_integral"] == true && f["ion"] == "dm"));
        assert!(files_arr.iter().any(|f| f["is_integral"] == true && f["ion"] == "frm"));

        let _ = std::fs::remove_dir_all(&cache_dir);
    }

    #[tokio::test]
    async fn files_listing_reads_integrals_from_abs_integrals_endpoint() {
        // Mirrors the live layout: integrals are only in `/files/abs_integrals/`.
        let upstream = Router::new()
            .route(
                "/api/TNG50-1/files/abs_spectra/",
                get(|| async {
                    Json(json!({"files": [
                        "https://www.tng-project.org/api/TNG50-1/files/abs_spectra_TNG50-1_z7.0_n1000d2-fullbox_XSHOOTER-NIR-04_MgII.hdf5"
                    ]}))
                }),
            )
            .route(
                "/api/TNG50-1/files/abs_integrals/",
                get(|| async {
                    Json(json!({"files": [
                        "https://www.tng-project.org/api/TNG50-1/files/integral_TNG50-1_z0.0_n1000d2-fullbox_dm.hdf5"
                    ]}))
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, upstream).await;
        });
        let (app, cache_dir) = make_test_app(format!("http://{addr}/api"));

        for (include, expected) in [(false, 1), (true, 2)] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("GET")
                        .uri(format!(
                            "/api/tng/spectra/files?sim=TNG50-1&source=remote&include_integrals={include}"
                        ))
                        .header("x-tng-api-key", "test-key")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            let (st, body) = read_json_body(resp).await;
            assert_eq!(st, StatusCode::OK, "body={body}");
            assert_eq!(body["total_files"], expected, "include_integrals={include}: {body}");
            let files = body["files"].as_array().unwrap();
            let z7 = files.iter().find(|f| f["z_tag"] == "7.0").expect("z=7.0 file listed");
            assert_eq!(z7["snapshot"], 11);
            assert_eq!(
                files.iter().any(|f| f["is_integral"] == true && f["ion"] == "dm"),
                include
            );
        }
        let _ = std::fs::remove_dir_all(&cache_dir);
    }

    #[tokio::test]
    async fn fetch_all_four_sims_and_three_configs_zero_404() {
        let make_spec_json = |sim: &str, z: f64, snap: u32| {
            json!({
                "simName": sim,
                "redshift": z,
                "snapshot": snap,
                "instrument": "idealized",
                "lineNames": ["OVI_1031"],
                "count": 1000,
                "index": 7,
                "wave": [1031.8, 1031.9261, 1032.1],
                "flux": [1.0, 0.42, 1.0],
                "tau_OVI_1031": [0.0, 0.8675, 0.0],
                "EW_OVI_1031": 0.12,
                "N_OVI_1031": 1.0e14,
                "v90_OVI_1031": 65.0,
                "ray_pos": [1000.0, 2000.0, 0.0],
                "ray_dir": [0.0, 0.0, 1.0],
                "ray_total_dl": 35000.0
            })
        };

        let s_tng50_fb = make_spec_json("TNG50-1", 0.0, 99);
        let s_tng50_rnd = make_spec_json("TNG50-1", 0.0, 99);
        let s_eagle = make_spec_json("Eagle100-1", 0.0, 28);
        let s_simba = make_spec_json("Simba100-1", 0.0, 151);
        let s_cluster = make_spec_json("TNG-Cluster", 0.0, 99);

        let upstream = Router::new()
            .route(
                "/api/TNG50-1/files/abs_spectra_TNG50-1_z0.0_n1000d2-fullbox_idealized_OVI.json",
                get(move || {
                    let b = s_tng50_fb.clone();
                    async move { (StatusCode::OK, Json(b)) }
                }),
            )
            .route(
                "/api/TNG50-1/files/abs_spectra_TNG50-1_z0.0_n2000d2-rndfullbox_idealized_OVI.json",
                get(move || {
                    let b = s_tng50_rnd.clone();
                    async move { (StatusCode::OK, Json(b)) }
                }),
            )
            .route(
                "/api/Eagle100-1/files/abs_spectra_Eagle100-1_z0.0_n1000d2-fullbox_idealized_OVI.json",
                get(move || {
                    let b = s_eagle.clone();
                    async move { (StatusCode::OK, Json(b)) }
                }),
            )
            .route(
                "/api/Simba100-1/files/abs_spectra_Simba100-1_z0.0_n1000d2-fullbox_idealized_OVI.json",
                get(move || {
                    let b = s_simba.clone();
                    async move { (StatusCode::OK, Json(b)) }
                }),
            )
            .route(
                "/api/TNG-Cluster/files/abs_spectra_TNG-Cluster_z0.0_n50d2-rndzoomhalos_idealized_OVI.json",
                get(move || {
                    let b = s_cluster.clone();
                    async move { (StatusCode::OK, Json(b)) }
                }),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, upstream).await;
        });

        let (app, cache_dir) = make_test_app(format!("http://{addr}/api"));

        let cases = [
            ("TNG50-1", "n1000d2-fullbox"),
            ("TNG50-1", "n2000d2-rndfullbox"),
            ("Eagle100-1", "n1000d2-fullbox"),
            ("Simba100-1", "n1000d2-fullbox"),
            ("TNG-Cluster", "n50d2-rndzoomhalos"),
        ];

        for (sim, config) in cases {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/tng/spectra/fetch")
                        .header(header::CONTENT_TYPE, "application/json")
                        .header("x-tng-api-key", "test-all-4-sims")
                        .body(Body::from(
                            json!({
                                "sim": sim,
                                "z_tag": "0.0",
                                "config": config,
                                "instrument": "idealized",
                                "ion": "OVI",
                                "index": 7
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            let (st, body) = read_json_body(resp).await;
            assert_eq!(st, StatusCode::OK, "sim={sim} config={config} body={body}");
            assert_eq!(body["sim"], sim);
            assert_eq!(body["config"], config);
            assert_eq!(body["ray_index"], 7);
        }

        let _ = std::fs::remove_dir_all(&cache_dir);
    }

    #[test]
    fn strip_url_query_strings_handles_multibyte_utf8_boundaries() {
        // Multi-byte UTF-8 chars (`λ` = 2B, `Å` = 2B, `—` = 3B) straddling i + 6 must not panic.
        let inputs = [
            "error at λ=1215.67Å — upstream failed",
            "abcdeλfgh token=secret123&next=1",
            "λ=1032Å https://www.tng-project.org/api/dl?token=topsecret&foo=1 — done",
            "12345—67890",
        ];
        for raw in inputs {
            let scrubbed = strip_url_query_strings(raw);
            assert!(!scrubbed.contains("secret123"));
            assert!(!scrubbed.contains("topsecret"));
        }
        let redacted = strip_url_query_strings("λ=1215Å TOKEN=abc123&ok=1 — end");
        assert!(redacted.contains("TOKEN=<redacted>"));
        assert!(!redacted.contains("abc123"));
    }

    #[test]
    fn validate_local_hdf5_path_confines_roots_blocks_dash_and_redacts_404() {
        let base = crate::test_temp::unique_test_dir("cgs-w72e-salsa-confinement");
        let allowed = base.join("allowed");
        let outside = base.join("outside_secret_dir");
        std::fs::create_dir_all(&allowed).unwrap();
        std::fs::create_dir_all(&outside).unwrap();

        let inside = allowed.join("salsa.hdf5");
        let outside_file = outside.join("secret.hdf5");
        let dash = allowed.join("-salsa.hdf5");
        std::fs::write(&inside, b"h5").unwrap();
        std::fs::write(&outside_file, b"h5").unwrap();
        std::fs::write(&dash, b"h5").unwrap();

        let roots = vec![std::fs::canonicalize(&allowed).unwrap()];
        assert!(validate_local_hdf5_path_blocking(inside.to_str().unwrap(), &roots).is_ok());

        let out_err = validate_local_hdf5_path_blocking(outside_file.to_str().unwrap(), &roots)
            .expect_err("outside-root file must be rejected");
        assert_eq!(out_err.status, StatusCode::BAD_REQUEST);
        assert!(!out_err.message.contains("outside_secret_dir"));

        let dash_err = validate_local_hdf5_path_blocking(dash.to_str().unwrap(), &roots)
            .expect_err("leading-dash file must be rejected");
        assert_eq!(dash_err.status, StatusCode::BAD_REQUEST);

        let missing_err = validate_local_hdf5_path_blocking(
            "/nonexistent_secret_prefix/missing_salsa.hdf5",
            &roots,
        )
        .expect_err("missing file must return 404");
        assert_eq!(missing_err.status, StatusCode::NOT_FOUND);
        assert!(
            !missing_err.message.contains("nonexistent_secret_prefix"),
            "404 error must redact host directory prefix: {}",
            missing_err.message
        );
        assert!(missing_err.message.contains("missing_salsa.hdf5"));

        let _ = std::fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn tng_spectra_default_client_pins_global_dns_and_blocks_loopback() {
        let client = shared_no_redirect_client()
            .ok()
            .expect("shared_no_redirect_client");
        let err = client
            .get("http://localhost:1/")
            .timeout(Duration::from_secs(2))
            .send()
            .await
            .expect_err("default no-redirect client must block localhost via GlobalIpDnsResolver");
        assert!(
            err.to_string().contains("blocked") || err.is_connect(),
            "expected DNS/connect block, got: {err}"
        );
    }

    #[test]
    fn test_normalize_salsa_load_mode_aliases() {
        assert_eq!(normalize_salsa_load_mode("both"), Some("cutout_and_spectra"));
        assert_eq!(
            normalize_salsa_load_mode("cutout_and_spectra"),
            Some("cutout_and_spectra")
        );
        assert_eq!(normalize_salsa_load_mode("spectra-only"), Some("spectra_only"));
        assert_eq!(normalize_salsa_load_mode("spectra_only"), Some("spectra_only"));
        assert_eq!(normalize_salsa_load_mode("cutout-only"), Some("cutout_only"));
        assert_eq!(normalize_salsa_load_mode("cutout_only"), Some("cutout_only"));
        assert_eq!(normalize_salsa_load_mode("invalid"), None);
    }

    #[test]
    fn test_classify_salsa_upstream_http_error_403_404_503_504() {
        let c403_no_key = classify_salsa_upstream_http_error(StatusCode::FORBIDDEN, false, 0);
        assert_eq!(c403_no_key.response_status, 401);
        assert_eq!(c403_no_key.category, "auth_missing_key");
        assert!(!c403_no_key.retryable);

        let c403_hop0 = classify_salsa_upstream_http_error(StatusCode::FORBIDDEN, true, 0);
        assert_eq!(c403_hop0.response_status, 403);
        assert_eq!(c403_hop0.category, "auth_forbidden");
        assert!(!c403_hop0.retryable);
        assert!(c403_hop0.diagnostic_hint.contains("Clear saved key"));

        let c403_hop1 = classify_salsa_upstream_http_error(StatusCode::FORBIDDEN, true, 1);
        assert_eq!(c403_hop1.response_status, 403);
        assert_eq!(c403_hop1.category, "redirect_forbidden");
        assert!(c403_hop1.retryable);

        let c404 = classify_salsa_upstream_http_error(StatusCode::NOT_FOUND, true, 0);
        assert_eq!(c404.response_status, 404);
        assert_eq!(c404.category, "not_found");
        assert!(!c404.retryable);
        assert!(c404.diagnostic_hint.contains("Eagle100-1"));
        assert!(c404.diagnostic_hint.contains("Simba100-1"));

        let c503 = classify_salsa_upstream_http_error(StatusCode::SERVICE_UNAVAILABLE, true, 0);
        assert_eq!(c503.response_status, 503);
        assert_eq!(c503.category, "service_unavailable");
        assert!(c503.retryable);

        let c504 = classify_salsa_upstream_http_error(StatusCode::GATEWAY_TIMEOUT, true, 0);
        assert_eq!(c504.response_status, 504);
        assert_eq!(c504.category, "gateway_timeout");
        assert!(c504.retryable);
    }

    #[tokio::test]
    async fn test_salsa_fetch_retries_503_and_504_with_backoff_then_succeeds() {
        use std::sync::atomic::AtomicUsize;

        let attempts = Arc::new(AtomicUsize::new(0));
        let attempts_clone = Arc::clone(&attempts);
        let mock_app = axum::Router::new().route(
            "/api/TNG50-1/files/test_retry.json",
            axum::routing::get(move || {
                let c = Arc::clone(&attempts_clone);
                async move {
                    let n = c.fetch_add(1, Ordering::SeqCst);
                    match n {
                        0 => (StatusCode::SERVICE_UNAVAILABLE, "overloaded").into_response(),
                        1 => (StatusCode::GATEWAY_TIMEOUT, "timeout").into_response(),
                        _ => (StatusCode::OK, r#"{"ok":true}"#).into_response(),
                    }
                }
            }),
        );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            let _ = axum::serve(listener, mock_app).await;
        });

        let cfg = TngApiConfig {
            api_base: format!("http://{addr}/api"),
            retry_delays_ms: vec![10, 20],
            request_timeout: Duration::from_secs(5),
            ..TngApiConfig::default()
        };

        let body = fetch_tng_json_capped(
            &cfg,
            "/api/TNG50-1/files/test_retry.json",
            Some("test-key-123"),
            1024 * 1024,
        )
        .await
        .ok()
        .expect("should succeed on 3rd attempt after 503 and 504");
        assert_eq!(body, r#"{"ok":true}"#);
        assert_eq!(attempts.load(Ordering::SeqCst), 3);

        handle.abort();
    }

    #[tokio::test]
    async fn test_salsa_fetch_returns_actionable_403_and_404_without_retrying() {
        use std::sync::atomic::AtomicUsize;

        let hits_403 = Arc::new(AtomicUsize::new(0));
        let hits_404 = Arc::new(AtomicUsize::new(0));
        let h403 = Arc::clone(&hits_403);
        let h404 = Arc::clone(&hits_404);

        let mock_app = axum::Router::new()
            .route(
                "/api/TNG50-1/files/forbidden.json",
                axum::routing::get(move || {
                    let c = Arc::clone(&h403);
                    async move {
                        c.fetch_add(1, Ordering::SeqCst);
                        (StatusCode::FORBIDDEN, "forbidden")
                    }
                }),
            )
            .route(
                "/api/TNG50-1/files/missing.json",
                axum::routing::get(move || {
                    let c = Arc::clone(&h404);
                    async move {
                        c.fetch_add(1, Ordering::SeqCst);
                        (StatusCode::NOT_FOUND, "not found")
                    }
                }),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            let _ = axum::serve(listener, mock_app).await;
        });

        let cfg = TngApiConfig {
            api_base: format!("http://{addr}/api"),
            retry_delays_ms: vec![10, 20],
            request_timeout: Duration::from_secs(5),
            ..TngApiConfig::default()
        };

        let err403 = fetch_tng_json_capped(
            &cfg,
            "/api/TNG50-1/files/forbidden.json",
            Some("bad-key"),
            1024 * 1024,
        )
        .await
        .expect_err("403 must fail");
        assert_eq!(err403.status, StatusCode::FORBIDDEN);
        assert_eq!(hits_403.load(Ordering::SeqCst), 1);
        assert!(err403.message.contains("HTTP 403"));

        let err404 = fetch_tng_json_capped(
            &cfg,
            "/api/TNG50-1/files/missing.json",
            Some("valid-key"),
            1024 * 1024,
        )
        .await
        .expect_err("404 must fail");
        assert_eq!(err404.status, StatusCode::NOT_FOUND);
        assert_eq!(hits_404.load(Ordering::SeqCst), 1);
        assert!(err404.message.contains("HTTP 404"));

        handle.abort();
    }

    #[tokio::test]
    async fn test_salsa_fetch_retries_429_retry_after_and_500_and_surfaces_error_body() {
        use std::sync::atomic::AtomicUsize;

        let attempts = Arc::new(AtomicUsize::new(0));
        let attempts_clone = Arc::clone(&attempts);
        let mock_app = axum::Router::new()
            .route(
                "/api/TNG50-1/files/retry_429_500.json",
                axum::routing::get(move || {
                    let c = Arc::clone(&attempts_clone);
                    async move {
                        match c.fetch_add(1, Ordering::SeqCst) {
                            0 => (
                                StatusCode::TOO_MANY_REQUESTS,
                                [(axum::http::header::RETRY_AFTER, "0.02")],
                                r#"{"detail":"slow down"}"#,
                            )
                                .into_response(),
                            1 => (
                                StatusCode::INTERNAL_SERVER_ERROR,
                                r#"{"detail":"worker crashed"}"#,
                            )
                                .into_response(),
                            _ => (StatusCode::OK, r#"{"ok":true}"#).into_response(),
                        }
                    }
                }),
            )
            .route(
                "/api/TNG50-1/files/error_detail.json",
                axum::routing::get(|| async {
                    (
                        StatusCode::BAD_REQUEST,
                        r#"{"detail":"invalid ion filter for SALSA archive"}"#,
                    )
                }),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            let _ = axum::serve(listener, mock_app).await;
        });

        let cfg = TngApiConfig {
            api_base: format!("http://{addr}/api"),
            retry_delays_ms: vec![1, 1],
            request_timeout: Duration::from_secs(5),
            ..TngApiConfig::default()
        };

        let t0 = std::time::Instant::now();
        let body = fetch_tng_json_capped(
            &cfg,
            "/api/TNG50-1/files/retry_429_500.json",
            Some("test-key-123"),
            1024 * 1024,
        )
        .await
        .ok()
        .expect("should succeed on 3rd attempt after 429 (Retry-After) and 500");
        assert_eq!(body, r#"{"ok":true}"#);
        assert_eq!(attempts.load(Ordering::SeqCst), 3);
        assert!(t0.elapsed() >= Duration::from_millis(15));

        let err400 = fetch_tng_json_capped(
            &cfg,
            "/api/TNG50-1/files/error_detail.json",
            Some("test-key-123"),
            1024 * 1024,
        )
        .await
        .expect_err("400 should surface upstream detail");
        assert!(
            err400.message.contains("invalid ion filter for SALSA archive"),
            "expected upstream body detail in error message, got: {}",
            err400.message
        );

        handle.abort();
    }
}
