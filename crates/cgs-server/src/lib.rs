//! Cosmic Gas Studio — Axum + Tokio HTTP/WebSocket Workstation Server (`cgs-server`).

pub mod agn_smbh_api;
pub mod bayesian_api;
pub mod blind_finder_api;
pub mod cache;
pub mod catalog_api;
pub mod chat;
pub mod chem_evo_api;
pub mod compare_api;
pub mod cosmic_rays_api;
pub mod dm_halos_api;
pub mod dust_pol_api;
pub mod exoplanet_api;
pub mod frb_api;
pub mod galaxy_props_api;
pub mod gw_smbh_api;
pub mod history_api;
pub mod igm_eor_api;
pub mod interop_api;
pub mod jupyter_bridge;
pub mod lensing_api;
pub mod live_rpc;
pub mod local_viz;
pub mod lss_bao_api;
pub mod lya_mcrt_api;
pub mod macro_api;
pub mod mhd_api;
pub mod ml_phase_space_api;
pub mod mock_sps_api;
pub mod morph_env_api;
pub mod nebular_sed_api;
pub mod obs_api;
pub mod outflows_api;
pub mod perf_api;
pub mod proto_disk_api;
pub mod radio_api;
pub mod regions_api;
pub mod remote_ssh;
pub mod selection_api;
pub mod shocks_api;
pub mod starforge_api;
pub mod substructure_api;
pub mod svo_api;
pub mod tap_archive_api;
pub mod timeseries_api;
pub mod tng_api;
pub mod transients_api;
pub mod universal_import_api;
pub mod vo_api;
pub mod voigt_api;
pub mod xray_maps_api;
pub mod xrism_sz_api;

use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        Path as AxumPath, Query, State,
    },
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::{delete, get, post},
    Json, Router,
};
use cgs_core::{
    atlas::{AtlasEntry, AtlasRegistry, DiskCache, DiskCacheEntryStatus},
    clipmap::AdaptiveClipmapBrick,
    compare::{
        compare_cubes_with_units, estimate_subpixel_shift_2d, CompareMode, CompareUnitFamily,
        SubpixelShift2D,
    },
    derived_cache::{DerivedCacheKey, DerivedDiskCache},
    diagnostics::{flag_sightline_anomalies, AnomalyFlag, ProvenanceCapsule},
    emissivity::{
        evaluate_all_emissivities, CloudyEmissivitiesResponse, CLOUDY_PROVENANCE, EMISSION_LINES,
    },
    io::{
        filter_snapshot_subvolume,
        fits_loader::{load_fits_cube, FitsCube3D},
        fits_writer::{format_spectrum_ascii, write_spectrum_fits_1d, SpectrumExportMeta},
        inspect_path_fast,
        multifile::{
            load_hdf5_subvolume, load_multifile_subvolume, resolve_snapshot_shards, FileFormat,
            StreamingLoadStats, SubvolumeFilter,
        },
        schema::{FieldAliasTable, PartTypeCounts, SimCodeKind},
        SimulationManifest,
    },
    ionization::{
        all_16_ion_densities_with_model, compute_cloudy_ion_ratio_with_model,
        evaluate_all_ion_fractions, ion_fraction_slice_with_model, ionization_model_catalog,
        CloudyIonFractionsResponse, CloudyIonRatio, CloudyIonSlice, IonId, IonizationModel,
        IonizationModelInfo, ALL_IONS, ION_SPECS,
    },
    kinematics::{
        compute_azimuthal_profile, compute_cog_curves, compute_kinematics, compute_velocity_xcorr,
        decompose_thermal_turbulent, ion_atomic_mass_amu, AzimuthalProfileResult, CogResponse,
        SpectrumKinematics, ThermalDecompResult, VelocityXcorrResult, DEFAULT_AZIMUTHAL_BINS,
    },
    profiles::{
        compute_radial_profiles, compute_virial_reference_profile, CoolCoreScorecard,
        HaloReferenceMeta, RadialProfileRequest, RadialProfileSector, RadialShellBin,
        DEFAULT_PROFILE_BINS,
    },
    raycast::{LosSample, MultiMessengerIntegrals, RayCastResult, RaySpec, SpatialIndex},
    roi::{
        cast_ion_bundle_from_snapshot, extract_roi_3d_histogram_from_snapshot, RayBundleResult,
        RoiBox, RoiHistogramResult,
    },
    snapshot::{GasSnapshot, SimFormat, SnapshotMeta},
    stretch::{compute_stretch_limits, StretchMode},
    survey::{cast_sightline_survey, SurveyConfig, DEFAULT_SURVEY_RAYS, DEFAULT_SURVEY_SEED},
    voigt::{synthesize_all_16_ions, IonSpectrum, SynthesisConfig},
    volume::{
        voxelize_cube, voxelize_cube_raw, voxelize_multilevel_with_stretch,
        MultilevelVolumeRequest, VolumeField, VolumeRequest,
    },
    voronoi_render::{
        render_voronoi_frame, LocalVoronoiIndex, VoronoiCamera, VoronoiField,
    },
    ENGINE_VERSION,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::Read;
use std::path::PathBuf;
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Arc, Mutex, OnceLock, RwLock,
};
use std::time::{Duration, Instant};
use sysinfo::System;
use tower_http::compression::CompressionLayer;
use tower_http::cors::{AllowOrigin, Any, CorsLayer};
use tower_http::services::{ServeDir, ServeFile};

const GITHUB_RELEASES_API_URL: &str =
    "https://api.github.com/repos/tanmay-starslab/cosmic-gas-studio/releases/latest";
const GITHUB_RELEASES_PAGE_URL: &str =
    "https://github.com/tanmay-starslab/cosmic-gas-studio/releases";
const HF_ALLOWED_PREFIX: &str = "https://huggingface.co/datasets/tanmay-starslab/";
const OBJECT_CACHE_LIMIT: usize = 16;
const OBJECT_CACHE_MAX_BYTES: usize = 512 * 1024 * 1024;
const OBJECT_CACHE_TTL: Duration = Duration::from_secs(30 * 60);
const OBJECT_SYNTH_CELLS: usize = 24_000;
const STATS_CACHE_TTL: Duration = Duration::from_secs(5);
const SYSINFO_CACHE_TTL: Duration = Duration::from_secs(2);
const TELEMETRY_CACHE_TTL: Duration = Duration::from_secs(10);

/// Resolve the default persistent local SSD cache directory (`~/.cache/cosmic-gas-studio`),
/// falling back to the OS temporary directory if HOME is unavailable.
pub fn default_cache_dir() -> PathBuf {
    if let Ok(xdg) = std::env::var("XDG_CACHE_HOME") {
        let trimmed = xdg.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed).join("cosmic-gas-studio");
        }
    }
    if let Ok(home) = std::env::var("HOME") {
        let trimmed = home.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed).join(".cache").join("cosmic-gas-studio");
        }
    }
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        let trimmed = local_app_data.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed).join("cosmic-gas-studio").join("cache");
        }
    }
    std::env::temp_dir().join("cosmic-gas-studio-cache")
}

pub struct LoadedSnapshot {
    pub snapshot: GasSnapshot,
    pub index: SpatialIndex,
    pub source: String,
}

#[derive(Debug, Default, Serialize)]
pub struct PerfCounters {
    pub last_raycast_ms: Option<f64>,
    pub last_voigt_ms: Option<f64>,
    pub last_voxelize_ms: Option<f64>,
    pub total_raycasts: u64,
    pub total_voxelizations: u64,
    pub object_cache_hits: AtomicU64,
    pub object_cache_misses: AtomicU64,
    pub object_cache_evictions: AtomicU64,
    pub local_viz_hits: AtomicU64,
    pub local_viz_misses: AtomicU64,
    pub local_viz_evictions: AtomicU64,
    pub disk_cache_hits: AtomicU64,
    pub disk_cache_misses: AtomicU64,
    pub stale_serves: AtomicU64,
    pub circuit_open_skips: AtomicU64,
}

impl Clone for PerfCounters {
    fn clone(&self) -> Self {
        Self {
            last_raycast_ms: self.last_raycast_ms,
            last_voigt_ms: self.last_voigt_ms,
            last_voxelize_ms: self.last_voxelize_ms,
            total_raycasts: self.total_raycasts,
            total_voxelizations: self.total_voxelizations,
            object_cache_hits: AtomicU64::new(self.object_cache_hits.load(Ordering::Relaxed)),
            object_cache_misses: AtomicU64::new(self.object_cache_misses.load(Ordering::Relaxed)),
            object_cache_evictions: AtomicU64::new(
                self.object_cache_evictions.load(Ordering::Relaxed),
            ),
            local_viz_hits: AtomicU64::new(self.local_viz_hits.load(Ordering::Relaxed)),
            local_viz_misses: AtomicU64::new(self.local_viz_misses.load(Ordering::Relaxed)),
            local_viz_evictions: AtomicU64::new(self.local_viz_evictions.load(Ordering::Relaxed)),
            disk_cache_hits: AtomicU64::new(self.disk_cache_hits.load(Ordering::Relaxed)),
            disk_cache_misses: AtomicU64::new(self.disk_cache_misses.load(Ordering::Relaxed)),
            stale_serves: AtomicU64::new(self.stale_serves.load(Ordering::Relaxed)),
            circuit_open_skips: AtomicU64::new(self.circuit_open_skips.load(Ordering::Relaxed)),
        }
    }
}

fn estimate_loaded_snapshot_bytes(loaded: &LoadedSnapshot) -> usize {
    let gas_cells = loaded.snapshot.len();
    // 12 f32 SoA columns (48 B) + kiddo KD-tree node overhead (~64 B) per gas cell
    let gas_bytes = gas_cells.saturating_mul(112);
    let star_bytes = loaded
        .snapshot
        .stars
        .as_ref()
        .map_or(0, |s| s.len().saturating_mul(28));
    gas_bytes.saturating_add(star_bytes).saturating_add(1024)
}

#[derive(Debug, Clone, Copy)]
pub struct TelemetrySnapshot {
    pub process_rss_bytes: Option<u64>,
    pub ram_used_mb: u64,
    pub ram_total_mb: u64,
}

pub type StatsCache = Arc<Mutex<Option<(Instant, StatsResponse)>>>;
pub type SysinfoTelemetryCache = Arc<Mutex<Option<(Instant, TelemetrySnapshot)>>>;

#[derive(Debug, Clone, Copy)]
pub struct CachedTelemetryStats {
    pub sampled_at: Instant,
    pub rss_mb: f64,
    pub ram_used_mb: u64,
    pub ram_total_mb: u64,
    pub cpu_cores: usize,
    pub cache_files: u64,
    pub cache_mb: f64,
}

pub struct CachedVoronoiIndex {
    pub snapshot_version: u64,
    pub target_kpc: [f64; 3],
    pub half_extent_kpc: Option<f64>,
    pub index: Arc<LocalVoronoiIndex>,
}

#[derive(Clone)]
pub struct AppState {
    pub loaded: Arc<RwLock<Option<Arc<LoadedSnapshot>>>>,
    pub snapshot_version: Arc<AtomicU64>,
    pub superres_seq: Arc<AtomicU64>,
    pub voronoi_index_cache: Arc<RwLock<Option<CachedVoronoiIndex>>>,
    pub svo_cache: Arc<RwLock<svo_api::SvoCache>>,
    pub local_viz_cache: Arc<RwLock<local_viz::LocalVizCache>>,
    pub local_viz_prewarming: Arc<Mutex<HashSet<local_viz::LocalVizPrewarmKey>>>,
    pub object_cache: Arc<RwLock<cache::LruTtlCache<String, Arc<LoadedSnapshot>>>>,
    pub counters: Arc<RwLock<PerfCounters>>,
    pub latency_tracker: Arc<cgs_core::perf_accel::EndpointLatencyTracker>,
    pub stats_cache: StatsCache,
    pub started_at: Instant,
    pub telemetry_cache: Arc<RwLock<Option<CachedTelemetryStats>>>,
    pub registry: Arc<AtlasRegistry>,
    pub catalog_store: Arc<RwLock<cgs_core::catalog::JoinedCatalogStore>>,
    pub active_history: Arc<RwLock<Option<cgs_core::merger_tree::AssemblyHistory>>>,
    pub active_ifu: Arc<RwLock<Option<Arc<cgs_core::io::ifu::IfuCube>>>>,
    pub active_timeseries: Arc<RwLock<Option<cgs_core::timeseries::TimeSeriesSession>>>,
    pub custom_obs_surveys: Arc<RwLock<Vec<cgs_core::obs_benchmarks::ObsSurvey>>>,
    pub vo_staged: Arc<RwLock<vo_api::VoStagedStore>>,
    pub cache: Arc<DiskCache>,
    pub derived_cache: Arc<DerivedDiskCache>,
    pub circuit_breaker: cache::CircuitBreakerRegistry,
    pub http_client: reqwest::Client,
    pub live_rpc: live_rpc::LiveRpcHub,
    pub chat: chat::ChatState,
    pub tng_api: tng_api::TngApiConfig,
    pub remote_ssh: remote_ssh::RemoteSshManager,
    pub notebook: jupyter_bridge::NotebookBridgeState,
    pub ui_dir: PathBuf,
    pub portals_dir: PathBuf,
}

impl AppState {
    pub fn new(ui_dir: impl Into<PathBuf>, cache_dir: impl Into<PathBuf>) -> Self {
        let cache_dir_buf: PathBuf = cache_dir.into();
        let http_client = reqwest::Client::builder()
            .user_agent(format!("cosmic-gas-studio/{ENGINE_VERSION}"))
            .timeout(Duration::from_secs(120))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());

        let remote_ssh = remote_ssh::RemoteSshManager::new(cache_dir_buf.clone(), http_client.clone());

        Self {
            loaded: Arc::new(RwLock::new(None)),
            snapshot_version: Arc::new(AtomicU64::new(1)),
            superres_seq: Arc::new(AtomicU64::new(0)),
            voronoi_index_cache: Arc::new(RwLock::new(None)),
            svo_cache: Arc::new(RwLock::new(svo_api::SvoCache::default())),
            local_viz_cache: Arc::new(RwLock::new(local_viz::new_local_viz_cache())),
            local_viz_prewarming: Arc::new(Mutex::new(HashSet::new())),
            object_cache: Arc::new(RwLock::new(cache::LruTtlCache::new(
                OBJECT_CACHE_LIMIT,
                OBJECT_CACHE_MAX_BYTES,
                OBJECT_CACHE_TTL,
            ))),
            counters: Arc::new(RwLock::new(PerfCounters::default())),
            latency_tracker: Arc::new(cgs_core::perf_accel::EndpointLatencyTracker::new()),
            stats_cache: Arc::new(Mutex::new(None)),
            started_at: Instant::now(),
            telemetry_cache: Arc::new(RwLock::new(None)),
            registry: Arc::new(AtlasRegistry::new()),
            catalog_store: Arc::new(RwLock::new(cgs_core::catalog::JoinedCatalogStore::new())),
            active_history: Arc::new(RwLock::new(None)),
            active_ifu: Arc::new(RwLock::new(None)),
            active_timeseries: Arc::new(RwLock::new(None)),
            custom_obs_surveys: Arc::new(RwLock::new(Vec::new())),
            vo_staged: Arc::new(RwLock::new(vo_api::VoStagedStore::default())),
            cache: Arc::new(DiskCache::new(cache_dir_buf.clone())),
            derived_cache: Arc::new(DerivedDiskCache::new(cache_dir_buf)),
            circuit_breaker: cache::CircuitBreakerRegistry::default(),
            http_client,
            live_rpc: live_rpc::LiveRpcHub::new(),
            chat: chat::ChatState::from_env(),
            tng_api: tng_api::TngApiConfig::from_env(),
            remote_ssh,
            notebook: jupyter_bridge::NotebookBridgeState::new(),
            ui_dir: ui_dir.into(),
            portals_dir: PathBuf::from("portals"),
        }
    }

    /// Build a persistent derived-cache key incorporating local source file `size` & `mtime_ns`
    /// when `loaded.source` points to a file on disk, or deterministic snapshot metadata otherwise.
    pub fn derived_cache_key_for_snapshot(
        loaded: &LoadedSnapshot,
        query_params: &str,
    ) -> DerivedCacheKey {
        let src_path = std::path::Path::new(&loaded.source);
        if src_path.is_file() {
            if let Ok(key) = DerivedCacheKey::from_path(src_path, query_params) {
                return key;
            }
        }
        DerivedCacheKey::from_parts(
            format!("{}|{}", loaded.source, loaded.snapshot.meta.name),
            loaded.snapshot.len() as u64,
            0,
            query_params,
        )
    }

    /// Monotonically allocate the next Voronoi super-resolution camera sequence ID,
    /// immediately cancelling any in-flight render with a lower sequence ID.
    pub fn next_superres_seq(&self) -> u64 {
        self.superres_seq.fetch_add(1, Ordering::SeqCst) + 1
    }

    /// Read the latest Voronoi super-resolution sequence ID.
    pub fn current_superres_seq(&self) -> u64 {
        self.superres_seq.load(Ordering::SeqCst)
    }

    pub fn with_disk_cache(mut self, cache: DiskCache) -> Self {
        let derived_root = cache.root().to_path_buf();
        self.cache = Arc::new(cache);
        self.derived_cache = Arc::new(DerivedDiskCache::new(derived_root));
        self
    }

    pub fn with_circuit_breaker(mut self, cb: cache::CircuitBreakerRegistry) -> Self {
        self.circuit_breaker = cb;
        self
    }

    /// Configure an explicit `/ws/live` bearer token override (in addition to `CGS_LIVE_TOKEN`).
    pub fn with_live_token(mut self, token: impl Into<String>) -> Self {
        self.live_rpc = self.live_rpc.with_token(token);
        self
    }

    /// Override the Ask Claude chat proxy state (useful for tests or custom rate limits).
    pub fn with_chat_state(mut self, chat: chat::ChatState) -> Self {
        self.chat = chat;
        self
    }

    /// Override the IllustrisTNG Web API configuration (useful for mock-server tests).
    pub fn with_tng_api_config(mut self, cfg: tng_api::TngApiConfig) -> Self {
        self.tng_api = cfg;
        self
    }

    /// Override the Remote SSH & HPC Cluster manager (useful for deterministic mock-runner tests).
    pub fn with_remote_ssh_manager(mut self, manager: remote_ssh::RemoteSshManager) -> Self {
        self.remote_ssh = manager;
        self
    }

    /// Invalidate the cached `/api/stats` response so the next poll re-scans the cache directory.
    pub fn invalidate_stats_cache(&self) {
        if let Ok(mut guard) = self.stats_cache.lock() {
            *guard = None;
        }
    }

    pub fn with_portals_dir(mut self, portals_dir: impl Into<PathBuf>) -> Self {
        self.portals_dir = portals_dir.into();
        self
    }

    #[inline]
    pub fn inc_object_cache_hit(&self) {
        if let Ok(c) = self.counters.read() {
            c.object_cache_hits.fetch_add(1, Ordering::Relaxed);
        }
    }

    #[inline]
    pub fn inc_object_cache_miss(&self) {
        if let Ok(c) = self.counters.read() {
            c.object_cache_misses.fetch_add(1, Ordering::Relaxed);
        }
    }

    #[inline]
    pub fn add_object_cache_evictions(&self, n: u64) {
        if n > 0 {
            if let Ok(c) = self.counters.read() {
                c.object_cache_evictions.fetch_add(n, Ordering::Relaxed);
            }
        }
    }

    #[inline]
    pub fn inc_local_viz_hit(&self) {
        if let Ok(c) = self.counters.read() {
            c.local_viz_hits.fetch_add(1, Ordering::Relaxed);
        }
    }

    #[inline]
    pub fn inc_local_viz_miss(&self) {
        if let Ok(c) = self.counters.read() {
            c.local_viz_misses.fetch_add(1, Ordering::Relaxed);
        }
    }

    #[inline]
    pub fn add_local_viz_evictions(&self, n: u64) {
        if n > 0 {
            if let Ok(c) = self.counters.read() {
                c.local_viz_evictions.fetch_add(n, Ordering::Relaxed);
            }
        }
    }

    #[inline]
    pub fn inc_disk_cache_hit(&self) {
        if let Ok(c) = self.counters.read() {
            c.disk_cache_hits.fetch_add(1, Ordering::Relaxed);
        }
    }

    #[inline]
    pub fn inc_disk_cache_miss(&self) {
        if let Ok(c) = self.counters.read() {
            c.disk_cache_misses.fetch_add(1, Ordering::Relaxed);
        }
    }

    #[inline]
    pub fn inc_stale_serve(&self) {
        if let Ok(c) = self.counters.read() {
            c.stale_serves.fetch_add(1, Ordering::Relaxed);
        }
    }

    #[inline]
    pub fn inc_circuit_open_skip(&self) {
        if let Ok(c) = self.counters.read() {
            c.circuit_open_skips.fetch_add(1, Ordering::Relaxed);
        }
    }

    pub fn current_snapshot_version(&self) -> u64 {
        self.snapshot_version.load(Ordering::SeqCst)
    }

    pub fn set_loaded_snapshot_arc(&self, entry: Arc<LoadedSnapshot>) -> u64 {
        if let Ok(guard) = self.loaded.read() {
            if let Some(existing) = guard.as_ref() {
                if Arc::ptr_eq(existing, &entry) {
                    return self.current_snapshot_version();
                }
            }
        }
        if let Ok(mut guard) = self.loaded.write() {
            *guard = Some(entry);
        }
        let ver = self.snapshot_version.fetch_add(1, Ordering::SeqCst) + 1;
        if let Ok(mut cache) = self.local_viz_cache.write() {
            cache.clear();
        }
        if let Ok(mut inflight) = self.local_viz_prewarming.lock() {
            inflight.clear();
        }
        ver
    }

    pub fn load_snapshot_blocking(
        &self,
        snapshot: GasSnapshot,
        source: String,
    ) -> SnapshotOpenResponse {
        let index = SpatialIndex::build(&snapshot);
        let build_ms = index.build_ms;
        let meta = snapshot.meta.clone();
        let entry = Arc::new(LoadedSnapshot {
            snapshot,
            index,
            source: source.clone(),
        });
        let _ = self.set_loaded_snapshot_arc(entry);
        SnapshotOpenResponse {
            status: "ok".into(),
            source,
            kdtree_build_ms: build_ms,
            meta,
            streaming_stats: None,
        }
    }

    /// Resolve or deterministically synthesize and cache a 3D snapshot + KD-tree for any
    /// catalog object `(object_id, scale, suite, box_size)`.
    pub fn get_or_build_object_snapshot(
        &self,
        object_id: &str,
        scale: Option<&str>,
        suite: Option<&str>,
        box_size: Option<f64>,
    ) -> Arc<LoadedSnapshot> {
        let id_clean = object_id.trim();
        let scale_clean = scale.map(str::trim).unwrap_or("");
        let suite_clean = suite.map(str::trim).unwrap_or("");
        let box_key = box_size.filter(|b| b.is_finite() && *b > 0.0).unwrap_or(0.0);
        let cache_key = format!("{id_clean}|{scale_clean}|{suite_clean}|{box_key:.6}");

        if let Ok(mut guard) = self.object_cache.write() {
            let (hit, expired_evicted) = guard.get_tracked(&cache_key);
            if expired_evicted > 0 {
                self.add_object_cache_evictions(expired_evicted as u64);
            }
            if let Some(hit) = hit {
                drop(guard);
                self.inc_object_cache_hit();
                return hit;
            }
        }

        self.inc_object_cache_miss();
        let snapshot = GasSnapshot::generate_for_object(
            id_clean,
            scale,
            suite,
            box_size,
            OBJECT_SYNTH_CELLS,
        );
        let index = SpatialIndex::build(&snapshot);
        let entry = Arc::new(LoadedSnapshot {
            snapshot,
            index,
            source: format!("rust-object:{id_clean}"),
        });
        let byte_size = estimate_loaded_snapshot_bytes(&entry);

        if let Ok(mut guard) = self.object_cache.write() {
            let evicted = guard.insert(cache_key, Arc::clone(&entry), byte_size);
            if evicted > 0 {
                self.add_object_cache_evictions(evicted as u64);
            }
        }

        entry
    }
}

/// Parse comma-separated extra CORS origins from `CGS_CORS_ORIGINS`.
pub fn parse_cors_origins_env(raw: &str) -> Vec<String> {
    raw.split(',')
        .map(|s| s.trim().trim_end_matches('/').to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect()
}

fn is_valid_numeric_port(port: &str) -> bool {
    !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit()) && port.parse::<u16>().is_ok()
}

/// Strict CORS origin predicate: permits loopback (`http://localhost[:port]`,
/// `http://127.0.0.1[:port]`, `http://[::1][:port]`), Tauri desktop origins
/// (`tauri://localhost`, `https://tauri.localhost`, and Windows Tauri v2 `http://tauri.localhost`),
/// and explicit entries configured via `CGS_CORS_ORIGINS`. Rejects arbitrary third-party websites.
pub fn is_cors_origin_allowed(origin: &str, extra_origins: &[String]) -> bool {
    let trimmed = origin.trim();
    if trimmed.is_empty() || trimmed.bytes().any(|b| b.is_ascii_whitespace()) {
        return false;
    }
    let normalized = trimmed.trim_end_matches('/').to_ascii_lowercase();
    if matches!(
        normalized.as_str(),
        "http://localhost"
            | "http://127.0.0.1"
            | "http://[::1]"
            | "tauri://localhost"
            | "http://tauri.localhost"
            | "https://tauri.localhost"
    ) {
        return true;
    }
    for prefix in ["http://localhost:", "http://127.0.0.1:", "http://[::1]:"] {
        if let Some(port) = normalized.strip_prefix(prefix) {
            return is_valid_numeric_port(port);
        }
    }
    extra_origins.iter().any(|allowed| allowed == &normalized)
}

/// Build the complete Axum router with explicit extra CORS origin allowlist entries.
pub fn build_router_with_cors_origins(state: AppState, extra_origins: Vec<String>) -> Router {
    let ui_dir = state.ui_dir.clone();
    let index_html = ui_dir.join("index.html");
    let extra_origins_arc: Arc<Vec<String>> = Arc::new(
        extra_origins
            .into_iter()
            .map(|s| s.trim().trim_end_matches('/').to_ascii_lowercase())
            .filter(|s| !s.is_empty())
            .collect(),
    );

    let api = Router::new()
        .route("/api/health", get(health_handler))
        .route("/api/chat", post(chat::chat_post_handler))
        .route("/api/chat/status", get(chat::chat_status_handler))
        .route("/api/check-update", get(check_update_handler))
        .route("/api/telemetry", get(telemetry_handler))
        .route("/api/perf/telemetry", get(perf_api::perf_telemetry_handler))
        .route("/api/perf/benchmark", post(perf_api::perf_benchmark_handler))
        .route("/api/perf/hdf5-plan", post(perf_api::perf_hdf5_plan_handler))
        .route("/api/stats", get(stats_handler))
        .route("/api/cache/clear", post(cache_clear_handler))
        .route("/api/cloudy/models", get(cloudy_models_handler))
        .route("/api/cloudy/ion-locus", get(cloudy_ion_locus_handler))
        .route("/api/cloudy/ion-ratio", get(cloudy_ion_ratio_handler))
        .route(
            "/api/cloudy/ion-fractions",
            get(cloudy_ion_fractions_handler),
        )
        .route("/api/cloudy/emissivities", get(cloudy_emissivities_handler))
        .route("/api/kinematics/cog", get(kinematics_cog_handler))
        .route("/api/kinematics/xcorr", post(kinematics_xcorr_handler))
        .route("/api/kinematics/azimuthal", post(kinematics_azimuthal_handler))
        .route(
            "/api/kinematics/thermal-decomp",
            post(kinematics_thermal_decomp_handler),
        )
        .route(
            "/api/analysis/galaxy-kinematics",
            post(galaxy_props_api::galaxy_kinematics_handler),
        )
        .route("/api/analysis/hih2", post(galaxy_props_api::hih2_handler))
        .route(
            "/api/analysis/radial-profiles",
            post(analysis_radial_profiles_handler),
        )
        .route("/api/catalogs", get(catalogs_handler))
        .route("/api/catalog/inspect", post(catalog_api::catalog_inspect_handler))
        .route("/api/catalog/load", post(catalog_api::catalog_load_handler))
        .route("/api/catalog/columns", get(catalog_api::catalog_columns_handler))
        .route("/api/catalog/query", post(catalog_api::catalog_query_handler))
        .route(
            "/api/catalog/subhalo/{id}",
            get(catalog_api::catalog_subhalo_dossier_handler),
        )
        .route("/api/catalog/clear", post(catalog_api::catalog_clear_handler))
        .route("/api/history/load", post(history_api::history_load_handler))
        .route("/api/history/active", get(history_api::history_active_handler))
        .route("/api/obs/surveys", get(obs_api::obs_surveys_handler))
        .route("/api/obs/upload", post(obs_api::obs_upload_handler))
        .route("/api/obs/crossmatch", post(obs_api::obs_crossmatch_handler))
        .route(
            "/api/trident/load-lightray",
            post(interop_api::trident_load_lightray_handler),
        )
        .route("/api/ifu/load", post(interop_api::ifu_load_handler))
        .route("/api/ifu/moments", post(interop_api::ifu_moments_handler))
        .route("/api/ifu/spaxel", post(interop_api::ifu_spaxel_handler))
        .route("/api/volume/push-raw", post(interop_api::volume_push_raw_handler))
        .route(
            "/api/analysis/morphology",
            post(morph_env_api::morphology_analysis_handler),
        )
        .route(
            "/api/analysis/environment",
            post(morph_env_api::environment_analysis_handler),
        )
        .route("/api/ions", get(ions_handler))
        .route("/api/emission-lines", get(emission_lines_handler))
        .route("/api/fs/list", get(fs_list_handler))
        .route("/api/simulation/inspect", post(simulation_inspect_handler))
        .route("/api/simulation/open", post(simulation_open_handler))
        .route(
            "/api/import/formats",
            get(universal_import_api::import_formats_handler),
        )
        .route(
            "/api/import/inspect",
            post(universal_import_api::import_inspect_handler),
        )
        .route(
            "/api/import/load",
            post(universal_import_api::import_load_handler),
        )
        .route(
            "/api/import/columnar/export",
            post(universal_import_api::columnar_export_handler),
        )
        .route(
            "/api/import/columnar/inspect",
            post(universal_import_api::columnar_inspect_handler),
        )
        .route("/api/tng/simulations", get(tng_api::tng_simulations_handler))
        .route(
            "/api/tng/search-fields",
            get(tng_api::tng_search_fields_handler),
        )
        .route("/api/tng/verify-key", post(tng_api::tng_verify_key_handler))
        .route("/api/tng/search", post(tng_api::tng_search_handler))
        .route(
            "/api/tng/fetch-cutout",
            post(tng_api::tng_fetch_cutout_handler),
        )
        .route("/api/tng/fetch-tree", post(tng_api::tng_fetch_tree_handler))
        .route("/api/tng/cache", get(tng_api::tng_cache_list_handler))
        .route(
            "/api/tng/cache/{sim}/{snap}/{subhalo_id}",
            delete(tng_api::tng_cache_delete_handler),
        )
        .route(
            "/api/tng/batch-fetch",
            post(tng_api::tng_batch_fetch_handler),
        )
        .route(
            "/api/simulation/cast-survey",
            post(simulation_cast_survey_handler),
        )
        .route("/api/hdf5/open", post(simulation_open_handler))
        .route("/api/snapshot/open", post(snapshot_open_handler))
        .route("/api/ray/cast", post(ray_cast_handler))
        .route("/api/raycast", post(ray_cast_handler))
        .route("/api/roi/histogram", post(roi_histogram_handler))
        .route("/api/ray/bundle", post(ray_bundle_handler))
        .route(
            "/api/spectrum",
            get(spectrum_get_handler).post(spectrum_post_handler),
        )
        .route("/api/spectrum/export", post(spectrum_export_handler))
        .route("/api/projections/map", post(xray_maps_api::projections_map_handler))
        .route("/api/projections/fits", post(xray_maps_api::projections_fits_handler))
        .route(
            "/api/xray/microcalorimeter",
            post(xray_maps_api::xray_microcalorimeter_handler),
        )
        .route("/api/xrism/spectrum", post(xrism_sz_api::xrism_spectrum_handler))
        .route(
            "/api/xrism/sz-hydrostatic",
            post(xrism_sz_api::xrism_sz_hydrostatic_handler),
        )
        .route(
            "/api/xrism/benchmarks",
            get(xrism_sz_api::xrism_benchmarks_handler),
        )
        .route("/api/xrism/export", post(xrism_sz_api::xrism_export_handler))
        .route("/api/gw/analyze", post(gw_smbh_api::gw_analyze_handler))
        .route("/api/gw/benchmarks", get(gw_smbh_api::gw_benchmarks_handler))
        .route("/api/gw/export", post(gw_smbh_api::gw_export_handler))
        .route(
            "/api/transients/lightcurve",
            post(transients_api::transients_lightcurve_handler),
        )
        .route(
            "/api/transients/snr-feedback",
            post(transients_api::transients_snr_feedback_handler),
        )
        .route(
            "/api/transients/benchmarks",
            get(transients_api::transients_benchmarks_handler),
        )
        .route(
            "/api/transients/export",
            post(transients_api::transients_export_handler),
        )
        .route("/api/sps/mock-image", post(mock_sps_api::sps_mock_image_handler))
        .route("/api/sps/indices", post(mock_sps_api::sps_indices_handler))
        .route("/api/sps/benchmarks", get(mock_sps_api::sps_benchmarks_handler))
        .route("/api/sps/export", post(mock_sps_api::sps_export_handler))
        .route(
            "/api/proto-disk/synthesize",
            post(proto_disk_api::proto_disk_synthesize_handler),
        )
        .route(
            "/api/proto-disk/benchmarks",
            get(proto_disk_api::proto_disk_benchmarks_handler),
        )
        .route(
            "/api/proto-disk/export",
            post(proto_disk_api::proto_disk_export_handler),
        )
        .route(
            "/api/exoplanet/analyze",
            post(exoplanet_api::exoplanet_analyze_handler),
        )
        .route(
            "/api/exoplanet/benchmarks",
            get(exoplanet_api::exoplanet_benchmarks_handler),
        )
        .route(
            "/api/exoplanet/export",
            post(exoplanet_api::exoplanet_export_handler),
        )
        .route("/api/lss/analyze", post(lss_bao_api::lss_analyze_handler))
        .route(
            "/api/lss/benchmarks",
            get(lss_bao_api::lss_benchmarks_handler),
        )
        .route("/api/lss/export", post(lss_bao_api::lss_export_handler))
        .route("/api/shocks/analyze", post(shocks_api::shocks_analyze_handler))
        .route("/api/rps/analyze", post(shocks_api::rps_analyze_handler))
        .route("/api/xray/cavities", post(shocks_api::xray_cavities_handler))
        .route("/api/timeseries/open", post(timeseries_api::timeseries_open_handler))
        .route("/api/timeseries/manifest", get(timeseries_api::timeseries_manifest_handler))
        .route("/api/timeseries/frame", post(timeseries_api::timeseries_frame_handler))
        .route("/api/radio/synchrotron", post(radio_api::radio_synchrotron_handler))
        .route("/api/radio/fits", post(radio_api::radio_fits_handler))
        .route("/api/radio/hi21cm", post(radio_api::radio_hi21cm_handler))
        .route("/api/mhd/analyze", post(mhd_api::mhd_analyze_handler))
        .route("/api/mhd/lic-slice", post(mhd_api::mhd_lic_slice_handler))
        .route("/api/mhd/streamlines", post(mhd_api::mhd_streamlines_handler))
        .route("/api/mhd/turbulence", post(mhd_api::mhd_turbulence_handler))
        .route("/api/mhd/rm-synthesis", post(mhd_api::mhd_rm_synthesis_handler))
        .route(
            "/api/dust-pol/synthesize",
            post(dust_pol_api::dust_pol_synthesize_handler),
        )
        .route(
            "/api/dust-pol/hro-dcf",
            post(dust_pol_api::dust_pol_hro_dcf_handler),
        )
        .route(
            "/api/dust-pol/benchmarks",
            get(dust_pol_api::dust_pol_benchmarks_handler),
        )
        .route(
            "/api/dust-pol/export",
            post(dust_pol_api::dust_pol_export_handler),
        )
        .route("/api/regions/stats", post(regions_api::regions_stats_handler))
        .route("/api/regions/pv-slice", post(regions_api::regions_pv_slice_handler))
        .route("/api/regions/ds9-io", post(regions_api::regions_ds9_io_handler))
        .route("/api/selection/evaluate", post(selection_api::selection_evaluate_handler))
        .route("/api/selection/mask-volume", post(selection_api::selection_mask_volume_handler))
        .route("/api/selection/export", post(selection_api::selection_export_handler))
        .route("/api/voigt/fit", post(voigt_api::voigt_fit_handler))
        .route("/api/voigt/aod", post(voigt_api::voigt_aod_handler))
        .route("/api/voigt/parse-spectrum", post(voigt_api::voigt_parse_spectrum_handler))
        .route("/api/voigt/line-catalog", get(voigt_api::voigt_line_catalog_handler))
        .route("/api/spectra/blind-find", post(blind_finder_api::blind_find_handler))
        .route("/api/spectra/auto-deblend", post(blind_finder_api::auto_deblend_handler))
        .route("/api/spectra/finder-presets", get(blind_finder_api::finder_presets_handler))
        .route("/api/spectra/finder-export", post(blind_finder_api::finder_export_handler))
        .route("/api/vo/votable", post(vo_api::vo_votable_handler))
        .route("/api/export/votable", post(vo_api::vo_votable_handler))
        .route("/api/vo/votable/parse", post(vo_api::vo_votable_parse_handler))
        .route("/api/vo/samp/status", get(vo_api::vo_samp_status_handler))
        .route("/api/samp/status", get(vo_api::vo_samp_status_handler))
        .route("/api/vo/samp/broadcast", post(vo_api::vo_samp_broadcast_handler))
        .route("/api/vo/samp/send", post(vo_api::vo_samp_broadcast_handler))
        .route("/api/samp/broadcast", post(vo_api::vo_samp_broadcast_handler))
        .route("/api/vo/samp/staged/{id}", get(vo_api::vo_samp_staged_handler))
        .route("/api/vo/temp/{id}", get(vo_api::vo_samp_staged_handler))
        .route("/api/vo/session/export", post(vo_api::vo_session_export_handler))
        .route("/api/session/export", post(vo_api::vo_session_export_handler))
        .route("/api/session/bundle", post(vo_api::vo_session_export_handler))
        .route("/api/vo/session/validate", post(vo_api::vo_session_validate_handler))
        .route("/api/session/validate", post(vo_api::vo_session_validate_handler))
        .route("/api/vo/citations", post(vo_api::vo_citations_handler))
        .route("/api/session/bibtex", post(vo_api::vo_citations_handler))
        .route(
            "/api/macro/compile-python",
            post(macro_api::macro_compile_python_handler),
        )
        .route(
            "/api/macro/compile-ipynb",
            post(macro_api::macro_compile_ipynb_handler),
        )
        .route("/api/macro/validate", post(macro_api::macro_validate_handler))
        .route(
            "/api/macro/batch-plan",
            post(macro_api::macro_batch_plan_handler),
        )
        .route("/api/lensing/analyze", post(lensing_api::lensing_analyze_handler))
        .route("/api/lensing/raytrace", post(lensing_api::lensing_raytrace_handler))
        .route("/api/lensing/fits", post(lensing_api::lensing_fits_handler))
        .route("/api/phase-space/analyze", post(lensing_api::phase_space_analyze_handler))
        .route(
            "/api/lya-mcrt/run-shell",
            post(lya_mcrt_api::lya_mcrt_run_shell_handler),
        )
        .route(
            "/api/lya-mcrt/run-snapshot",
            post(lya_mcrt_api::lya_mcrt_run_snapshot_handler),
        )
        .route(
            "/api/lya-mcrt/benchmarks",
            get(lya_mcrt_api::lya_mcrt_benchmarks_handler),
        )
        .route(
            "/api/lya-mcrt/export",
            post(lya_mcrt_api::lya_mcrt_export_handler),
        )
        .route(
            "/api/nebular-sed/analyze",
            post(nebular_sed_api::nebular_sed_analyze_handler),
        )
        .route("/api/nebular/bpt", post(nebular_sed_api::nebular_bpt_handler))
        .route(
            "/api/nebular/sed",
            post(nebular_sed_api::nebular_sed_only_handler),
        )
        .route("/api/nebular/fits", post(nebular_sed_api::nebular_fits_handler))
        .route("/api/frb/macquart", post(frb_api::frb_macquart_handler))
        .route("/api/frb/halo-profile", post(frb_api::frb_halo_profile_handler))
        .route("/api/frb/catalog", get(frb_api::frb_catalog_handler))
        .route("/api/frb/export", post(frb_api::frb_export_handler))
        .route("/api/igm/lya-p1d", post(igm_eor_api::igm_lya_p1d_handler))
        .route("/api/igm/eor-21cm", post(igm_eor_api::igm_eor_21cm_handler))
        .route("/api/igm/benchmarks", get(igm_eor_api::igm_benchmarks_handler))
        .route("/api/igm/export", post(igm_eor_api::igm_export_handler))
        .route("/api/igm-eor/analyze", post(igm_eor_api::igm_eor_analyze_handler))
        .route("/api/bayesian/infer", post(bayesian_api::bayesian_infer_handler))
        .route(
            "/api/bayes/infer-absorber",
            post(bayesian_api::bayesian_infer_handler),
        )
        .route(
            "/api/bayesian/model-compare",
            post(bayesian_api::bayesian_model_compare_handler),
        )
        .route(
            "/api/bayes/model-compare",
            post(bayesian_api::bayesian_model_compare_handler),
        )
        .route(
            "/api/bayesian/presets",
            get(bayesian_api::bayesian_presets_handler),
        )
        .route(
            "/api/bayes/presets",
            get(bayesian_api::bayesian_presets_handler),
        )
        .route(
            "/api/bayesian/export",
            post(bayesian_api::bayesian_export_handler),
        )
        .route(
            "/api/bayes/export",
            post(bayesian_api::bayesian_export_handler),
        )
        .route("/api/ml/cluster", post(ml_phase_space_api::ml_cluster_handler))
        .route(
            "/api/ml/anomalies",
            post(ml_phase_space_api::ml_anomalies_handler),
        )
        .route("/api/ml/export", post(ml_phase_space_api::ml_export_handler))
        .route(
            "/api/outflows/analyze",
            post(outflows_api::outflows_analyze_handler),
        )
        .route(
            "/api/outflows/loading",
            post(outflows_api::outflows_loading_handler),
        )
        .route(
            "/api/outflows/bernoulli",
            post(outflows_api::outflows_bernoulli_handler),
        )
        .route(
            "/api/outflows/down-the-barrel",
            post(outflows_api::outflows_dtb_handler),
        )
        .route(
            "/api/outflows/benchmarks",
            get(outflows_api::outflows_benchmarks_handler),
        )
        .route("/api/agn/sed", post(agn_smbh_api::agn_sed_handler))
        .route(
            "/api/agn/reverberation",
            post(agn_smbh_api::agn_reverberation_handler),
        )
        .route("/api/agn/scaling", post(agn_smbh_api::agn_scaling_handler))
        .route(
            "/api/agn/benchmarks",
            get(agn_smbh_api::agn_benchmarks_handler),
        )
        .route("/api/agn/export", post(agn_smbh_api::agn_export_handler))
        .route("/api/cr/transport", post(cosmic_rays_api::cr_transport_handler))
        .route(
            "/api/cr/gamma-calorimetry",
            post(cosmic_rays_api::cr_gamma_calorimetry_handler),
        )
        .route(
            "/api/cr/benchmarks",
            get(cosmic_rays_api::cr_benchmarks_handler),
        )
        .route("/api/cr/export", post(cosmic_rays_api::cr_export_handler))
        .route("/api/chem/evolve", post(chem_evo_api::chem_evolve_handler))
        .route(
            "/api/chem/metal-budget",
            post(chem_evo_api::chem_metal_budget_handler),
        )
        .route(
            "/api/chem/benchmarks",
            get(chem_evo_api::chem_benchmarks_handler),
        )
        .route("/api/chem/export", post(chem_evo_api::chem_export_handler))
        .route(
            "/api/substructure/analyze",
            post(substructure_api::substructure_analyze_handler),
        )
        .route(
            "/api/substructure/shmf",
            post(substructure_api::substructure_shmf_handler),
        )
        .route(
            "/api/substructure/tbtf",
            post(substructure_api::substructure_tbtf_handler),
        )
        .route(
            "/api/substructure/planes",
            post(substructure_api::substructure_planes_handler),
        )
        .route(
            "/api/substructure/benchmarks",
            get(substructure_api::substructure_benchmarks_handler),
        )
        .route(
            "/api/dm-halos/analyze",
            post(dm_halos_api::dm_halos_analyze_handler),
        )
        .route("/api/dm/decompose", post(dm_halos_api::dm_decompose_handler))
        .route(
            "/api/dm/fit-profiles",
            post(dm_halos_api::dm_halos_analyze_handler),
        )
        .route("/api/dm/rar", post(dm_halos_api::dm_rar_handler))
        .route(
            "/api/dm/sparc-benchmarks",
            get(dm_halos_api::dm_sparc_benchmarks_handler),
        )
        .route(
            "/api/starforge/presets",
            get(starforge_api::starforge_presets_handler),
        )
        .route(
            "/api/starforge/analyze",
            post(starforge_api::starforge_analyze_handler),
        )
        .route(
            "/api/starforge/export",
            post(starforge_api::starforge_export_handler),
        )
        .route(
            "/api/remote/profiles",
            get(remote_ssh::profiles_get_handler).post(remote_ssh::profiles_upsert_handler),
        )
        .route(
            "/api/remote/profiles/{id}",
            delete(remote_ssh::profiles_delete_handler),
        )
        .route("/api/remote/probe", post(remote_ssh::probe_handler))
        .route(
            "/api/remote/preview-script",
            post(remote_ssh::preview_script_handler),
        )
        .route("/api/remote/connect", post(remote_ssh::connect_handler))
        .route(
            "/api/remote/disconnect",
            post(remote_ssh::disconnect_handler),
        )
        .route("/api/remote/status", get(remote_ssh::status_handler))
        .route("/api/archive/providers", get(tap_archive_api::archive_providers_handler))
        .route(
            "/api/archive/cone-search",
            post(tap_archive_api::archive_cone_search_handler),
        )
        .route("/api/archive/adql", post(tap_archive_api::archive_adql_handler))
        .route(
            "/api/archive/crossmatch-pairs",
            post(tap_archive_api::archive_crossmatch_pairs_handler),
        )
        .route("/api/archive/ingest", post(tap_archive_api::archive_ingest_handler))
        .route(
            "/api/notebook/status",
            get(jupyter_bridge::notebook_status_handler),
        )
        .route(
            "/api/notebook/execute",
            post(jupyter_bridge::notebook_execute_handler),
        )
        .route(
            "/api/notebook/snippets",
            get(jupyter_bridge::notebook_snippets_handler),
        )
        .route(
            "/api/volume",
            get(volume_get_handler).post(volume_post_handler),
        )
        .route("/api/volume/voxelize", post(volume_voxelize_handler))
        .route("/api/volume/svo-manifest", post(svo_api::svo_manifest_handler))
        .route("/api/volume/svo-bricks", post(svo_api::svo_bricks_handler))
        .route("/api/volume/compare", post(volume_compare_handler))
        .route("/api/compare/multisim", post(compare_api::multisim_compare_handler))
        .route("/api/compare/multi-sim", post(compare_api::multisim_compare_handler))
        .route("/api/compare/dual-volume", post(compare_api::dual_volume_compare_handler))
        .route(
            "/api/volume/multilevel",
            get(volume_multilevel_get_handler).post(volume_multilevel_post_handler),
        )
        .route(
            "/api/local-viz/manifest_v2.json",
            get(local_viz::manifest_v2_handler),
        )
        .route(
            "/api/local-viz/gas/{level}/{file}",
            get(local_viz::gas_cube_handler),
        )
        .route(
            "/api/local-viz/stars/{level}/{file}",
            get(local_viz::stars_cube_handler),
        )
        .route(
            "/api/local-viz/luts/luts.json",
            get(local_viz::luts_json_handler),
        )
        .route(
            "/api/local-viz/cloudy_emissivity_z0.bin",
            get(local_viz::cloudy_bin_handler),
        )
        .route(
            "/api/local-viz/cloudy_emissivity_meta.json",
            get(local_viz::cloudy_meta_handler),
        )
        .route("/api/local-viz/superres", post(local_viz_superres_handler))
        .route("/api/local-viz/clipmap", post(local_viz_clipmap_handler))
        .route("/api/hf-cache", get(hf_cache_query_handler))
        .route("/api/hf/{*path}", get(hf_proxy_handler))
        .route("/api/hosted/catalog", get(hosted_catalog_handler))
        .route("/api/hosted/spectrum", get(hosted_spectrum_handler))
        .route("/portals/{*path}", get(portals_asset_handler))
        .route("/ws/telemetry", get(ws_telemetry_handler))
        .route("/ws/live", get(live_rpc::ws_live_handler))
        .layer(axum::middleware::from_fn_with_state(
            state.clone(),
            perf_api::latency_tracking_middleware,
        ))
        .with_state(state);

    let router = if ui_dir.exists() {
        let static_service = ServeDir::new(&ui_dir).not_found_service(ServeFile::new(index_html));
        api.fallback_service(static_service)
    } else {
        api
    };

    let cors = CorsLayer::new()
        .allow_origin(AllowOrigin::predicate(
            move |origin: &HeaderValue, _parts: &axum::http::request::Parts| {
                origin
                    .to_str()
                    .is_ok_and(|o| is_cors_origin_allowed(o, &extra_origins_arc))
            },
        ))
        .allow_methods(Any)
        .allow_headers(Any)
        .expose_headers(Any);

    router.layer(CompressionLayer::new()).layer(cors)
}

/// Build the complete Axum router with REST API, binary volume streaming, HF cache proxy,
/// WebSocket telemetry, updater check, loopback/Tauri CORS pinning (plus optional
/// `CGS_CORS_ORIGINS` env overrides), and static `ui/dist` frontend serving.
pub fn build_router(state: AppState) -> Router {
    let extra_origins = std::env::var("CGS_CORS_ORIGINS")
        .map(|raw| parse_cors_origins_env(&raw))
        .unwrap_or_default();
    build_router_with_cors_origins(state, extra_origins)
}

#[derive(Serialize)]
struct HealthResponse {
    status: &'static str,
    engine: &'static str,
    version: &'static str,
    chat: chat::ChatHealthFragment,
}

async fn health_handler(State(state): State<AppState>) -> Json<HealthResponse> {
    Json(HealthResponse {
        status: "ok",
        engine: "cgs-core-rust",
        version: ENGINE_VERSION,
        chat: state.chat.health_fragment(),
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReleaseAssetInfo {
    pub name: String,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CheckUpdateResponse {
    pub current_version: String,
    pub latest_version: String,
    pub update_available: bool,
    pub release_url: String,
    pub notes: String,
    pub assets: Vec<ReleaseAssetInfo>,
    pub platform: &'static str,
    pub arch: &'static str,
    pub status: String,
}

#[derive(Debug, Deserialize)]
struct GitHubReleasePayload {
    tag_name: Option<String>,
    html_url: Option<String>,
    body: Option<String>,
    #[serde(default)]
    assets: Vec<GitHubAssetPayload>,
}

#[derive(Debug, Deserialize)]
struct GitHubAssetPayload {
    name: String,
    browser_download_url: String,
}

fn parse_semver_tuple(v: &str) -> Option<(u64, u64, u64)> {
    let clean = v.trim().trim_start_matches(['v', 'V']);
    let core = clean.split(['-', '+']).next()?;
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    let patch = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    Some((major, minor, patch))
}

fn is_newer_semver(latest: &str, current: &str) -> bool {
    match (parse_semver_tuple(latest), parse_semver_tuple(current)) {
        (Some(l), Some(c)) => l > c,
        _ => false,
    }
}

fn fallback_update_response() -> CheckUpdateResponse {
    CheckUpdateResponse {
        current_version: ENGINE_VERSION.to_string(),
        latest_version: ENGINE_VERSION.to_string(),
        update_available: false,
        release_url: GITHUB_RELEASES_PAGE_URL.to_string(),
        notes: String::new(),
        assets: Vec::new(),
        platform: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        status: "releases_page".to_string(),
    }
}

#[inline]
fn is_upstream_circuit_failure(status: reqwest::StatusCode) -> bool {
    status.is_server_error() || status == reqwest::StatusCode::TOO_MANY_REQUESTS
}

async fn check_update_handler(State(state): State<AppState>) -> Json<CheckUpdateResponse> {
    let host = cache::extract_url_host(GITHUB_RELEASES_API_URL);
    if !state.circuit_breaker.allow_request(&host) {
        state.inc_circuit_open_skip();
        return Json(fallback_update_response());
    }

    let mut req = state
        .http_client
        .get(GITHUB_RELEASES_API_URL)
        .timeout(Duration::from_secs(5))
        .header(header::USER_AGENT, "Cosmic-Gas-Studio")
        .header(header::ACCEPT, "application/vnd.github+json");

    if let Ok(token) = std::env::var("GITHUB_TOKEN") {
        let trimmed = token.trim();
        if !trimmed.is_empty() {
            req = req.bearer_auth(trimmed);
        }
    }

    let resp = match req.send().await {
        Ok(r) => r,
        Err(_) => {
            state.circuit_breaker.record_failure(&host);
            return Json(fallback_update_response());
        }
    };

    if !resp.status().is_success() {
        if is_upstream_circuit_failure(resp.status()) {
            state.circuit_breaker.record_failure(&host);
        }
        // 401/403/404 (e.g. private repo without token) or rate limit -> graceful fallback
        return Json(fallback_update_response());
    }

    let bytes = match resp.bytes().await {
        Ok(b) => b,
        Err(_) => {
            state.circuit_breaker.record_failure(&host);
            return Json(fallback_update_response());
        }
    };
    state.circuit_breaker.record_success(&host);

    let Ok(release) = serde_json::from_slice::<GitHubReleasePayload>(&bytes) else {
        return Json(fallback_update_response());
    };

    let latest_version = release
        .tag_name
        .as_deref()
        .map(|t| t.trim().trim_start_matches(['v', 'V']).to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| ENGINE_VERSION.to_string());

    let update_available = is_newer_semver(&latest_version, ENGINE_VERSION);
    let release_url = release
        .html_url
        .filter(|u| !u.trim().is_empty())
        .unwrap_or_else(|| GITHUB_RELEASES_PAGE_URL.to_string());
    let notes = release.body.unwrap_or_default();
    let assets = release
        .assets
        .into_iter()
        .map(|a| ReleaseAssetInfo {
            name: a.name,
            url: a.browser_download_url,
        })
        .collect();
    let status = if update_available {
        "update_available".to_string()
    } else {
        "up_to_date".to_string()
    };

    Json(CheckUpdateResponse {
        current_version: ENGINE_VERSION.to_string(),
        latest_version,
        update_available,
        release_url,
        notes,
        assets,
        platform: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        status,
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TelemetryResponse {
    pub rss_mb: f64,
    pub cache_files: u64,
    pub cache_mb: f64,
    pub uptime_sec: u64,
    pub core_version: String,
    pub engine_mode: String,
    pub version: String,
    pub cpu_cores: usize,
    pub ram_used_mb: u64,
    pub ram_total_mb: u64,
    pub active_snapshot: Option<SnapshotMeta>,
    pub kdtree_build_ms: Option<f64>,
    pub last_raycast_ms: Option<f64>,
    pub last_voigt_ms: Option<f64>,
    pub last_voxelize_ms: Option<f64>,
    pub total_raycasts: u64,
    pub total_voxelizations: u64,
    #[serde(default)]
    pub object_cache_hits: u64,
    #[serde(default)]
    pub object_cache_misses: u64,
    #[serde(default)]
    pub object_cache_evictions: u64,
    #[serde(default)]
    pub local_viz_hits: u64,
    #[serde(default)]
    pub local_viz_misses: u64,
    #[serde(default)]
    pub local_viz_evictions: u64,
    #[serde(default)]
    pub disk_cache_hits: u64,
    #[serde(default)]
    pub disk_cache_misses: u64,
    #[serde(default)]
    pub stale_serves: u64,
    #[serde(default)]
    pub circuit_open_skips: u64,
    #[serde(default)]
    pub object_cache_entries: usize,
    #[serde(default)]
    pub object_cache_bytes: usize,
    #[serde(default)]
    pub local_viz_entries: usize,
    #[serde(default)]
    pub local_viz_bytes: usize,
}

fn cached_cpu_cores() -> usize {
    static CPU_CORES: OnceLock<usize> = OnceLock::new();
    *CPU_CORES.get_or_init(|| {
        std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(1)
    })
}

#[cfg(target_os = "linux")]
fn linux_page_size() -> u64 {
    static PAGE_SIZE: OnceLock<u64> = OnceLock::new();
    *PAGE_SIZE.get_or_init(|| {
        const AT_PAGESZ: usize = 6;
        let word = std::mem::size_of::<usize>();
        if let Ok(bytes) = std::fs::read("/proc/self/auxv") {
            for chunk in bytes.chunks_exact(word * 2) {
                let Ok(key_bytes) = chunk[..word].try_into() else {
                    break;
                };
                let Ok(val_bytes) = chunk[word..].try_into() else {
                    break;
                };
                let key = usize::from_ne_bytes(key_bytes);
                let val = usize::from_ne_bytes(val_bytes);
                if key == 0 {
                    break;
                }
                if key == AT_PAGESZ && val > 0 {
                    return val as u64;
                }
            }
        }
        4096
    })
}

#[cfg(target_os = "linux")]
fn linux_process_rss_bytes() -> Option<u64> {
    let content = std::fs::read_to_string("/proc/self/statm").ok()?;
    let rss_pages = content.split_whitespace().nth(1)?.parse::<u64>().ok()?;
    Some(rss_pages.saturating_mul(linux_page_size()))
}

#[cfg(target_os = "linux")]
fn linux_total_memory_bytes() -> Option<u64> {
    static TOTAL_MEMORY_BYTES: OnceLock<Option<u64>> = OnceLock::new();
    *TOTAL_MEMORY_BYTES.get_or_init(|| {
        let content = std::fs::read_to_string("/proc/meminfo").ok()?;
        for line in content.lines() {
            if let Some(rest) = line.strip_prefix("MemTotal:") {
                if let Some(kb_str) = rest.split_whitespace().next() {
                    if let Ok(kb) = kb_str.parse::<u64>() {
                        if kb > 0 {
                            return Some(kb.saturating_mul(1024));
                        }
                    }
                }
            }
        }
        None
    })
}

fn shared_sysinfo_telemetry_cache() -> SysinfoTelemetryCache {
    static CACHE: OnceLock<SysinfoTelemetryCache> = OnceLock::new();
    Arc::clone(CACHE.get_or_init(|| Arc::new(Mutex::new(None))))
}

fn sample_sysinfo_telemetry() -> TelemetrySnapshot {
    let mut sys = System::new();
    sys.refresh_memory();
    let process_rss_bytes = sysinfo::get_current_pid().ok().and_then(|pid| {
        sys.refresh_processes(sysinfo::ProcessesToUpdate::Some(&[pid]), true);
        sys.process(pid).map(|p| p.memory())
    });
    let ram_used_mb = process_rss_bytes
        .map(|bytes| bytes / (1024 * 1024))
        .unwrap_or_else(|| sys.used_memory() / (1024 * 1024));
    let ram_total_mb = sys.total_memory() / (1024 * 1024);
    TelemetrySnapshot {
        process_rss_bytes,
        ram_used_mb,
        ram_total_mb,
    }
}

fn read_cached_sysinfo_telemetry(
    cache: &Mutex<Option<(Instant, TelemetrySnapshot)>>,
) -> TelemetrySnapshot {
    if let Ok(guard) = cache.lock() {
        if let Some((refreshed_at, snapshot)) = *guard {
            if refreshed_at.elapsed() < SYSINFO_CACHE_TTL {
                return snapshot;
            }
        }
    }
    let fresh = sample_sysinfo_telemetry();
    if let Ok(mut guard) = cache.lock() {
        *guard = Some((Instant::now(), fresh));
    }
    fresh
}

fn sample_telemetry_stats(cache_root: &std::path::Path) -> CachedTelemetryStats {
    let (rss_mb, ram_used_mb, ram_total_mb) = {
        #[cfg(target_os = "linux")]
        let fast = match (linux_process_rss_bytes(), linux_total_memory_bytes()) {
            (Some(rss_bytes), Some(total_bytes)) => {
                let rss_mb = (((rss_bytes as f64) / (1024.0 * 1024.0)) * 100.0).round() / 100.0;
                Some((rss_mb, rss_bytes / (1024 * 1024), total_bytes / (1024 * 1024)))
            }
            _ => None,
        };
        #[cfg(not(target_os = "linux"))]
        let fast: Option<(f64, u64, u64)> = None;

        match fast {
            Some(vals) => vals,
            None => {
                let cache = shared_sysinfo_telemetry_cache();
                let snap = read_cached_sysinfo_telemetry(&cache);
                let rss_mb = snap
                    .process_rss_bytes
                    .map(|b| (((b as f64) / (1024.0 * 1024.0)) * 100.0).round() / 100.0)
                    .unwrap_or(snap.ram_used_mb as f64);
                (rss_mb, snap.ram_used_mb, snap.ram_total_mb)
            }
        }
    };
    let cpu_cores = cached_cpu_cores();

    let (cache_files, cache_bytes) = if cache_root.is_dir() {
        walk_dir_stats(cache_root)
    } else {
        (0, 0)
    };
    let cache_mb = (((cache_bytes as f64) / (1024.0 * 1024.0)) * 1000.0).round() / 1000.0;

    CachedTelemetryStats {
        sampled_at: Instant::now(),
        rss_mb,
        ram_used_mb,
        ram_total_mb,
        cpu_cores,
        cache_files,
        cache_mb,
    }
}

fn read_cached_telemetry_stats(state: &AppState) -> Option<CachedTelemetryStats> {
    state.telemetry_cache.read().ok().and_then(|guard| {
        guard
            .as_ref()
            .filter(|entry| entry.sampled_at.elapsed() < TELEMETRY_CACHE_TTL)
            .copied()
    })
}

fn build_telemetry_response(state: &AppState, cached: CachedTelemetryStats) -> TelemetryResponse {
    let (active_snapshot, kdtree_build_ms, engine_mode) = match state.loaded.read() {
        Ok(guard) => match guard.as_ref() {
            Some(loaded) => (
                Some(loaded.snapshot.meta.clone()),
                Some(loaded.index.build_ms),
                "native-kdtree-rayon".to_string(),
            ),
            None => (None, None, "atlas-proxy-standby".to_string()),
        },
        Err(_) => (None, None, "error".to_string()),
    };

    let counters = state
        .counters
        .read()
        .map(|g| g.clone())
        .unwrap_or_default();
    let (object_cache_entries, object_cache_bytes) = state
        .object_cache
        .read()
        .map(|g| (g.len(), g.total_bytes()))
        .unwrap_or((0, 0));
    let (local_viz_entries, local_viz_bytes) = state
        .local_viz_cache
        .read()
        .map(|g| (g.len(), g.total_bytes()))
        .unwrap_or((0, 0));

    TelemetryResponse {
        rss_mb: cached.rss_mb,
        cache_files: cached.cache_files,
        cache_mb: cached.cache_mb,
        uptime_sec: state.started_at.elapsed().as_secs(),
        core_version: ENGINE_VERSION.to_string(),
        engine_mode,
        version: ENGINE_VERSION.to_string(),
        cpu_cores: cached.cpu_cores,
        ram_used_mb: cached.ram_used_mb,
        ram_total_mb: cached.ram_total_mb,
        active_snapshot,
        kdtree_build_ms,
        last_raycast_ms: counters.last_raycast_ms,
        last_voigt_ms: counters.last_voigt_ms,
        last_voxelize_ms: counters.last_voxelize_ms,
        total_raycasts: counters.total_raycasts,
        total_voxelizations: counters.total_voxelizations,
        object_cache_hits: counters.object_cache_hits.load(Ordering::Relaxed),
        object_cache_misses: counters.object_cache_misses.load(Ordering::Relaxed),
        object_cache_evictions: counters.object_cache_evictions.load(Ordering::Relaxed),
        local_viz_hits: counters.local_viz_hits.load(Ordering::Relaxed),
        local_viz_misses: counters.local_viz_misses.load(Ordering::Relaxed),
        local_viz_evictions: counters.local_viz_evictions.load(Ordering::Relaxed),
        disk_cache_hits: counters.disk_cache_hits.load(Ordering::Relaxed),
        disk_cache_misses: counters.disk_cache_misses.load(Ordering::Relaxed),
        stale_serves: counters.stale_serves.load(Ordering::Relaxed),
        circuit_open_skips: counters.circuit_open_skips.load(Ordering::Relaxed),
        object_cache_entries,
        object_cache_bytes,
        local_viz_entries,
        local_viz_bytes,
    }
}

fn collect_telemetry(state: &AppState) -> TelemetryResponse {
    let cached = match read_cached_telemetry_stats(state) {
        Some(hit) => hit,
        None => {
            let fresh = sample_telemetry_stats(state.cache.root());
            if let Ok(mut guard) = state.telemetry_cache.write() {
                *guard = Some(fresh);
            }
            fresh
        }
    };
    build_telemetry_response(state, cached)
}

async fn telemetry_handler(State(state): State<AppState>) -> Json<TelemetryResponse> {
    if let Some(hit) = read_cached_telemetry_stats(&state) {
        return Json(build_telemetry_response(&state, hit));
    }
    let cache_root = state.cache.root().to_path_buf();
    let fresh = tokio::task::spawn_blocking(move || sample_telemetry_stats(&cache_root))
        .await
        .unwrap_or_else(|_| CachedTelemetryStats {
            sampled_at: Instant::now(),
            rss_mb: 0.0,
            ram_used_mb: 0,
            ram_total_mb: 0,
            cpu_cores: std::thread::available_parallelism()
                .map(|n| n.get())
                .unwrap_or(1),
            cache_files: 0,
            cache_mb: 0.0,
        });
    if let Ok(mut guard) = state.telemetry_cache.write() {
        *guard = Some(fresh);
    }
    Json(build_telemetry_response(&state, fresh))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StatsResponse {
    pub cache_dir: String,
    pub cache_files: u64,
    pub cache_mb: f64,
    pub scales: BTreeMap<String, u64>,
    pub core_version: String,
    pub process_rss_mb: Option<f64>,
}

fn walk_dir_stats(dir: &std::path::Path) -> (u64, u64) {
    let mut files = 0_u64;
    let mut bytes = 0_u64;
    let mut stack = vec![dir.to_path_buf()];

    while let Some(cur) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&cur) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if ft.is_symlink() {
                continue;
            }
            if ft.is_dir() {
                stack.push(entry.path());
            } else if ft.is_file() {
                files += 1;
                if let Ok(meta) = entry.metadata() {
                    bytes += meta.len();
                }
            }
        }
    }

    (files, bytes)
}

fn current_process_rss_mb() -> Option<f64> {
    #[cfg(target_os = "linux")]
    if let Some(mem_bytes) = linux_process_rss_bytes() {
        return Some(((mem_bytes as f64) / (1024.0 * 1024.0) * 100.0).round() / 100.0);
    }
    let cache = shared_sysinfo_telemetry_cache();
    let mem_bytes = read_cached_sysinfo_telemetry(&cache).process_rss_bytes?;
    Some(((mem_bytes as f64) / (1024.0 * 1024.0) * 100.0).round() / 100.0)
}

pub fn collect_cache_stats(cache_root: &std::path::Path) -> StatsResponse {
    let mut total_files = 0_u64;
    let mut total_bytes = 0_u64;
    let mut scales = BTreeMap::new();

    if cache_root.is_dir() {
        if let Ok(entries) = std::fs::read_dir(cache_root) {
            for entry in entries.flatten() {
                let Ok(ft) = entry.file_type() else {
                    continue;
                };
                if ft.is_symlink() {
                    continue;
                }
                if ft.is_dir() {
                    let key = entry.file_name().to_string_lossy().into_owned();
                    let (dir_files, dir_bytes) = walk_dir_stats(&entry.path());
                    total_files += dir_files;
                    total_bytes += dir_bytes;
                    scales.insert(key, dir_files);
                } else if ft.is_file() {
                    total_files += 1;
                    if let Ok(meta) = entry.metadata() {
                        total_bytes += meta.len();
                    }
                }
            }
        }
    }

    let cache_mb = (total_bytes as f64) / (1024.0 * 1024.0);

    StatsResponse {
        cache_dir: cache_root.to_string_lossy().into_owned(),
        cache_files: total_files,
        cache_mb,
        scales,
        core_version: env!("CARGO_PKG_VERSION").to_string(),
        process_rss_mb: current_process_rss_mb(),
    }
}

async fn stats_handler(State(state): State<AppState>) -> Json<StatsResponse> {
    if let Ok(guard) = state.stats_cache.lock() {
        if let Some((cached_at, cached_stats)) = guard.as_ref() {
            if cached_at.elapsed() < STATS_CACHE_TTL {
                return Json(cached_stats.clone());
            }
        }
    }

    let cache_root = state.cache.root().to_path_buf();
    let stats = tokio::task::spawn_blocking(move || collect_cache_stats(&cache_root))
        .await
        .unwrap_or_else(|_| StatsResponse {
            cache_dir: state.cache.root().to_string_lossy().into_owned(),
            cache_files: 0,
            cache_mb: 0.0,
            scales: BTreeMap::new(),
            core_version: env!("CARGO_PKG_VERSION").to_string(),
            process_rss_mb: None,
        });

    if let Ok(mut guard) = state.stats_cache.lock() {
        *guard = Some((Instant::now(), stats.clone()));
    }

    Json(stats)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CacheClearResponse {
    pub cleared_files: u64,
    pub freed_mb: f64,
}

/// Safely remove only regular cached files (and empty subdirectories strictly inside `cache_root`),
/// never traversing symlinks or escaping `cache_root`, and keeping `cache_root` itself intact.
pub fn clear_cache_dir_safely(cache_root: &std::path::Path) -> CacheClearResponse {
    if !cache_root.is_dir() {
        return CacheClearResponse {
            cleared_files: 0,
            freed_mb: 0.0,
        };
    }

    // Refuse symlinks at root or dangerously shallow paths (e.g., `/`).
    let Ok(root_meta) = std::fs::symlink_metadata(cache_root) else {
        return CacheClearResponse {
            cleared_files: 0,
            freed_mb: 0.0,
        };
    };
    if root_meta.file_type().is_symlink() {
        return CacheClearResponse {
            cleared_files: 0,
            freed_mb: 0.0,
        };
    }
    let Ok(canonical_root) = std::fs::canonicalize(cache_root) else {
        return CacheClearResponse {
            cleared_files: 0,
            freed_mb: 0.0,
        };
    };
    if canonical_root.parent().is_none() || canonical_root.components().count() < 2 {
        return CacheClearResponse {
            cleared_files: 0,
            freed_mb: 0.0,
        };
    }

    let mut cleared_files = 0_u64;
    let mut freed_bytes = 0_u64;
    let mut dirs_to_visit = vec![canonical_root.clone()];
    let mut subdirs_postorder = Vec::new();

    while let Some(cur) = dirs_to_visit.pop() {
        let Ok(entries) = std::fs::read_dir(&cur) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            // Never follow or delete symlinks or symlink targets.
            if ft.is_symlink() {
                continue;
            }
            let path = entry.path();
            if !path.starts_with(&canonical_root) {
                continue;
            }
            if ft.is_dir() {
                subdirs_postorder.push(path.clone());
                dirs_to_visit.push(path);
            } else if ft.is_file() {
                let len = entry.metadata().map(|m| m.len()).unwrap_or(0);
                if std::fs::remove_file(&path).is_ok() {
                    cleared_files += 1;
                    freed_bytes += len;
                }
            }
        }
    }

    // Remove now-empty subdirectories strictly beneath `canonical_root` (deepest first).
    for dir in subdirs_postorder.into_iter().rev() {
        if dir != canonical_root && dir.starts_with(&canonical_root) {
            let _ = std::fs::remove_dir(&dir);
        }
    }

    let freed_mb = (freed_bytes as f64) / (1024.0 * 1024.0);
    CacheClearResponse {
        cleared_files,
        freed_mb,
    }
}

async fn cache_clear_handler(State(state): State<AppState>) -> Json<CacheClearResponse> {
    let cache_root = state.cache.root().to_path_buf();
    let res = tokio::task::spawn_blocking(move || clear_cache_dir_safely(&cache_root))
        .await
        .unwrap_or(CacheClearResponse {
            cleared_files: 0,
            freed_mb: 0.0,
        });
    state.invalidate_stats_cache();
    if let Ok(mut guard) = state.telemetry_cache.write() {
        *guard = None;
    }
    Json(res)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudyModelsResponse {
    pub default_model: String,
    pub models: Vec<IonizationModelInfo>,
}

async fn cloudy_models_handler() -> Json<CloudyModelsResponse> {
    Json(CloudyModelsResponse {
        default_model: IonizationModel::default().id().to_string(),
        models: ionization_model_catalog(),
    })
}

fn resolve_ionization_model(raw: Option<&str>) -> Result<IonizationModel, Box<Response>> {
    match raw.map(str::trim).filter(|s| !s.is_empty()) {
        None => Ok(IonizationModel::default()),
        Some(s) => IonizationModel::from_name(s).ok_or_else(|| {
            Box::new(
                (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({
                        "error": format!(
                            "Unknown ionization model '{s}'. Supported models: c17-fg11, c23-fg20"
                        ),
                    })),
                )
                    .into_response(),
            )
        }),
    }
}

/// Re-evaluate per-cell 16-ion densities and integrated column densities on a completed
/// [`RayCastResult`] when a non-default [`IonizationModel`] (e.g., `c23-fg20`) is requested.
fn apply_ionization_model_to_raycast(
    rc: &mut RayCastResult,
    redshift: f64,
    model: IonizationModel,
) {
    if model == IonizationModel::Cloudy17Fg11 {
        return;
    }
    const KPC_TO_CM: f64 = 3.085677581491367e21;
    let mut column_densities_cm2 = [0.0_f64; 16];
    for sample in &mut rc.samples {
        sample.ion_densities = all_16_ion_densities_with_model(
            sample.nh_cm3,
            sample.temp_k,
            sample.z_zsun,
            redshift,
            model,
        );
        let dl_cm = sample.dl_kpc * KPC_TO_CM;
        for (i, col) in column_densities_cm2.iter_mut().enumerate() {
            *col += sample.ion_densities[i] * dl_cm;
        }
    }
    rc.column_densities_cm2 = column_densities_cm2;
}

#[derive(Debug, Deserialize)]
struct CloudyIonLocusQuery {
    ion: String,
    #[serde(default)]
    z: Option<f64>,
    #[serde(default)]
    model: Option<String>,
}

async fn cloudy_ion_locus_handler(Query(q): Query<CloudyIonLocusQuery>) -> Response {
    let model = match resolve_ionization_model(q.model.as_deref()) {
        Ok(m) => m,
        Err(resp) => return *resp,
    };
    let z = q.z.unwrap_or(0.0);
    match ion_fraction_slice_with_model(&q.ion, z, model) {
        Some(slice) => (StatusCode::OK, Json::<CloudyIonSlice>(slice)).into_response(),
        None => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!("Unknown ion '{}'", q.ion),
            })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize)]
struct CloudyIonRatioQuery {
    ion_num: String,
    ion_den: String,
    #[serde(default)]
    z: Option<f64>,
    #[serde(default, alias = "log_z_sun")]
    log_z: Option<f64>,
    #[serde(default)]
    model: Option<String>,
}

async fn cloudy_ion_ratio_handler(Query(q): Query<CloudyIonRatioQuery>) -> Response {
    let model = match resolve_ionization_model(q.model.as_deref()) {
        Ok(m) => m,
        Err(resp) => return *resp,
    };
    let z = q.z.unwrap_or(0.0);
    let log_z = q.log_z.unwrap_or(-0.5);
    match compute_cloudy_ion_ratio_with_model(&q.ion_num, &q.ion_den, z, log_z, model) {
        Some(ratio) => (StatusCode::OK, Json::<CloudyIonRatio>(ratio)).into_response(),
        None => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!("Unknown ion in ratio '{}/{}'", q.ion_num, q.ion_den),
            })),
        )
            .into_response(),
    }
}
#[derive(Debug, Deserialize)]
struct CloudyIonFractionsQuery {
    #[serde(default)]
    log_nh: Option<String>,
    #[serde(default)]
    log_t: Option<String>,
    #[serde(default)]
    z: Option<String>,
}

fn parse_finite_query_f64(
    name: &str,
    raw: Option<&str>,
    default: Option<f64>,
) -> Result<f64, Box<Response>> {
    let Some(s) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        if let Some(d) = default {
            return Ok(d);
        }
        return Err(Box::new(
            (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!("Missing required numeric query parameter '{name}'"),
                })),
            )
                .into_response(),
        ));
    };
    match s.parse::<f64>() {
        Ok(v) if v.is_finite() => Ok(v),
        _ => Err(Box::new(
            (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!("Query parameter '{name}' must be a finite number, got '{s}'"),
                })),
            )
                .into_response(),
        )),
    }
}

async fn cloudy_ion_fractions_handler(Query(q): Query<CloudyIonFractionsQuery>) -> Response {
    let log_nh = match parse_finite_query_f64("log_nh", q.log_nh.as_deref(), None) {
        Ok(v) => v,
        Err(resp) => return *resp,
    };
    let log_t = match parse_finite_query_f64("log_t", q.log_t.as_deref(), None) {
        Ok(v) => v,
        Err(resp) => return *resp,
    };
    let z = match parse_finite_query_f64("z", q.z.as_deref(), Some(0.0)) {
        Ok(v) => v,
        Err(resp) => return *resp,
    };

    let res = evaluate_all_ion_fractions(log_nh, log_t, z);
    (StatusCode::OK, Json::<CloudyIonFractionsResponse>(res)).into_response()
}

#[derive(Debug, Deserialize)]
struct CloudyEmissivitiesQuery {
    #[serde(default)]
    log_nh: Option<String>,
    #[serde(default)]
    log_t: Option<String>,
    #[serde(default, alias = "log_z_sun")]
    log_z: Option<String>,
    #[serde(default)]
    path_kpc: Option<String>,
}

async fn cloudy_emissivities_handler(Query(q): Query<CloudyEmissivitiesQuery>) -> Response {
    let log_nh = match parse_finite_query_f64("log_nh", q.log_nh.as_deref(), Some(-2.5)) {
        Ok(v) => v,
        Err(resp) => return *resp,
    };
    let log_t = match parse_finite_query_f64("log_t", q.log_t.as_deref(), Some(4.5)) {
        Ok(v) => v,
        Err(resp) => return *resp,
    };
    let log_z = match parse_finite_query_f64("log_z", q.log_z.as_deref(), Some(-0.5)) {
        Ok(v) => v,
        Err(resp) => return *resp,
    };
    let path_kpc = match parse_finite_query_f64("path_kpc", q.path_kpc.as_deref(), Some(15.0)) {
        Ok(v) => v,
        Err(resp) => return *resp,
    };
    if path_kpc <= 0.0 {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!("Query parameter 'path_kpc' must be a positive finite number (> 0), got {path_kpc}"),
            })),
        )
            .into_response();
    }

    let res = evaluate_all_emissivities(log_nh, log_t, log_z, path_kpc);
    (StatusCode::OK, Json::<CloudyEmissivitiesResponse>(res)).into_response()
}

#[derive(Debug, Deserialize)]
struct KinematicsCogQuery {
    ion: String,
    #[serde(default)]
    b: Option<String>,
}

async fn kinematics_cog_handler(Query(q): Query<KinematicsCogQuery>) -> Response {
    let b_values: Vec<f64> = match q.b.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        None => vec![10.0, 25.0, 50.0],
        Some(raw) => {
            let mut parsed = Vec::new();
            for token in raw.split(',') {
                let tok = token.trim();
                if tok.is_empty() {
                    continue;
                }
                match tok.parse::<f64>() {
                    Ok(v) if v.is_finite() && v > 0.0 && v <= 1000.0 => {
                        if parsed.len() < 12 {
                            parsed.push(v);
                        }
                    }
                    _ => {
                        return (
                            StatusCode::BAD_REQUEST,
                            Json(serde_json::json!({
                                "error": format!("Invalid Doppler parameter b token '{tok}'"),
                            })),
                        )
                            .into_response();
                    }
                }
            }
            if parsed.is_empty() {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({
                        "error": "Parameter 'b' must contain at least one positive finite value (km/s)",
                    })),
                )
                    .into_response();
            }
            parsed
        }
    };

    match compute_cog_curves(&q.ion, &b_values) {
        Some(cog) => (StatusCode::OK, Json::<CogResponse>(cog)).into_response(),
        None => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!("Unknown ion '{}'", q.ion),
            })),
        )
            .into_response(),
    }
}

const MAX_SPECTRUM_API_PIXELS: usize = 65_536;

fn default_xcorr_max_lag_kms() -> f64 {
    250.0
}

#[derive(Debug, Deserialize)]
struct KinematicsXcorrRequest {
    vel_kms: Vec<f64>,
    flux_a: Vec<f64>,
    flux_b: Vec<f64>,
    #[serde(default = "default_xcorr_max_lag_kms")]
    max_lag_kms: f64,
}

async fn kinematics_xcorr_handler(Json(req): Json<KinematicsXcorrRequest>) -> Response {
    if req.vel_kms.len() < 3
        || req.vel_kms.len() != req.flux_a.len()
        || req.vel_kms.len() != req.flux_b.len()
    {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "vel_kms, flux_a, and flux_b must have equal length >= 3",
            })),
        )
            .into_response();
    }
    if req.vel_kms.len() > MAX_SPECTRUM_API_PIXELS {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!("Spectrum length exceeds maximum {MAX_SPECTRUM_API_PIXELS} pixels"),
            })),
        )
            .into_response();
    }
    if !req.max_lag_kms.is_finite() || req.max_lag_kms <= 0.0 {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "max_lag_kms must be a positive finite number",
            })),
        )
            .into_response();
    }

    let res = compute_velocity_xcorr(&req.vel_kms, &req.flux_a, &req.flux_b, req.max_lag_kms);
    (StatusCode::OK, Json::<VelocityXcorrResult>(res)).into_response()
}

fn default_azimuthal_n_bins() -> usize {
    DEFAULT_AZIMUTHAL_BINS
}

#[derive(Debug, Deserialize)]
struct KinematicsAzimuthalRequest {
    az_deg: Vec<f64>,
    log_n: Vec<f64>,
    threshold: f64,
    #[serde(default = "default_azimuthal_n_bins")]
    n_bins: usize,
}

async fn kinematics_azimuthal_handler(Json(req): Json<KinematicsAzimuthalRequest>) -> Response {
    if req.az_deg.len() != req.log_n.len() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "az_deg and log_n must have equal length",
            })),
        )
            .into_response();
    }
    if req.az_deg.len() > MAX_SPECTRUM_API_PIXELS {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!("Sample count exceeds maximum {MAX_SPECTRUM_API_PIXELS} sightlines"),
            })),
        )
            .into_response();
    }
    if !req.threshold.is_finite() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "threshold must be a finite number",
            })),
        )
            .into_response();
    }
    if req.n_bins == 0 || req.n_bins > 90 {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "n_bins must be between 1 and 90",
            })),
        )
            .into_response();
    }

    let res = compute_azimuthal_profile(&req.az_deg, &req.log_n, req.threshold, req.n_bins);
    (StatusCode::OK, Json::<AzimuthalProfileResult>(res)).into_response()
}

const MAX_THERMAL_DECOMP_PAIRS: usize = 512;

#[derive(Debug, Deserialize)]
struct ThermalPairInput {
    #[serde(default)]
    ion_light: Option<String>,
    #[serde(default)]
    ion_heavy: Option<String>,
    #[serde(default)]
    mass_light_amu: Option<f64>,
    #[serde(default)]
    mass_heavy_amu: Option<f64>,
    b_light_kms: f64,
    #[serde(default, alias = "err_b_light")]
    err_b_light_kms: f64,
    b_heavy_kms: f64,
    #[serde(default, alias = "err_b_heavy")]
    err_b_heavy_kms: f64,
    #[serde(default)]
    v_cen_kms: Option<f64>,
    #[serde(default)]
    dv_kms: Option<f64>,
    #[serde(default)]
    label: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum ThermalDecompRequest {
    Batch { pairs: Vec<ThermalPairInput> },
    Single(ThermalPairInput),
}

#[derive(Debug, Serialize)]
struct ThermalPairResponse {
    #[serde(flatten)]
    decomp: ThermalDecompResult,
    #[serde(skip_serializing_if = "Option::is_none")]
    ion_light: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ion_heavy: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    v_cen_kms: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    dv_kms: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    label: Option<String>,
}

#[derive(Debug, Serialize)]
struct ThermalDecompBatchResponse {
    results: Vec<ThermalPairResponse>,
}

fn evaluate_thermal_pair(pair: &ThermalPairInput) -> Result<ThermalPairResponse, String> {
    let m_light = match (pair.mass_light_amu, pair.ion_light.as_deref()) {
        (Some(m), _) if m.is_finite() && m > 0.0 => m,
        (Some(m), _) => return Err(format!("mass_light_amu must be positive finite, got {m}")),
        (None, Some(name)) => ion_atomic_mass_amu(name)
            .ok_or_else(|| format!("Unknown light ion '{name}'"))?,
        (None, None) => {
            return Err("Provide either 'ion_light' or positive 'mass_light_amu'".to_string())
        }
    };
    let m_heavy = match (pair.mass_heavy_amu, pair.ion_heavy.as_deref()) {
        (Some(m), _) if m.is_finite() && m > 0.0 => m,
        (Some(m), _) => return Err(format!("mass_heavy_amu must be positive finite, got {m}")),
        (None, Some(name)) => ion_atomic_mass_amu(name)
            .ok_or_else(|| format!("Unknown heavy ion '{name}'"))?,
        (None, None) => {
            return Err("Provide either 'ion_heavy' or positive 'mass_heavy_amu'".to_string())
        }
    };
    if (m_light - m_heavy).abs() <= 1e-6 {
        return Err(
            "Light and heavy species must have distinct atomic masses for thermal/non-thermal decomposition"
                .to_string(),
        );
    }
    if !pair.b_light_kms.is_finite() || pair.b_light_kms <= 0.0 {
        return Err(format!(
            "b_light_kms must be positive finite, got {}",
            pair.b_light_kms
        ));
    }
    if !pair.b_heavy_kms.is_finite() || pair.b_heavy_kms <= 0.0 {
        return Err(format!(
            "b_heavy_kms must be positive finite, got {}",
            pair.b_heavy_kms
        ));
    }
    if !pair.err_b_light_kms.is_finite() || pair.err_b_light_kms < 0.0 {
        return Err(format!(
            "err_b_light_kms must be non-negative finite, got {}",
            pair.err_b_light_kms
        ));
    }
    if !pair.err_b_heavy_kms.is_finite() || pair.err_b_heavy_kms < 0.0 {
        return Err(format!(
            "err_b_heavy_kms must be non-negative finite, got {}",
            pair.err_b_heavy_kms
        ));
    }

    let decomp = decompose_thermal_turbulent(
        pair.b_light_kms,
        pair.err_b_light_kms,
        m_light,
        pair.b_heavy_kms,
        pair.err_b_heavy_kms,
        m_heavy,
    );
    Ok(ThermalPairResponse {
        decomp,
        ion_light: pair.ion_light.clone(),
        ion_heavy: pair.ion_heavy.clone(),
        v_cen_kms: pair.v_cen_kms,
        dv_kms: pair.dv_kms,
        label: pair.label.clone(),
    })
}

async fn kinematics_thermal_decomp_handler(Json(req): Json<ThermalDecompRequest>) -> Response {
    match req {
        ThermalDecompRequest::Single(pair) => match evaluate_thermal_pair(&pair) {
            Ok(res) => (StatusCode::OK, Json(res)).into_response(),
            Err(msg) => (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response(),
        },
        ThermalDecompRequest::Batch { pairs } => {
            if pairs.is_empty() {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({ "error": "pairs must contain at least one component pair" })),
                )
                    .into_response();
            }
            if pairs.len() > MAX_THERMAL_DECOMP_PAIRS {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({
                        "error": format!("pairs exceeds maximum batch size of {MAX_THERMAL_DECOMP_PAIRS}")
                    })),
                )
                    .into_response();
            }
            let mut results = Vec::with_capacity(pairs.len());
            for (idx, pair) in pairs.iter().enumerate() {
                match evaluate_thermal_pair(pair) {
                    Ok(r) => results.push(r),
                    Err(msg) => {
                        return (
                            StatusCode::BAD_REQUEST,
                            Json(serde_json::json!({
                                "error": format!("pairs[{idx}]: {msg}")
                            })),
                        )
                            .into_response();
                    }
                }
            }
            (StatusCode::OK, Json(ThermalDecompBatchResponse { results })).into_response()
        }
    }
}

#[derive(Debug, Deserialize)]
struct AnalysisRadialProfilesRequest {
    #[serde(default)]
    n_bins: Option<usize>,
    #[serde(default)]
    r_min_kpc: Option<f64>,
    #[serde(default)]
    r_max_kpc: Option<f64>,
    #[serde(default)]
    sector: Option<RadialProfileSector>,
    #[serde(default)]
    r200c_kpc: Option<f64>,
    #[serde(default)]
    r500c_kpc: Option<f64>,
    #[serde(default)]
    m200c_msun: Option<f64>,
    #[serde(default)]
    mstar_msun: Option<f64>,
    #[serde(default)]
    demo_scale: Option<String>,
    #[serde(default)]
    engine_mode: Option<String>,
    #[serde(default)]
    halo_meta: Option<HaloReferenceMeta>,
}

#[derive(Debug, Serialize, Deserialize)]
struct AnalysisRadialProfilesResponse {
    bins: Vec<RadialShellBin>,
    sector: RadialProfileSector,
    scorecard: CoolCoreScorecard,
    csv: String,
    latex: String,
    source_kind: String,
    snapshot_name: String,
    num_cells: usize,
    elapsed_ms: f64,
    r200c_kpc: f64,
    r500c_kpc: f64,
    m200c_msun: f64,
    redshift: f64,
}

async fn analysis_radial_profiles_handler(
    State(state): State<AppState>,
    Json(req): Json<AnalysisRadialProfilesRequest>,
) -> Response {
    if let (Some(rmin), Some(rmax)) = (req.r_min_kpc, req.r_max_kpc) {
        if !rmin.is_finite() || !rmax.is_finite() || rmin <= 0.0 || rmax <= rmin {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": "r_min_kpc and r_max_kpc must be positive finite numbers with r_max_kpc > r_min_kpc"
                })),
            )
                .into_response();
        }
    }

    let profile_req = RadialProfileRequest {
        n_bins: req.n_bins.unwrap_or(DEFAULT_PROFILE_BINS),
        r_min_kpc: req.r_min_kpc,
        r_max_kpc: req.r_max_kpc,
        sector: req.sector.unwrap_or_default(),
        r200c_kpc: req.r200c_kpc,
        r500c_kpc: req.r500c_kpc,
        m200c_msun: req.m200c_msun,
        mstar_msun: req.mstar_msun,
    };

    let loaded_opt = state.loaded.read().ok().and_then(|g| g.clone());
    let demo_scale = req.demo_scale.clone();
    let engine_mode = req.engine_mode.clone();
    let halo_meta = req.halo_meta.clone();
    let derived_cache = Arc::clone(&state.derived_cache);

    let prefer_hosted_ref = engine_mode
        .as_deref()
        .is_some_and(|m| m.eq_ignore_ascii_case("hf-cloud"))
        && halo_meta.is_some();

    let cache_query = format!(
        "radial_profiles|bins={}|rmin={:?}|rmax={:?}|sector={:?}|r200={:?}|r500={:?}|m200={:?}|mstar={:?}",
        profile_req.n_bins,
        profile_req.r_min_kpc,
        profile_req.r_max_kpc,
        profile_req.sector,
        profile_req.r200c_kpc,
        profile_req.r500c_kpc,
        profile_req.m200c_msun,
        profile_req.mstar_msun,
    );
    let derived_key = if demo_scale.as_deref().map(str::trim).filter(|s| !s.is_empty()).is_none()
        && !prefer_hosted_ref
    {
        loaded_opt
            .as_ref()
            .map(|l| AppState::derived_cache_key_for_snapshot(l, &cache_query))
    } else {
        None
    };

    let res = tokio::task::spawn_blocking(
        move || -> Result<(AnalysisRadialProfilesResponse, &'static str), String> {
            if let Some(ref key) = derived_key {
                if let Some(cached) = derived_cache.get_json::<AnalysisRadialProfilesResponse>(key) {
                    return Ok((cached, "HIT"));
                }
            }

            let result = if let Some(scale_str) =
                demo_scale.as_deref().map(str::trim).filter(|s| !s.is_empty())
            {
                let snap = GasSnapshot::load_preset(scale_str, Some(48_000)).ok_or_else(|| {
                    format!("Unsupported demo_scale '{scale_str}' (expected cgm, icm, ism, or igm)")
                })?;
                compute_radial_profiles(&snap, &profile_req)
            } else if !prefer_hosted_ref {
                if let Some(loaded) = loaded_opt {
                    compute_radial_profiles(&loaded.snapshot, &profile_req)
                } else if let Some(meta) = halo_meta {
                    compute_virial_reference_profile(&meta, &profile_req)
                } else {
                    let meta = HaloReferenceMeta {
                        name: Some("Milky Way CGM Reference".to_string()),
                        scale: Some("CGM".to_string()),
                        m200c: profile_req.m200c_msun,
                        r200c: profile_req.r200c_kpc,
                        mstar: profile_req.mstar_msun,
                        redshift: Some(0.0),
                    };
                    compute_virial_reference_profile(&meta, &profile_req)
                }
            } else {
                let meta = halo_meta.unwrap();
                compute_virial_reference_profile(&meta, &profile_req)
            };

            let csv = result.to_csv();
            let latex = result.to_apj_latex();
            let payload = AnalysisRadialProfilesResponse {
                bins: result.bins,
                sector: result.sector,
                scorecard: result.scorecard,
                csv,
                latex,
                source_kind: result.source_kind,
                snapshot_name: result.snapshot_name,
                num_cells: result.num_cells,
                elapsed_ms: result.elapsed_ms,
                r200c_kpc: result.r200c_kpc,
                r500c_kpc: result.r500c_kpc,
                m200c_msun: result.m200c_msun,
                redshift: result.redshift,
            };

            if let Some(ref key) = derived_key {
                let _ = derived_cache.put_json(key, &payload);
            }
            Ok((payload, "MISS"))
        },
    )
    .await;

    match res {
        Ok(Ok((payload, cache_status))) => {
            let mut headers = HeaderMap::new();
            headers.insert(
                "x-cgs-derived-cache",
                HeaderValue::from_static(cache_status),
            );
            (StatusCode::OK, headers, Json(payload)).into_response()
        }
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({
                "error": format!("Radial profile task failed: {err}")
            })),
        )
            .into_response(),
    }
}

fn default_export_format() -> String {
    "fits".to_string()
}

fn default_export_lambda_rest() -> f64 {
    1215.6701
}

fn default_export_resolving_power() -> f64 {
    18_000.0
}

fn default_export_snr() -> f64 {
    25.0
}

#[derive(Debug, Deserialize)]
struct SpectrumExportRequest {
    #[serde(default = "default_export_format")]
    format: String,
    #[serde(default)]
    object: String,
    #[serde(default)]
    ion: String,
    #[serde(default = "default_export_lambda_rest")]
    lambda_rest_a: f64,
    #[serde(default)]
    redshift: f64,
    #[serde(default = "default_export_resolving_power")]
    resolving_power: f64,
    #[serde(default = "default_export_snr")]
    snr: f64,
    vel_kms: Vec<f64>,
    flux: Vec<f64>,
    #[serde(default)]
    error: Vec<f64>,
    #[serde(default)]
    tau: Vec<f64>,
}

fn sanitize_filename_token(raw: &str, fallback: &str) -> String {
    let mut out = String::with_capacity(raw.len().min(48));
    for ch in raw.chars() {
        if out.len() >= 48 {
            break;
        }
        if ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' || ch == '.' {
            out.push(ch);
        } else if ch.is_ascii_whitespace() {
            out.push('_');
        }
    }
    let trimmed = out.trim_matches(['_', '.', '-']);
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

async fn spectrum_export_handler(Json(req): Json<SpectrumExportRequest>) -> Response {
    if req.vel_kms.len() < 2 || req.vel_kms.len() != req.flux.len() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "vel_kms and flux must have equal length >= 2",
            })),
        )
            .into_response();
    }
    if req.vel_kms.len() > MAX_SPECTRUM_API_PIXELS {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!("Spectrum length exceeds maximum {MAX_SPECTRUM_API_PIXELS} pixels"),
            })),
        )
            .into_response();
    }

    let fmt = req.format.trim().to_ascii_lowercase();
    let meta = SpectrumExportMeta {
        object: if req.object.trim().is_empty() {
            "CGS-Sightline".to_string()
        } else {
            req.object.trim().to_string()
        },
        ion: if req.ion.trim().is_empty() {
            "HI_1216".to_string()
        } else {
            req.ion.trim().to_string()
        },
        lambda_rest_a: req.lambda_rest_a,
        redshift: req.redshift,
        resolving_power: req.resolving_power,
        snr: req.snr,
    };
    let obj_tok = sanitize_filename_token(&meta.object, "sightline");
    let ion_tok = sanitize_filename_token(&meta.ion, "ion");

    match fmt.as_str() {
        "fits" => match write_spectrum_fits_1d(&req.vel_kms, &req.flux, &req.error, &req.tau, &meta)
        {
            Ok(bytes) => {
                let mut headers = HeaderMap::new();
                headers.insert(
                    header::CONTENT_TYPE,
                    HeaderValue::from_static("application/fits"),
                );
                let disp = format!("attachment; filename=\"cgs_{obj_tok}_{ion_tok}.fits\"");
                if let Ok(val) = HeaderValue::from_str(&disp) {
                    headers.insert(header::CONTENT_DISPOSITION, val);
                }
                (StatusCode::OK, headers, bytes).into_response()
            }
            Err(err) => (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": err.to_string() })),
            )
                .into_response(),
        },
        "ascii" => {
            let text =
                format_spectrum_ascii(&req.vel_kms, &req.flux, &req.error, &req.tau, &meta);
            let mut headers = HeaderMap::new();
            headers.insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("text/plain; charset=utf-8"),
            );
            let disp = format!("attachment; filename=\"cgs_{obj_tok}_{ion_tok}.dat\"");
            if let Ok(val) = HeaderValue::from_str(&disp) {
                headers.insert(header::CONTENT_DISPOSITION, val);
            }
            (StatusCode::OK, headers, text).into_response()
        }
        other => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!("Unsupported export format '{other}' (expected 'fits' or 'ascii')"),
            })),
        )
            .into_response(),
    }
}

async fn ws_telemetry_handler(
    ws: WebSocketUpgrade,
    State(state): State<AppState>,
) -> impl IntoResponse {
    ws.on_upgrade(move |socket| handle_ws_telemetry(socket, state))
}

async fn handle_ws_telemetry(mut socket: WebSocket, state: AppState) {
    let mut interval = tokio::time::interval(Duration::from_secs(1));
    loop {
        interval.tick().await;
        let snap = collect_telemetry(&state);
        if let Ok(text) = serde_json::to_string(&snap) {
            if socket.send(Message::Text(text.into())).await.is_err() {
                break;
            }
        }
    }
}

#[derive(Serialize)]
struct DemoPresetInfo {
    id: &'static str,
    title: &'static str,
    scale: &'static str,
    default_cells: usize,
    description: &'static str,
}

#[derive(Serialize)]
struct CatalogsResponse {
    atlases: Vec<AtlasEntry>,
    active_snapshot: Option<SnapshotMeta>,
    demo_presets: Vec<DemoPresetInfo>,
}

async fn catalogs_handler(State(state): State<AppState>) -> Json<CatalogsResponse> {
    let active_snapshot = state
        .loaded
        .read()
        .ok()
        .and_then(|g| g.as_ref().map(|l| l.snapshot.meta.clone()));

    Json(CatalogsResponse {
        atlases: state.registry.atlases.clone(),
        active_snapshot,
        demo_presets: vec![
            DemoPresetInfo {
                id: "demo-cgm",
                title: "TNG50-like Milky Way CGM Halo",
                scale: "CGM",
                default_cells: 100_000,
                description: "Multiphase virial halo + eEOS rotating ISM disk + biconical outflow + cool filaments",
            },
            DemoPresetInfo {
                id: "demo-icm",
                title: "TNG-Cluster Cool-Core Galaxy Cluster",
                scale: "ICM",
                default_cells: 100_000,
                description: "R200 = 1.5 Mpc cool-core ICM with X-ray entropy & cooling-time gradients",
            },
            DemoPresetInfo {
                id: "demo-ism",
                title: "1 kpc Multiphase Turbulent ISM Slab",
                scale: "ISM",
                default_cells: 100_000,
                description: "CNM/WNM/HIM multiphase turbulent ISM with molecular cores",
            },
            DemoPresetInfo {
                id: "demo-igm",
                title: "25 Mpc Cosmic Web (WHIM + Lya Forest)",
                scale: "IGM",
                default_cells: 100_000,
                description: "Large-scale cosmic web filaments, WHIM, and diffuse Ly-alpha forest",
            },
        ],
    })
}

async fn ions_handler() -> Json<serde_json::Value> {
    Json(serde_json::json!({ "ions": ION_SPECS }))
}

async fn emission_lines_handler() -> Json<serde_json::Value> {
    Json(serde_json::json!({
        "source": CLOUDY_PROVENANCE,
        "units": "erg s^-1 cm^-2 arcsec^-2",
        "lines": EMISSION_LINES,
    }))
}

#[derive(Debug, Deserialize)]
pub struct SnapshotOpenRequest {
    /// Local path to `.hdf5`, `.h5`, `snapdir_*`, `.fits`, `.fit`, `.npz`, `.cgs-snap`, `.bin`
    /// OR a preset ID (`demo-cgm`, `demo-icm`, `demo-ism`, `demo-igm`).
    #[serde(alias = "path")]
    pub path_or_preset: String,
    /// Optional cell count for synthetic demo presets or max-cells cap for huge snapshots.
    #[serde(default)]
    pub num_cells: Option<usize>,
    /// Optional cell budget cap for bounded-RAM streaming (accepted alongside or instead of `num_cells`).
    #[serde(default)]
    pub max_cells: Option<usize>,
    /// Optional spherical subvolume crop center `[x, y, z]` in physical kpc (`None` = auto dense center).
    #[serde(default)]
    pub center_kpc: Option<[f64; 3]>,
    /// Optional spherical subvolume crop radius in physical kpc.
    #[serde(default)]
    pub radius_kpc: Option<f64>,
    /// Optional spatial frustum/box crop `[xmin, ymin, zmin, xmax, ymax, zmax]` in physical kpc.
    #[serde(default)]
    pub bbox: Option<[f64; 6]>,
}

impl SnapshotOpenRequest {
    fn effective_max_cells(&self) -> Option<usize> {
        self.max_cells.or(self.num_cells)
    }

    fn subvolume_filter(&self) -> SubvolumeFilter {
        SubvolumeFilter {
            center_kpc: self.center_kpc,
            radius_kpc: self.radius_kpc,
            max_cells: self.effective_max_cells(),
        }
        .sanitized()
    }
}

#[derive(Debug, Serialize, Deserialize)]
pub struct SnapshotOpenResponse {
    pub status: String,
    pub source: String,
    pub kdtree_build_ms: f64,
    pub meta: SnapshotMeta,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub streaming_stats: Option<StreamingLoadStats>,
}

#[derive(Debug, Deserialize)]
pub struct SimulationInspectRequest {
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SimulationInspectResponse {
    #[serde(flatten)]
    pub manifest: SimulationManifest,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hubble: Option<f64>,
    #[serde(default)]
    pub is_cutout: bool,
    #[serde(default)]
    pub part_counts: BTreeMap<String, u64>,
    #[serde(default)]
    pub gas_fields: Vec<String>,
    #[serde(default)]
    pub star_fields: Vec<String>,
    #[serde(default)]
    pub dm_fields: Vec<String>,
    #[serde(default)]
    pub bh_fields: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub arrays: Option<serde_json::Value>,
}

#[derive(Debug, Deserialize)]
pub struct SimulationOpenRequest {
    /// Path to single/multi-file HDF5, `snapdir_*`, `.fits`/`.fit` 3D/4D cube, `.npz`, `.cgs-snap`, or preset ID.
    #[serde(default)]
    pub path: Option<String>,
    /// Backward-compatible alias accepted alongside or instead of `path` without serde duplicate-field 422 errors.
    #[serde(default)]
    pub path_or_preset: Option<String>,
    /// Optional cell cap for subsampling huge multi-file snapshots (or synthetic presets).
    #[serde(default)]
    pub max_cells: Option<usize>,
    /// Backward-compatible alias for `max_cells`.
    #[serde(default)]
    pub num_cells: Option<usize>,
    /// Optional spherical subvolume crop center `[x, y, z]` in physical kpc (`None` = auto dense center).
    #[serde(default)]
    pub center_kpc: Option<[f64; 3]>,
    /// Optional spherical subvolume crop radius in physical kpc.
    #[serde(default)]
    pub radius_kpc: Option<f64>,
    /// Optional spatial frustum/box crop `[xmin, ymin, zmin, xmax, ymax, zmax]` in physical kpc.
    #[serde(default)]
    pub bbox: Option<[f64; 6]>,
}

impl SimulationOpenRequest {
    fn effective_path(&self) -> String {
        self.path
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                self.path_or_preset
                    .as_deref()
                    .filter(|s| !s.trim().is_empty())
            })
            .unwrap_or("")
            .to_string()
    }

    fn effective_max_cells(&self) -> Option<usize> {
        self.max_cells.or(self.num_cells)
    }

    fn subvolume_filter(&self) -> SubvolumeFilter {
        SubvolumeFilter {
            center_kpc: self.center_kpc,
            radius_kpc: self.radius_kpc,
            max_cells: self.effective_max_cells(),
        }
        .sanitized()
    }
}

#[derive(Debug, Serialize, Deserialize)]
pub struct SimulationOpenResponse {
    pub status: String,
    pub source: String,
    pub format: String,
    pub shard_count: usize,
    pub kdtree_build_ms: f64,
    pub meta: SnapshotMeta,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fits_dims: Option<[usize; 3]>,
    pub local_viz_manifest_url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub streaming_stats: Option<StreamingLoadStats>,
}

pub(crate) fn resolve_python_executable() -> String {
    std::env::var("CGS_PYTHON")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "python3".to_string())
}

fn locate_hdf5_bridge_script() -> Option<PathBuf> {
    if let Ok(env_path) = std::env::var("CGS_HDF5_BRIDGE") {
        let p = PathBuf::from(env_path);
        if p.exists() {
            return Some(p);
        }
    }
    let candidates = [
        PathBuf::from("scripts/hdf5_mmap_bridge.py"),
        PathBuf::from("../scripts/hdf5_mmap_bridge.py"),
        PathBuf::from("../../scripts/hdf5_mmap_bridge.py"),
    ];
    candidates.into_iter().find(|c| c.exists())
}

struct InspectDaemon {
    child: std::process::Child,
    stdin: std::io::BufWriter<std::process::ChildStdin>,
    stdout: std::io::BufReader<std::process::ChildStdout>,
}

impl InspectDaemon {
    fn spawn(bridge: &std::path::Path) -> Result<Self, String> {
        let python = resolve_python_executable();
        let mut child = std::process::Command::new(&python)
            .arg(bridge)
            .arg("--inspect-daemon")
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null())
            .spawn()
            .map_err(|e| format!("Failed to spawn {python} inspect daemon: {e}"))?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "Inspect daemon stdin unavailable".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Inspect daemon stdout unavailable".to_string())?;
        Ok(Self {
            child,
            stdin: std::io::BufWriter::new(stdin),
            stdout: std::io::BufReader::new(stdout),
        })
    }

    fn inspect(
        &mut self,
        path: &std::path::Path,
        primary_only: bool,
    ) -> Result<serde_json::Value, String> {
        use std::io::{BufRead, Write};
        let req = serde_json::json!({
            "path": path.to_string_lossy(),
            "primary_only": primary_only,
        });
        writeln!(self.stdin, "{req}")
            .map_err(|e| format!("Failed writing to inspect daemon: {e}"))?;
        self.stdin
            .flush()
            .map_err(|e| format!("Failed flushing inspect daemon stdin: {e}"))?;
        let mut line = String::new();
        let n = self
            .stdout
            .read_line(&mut line)
            .map_err(|e| format!("Failed reading from inspect daemon: {e}"))?;
        if n == 0 {
            return Err("Inspect daemon closed stdout".to_string());
        }
        let parsed: serde_json::Value = serde_json::from_str(line.trim())
            .map_err(|e| format!("Invalid JSON from inspect daemon: {e}"))?;
        if parsed.get("ok").and_then(|v| v.as_bool()) == Some(true) {
            parsed
                .get("manifest")
                .cloned()
                .ok_or_else(|| "Missing manifest field in inspect daemon response".to_string())
        } else {
            let err = parsed
                .get("error")
                .and_then(|v| v.as_str())
                .unwrap_or("Inspect daemon reported an error");
            Err(err.to_string())
        }
    }
}

impl Drop for InspectDaemon {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn inspect_daemon_slot() -> &'static Mutex<Option<InspectDaemon>> {
    static SLOT: OnceLock<Mutex<Option<InspectDaemon>>> = OnceLock::new();
    SLOT.get_or_init(|| Mutex::new(None))
}

#[derive(Clone)]
struct CachedBridgeInspect {
    mtime_ns: u128,
    size_bytes: u64,
    payload: serde_json::Value,
}

fn bridge_inspect_cache() -> &'static Mutex<HashMap<PathBuf, CachedBridgeInspect>> {
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, CachedBridgeInspect>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn file_mtime_and_size(path: &std::path::Path) -> Option<(u128, u64)> {
    let meta = std::fs::metadata(path).ok()?;
    let mtime_ns = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    Some((mtime_ns, meta.len()))
}

fn prewarm_bridge_inspect_daemon() {
    let Some(bridge) = locate_hdf5_bridge_script() else {
        return;
    };
    let _ = std::thread::Builder::new()
        .name("cgs-inspect-prewarm".to_string())
        .spawn(move || {
            let Ok(mut guard) = inspect_daemon_slot().lock() else {
                return;
            };
            if guard.is_none() {
                if let Ok(daemon) = InspectDaemon::spawn(&bridge) {
                    *guard = Some(daemon);
                }
            }
        });
}

fn run_bridge_inspect_oneshot(
    bridge: &std::path::Path,
    path: &std::path::Path,
) -> Result<serde_json::Value, String> {
    let python = resolve_python_executable();
    let output = std::process::Command::new(&python)
        .arg(bridge)
        .arg("--inspect")
        .arg(path)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .output()
        .map_err(|e| format!("Failed to launch hdf5_mmap_bridge.py --inspect: {e}"))?;
    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(format!("Bridge --inspect failed: {}", err.trim()));
    }
    serde_json::from_slice(&output.stdout)
        .map_err(|e| format!("Invalid JSON from hdf5_mmap_bridge.py --inspect: {e}"))
}

fn run_bridge_inspect(
    path: &std::path::Path,
    primary_only: bool,
) -> Result<serde_json::Value, String> {
    let cache_key = path.to_path_buf();
    let stamp = file_mtime_and_size(path);
    if let Some((mtime_ns, size_bytes)) = stamp {
        if let Ok(cache) = bridge_inspect_cache().lock() {
            if let Some(hit) = cache.get(&cache_key) {
                if hit.mtime_ns == mtime_ns && hit.size_bytes == size_bytes {
                    return Ok(hit.payload.clone());
                }
            }
        }
    }

    let bridge = locate_hdf5_bridge_script().ok_or_else(|| {
        "Could not locate scripts/hdf5_mmap_bridge.py; set CGS_HDF5_BRIDGE".to_string()
    })?;

    let mut result: Option<serde_json::Value> = None;
    if let Ok(mut guard) = inspect_daemon_slot().lock() {
        if guard.is_none() {
            if let Ok(daemon) = InspectDaemon::spawn(&bridge) {
                *guard = Some(daemon);
            }
        }
        if let Some(daemon) = guard.as_mut() {
            match daemon.inspect(path, primary_only) {
                Ok(val) => result = Some(val),
                Err(_) => {
                    *guard = None;
                }
            }
        }
    }

    let payload = match result {
        Some(v) => v,
        None => run_bridge_inspect_oneshot(&bridge, path)?,
    };

    if let Some((mtime_ns, size_bytes)) = stamp {
        if let Ok(mut cache) = bridge_inspect_cache().lock() {
            if cache.len() >= 256 {
                cache.clear();
            }
            cache.insert(
                cache_key,
                CachedBridgeInspect {
                    mtime_ns,
                    size_bytes,
                    payload: payload.clone(),
                },
            );
        }
    }

    Ok(payload)
}

fn load_hdf5_via_bridge_generalized(
    path: &std::path::Path,
    display_name: String,
    subvolume: &SubvolumeFilter,
    bbox: Option<[f64; 6]>,
    shards_total: usize,
) -> Result<(GasSnapshot, StreamingLoadStats), String> {
    if bbox.is_none() {
        return load_hdf5_subvolume(path, subvolume).map_err(|e| e.to_string());
    }

    let t0 = Instant::now();
    let bridge = locate_hdf5_bridge_script().ok_or_else(|| {
        "Could not locate scripts/hdf5_mmap_bridge.py; set CGS_HDF5_BRIDGE".to_string()
    })?;
    let clean = subvolume.sanitized();
    let mut cmd = std::process::Command::new(resolve_python_executable());
    cmd.arg(&bridge).arg(path).arg("--emit-stats");
    if let Some(cap) = clean.max_cells {
        cmd.arg("--max-cells").arg(cap.to_string());
    }
    if let Some([cx, cy, cz]) = clean.center_kpc {
        cmd.arg("--center").arg(format!("{cx},{cy},{cz}"));
    }
    if let Some(r) = clean.radius_kpc {
        cmd.arg("--radius").arg(format!("{r}"));
    }
    if let Some([x0, y0, z0, x1, y1, z1]) = bbox {
        cmd.arg("--bbox")
            .arg(format!("{x0},{y0},{z0},{x1},{y1},{z1}"));
    }
    cmd.stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());

    let output = cmd
        .output()
        .map_err(|e| format!("Failed to launch python3 HDF5 bridge: {e}"))?;
    let stderr_text = String::from_utf8_lossy(&output.stderr);
    if !output.status.success() {
        return Err(stderr_text.trim().to_string());
    }
    let mut snap = GasSnapshot::read_cgs1(std::io::Cursor::new(output.stdout), display_name)
        .map_err(|e| e.to_string())?;
    snap.apply_eeos_cold_phase();

    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
    let parsed_stats = stderr_text.lines().rev().find_map(|line| {
        line.trim()
            .strip_prefix("CGS_STREAM_STATS:")
            .and_then(|json| serde_json::from_str::<StreamingLoadStats>(json.trim()).ok())
    });
    let mut stats = parsed_stats.unwrap_or(StreamingLoadStats {
        shards_total,
        shards_read: shards_total,
        shards_skipped: 0,
        raw_cells_scanned: snap.len(),
        cells_loaded: snap.len(),
        cropped_by_radius: clean.radius_kpc.is_some(),
        strided_by_budget: clean.max_cells.is_some(),
        elapsed_ms,
    });
    stats.shards_total = shards_total;
    stats.cells_loaded = snap.len();
    stats.elapsed_ms = elapsed_ms;
    Ok((snap, stats))
}

/// Convert a pure-Rust 2D/3D/4D `FitsCube3D` directly into a `GasSnapshot` so radio/IFU
/// cubes (ALMA/VLA/MUSE) immediately render inside the live WebGL2 `/api/local-viz/*` viewer
/// with zero Python dependency.
fn fits_cube_to_gas_snapshot(
    cube: &FitsCube3D,
    fallback_name: &str,
    max_cells: Option<usize>,
) -> GasSnapshot {
    let nx = cube.nx.max(1);
    let ny = cube.ny.max(1);
    let nz = cube.nz.max(1);
    let total_voxels = nx.saturating_mul(ny).saturating_mul(nz);
    let cap = max_cells.unwrap_or(500_000).max(64);

    // Compute uniform stride across axes if cube exceeds cap
    let stride = if total_voxels > cap {
        let ratio = (total_voxels as f64 / cap as f64).cbrt().ceil() as usize;
        ratio.max(1)
    } else {
        1
    };

    let sx = if nx > 1 { stride.min(nx) } else { 1 };
    let sy = if ny > 1 { stride.min(ny) } else { 1 };
    let sz = if nz > 1 { stride.min(nz) } else { 1 };

    let max_dim = nx.max(ny).max(nz) as f64;
    let cunit0 = cube.cunit[0].trim().to_ascii_lowercase();
    let box_size_kpc = if cunit0 == "kpc" && cube.cdelt[0].is_finite() && cube.cdelt[0].abs() > 0.0
    {
        (max_dim * cube.cdelt[0].abs()).clamp(0.1, 10_000.0)
    } else if cunit0 == "pc" && cube.cdelt[0].is_finite() && cube.cdelt[0].abs() > 0.0 {
        (max_dim * cube.cdelt[0].abs() * 1e-3).clamp(0.1, 10_000.0)
    } else {
        100.0
    };

    let voxel_size_kpc = (box_size_kpc / max_dim.max(1.0)).max(0.01);
    // Keep smoothing radius <= 0.0034 * box_size_kpc so all 5 concentric LocalViz levels
    // (L0..L4, down to half_frac = 0.00375) stay cleanly within the fine/unclamped kernel regime
    // for every resolution N in 16..=256, while conserving extensive voxel density via V_cell/V_h.
    let h_target_kpc = (voxel_size_kpc * (stride as f64)).min(box_size_kpc * 0.0034).max(1e-3);
    let r_half = 0.5 * h_target_kpc;
    let vol_h_kpc3 = (4.0 / 3.0) * std::f64::consts::PI * r_half * r_half * r_half;
    let dx_eff = (box_size_kpc / (nx as f64)) * (sx as f64);
    let dy_eff = (box_size_kpc / (ny as f64)) * (sy as f64);
    let dz_eff = (box_size_kpc / (nz as f64)) * (sz as f64);
    let vol_cell_kpc3 = (dx_eff * dy_eff * dz_eff).max(vol_h_kpc3);
    let vol_boost = (vol_cell_kpc3 / vol_h_kpc3).clamp(1.0, 1.0e7);
    const RHO_MSUN_PER_KPC3_PER_NH: f64 = 3.2495e7;
    let hsml_val = h_target_kpc as f32;

    let lo = cube.vmin;
    let hi = cube.vmax;
    let span = (hi - lo).max(1e-30);

    // Check if axis 3 is a spectral velocity axis
    let ctype2_up = cube.ctype[2].trim().to_ascii_uppercase();
    let is_vel_axis = ctype2_up.starts_with('V');
    let cunit2_low = cube.cunit[2].trim().to_ascii_lowercase();
    let vel_to_kms = if cunit2_low == "m/s" || cunit2_low == "m s-1" {
        1e-3
    } else {
        1.0
    };
    let mid_z = (nz as f64 - 1.0) * 0.5;
    let v_mid = if is_vel_axis {
        (cube.crval[2] + ((mid_z + 1.0) - cube.crpix[2]) * cube.cdelt[2]) * vel_to_kms
    } else {
        0.0
    };

    let est_n = nx.div_ceil(sx) * ny.div_ceil(sy) * nz.div_ceil(sz);
    let mut x_kpc = Vec::with_capacity(est_n);
    let mut y_kpc = Vec::with_capacity(est_n);
    let mut z_kpc = Vec::with_capacity(est_n);
    let mut vx_kms = Vec::with_capacity(est_n);
    let mut vy_kms = Vec::with_capacity(est_n);
    let mut vz_kms = Vec::with_capacity(est_n);
    let mut nh_cm3 = Vec::with_capacity(est_n);
    let mut temp_k = Vec::with_capacity(est_n);
    let mut metallicity_zsun = Vec::with_capacity(est_n);
    let mut hsml_kpc = Vec::with_capacity(est_n);
    let mut mass_msun = Vec::with_capacity(est_n);
    let mut x_hi = Vec::with_capacity(est_n);

    for iz in (0..nz).step_by(sz) {
        let z_pos = (((iz as f64 + 0.5) / nz as f64) - 0.5) * box_size_kpc;
        let vz = if is_vel_axis && cube.cdelt[2].is_finite() && cube.cdelt[2].abs() > 0.0 {
            let v_raw =
                (cube.crval[2] + ((iz as f64 + 1.0) - cube.crpix[2]) * cube.cdelt[2]) * vel_to_kms;
            (v_raw - v_mid).clamp(-590.0, 590.0) as f32
        } else if nz > 1 {
            ((((iz as f64) / (nz as f64 - 1.0)) - 0.5) * 500.0) as f32
        } else {
            0.0
        };

        for iy in (0..ny).step_by(sy) {
            let y_pos = (((iy as f64 + 0.5) / ny as f64) - 0.5) * box_size_kpc;
            for ix in (0..nx).step_by(sx) {
                let Some(raw_val) = cube.get(ix, iy, iz) else {
                    continue;
                };
                if !raw_val.is_finite() {
                    continue;
                }
                let x_pos = (((ix as f64 + 0.5) / nx as f64) - 0.5) * box_size_kpc;
                let u = ((raw_val - lo) / span).clamp(0.0, 1.0);
                // Map normalized FITS intensity into LocalViz nH transfer range [-4.5, +0.3] dex
                // while preserving exact extensive density n_H * V_cell = nh_stored * V_h.
                let nh_target = 10.0_f64.powf(-4.5 + 4.8 * (u as f64));
                let nh = (nh_target * vol_boost) as f32;
                let mass = (nh as f64 * RHO_MSUN_PER_KPC3_PER_NH * vol_h_kpc3).max(1.0) as f32;
                let temp = 10.0_f32.powf(4.2 + 2.4 * u);
                let z_met = 0.1 + 1.4 * u;

                x_kpc.push(x_pos as f32);
                y_kpc.push(y_pos as f32);
                z_kpc.push(z_pos as f32);
                vx_kms.push(0.0);
                vy_kms.push(0.0);
                vz_kms.push(vz);
                nh_cm3.push(nh);
                temp_k.push(temp);
                metallicity_zsun.push(z_met);
                hsml_kpc.push(hsml_val);
                mass_msun.push(mass);
                x_hi.push(0.0);
            }
        }
    }

    let num_cells = x_kpc.len();
    let display_name = if !cube.object.trim().is_empty() {
        format!("{} (FITS {}x{}x{})", cube.object.trim(), nx, ny, nz)
    } else {
        format!("{fallback_name} (FITS {nx}x{ny}x{nz})")
    };

    GasSnapshot {
        meta: SnapshotMeta {
            name: display_name,
            format: SimFormat::CgsBinary,
            num_cells,
            redshift: 0.0,
            box_size_kpc,
            center_kpc: [0.0, 0.0, 0.0],
            rvir_kpc: (box_size_kpc * 0.45).max(1.0),
            eeos_reconstructed_cells: 0,
            eeos_cold_fraction: 0.0,
            xhat: [1.0, 0.0, 0.0],
            yhat: [0.0, 1.0, 0.0],
            lhat: [0.0, 0.0, 1.0],
        },
        x_kpc,
        y_kpc,
        z_kpc,
        vx_kms,
        vy_kms,
        vz_kms,
        nh_cm3,
        temp_k,
        metallicity_zsun,
        hsml_kpc,
        mass_msun,
        x_hi,
        bx_ug: Vec::new(),
        by_ug: Vec::new(),
        bz_ug: Vec::new(),
        ne_cm3: Vec::new(),
        sfr_msun_yr: Vec::new(),
        dust_msun: Vec::new(),
        stars: None,
        black_holes: None,
    }
}

fn map_sim_code_label(label: &str) -> SimCodeKind {
    let low = label.to_ascii_lowercase();
    if low.contains("tng") || low.contains("arepo") {
        SimCodeKind::ArepoTng
    } else if low.contains("simba") {
        SimCodeKind::Simba
    } else if low.contains("fire") || low.contains("gizmo") {
        SimCodeKind::GizmoFire
    } else if low.contains("eagle") {
        SimCodeKind::Eagle
    } else if low.contains("swift") {
        SimCodeKind::Swift
    } else if low.contains("gadget") {
        SimCodeKind::Gadget4
    } else if low.contains("athena") {
        SimCodeKind::AthenaGrid
    } else if low.contains("enzo") {
        SimCodeKind::EnzoGrid
    } else if low.contains("fits") {
        SimCodeKind::FitsCube
    } else if low.contains("numpy") || low.contains("npz") || low.contains("npy") {
        SimCodeKind::NumpyNpz
    } else {
        SimCodeKind::GenericHdf5
    }
}

fn inspect_simulation_blocking(raw_path: &str) -> Result<SimulationInspectResponse, String> {
    let t0 = Instant::now();
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return Err("Missing 'path' parameter".to_string());
    }
    let path = PathBuf::from(trimmed);
    let mut manifest = inspect_path_fast(&path).map_err(|e| e.to_string())?;

    let mut hubble: Option<f64> = None;
    let mut is_cutout = false;
    let mut part_counts: BTreeMap<String, u64> = BTreeMap::new();
    let mut gas_fields: Vec<String> = Vec::new();
    let mut star_fields: Vec<String> = Vec::new();
    let mut dm_fields: Vec<String> = Vec::new();
    let mut bh_fields: Vec<String> = Vec::new();
    let mut arrays: Option<serde_json::Value> = None;

    match manifest.format {
        FileFormat::Fits => {
            // Pure-Rust FITS header inspection is already complete (< 1 ms)
            gas_fields.push("flux".to_string());
        }
        FileFormat::Hdf5 => {
            // Enrich pure-Rust shard topology with fast header-only HDF5 attribute metadata
            // Pass the already-resolved primary shard with `primary_only = true` so Python
            // skips redundant directory scans and shares cache entries between dir and shard-0.
            let inspect_target = manifest
                .shards
                .first()
                .map(PathBuf::from)
                .unwrap_or_else(|| path.clone());
            if let Ok(bridge_json) = run_bridge_inspect(&inspect_target, true) {
                if let Some(z) = bridge_json.get("redshift").and_then(|v| v.as_f64()) {
                    manifest.redshift = Some(z);
                }
                if let Some(bx) = bridge_json.get("box_size_kpc").and_then(|v| v.as_f64()) {
                    manifest.box_size_kpc = Some(bx);
                }
                hubble = bridge_json.get("hubble").and_then(|v| v.as_f64());
                is_cutout = bridge_json
                    .get("is_cutout")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);

                let str_vec = |key: &str| -> Vec<String> {
                    bridge_json
                        .get(key)
                        .and_then(|v| v.as_array())
                        .map(|arr| {
                            arr.iter()
                                .filter_map(|x| x.as_str().map(String::from))
                                .collect()
                        })
                        .unwrap_or_default()
                };
                gas_fields = str_vec("gas_fields");
                star_fields = str_vec("star_fields");
                dm_fields = str_vec("dm_fields");
                bh_fields = str_vec("bh_fields");
                let top_groups = str_vec("top_groups");
                let header_attrs = str_vec("header_attrs");

                if let Some(pc_obj) = bridge_json.get("part_counts").and_then(|v| v.as_object()) {
                    for (k, v) in pc_obj {
                        if let Some(n) = v.as_u64() {
                            part_counts.insert(k.clone(), n);
                        }
                    }
                }
                manifest.part_types = PartTypeCounts {
                    gas: bridge_json
                        .get("gas_count")
                        .and_then(|v| v.as_u64())
                        .unwrap_or_else(|| *part_counts.get("PartType0").unwrap_or(&0)),
                    dm: bridge_json
                        .get("dm_count")
                        .and_then(|v| v.as_u64())
                        .unwrap_or_else(|| *part_counts.get("PartType1").unwrap_or(&0)),
                    stars: bridge_json
                        .get("stars_count")
                        .and_then(|v| v.as_u64())
                        .unwrap_or_else(|| *part_counts.get("PartType4").unwrap_or(&0)),
                    bh: bridge_json
                        .get("bh_count")
                        .and_then(|v| v.as_u64())
                        .unwrap_or_else(|| *part_counts.get("PartType5").unwrap_or(&0)),
                };

                let gas_refs: Vec<&str> = gas_fields.iter().map(String::as_str).collect();
                let group_refs: Vec<&str> = top_groups.iter().map(String::as_str).collect();
                let attr_refs: Vec<&str> = header_attrs.iter().map(String::as_str).collect();
                let detected =
                    SimCodeKind::detect_from_hdf5_schema(&gas_refs, &group_refs, &attr_refs);
                manifest.sim_code = if detected != SimCodeKind::GenericHdf5 {
                    detected
                } else if let Some(lbl) = bridge_json.get("sim_code").and_then(|v| v.as_str()) {
                    map_sim_code_label(lbl)
                } else {
                    SimCodeKind::GenericHdf5
                };
                if !gas_refs.is_empty() {
                    let table = FieldAliasTable::new();
                    manifest.fields = table.discover_fields(&gas_refs);
                }
            }
        }
        FileFormat::Npz | FileFormat::Npy => {
            if let Ok(bridge_json) = run_bridge_inspect(&path, true) {
                arrays = bridge_json.get("arrays").cloned();
                if let Some(arr) = bridge_json.get("gas_fields").and_then(|v| v.as_array()) {
                    gas_fields = arr
                        .iter()
                        .filter_map(|x| x.as_str().map(String::from))
                        .collect();
                }
                if let Some(gas) = bridge_json.get("gas_count").and_then(|v| v.as_u64()) {
                    manifest.part_types.gas = gas;
                    part_counts.insert("PartType0".to_string(), gas);
                }
            }
        }
        FileFormat::CgsSnap | FileFormat::Unknown => {}
    }

    manifest.inspect_ms = t0.elapsed().as_secs_f64() * 1000.0;
    Ok(SimulationInspectResponse {
        manifest,
        hubble,
        is_cutout,
        part_counts,
        gas_fields,
        star_fields,
        dm_fields,
        bh_fields,
        arrays,
    })
}

async fn simulation_inspect_handler(Json(req): Json<SimulationInspectRequest>) -> Response {
    let path = req.path;
    let res = tokio::task::spawn_blocking(move || inspect_simulation_blocking(&path)).await;
    match res {
        Ok(Ok(payload)) => (StatusCode::OK, Json(payload)).into_response(),
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Simulation inspect worker failed: {e}") })),
        )
            .into_response(),
    }
}

fn open_simulation_blocking(
    state: &AppState,
    target: String,
    subvolume: SubvolumeFilter,
    bbox: Option<[f64; 6]>,
) -> Result<SimulationOpenResponse, String> {
    let clean = target.trim().to_string();
    if clean.is_empty() {
        return Err("Missing 'path' parameter".to_string());
    }
    let filter = subvolume.sanitized();

    // 1. Instant built-in synthetic presets
    if let Some(preset_snap) = GasSnapshot::load_preset(&clean, filter.max_cells) {
        let (final_snap, stats) = if filter.radius_kpc.is_some() {
            filter_snapshot_subvolume(&preset_snap, &filter)
        } else {
            let n = preset_snap.len();
            (
                preset_snap,
                StreamingLoadStats {
                    shards_total: 1,
                    shards_read: 1,
                    shards_skipped: 0,
                    raw_cells_scanned: n,
                    cells_loaded: n,
                    cropped_by_radius: false,
                    strided_by_budget: false,
                    elapsed_ms: 0.0,
                },
            )
        };
        if final_snap.is_empty() {
            return Err(
                "Zero gas cells matched the requested region crop (try a larger radius or leave Center blank for auto halo center)"
                    .to_string(),
            );
        }
        let base = state.load_snapshot_blocking(final_snap, clean);
        return Ok(SimulationOpenResponse {
            status: base.status,
            source: base.source,
            format: "preset".to_string(),
            shard_count: 1,
            kdtree_build_ms: base.kdtree_build_ms,
            meta: base.meta,
            fits_dims: None,
            local_viz_manifest_url: "/api/local-viz/manifest_v2.json".to_string(),
            streaming_stats: Some(stats),
        });
    }

    // 2. Generalized disk path resolution via pure-Rust multi-file shard discovery
    let path = PathBuf::from(&clean);
    let shard_set = resolve_snapshot_shards(&path).map_err(|e| e.to_string())?;
    let shard_count = shard_set.shards.len();

    let (snap, format_label, fits_dims, streaming_stats) = match shard_set.format {
        FileFormat::Fits => {
            let t0 = Instant::now();
            let cube = load_fits_cube(&shard_set.shards[0]).map_err(|e| e.to_string())?;
            let dims = [cube.nx, cube.ny, cube.nz];
            let raw_voxels = cube.nx.saturating_mul(cube.ny).saturating_mul(cube.nz);
            let snap = fits_cube_to_gas_snapshot(&cube, &shard_set.display_name, filter.max_cells);
            let (snap, stats) = if filter.radius_kpc.is_some() {
                filter_snapshot_subvolume(&snap, &filter)
            } else {
                let loaded = snap.len();
                (
                    snap,
                    StreamingLoadStats {
                        shards_total: 1,
                        shards_read: 1,
                        shards_skipped: 0,
                        raw_cells_scanned: raw_voxels,
                        cells_loaded: loaded,
                        cropped_by_radius: false,
                        strided_by_budget: loaded < raw_voxels,
                        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
                    },
                )
            };
            (snap, "fits".to_string(), Some(dims), Some(stats))
        }
        FileFormat::Hdf5 => {
            let (snap, stats) = load_hdf5_via_bridge_generalized(
                &path,
                shard_set.display_name.clone(),
                &filter,
                bbox,
                shard_count,
            )?;
            let fmt = if shard_set.is_multifile {
                "hdf5-multifile".to_string()
            } else {
                "hdf5".to_string()
            };
            (snap, fmt, None, Some(stats))
        }
        FileFormat::Npz => {
            let (snap, stats) =
                load_multifile_subvolume(&shard_set.shards[0], &filter).map_err(|e| e.to_string())?;
            (snap, "npz".to_string(), None, Some(stats))
        }
        FileFormat::CgsSnap => {
            let (snap, stats) =
                load_multifile_subvolume(&shard_set.shards[0], &filter).map_err(|e| e.to_string())?;
            (snap, "cgs1".to_string(), None, Some(stats))
        }
        FileFormat::Npy => {
            return Err(
                "Standalone .npy arrays cannot be opened directly as 3D gas snapshots; package arrays into .npz or .fits"
                    .to_string(),
            );
        }
        FileFormat::Unknown => {
            return Err(format!("Unsupported simulation format: {clean}"));
        }
    };

    if snap.is_empty() {
        return Err(
            "Zero gas cells matched the requested region crop (try a larger radius or leave Center blank for auto halo center)"
                .to_string(),
        );
    }

    let base = state.load_snapshot_blocking(snap, clean);
    Ok(SimulationOpenResponse {
        status: base.status,
        source: base.source,
        format: format_label,
        shard_count,
        kdtree_build_ms: base.kdtree_build_ms,
        meta: base.meta,
        fits_dims,
        local_viz_manifest_url: "/api/local-viz/manifest_v2.json".to_string(),
        streaming_stats,
    })
}

async fn simulation_open_handler(
    State(state): State<AppState>,
    Json(req): Json<SimulationOpenRequest>,
) -> Response {
    let state_clone = state.clone();
    let target = req.effective_path();
    let subvolume = req.subvolume_filter();
    let bbox = req.bbox;
    let res = tokio::task::spawn_blocking(move || {
        open_simulation_blocking(&state_clone, target, subvolume, bbox)
    })
    .await;

    match res {
        Ok(Ok(payload)) => (StatusCode::OK, Json(payload)).into_response(),
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Simulation open worker failed: {e}") })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct CastSurveyRequest {
    #[serde(default)]
    pub n_rays: Option<usize>,
    #[serde(default)]
    pub b_min_kpc: Option<f64>,
    #[serde(default)]
    pub b_max_kpc: Option<f64>,
    #[serde(default)]
    pub seed: Option<u64>,
    #[serde(default)]
    pub model: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LocalSurveyEntry {
    pub id: String,
    pub orientation: String,
    pub b_kpc: f64,
    pub azimuth_deg: f64,
    pub az_deg: f64,
    pub inclination_deg: f64,
    pub v_sys: f64,
    pub source: String,
    pub lines: Vec<String>,
    #[serde(rename = "logN")]
    pub log_n: BTreeMap<String, f64>,
    pub p0: [f64; 3],
    pub p1: [f64; 3],
    pub p0_kpc: [f64; 3],
    pub p1_kpc: [f64; 3],
    pub total_nh_cm2: f64,
    pub peak_nh_cm3: f64,
    pub peak_temp_k: f64,
    pub num_cells: usize,
}

#[derive(Debug, Serialize)]
pub struct CastSurveyResponse {
    pub entries: Vec<LocalSurveyEntry>,
    pub n_rays: usize,
    pub elapsed_ms: f64,
    pub b_min_kpc: f64,
    pub b_max_kpc: f64,
    pub model: String,
    pub model_label: String,
    pub seed: u64,
    pub ions: Vec<String>,
    pub disk_frame: [[f64; 3]; 3],
    pub center_kpc: [f64; 3],
    pub galaxy: serde_json::Value,
}

async fn simulation_cast_survey_handler(
    State(state): State<AppState>,
    Json(req): Json<CastSurveyRequest>,
) -> Response {
    let model = match resolve_ionization_model(req.model.as_deref()) {
        Ok(m) => m,
        Err(resp) => return *resp,
    };

    let loaded_opt = state.loaded.read().ok().and_then(|g| g.clone());
    let Some(loaded) = loaded_opt else {
        return (
            StatusCode::PRECONDITION_FAILED,
            Json(serde_json::json!({
                "error": "No local simulation snapshot loaded. Call POST /api/simulation/open first."
            })),
        )
            .into_response();
    };

    let cfg = SurveyConfig {
        n_rays: req.n_rays.unwrap_or(DEFAULT_SURVEY_RAYS),
        b_min_kpc: req.b_min_kpc.unwrap_or(0.0),
        b_max_kpc: req.b_max_kpc.unwrap_or(0.0),
        seed: req.seed.unwrap_or(DEFAULT_SURVEY_SEED),
        ionization_model: model,
    };

    let counters = state.counters.clone();
    let res = tokio::task::spawn_blocking(move || {
        let survey = cast_sightline_survey(&loaded.snapshot, &loaded.index, &cfg);
        if let Ok(mut c) = counters.write() {
            c.total_raycasts = c.total_raycasts.saturating_add(survey.n_rays as u64);
            if survey.n_rays > 0 {
                c.last_raycast_ms = Some(survey.elapsed_ms / (survey.n_rays as f64));
            }
        }
        let ions: Vec<String> = ALL_IONS.iter().map(|ion| ion.spec().name.to_string()).collect();
        let entries: Vec<LocalSurveyEntry> = survey
            .entries
            .into_iter()
            .map(|e| LocalSurveyEntry {
                id: e.id,
                orientation: e.orientation,
                b_kpc: e.b_kpc,
                azimuth_deg: e.az_deg,
                az_deg: e.az_deg,
                inclination_deg: e.inclination_deg,
                v_sys: 0.0,
                source: "local-survey".to_string(),
                lines: ions.clone(),
                log_n: e.log_n,
                p0: e.p0_kpc,
                p1: e.p1_kpc,
                p0_kpc: e.p0_kpc,
                p1_kpc: e.p1_kpc,
                total_nh_cm2: e.total_nh_cm2,
                peak_nh_cm3: e.peak_nh_cm3,
                peak_temp_k: e.peak_temp_k,
                num_cells: e.num_cells,
            })
            .collect();
        let meta = &loaded.snapshot.meta;
        let galaxy = serde_json::json!({
            "sim": format!("{:?}", meta.format),
            "name": meta.name,
            "redshift": meta.redshift,
            "R200c_kpc": meta.rvir_kpc,
            "box_size_kpc": meta.box_size_kpc,
            "num_cells": meta.num_cells,
        });
        CastSurveyResponse {
            entries,
            n_rays: survey.n_rays,
            elapsed_ms: survey.elapsed_ms,
            b_min_kpc: survey.b_min_kpc,
            b_max_kpc: survey.b_max_kpc,
            model: survey.model,
            model_label: survey.model_label,
            seed: survey.seed,
            ions,
            disk_frame: survey.disk_frame,
            center_kpc: survey.center_kpc,
            galaxy,
        }
    })
    .await;

    match res {
        Ok(payload) => (StatusCode::OK, Json(payload)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Survey ray-cast worker failed: {e}") })),
        )
            .into_response(),
    }
}

async fn snapshot_open_handler(
    State(state): State<AppState>,
    Json(req): Json<SnapshotOpenRequest>,
) -> Response {
    let state_clone = state.clone();
    let subvolume = req.subvolume_filter();
    let target = req.path_or_preset;
    let bbox = req.bbox;
    let res = tokio::task::spawn_blocking(move || {
        open_simulation_blocking(&state_clone, target, subvolume, bbox)
    })
    .await;

    match res {
        Ok(Ok(payload)) => (StatusCode::OK, Json(payload)).into_response(),
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Worker join error: {e}") })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize, Default)]
struct RayCastQuery {
    #[serde(default)]
    model: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct RayCastApiRequest {
    pub ray: RaySpec,
    #[serde(default)]
    pub synthesis: SynthesisConfig,
    /// If true, include per-cell sightline profiles in JSON response (default true).
    #[serde(default = "default_true")]
    pub include_samples: bool,
    /// Optional catalog object identifier for deterministic per-object synthesis.
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub box_size: Option<f64>,
    /// Optional CLOUDY ionization grid (`c17-fg11` default, or `c23-fg20`).
    #[serde(default)]
    pub model: Option<String>,
}

fn default_true() -> bool {
    true
}

/// Per-ion synthesized spectrum enriched with exact observational kinematics
/// (`W_r`, `sigma(W_r)`, `dv90`, `v05`, `v95`, `v_centroid`, `log_n_aod`, `saturated`).
#[derive(Debug, Clone, Serialize)]
pub struct IonSpectrumWithKinematics {
    #[serde(flatten)]
    pub spectrum: IonSpectrum,
    pub kinematics: SpectrumKinematics,
}

pub(crate) fn attach_kinematics(
    spectra: Vec<IonSpectrum>,
    snr: f64,
) -> Vec<IonSpectrumWithKinematics> {
    spectra
        .into_iter()
        .map(|spectrum| {
            let spec = spectrum.ion.spec();
            let kinematics = compute_kinematics(
                &spectrum.velocity_kms,
                &spectrum.flux_lsf,
                spec.lambda_a,
                spec.f_osc,
                snr,
            );
            IonSpectrumWithKinematics {
                spectrum,
                kinematics,
            }
        })
        .collect()
}

#[derive(Debug, Serialize)]
pub struct RayCastApiResponse {
    pub model: &'static str,
    pub model_label: &'static str,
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
}

async fn resolve_snapshot_for_request(
    state: &AppState,
    object_id: Option<String>,
    scale: Option<String>,
    suite: Option<String>,
    box_size: Option<f64>,
) -> Result<(Arc<LoadedSnapshot>, String), Box<Response>> {
    if let Some(oid) = object_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let oid_owned = oid.to_string();
        let state_clone = state.clone();
        let loaded = tokio::task::spawn_blocking(move || {
            state_clone.get_or_build_object_snapshot(
                &oid_owned,
                scale.as_deref(),
                suite.as_deref(),
                box_size,
            )
        })
        .await
        .map_err(|e| {
            Box::new(
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(serde_json::json!({ "error": format!("Object snapshot worker failed: {e}") })),
                )
                    .into_response(),
            )
        })?;
        return Ok((loaded, "rust-object-local".to_string()));
    }

    let loaded_opt = state.loaded.read().ok().and_then(|g| g.clone());
    match loaded_opt {
        Some(loaded) => Ok((loaded, "rust-loaded".to_string())),
        None => Err(Box::new(
            (
                StatusCode::PRECONDITION_FAILED,
                Json(serde_json::json!({
                    "error": "No snapshot loaded. Call POST /api/snapshot/open first or pass object_id."
                })),
            )
                .into_response(),
        )),
    }
}

async fn ray_cast_handler(
    State(state): State<AppState>,
    Query(q): Query<RayCastQuery>,
    Json(req): Json<RayCastApiRequest>,
) -> Response {
    let model = match resolve_ionization_model(q.model.as_deref().or(req.model.as_deref())) {
        Ok(m) => m,
        Err(resp) => return *resp,
    };
    let (loaded, _source) = match resolve_snapshot_for_request(
        &state,
        req.object_id,
        req.scale,
        req.suite,
        req.box_size,
    )
    .await
    {
        Ok(v) => v,
        Err(resp) => return *resp,
    };

    let counters = state.counters.clone();
    let res = tokio::task::spawn_blocking(move || {
        let t_total = std::time::Instant::now();
        let mut rc: RayCastResult = loaded.index.cast_ray(&loaded.snapshot, &req.ray);
        let z_red = req.ray.redshift.unwrap_or(loaded.snapshot.meta.redshift);
        apply_ionization_model_to_raycast(&mut rc, z_red, model);
        let t_voigt = std::time::Instant::now();
        let snr = req.synthesis.snr.unwrap_or(30.0);
        let raw_spectra = synthesize_all_16_ions(&rc.samples, &req.synthesis);
        let spectra = attach_kinematics(raw_spectra, snr);
        let spec_refs: Vec<IonSpectrum> = spectra.iter().map(|s| s.spectrum.clone()).collect();
        let kin_refs: Vec<SpectrumKinematics> =
            spectra.iter().map(|s| s.kinematics.clone()).collect();
        let diag = flag_sightline_anomalies(
            &loaded.snapshot,
            &rc.samples,
            &spec_refs,
            Some(&kin_refs),
            req.ray.redshift,
        );
        let voigt_ms = t_voigt.elapsed().as_secs_f64() * 1000.0;
        let total_ms = t_total.elapsed().as_secs_f64() * 1000.0;

        if let Ok(mut c) = counters.write() {
            c.last_raycast_ms = Some(rc.elapsed_ms);
            c.last_voigt_ms = Some(voigt_ms);
            c.total_raycasts += 1;
        }

        RayCastApiResponse {
            model: model.id(),
            model_label: model.label(),
            raycast_ms: rc.elapsed_ms,
            voigt_ms,
            total_ms,
            total_nh_cm2: rc.total_nh_cm2,
            column_densities_cm2: rc.column_densities_cm2,
            num_cells_intersected: rc.samples.len(),
            samples: if req.include_samples {
                rc.samples
            } else {
                Vec::new()
            },
            los_profile: rc.los_profile,
            spectra,
            provenance: Some(diag.provenance),
            anomalies: diag.anomalies,
            multi_messenger: Some(rc.multi_messenger),
        }
    })
    .await;

    match res {
        Ok(payload) => (StatusCode::OK, Json(payload)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Raycast worker failed: {e}") })),
        )
            .into_response(),
    }
}

fn default_roi_bins() -> usize {
    28
}

fn default_bundle_grid_n() -> usize {
    3
}

fn default_bundle_ion() -> String {
    "OVI".to_string()
}

fn default_bundle_log_n_thresh() -> f64 {
    13.5
}

fn parse_ion_id(raw: &str) -> Option<IonId> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let first_tok = trimmed.split_whitespace().next().unwrap_or(trimmed);
    let compact: String = first_tok
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect::<String>()
        .to_ascii_lowercase();
    let full_compact: String = trimmed
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect::<String>()
        .to_ascii_lowercase();

    for &ion in &ALL_IONS {
        let spec = ion.spec();
        let name_low = spec.name.to_ascii_lowercase();
        let label_compact: String = spec
            .label
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .collect::<String>()
            .to_ascii_lowercase();
        if compact == name_low || full_compact == name_low || full_compact == label_compact {
            return Some(ion);
        }
    }
    None
}

async fn resolve_snapshot_or_default(
    state: &AppState,
    object_id: Option<String>,
    scale: Option<String>,
    suite: Option<String>,
    box_size: Option<f64>,
) -> Result<(Arc<LoadedSnapshot>, String), Box<Response>> {
    if object_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .is_some()
    {
        return resolve_snapshot_for_request(state, object_id, scale, suite, box_size).await;
    }
    if let Some(loaded) = state.loaded.read().ok().and_then(|g| g.clone()) {
        return Ok((loaded, "rust-loaded".to_string()));
    }
    resolve_snapshot_for_request(
        state,
        Some("cgm-488530".to_string()),
        scale.or_else(|| Some("CGM".to_string())),
        suite,
        box_size,
    )
    .await
}

#[derive(Debug, Deserialize)]
pub struct RoiHistogramApiRequest {
    #[serde(default)]
    pub roi: Option<RoiBox>,
    #[serde(default = "default_roi_bins")]
    pub n_bins: usize,
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub box_size: Option<f64>,
}

async fn roi_histogram_handler(
    State(state): State<AppState>,
    Json(req): Json<RoiHistogramApiRequest>,
) -> Response {
    let (loaded, _source) = match resolve_snapshot_or_default(
        &state,
        req.object_id,
        req.scale,
        req.suite,
        req.box_size,
    )
    .await
    {
        Ok(v) => v,
        Err(resp) => return *resp,
    };

    let n_bins = req.n_bins.clamp(4, 128);
    let half_default = (loaded.snapshot.meta.box_size_kpc * 0.25).max(1.0);
    let roi = req
        .roi
        .unwrap_or(RoiBox {
            x0_kpc: -half_default,
            y0_kpc: -half_default,
            x1_kpc: half_default,
            y1_kpc: half_default,
            depth_start_frac: 0.0,
            depth_end_frac: 1.0,
        })
        .normalized();

    let res = tokio::task::spawn_blocking(move || -> RoiHistogramResult {
        extract_roi_3d_histogram_from_snapshot(&loaded.snapshot, &roi, n_bins)
    })
    .await;

    match res {
        Ok(payload) => (StatusCode::OK, Json(payload)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("ROI histogram worker failed: {e}") })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize)]
pub struct RayBundleApiRequest {
    #[serde(default)]
    pub roi: Option<RoiBox>,
    #[serde(default = "default_bundle_grid_n", alias = "nlin")]
    pub grid_n: usize,
    #[serde(default = "default_bundle_ion")]
    pub ion: String,
    #[serde(default = "default_bundle_log_n_thresh")]
    pub log_n_thresh: f64,
    #[serde(default)]
    pub synthesis: Option<SynthesisConfig>,
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub box_size: Option<f64>,
}

async fn ray_bundle_handler(
    State(state): State<AppState>,
    Json(req): Json<RayBundleApiRequest>,
) -> Response {
    let Some(ion_id) = parse_ion_id(&req.ion) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!("Unknown ion '{}'. Supported: HI, OI, MgII, FeII, SiII, CII, SiIII, CIII, SiIV, CIV, NV, OVI, NeVIII, OVII, OVIII, FeXVII", req.ion),
            })),
        )
            .into_response();
    };

    let (loaded, _source) = match resolve_snapshot_or_default(
        &state,
        req.object_id,
        req.scale,
        req.suite,
        req.box_size,
    )
    .await
    {
        Ok(v) => v,
        Err(resp) => return *resp,
    };

    let grid_n = req.grid_n.clamp(1, 12);
    let log_n_thresh = if req.log_n_thresh.is_finite() {
        req.log_n_thresh
    } else {
        default_bundle_log_n_thresh()
    };
    let half_default = (loaded.snapshot.meta.box_size_kpc * 0.25).max(1.0);
    let roi = req
        .roi
        .unwrap_or(RoiBox {
            x0_kpc: -half_default,
            y0_kpc: -half_default,
            x1_kpc: half_default,
            y1_kpc: half_default,
            depth_start_frac: 0.0,
            depth_end_frac: 1.0,
        })
        .normalized();
    let cfg = req.synthesis.unwrap_or_default();
    let counters = state.counters.clone();

    let res = tokio::task::spawn_blocking(move || -> RayBundleResult {
        let bundle = cast_ion_bundle_from_snapshot(
            &loaded.snapshot,
            &loaded.index,
            &roi,
            grid_n,
            ion_id,
            log_n_thresh,
            &cfg,
        );
        if let Ok(mut c) = counters.write() {
            c.total_raycasts += (grid_n * grid_n) as u64;
        }
        bundle
    })
    .await;

    match res {
        Ok(payload) => (StatusCode::OK, Json(payload)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Ray bundle worker failed: {e}") })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize)]
pub struct SpectrumQueryRequest {
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub box_size: Option<f64>,
    #[serde(default = "default_impact_b")]
    pub impact_b: f64,
    #[serde(default = "default_azimuth")]
    pub azimuth_deg: f64,
    #[serde(default = "default_inclination")]
    pub inclination_deg: f64,
    #[serde(default = "default_ray_samples")]
    pub num_samples: usize,
    #[serde(default)]
    pub v_min_kms: Option<f64>,
    #[serde(default)]
    pub v_max_kms: Option<f64>,
    #[serde(default)]
    pub num_pixels: Option<usize>,
    #[serde(default)]
    pub b_turb_kms: Option<f64>,
    #[serde(default)]
    pub resolving_power: Option<f64>,
    #[serde(default)]
    pub snr: Option<f64>,
    #[serde(default)]
    pub run_voigt_fit: Option<bool>,
    #[serde(default = "default_true")]
    pub include_samples: bool,
    #[serde(default)]
    pub remote_hf: Option<bool>,
    #[serde(default)]
    pub model: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct SpectrumPostRequest {
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub box_size: Option<f64>,
    #[serde(default)]
    pub ray: Option<RaySpec>,
    #[serde(default = "default_impact_b")]
    pub impact_b: f64,
    #[serde(default = "default_azimuth")]
    pub azimuth_deg: f64,
    #[serde(default = "default_inclination")]
    pub inclination_deg: f64,
    #[serde(default = "default_ray_samples")]
    pub num_samples: usize,
    #[serde(default)]
    pub synthesis: Option<SynthesisConfig>,
    #[serde(default = "default_true")]
    pub include_samples: bool,
    #[serde(default)]
    pub remote_hf: Option<bool>,
    #[serde(default)]
    pub model: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct SpectrumApiResponse {
    pub object_id: String,
    pub scale: String,
    pub suite: String,
    pub box_size_kpc: f64,
    pub source: String,
    pub model: &'static str,
    pub model_label: &'static str,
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
}

fn default_impact_b() -> f64 {
    0.25
}

fn default_azimuth() -> f64 {
    25.0
}

fn default_inclination() -> f64 {
    60.0
}

fn default_ray_samples() -> usize {
    256
}

fn build_ray_from_angles(
    box_size_kpc: f64,
    impact_b_frac: f64,
    azimuth_deg: f64,
    inclination_deg: f64,
    num_samples: usize,
) -> RaySpec {
    let phi = azimuth_deg.to_radians();
    let theta = inclination_deg.to_radians();
    let dx = theta.sin() * phi.cos();
    let dy = theta.cos();
    let dz = theta.sin() * phi.sin();

    let (rx, ry, rz) = if dy.abs() > 0.9 {
        (1.0, 0.0, 0.0)
    } else {
        (0.0, 1.0, 0.0)
    };
    let mut px = dy * rz - dz * ry;
    let mut py = dz * rx - dx * rz;
    let mut pz = dx * ry - dy * rx;
    let plen = (px * px + py * py + pz * pz).sqrt().max(1e-9);
    px /= plen;
    py /= plen;
    pz /= plen;

    let half_box = (box_size_kpc * 0.5).max(1e-3);
    let b_kpc = impact_b_frac.clamp(0.0, 1.5) * half_box * 0.85;
    let half_len = half_box * 1.1;

    RaySpec {
        origin_kpc: [
            px * b_kpc - dx * half_len,
            py * b_kpc - dy * half_len,
            pz * b_kpc - dz * half_len,
        ],
        direction: [dx, dy, dz],
        length_kpc: half_len * 2.0,
        num_samples: Some(num_samples.clamp(32, 2048)),
        step_kpc: None,
        redshift: None,
    }
}

async fn try_fetch_remote_hf_bytes(
    state: &AppState,
    scale: Option<&str>,
    rel_path: &str,
) -> Option<Vec<u8>> {
    let scale_slug = scale?.trim().to_ascii_lowercase();
    let proxy_path = format!("{scale_slug}/{rel_path}");
    let (entry, rel, upstream_url) = state.registry.resolve_hf_url(&proxy_path)?;
    let mut stale_fallback: Option<Vec<u8>> = None;
    if let Some(read) = state.cache.read_cached_checked(entry.scale, &rel) {
        match read.status {
            DiskCacheEntryStatus::Fresh => {
                state.inc_disk_cache_hit();
                return Some(read.bytes);
            }
            DiskCacheEntryStatus::Stale => {
                stale_fallback = Some(read.bytes);
            }
        }
    }

    let host = cache::extract_url_host(&upstream_url);
    if !state.circuit_breaker.allow_request(&host) {
        state.inc_circuit_open_skip();
        if let Some(stale) = stale_fallback {
            state.inc_stale_serve();
            return Some(stale);
        }
        return None;
    }

    let resp = match state
        .http_client
        .get(&upstream_url)
        .timeout(Duration::from_secs(4))
        .send()
        .await
    {
        Ok(r) => r,
        Err(_) => {
            state.circuit_breaker.record_failure(&host);
            if let Some(stale) = stale_fallback {
                state.inc_stale_serve();
                return Some(stale);
            }
            return None;
        }
    };
    if !resp.status().is_success() {
        if is_upstream_circuit_failure(resp.status()) {
            state.circuit_breaker.record_failure(&host);
        }
        if let Some(stale) = stale_fallback {
            state.inc_stale_serve();
            return Some(stale);
        }
        return None;
    }
    let bytes = match resp.bytes().await {
        Ok(b) => b,
        Err(_) => {
            state.circuit_breaker.record_failure(&host);
            if let Some(stale) = stale_fallback {
                state.inc_stale_serve();
                return Some(stale);
            }
            return None;
        }
    };
    state.circuit_breaker.record_success(&host);
    state.inc_disk_cache_miss();
    let _ = state.cache.write_cached(entry.scale, &rel, &bytes);
    state.invalidate_stats_cache();
    Some(bytes.to_vec())
}

async fn execute_spectrum_request(state: AppState, req: SpectrumPostRequest) -> Response {
    let model = match resolve_ionization_model(req.model.as_deref()) {
        Ok(m) => m,
        Err(resp) => return *resp,
    };
    let oid = req
        .object_id
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "cgm-488530".to_string());
    let scale_label = req
        .scale
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "CGM".to_string());
    let suite_label = req
        .suite
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "Atlas".to_string());

    // Optional remote HF spectrum fetch if explicitly requested
    if req.remote_hf.unwrap_or(false) {
        let rel = format!("spectra/{oid}.json");
        if let Some(bytes) = try_fetch_remote_hf_bytes(&state, Some(&scale_label), &rel).await {
            if let Ok(json_val) = serde_json::from_slice::<serde_json::Value>(&bytes) {
                return (StatusCode::OK, Json(json_val)).into_response();
            }
        }
    }

    let (loaded, source) = match resolve_snapshot_for_request(
        &state,
        Some(oid.clone()),
        Some(scale_label.clone()),
        Some(suite_label.clone()),
        req.box_size,
    )
    .await
    {
        Ok(v) => v,
        Err(resp) => return *resp,
    };

    let box_size_kpc = loaded.snapshot.meta.box_size_kpc;
    let ray = req.ray.unwrap_or_else(|| {
        build_ray_from_angles(
            box_size_kpc,
            req.impact_b,
            req.azimuth_deg,
            req.inclination_deg,
            req.num_samples,
        )
    });
    let mut synthesis = req.synthesis.unwrap_or_default();
    // Deterministic noise seed per object so repeated calls are bit-reproducible
    synthesis.noise_seed = GasSnapshot::hash_object_seed(&oid, &scale_label, &suite_label);

    let include_samples = req.include_samples;
    let counters = state.counters.clone();
    let res = tokio::task::spawn_blocking(move || {
        let t_total = std::time::Instant::now();
        let mut rc: RayCastResult = loaded.index.cast_ray(&loaded.snapshot, &ray);
        let z_red = ray.redshift.unwrap_or(loaded.snapshot.meta.redshift);
        apply_ionization_model_to_raycast(&mut rc, z_red, model);
        let t_voigt = std::time::Instant::now();
        let snr = synthesis.snr.unwrap_or(30.0);
        let spectra = attach_kinematics(synthesize_all_16_ions(&rc.samples, &synthesis), snr);
        let spec_refs: Vec<IonSpectrum> = spectra.iter().map(|s| s.spectrum.clone()).collect();
        let kin_refs: Vec<SpectrumKinematics> =
            spectra.iter().map(|s| s.kinematics.clone()).collect();
        let diag = flag_sightline_anomalies(
            &loaded.snapshot,
            &rc.samples,
            &spec_refs,
            Some(&kin_refs),
            ray.redshift,
        );
        let voigt_ms = t_voigt.elapsed().as_secs_f64() * 1000.0;
        let total_ms = t_total.elapsed().as_secs_f64() * 1000.0;

        if let Ok(mut c) = counters.write() {
            c.last_raycast_ms = Some(rc.elapsed_ms);
            c.last_voigt_ms = Some(voigt_ms);
            c.total_raycasts += 1;
        }

        SpectrumApiResponse {
            object_id: oid,
            scale: scale_label,
            suite: suite_label,
            box_size_kpc,
            source,
            model: model.id(),
            model_label: model.label(),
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
            anomalies: diag.anomalies,
            multi_messenger: Some(rc.multi_messenger),
        }
    })
    .await;

    match res {
        Ok(payload) => (StatusCode::OK, Json(payload)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Spectrum worker failed: {e}") })),
        )
            .into_response(),
    }
}

async fn spectrum_get_handler(
    State(state): State<AppState>,
    Query(q): Query<SpectrumQueryRequest>,
) -> Response {
    let mut synth = SynthesisConfig::default();
    if let Some(v) = q.v_min_kms {
        synth.v_min_kms = v;
    }
    if let Some(v) = q.v_max_kms {
        synth.v_max_kms = v;
    }
    if let Some(n) = q.num_pixels {
        synth.num_pixels = n.clamp(64, 4096);
    }
    if let Some(b) = q.b_turb_kms {
        synth.b_turb_kms = b;
    }
    if let Some(r) = q.resolving_power {
        synth.resolving_power = Some(r);
    }
    if let Some(snr) = q.snr {
        synth.snr = Some(snr);
    }
    if let Some(fit) = q.run_voigt_fit {
        synth.run_voigt_fit = fit;
    }

    let req = SpectrumPostRequest {
        object_id: q.object_id,
        scale: q.scale,
        suite: q.suite,
        box_size: q.box_size,
        ray: None,
        impact_b: q.impact_b,
        azimuth_deg: q.azimuth_deg,
        inclination_deg: q.inclination_deg,
        num_samples: q.num_samples,
        synthesis: Some(synth),
        include_samples: q.include_samples,
        remote_hf: q.remote_hf,
        model: q.model,
    };
    execute_spectrum_request(state, req).await
}

async fn spectrum_post_handler(
    State(state): State<AppState>,
    Query(q): Query<RayCastQuery>,
    Json(mut req): Json<SpectrumPostRequest>,
) -> Response {
    if q.model.is_some() {
        req.model = q.model;
    }
    execute_spectrum_request(state, req).await
}

#[derive(Debug, Deserialize)]
pub struct VolumeApiRequest {
    #[serde(default)]
    pub center_kpc: [f64; 3],
    #[serde(default)]
    pub half_width_kpc: Option<f64>,
    #[serde(default = "default_resolution")]
    pub resolution: usize,
    /// Field name: `nH`, `T`, `Z`, `vx`, `vy`, `vz`, `Pth`, `K`, `EM`, `tcool`, `Mach`, `SB_Ha_6563`, etc.
    #[serde(default = "default_field")]
    pub field: String,
    pub redshift: Option<f64>,
    /// Output encoding: `"f32"` (default raw binary LE f32), `"u8"` (quantized 8-bit binary), or `"json"` (metadata only).
    #[serde(default = "default_format")]
    pub encoding: String,
    /// Optional catalog object parameters for deterministic per-object 3D volumes.
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub box_size: Option<f64>,
    #[serde(default)]
    pub remote_hf: Option<bool>,
    /// Auto-stretch mode: `manifest` | `minmax` | `zscale` | `asinh` | `percentile`.
    #[serde(default)]
    pub stretch: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct VolumeQueryRequest {
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub box_size: Option<f64>,
    #[serde(default = "default_field")]
    pub field: String,
    #[serde(default = "default_query_resolution")]
    pub resolution: usize,
    #[serde(default)]
    pub cx: f64,
    #[serde(default)]
    pub cy: f64,
    #[serde(default)]
    pub cz: f64,
    #[serde(default)]
    pub half_width_kpc: Option<f64>,
    #[serde(default)]
    pub redshift: Option<f64>,
    #[serde(default = "default_format")]
    pub encoding: String,
    #[serde(default)]
    pub remote_hf: Option<bool>,
    #[serde(default)]
    pub stretch: Option<String>,
}

fn default_resolution() -> usize {
    128
}

fn default_query_resolution() -> usize {
    64
}

fn default_field() -> String {
    "nH".into()
}

fn default_format() -> String {
    "f32".into()
}

async fn execute_volume_request(state: AppState, req: VolumeApiRequest) -> Response {
    let Some(field) = VolumeField::from_name(&req.field) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!("Unknown volume field '{}'. Supported: nH, T, Z, vx, vy, vz, Pth, K, EM, tcool, Mach, SB_<line_id> (e.g. SB_Ha_6563, SB_OVII_21.6, SB_FeXXV_1.85)", req.field)
            })),
        )
            .into_response();
    };

    // Optional remote HF volume fetch when explicitly requested
    if req.remote_hf.unwrap_or(false) {
        if let Some(oid) = req.object_id.as_deref().filter(|s| !s.trim().is_empty()) {
            let rel = format!("volumes/{oid}_{}.bin", req.field);
            if let Some(bytes) =
                try_fetch_remote_hf_bytes(&state, req.scale.as_deref(), &rel).await
            {
                let mut headers = HeaderMap::new();
                headers.insert(
                    header::CONTENT_TYPE,
                    HeaderValue::from_static("application/octet-stream"),
                );
                headers.insert("x-cgs-source", HeaderValue::from_static("hf-remote"));
                return (StatusCode::OK, headers, bytes).into_response();
            }
        }
    }

    let object_id_tag = req.object_id.clone();
    let scale_tag = req.scale.clone();

    let (loaded, source) = match resolve_snapshot_for_request(
        &state,
        req.object_id,
        req.scale,
        req.suite,
        req.box_size,
    )
    .await
    {
        Ok(v) => v,
        Err(resp) => return *resp,
    };

    let box_size_kpc = loaded.snapshot.meta.box_size_kpc;
    let half_width_kpc = req
        .half_width_kpc
        .filter(|h| h.is_finite() && *h > 0.0)
        .unwrap_or_else(|| (box_size_kpc * 0.5).max(1e-3));

    let vreq = VolumeRequest {
        center_kpc: req.center_kpc,
        half_width_kpc,
        resolution: req.resolution.clamp(8, 256),
        field,
        redshift: req.redshift,
    };
    let encoding = req.encoding.to_ascii_lowercase();
    let stretch_mode = req
        .stretch
        .as_deref()
        .and_then(StretchMode::from_name)
        .unwrap_or(StretchMode::Manifest);
    let counters = state.counters.clone();

    let res = tokio::task::spawn_blocking(move || {
        let cube = voxelize_cube(&loaded.snapshot, &loaded.index, &vreq);
        if let Ok(mut c) = counters.write() {
            c.last_voxelize_ms = Some(cube.elapsed_ms);
            c.total_voxelizations += 1;
        }
        cube
    })
    .await;

    let cube = match res {
        Ok(c) => c,
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("Voxelizer worker failed: {e}") })),
            )
                .into_response()
        }
    };

    let (z1, z2) = compute_stretch_limits(
        &cube.data,
        stretch_mode,
        Some((cube.min_val, cube.max_val)),
    );

    if encoding == "json" {
        let mut headers = HeaderMap::new();
        headers.insert(
            "x-cgs-stretch",
            HeaderValue::from_static(stretch_mode.as_str()),
        );
        let _ = HeaderValue::from_str(&format!("{z1:.6}")).map(|v| headers.insert("x-cgs-z1", v));
        let _ = HeaderValue::from_str(&format!("{z2:.6}")).map(|v| headers.insert("x-cgs-z2", v));
        return (StatusCode::OK, headers, Json(cube)).into_response();
    }

    let mut headers = HeaderMap::new();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/octet-stream"),
    );
    headers.insert(
        "x-cgs-stretch",
        HeaderValue::from_static(stretch_mode.as_str()),
    );
    let _ = HeaderValue::from_str(&format!("{z1:.6}")).map(|v| headers.insert("x-cgs-z1", v));
    let _ = HeaderValue::from_str(&format!("{z2:.6}")).map(|v| headers.insert("x-cgs-z2", v));
    let _ = HeaderValue::from_str(&cube.resolution.to_string())
        .map(|v| headers.insert("x-cgs-resolution", v));
    let _ = HeaderValue::from_str(&cube.min_val.to_string())
        .map(|v| headers.insert("x-cgs-min", v));
    let _ = HeaderValue::from_str(&cube.max_val.to_string())
        .map(|v| headers.insert("x-cgs-max", v));
    let _ = HeaderValue::from_str(&cube.units).map(|v| headers.insert("x-cgs-units", v));
    let _ = HeaderValue::from_str(&format!("{:.3}", cube.elapsed_ms))
        .map(|v| headers.insert("x-cgs-elapsed-ms", v));
    let _ = HeaderValue::from_str(&cube.active_cells_used.to_string())
        .map(|v| headers.insert("x-cgs-active-cells", v));
    let _ = HeaderValue::from_str(&source).map(|v| headers.insert("x-cgs-source", v));
    let _ = HeaderValue::from_str(&format!("{box_size_kpc:.6}"))
        .map(|v| headers.insert("x-cgs-box-size-kpc", v));
    if let Some(oid) = object_id_tag.as_deref().filter(|s| !s.trim().is_empty()) {
        let _ = HeaderValue::from_str(oid).map(|v| headers.insert("x-cgs-object-id", v));
    }
    if let Some(sc) = scale_tag.as_deref().filter(|s| !s.trim().is_empty()) {
        let _ = HeaderValue::from_str(sc).map(|v| headers.insert("x-cgs-scale", v));
    }
    if let Some(spec) = cube.field.emission_line_spec() {
        let _ = HeaderValue::from_str(spec.id).map(|v| headers.insert("x-cgs-line-id", v));
        let _ = HeaderValue::from_str(&spec.sb_min.to_string())
            .map(|v| headers.insert("x-cgs-sb-min", v));
        let _ = HeaderValue::from_str(&spec.sb_max.to_string())
            .map(|v| headers.insert("x-cgs-sb-max", v));
    }

    let body = if encoding == "u8" {
        headers.insert("x-cgs-dtype", HeaderValue::from_static("u8"));
        if stretch_mode == StretchMode::Manifest {
            cube.to_u8_quantized()
        } else {
            let (qbytes, _, _) = cube.to_u8_stretched(stretch_mode, Some((z1, z2)));
            qbytes
        }
    } else {
        headers.insert("x-cgs-dtype", HeaderValue::from_static("f32"));
        cube.to_f32_le_bytes()
    };

    (StatusCode::OK, headers, body).into_response()
}

async fn volume_voxelize_handler(
    State(state): State<AppState>,
    Json(req): Json<VolumeApiRequest>,
) -> Response {
    execute_volume_request(state, req).await
}

async fn volume_post_handler(
    State(state): State<AppState>,
    Json(req): Json<VolumeApiRequest>,
) -> Response {
    execute_volume_request(state, req).await
}

async fn volume_get_handler(
    State(state): State<AppState>,
    Query(q): Query<VolumeQueryRequest>,
) -> Response {
    let oid = q
        .object_id
        .filter(|s| !s.trim().is_empty())
        .or_else(|| Some("cgm-488530".to_string()));
    let req = VolumeApiRequest {
        center_kpc: [q.cx, q.cy, q.cz],
        half_width_kpc: q.half_width_kpc,
        resolution: q.resolution,
        field: q.field,
        redshift: q.redshift,
        encoding: q.encoding,
        object_id: oid,
        scale: q.scale,
        suite: q.suite,
        box_size: q.box_size,
        remote_hf: q.remote_hf,
        stretch: q.stretch,
    };
    execute_volume_request(state, req).await
}

#[derive(Debug, Deserialize)]
pub struct VolumeCompareRequest {
    #[serde(default = "default_field")]
    pub field_a: String,
    #[serde(default)]
    pub field_b: Option<String>,
    #[serde(default)]
    pub object_id_a: Option<String>,
    #[serde(default)]
    pub scale_a: Option<String>,
    #[serde(default)]
    pub suite_a: Option<String>,
    #[serde(default)]
    pub box_size_a: Option<f64>,
    #[serde(default)]
    pub object_id_b: Option<String>,
    #[serde(default)]
    pub scale_b: Option<String>,
    #[serde(default)]
    pub suite_b: Option<String>,
    #[serde(default)]
    pub box_size_b: Option<f64>,
    #[serde(default)]
    pub center_kpc: [f64; 3],
    #[serde(default)]
    pub half_width_kpc: Option<f64>,
    #[serde(default = "default_compare_resolution")]
    pub resolution: usize,
    #[serde(default)]
    pub redshift: Option<f64>,
    #[serde(default)]
    pub mode: Option<String>,
    #[serde(default)]
    pub stretch: Option<String>,
    #[serde(default = "default_compare_encoding")]
    pub encoding: String,
    #[serde(default)]
    pub include_quantized: bool,
    #[serde(default)]
    pub compute_shift_2d: bool,
}

fn default_compare_resolution() -> usize {
    32
}

fn default_compare_encoding() -> String {
    "json".into()
}

#[derive(Debug, Serialize)]
pub struct VolumeCompareResponse {
    pub mode: String,
    pub stretch: String,
    pub field_a: String,
    pub field_b: String,
    pub units_a: String,
    pub units_b: String,
    pub same_units: bool,
    pub resolution: usize,
    pub lo_shared: f32,
    pub hi_shared: f32,
    pub lo_a: f32,
    pub hi_a: f32,
    pub lo_b: f32,
    pub hi_b: f32,
    pub delta_min: f32,
    pub delta_max: f32,
    pub delta_abs_max: f32,
    pub delta_median: f32,
    pub delta_mad: f32,
    pub sigma_mad: f32,
    pub overlap_voxels: usize,
    pub non_overlap_voxels: usize,
    pub empty_both_voxels: usize,
    pub elapsed_ms: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shift_2d: Option<SubpixelShift2D>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quantized_a_b64: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quantized_b_b64: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quantized_delta_b64: Option<String>,
}

fn project_z_mean_2d(cube: &[f32], n: usize) -> Vec<f32> {
    let mut out = vec![f32::NAN; n * n];
    for iy in 0..n {
        for ix in 0..n {
            let mut sum = 0.0_f64;
            let mut cnt = 0usize;
            for iz in 0..n {
                let v = cube[ix + n * (iy + n * iz)];
                if v.is_finite() {
                    sum += v as f64;
                    cnt += 1;
                }
            }
            if cnt > 0 {
                out[iy * n + ix] = (sum / (cnt as f64)) as f32;
            }
        }
    }
    out
}

async fn volume_compare_handler(
    State(state): State<AppState>,
    Json(req): Json<VolumeCompareRequest>,
) -> Response {
    let t0 = Instant::now();
    let Some(field_a) = VolumeField::from_name(&req.field_a) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": format!("Unknown field_a '{}'", req.field_a) })),
        )
            .into_response();
    };
    let field_b_raw = req.field_b.as_deref().unwrap_or(&req.field_a);
    let Some(field_b) = VolumeField::from_name(field_b_raw) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": format!("Unknown field_b '{field_b_raw}'") })),
        )
            .into_response();
    };
    let mode = req
        .mode
        .as_deref()
        .and_then(CompareMode::from_name)
        .unwrap_or(CompareMode::Diff);
    let stretch = req
        .stretch
        .as_deref()
        .and_then(StretchMode::from_name)
        .unwrap_or(StretchMode::ZScale);

    let (loaded_a, _) = match resolve_snapshot_or_default(
        &state,
        req.object_id_a,
        req.scale_a,
        req.suite_a,
        req.box_size_a,
    )
    .await
    {
        Ok(v) => v,
        Err(resp) => return *resp,
    };

    let loaded_b = if req
        .object_id_b
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .is_some()
    {
        match resolve_snapshot_for_request(
            &state,
            req.object_id_b,
            req.scale_b,
            req.suite_b,
            req.box_size_b,
        )
        .await
        {
            Ok((snap, _)) => snap,
            Err(resp) => return *resp,
        }
    } else {
        Arc::clone(&loaded_a)
    };

    let resolution = req.resolution.clamp(8, 128);
    let half_width_kpc = req
        .half_width_kpc
        .filter(|h| h.is_finite() && *h > 0.0)
        .unwrap_or_else(|| (loaded_a.snapshot.meta.box_size_kpc * 0.5).max(1e-3));
    let center_kpc = req.center_kpc;
    let redshift = req.redshift;
    let encoding = req.encoding.to_ascii_lowercase();
    let include_quantized = req.include_quantized;
    let compute_shift_2d = req.compute_shift_2d;

    let res = tokio::task::spawn_blocking(move || {
        let req_a = VolumeRequest {
            center_kpc,
            half_width_kpc,
            resolution,
            field: field_a,
            redshift,
        };
        let req_b = VolumeRequest {
            center_kpc,
            half_width_kpc,
            resolution,
            field: field_b,
            redshift,
        };
        let cube_a = voxelize_cube_raw(&loaded_a.snapshot, &loaded_a.index, &req_a);
        let cube_b = voxelize_cube_raw(&loaded_b.snapshot, &loaded_b.index, &req_b);
        let unit_a = CompareUnitFamily::from_volume_field(field_a);
        let unit_b = CompareUnitFamily::from_volume_field(field_b);
        let cmp = compare_cubes_with_units(
            &cube_a.data,
            &cube_b.data,
            resolution,
            mode,
            stretch,
            unit_a,
            unit_b,
        )?;
        let shift_2d = if compute_shift_2d {
            let proj_a = project_z_mean_2d(&cube_a.data, resolution);
            let proj_b = project_z_mean_2d(&cube_b.data, resolution);
            estimate_subpixel_shift_2d(&proj_a, &proj_b, resolution, resolution).ok()
        } else {
            None
        };
        Ok::<_, String>((cmp, shift_2d))
    })
    .await;

    let (cmp, shift_2d) = match res {
        Ok(Ok(v)) => v,
        Ok(Err(msg)) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response()
        }
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("Compare worker failed: {e}") })),
            )
                .into_response()
        }
    };

    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
    let mut headers = HeaderMap::new();
    headers.insert(
        "x-cgs-compare-mode",
        HeaderValue::from_static(cmp.mode.as_str()),
    );
    headers.insert(
        "x-cgs-stretch",
        HeaderValue::from_static(cmp.stretch.as_str()),
    );
    headers.insert(
        "x-cgs-same-units",
        HeaderValue::from_static(if cmp.same_units { "true" } else { "false" }),
    );
    let _ = HeaderValue::from_str(&format!("{:.6}", cmp.lo_shared))
        .map(|v| headers.insert("x-cgs-z1", v));
    let _ = HeaderValue::from_str(&format!("{:.6}", cmp.hi_shared))
        .map(|v| headers.insert("x-cgs-z2", v));
    let _ = HeaderValue::from_str(&format!("{:.6}", cmp.delta_min))
        .map(|v| headers.insert("x-cgs-delta-min", v));
    let _ = HeaderValue::from_str(&format!("{:.6}", cmp.delta_max))
        .map(|v| headers.insert("x-cgs-delta-max", v));
    let _ = HeaderValue::from_str(&format!("{:.6}", cmp.sigma_mad))
        .map(|v| headers.insert("x-cgs-sigma-mad", v));

    if encoding == "u8" {
        headers.insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/octet-stream"),
        );
        headers.insert("x-cgs-dtype", HeaderValue::from_static("u8"));
        return (StatusCode::OK, headers, cmp.quantized_delta).into_response();
    }
    if encoding == "f32" {
        headers.insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/octet-stream"),
        );
        headers.insert("x-cgs-dtype", HeaderValue::from_static("f32"));
        return (StatusCode::OK, headers, cmp.to_f32_le_bytes()).into_response();
    }

    let payload = VolumeCompareResponse {
        mode: cmp.mode.as_str().to_string(),
        stretch: cmp.stretch.as_str().to_string(),
        field_a: field_a.canonical_name(),
        field_b: field_b.canonical_name(),
        units_a: field_a.units().to_string(),
        units_b: field_b.units().to_string(),
        same_units: cmp.same_units,
        resolution: cmp.resolution,
        lo_shared: cmp.lo_shared,
        hi_shared: cmp.hi_shared,
        lo_a: cmp.lo_a,
        hi_a: cmp.hi_a,
        lo_b: cmp.lo_b,
        hi_b: cmp.hi_b,
        delta_min: cmp.delta_min,
        delta_max: cmp.delta_max,
        delta_abs_max: cmp.delta_abs_max,
        delta_median: cmp.delta_median,
        delta_mad: cmp.delta_mad,
        sigma_mad: cmp.sigma_mad,
        overlap_voxels: cmp.overlap_voxels,
        non_overlap_voxels: cmp.non_overlap_voxels,
        empty_both_voxels: cmp.empty_both_voxels,
        elapsed_ms,
        shift_2d,
        quantized_a_b64: if include_quantized {
            Some(encode_base64(&cmp.quantized_a))
        } else {
            None
        },
        quantized_b_b64: if include_quantized {
            Some(encode_base64(&cmp.quantized_b))
        } else {
            None
        },
        quantized_delta_b64: if include_quantized {
            Some(encode_base64(&cmp.quantized_delta))
        } else {
            None
        },
    };
    (StatusCode::OK, headers, Json(payload)).into_response()
}

#[derive(Debug, Deserialize)]
pub struct MultilevelVolumeApiRequest {
    #[serde(default)]
    pub center_kpc: [f64; 3],
    #[serde(default)]
    pub half_width_kpc: Option<f64>,
    #[serde(default = "default_resolution")]
    pub resolution: usize,
    /// Field name: `nH`, `T`, `Z`, `Pth`, `K`, `EM`, `tcool`, `Mach`, `HI`..`OVIII`, `SB_<line_id>`, or `stars_gri`.
    #[serde(default = "default_field")]
    pub field: String,
    #[serde(default)]
    pub redshift: Option<f64>,
    /// Output encoding: `"u8"` / `"raymarch"` (default binary `[L0|L1|L2]`) or `"json"` (metadata only).
    #[serde(default = "default_multilevel_encoding")]
    pub encoding: String,
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub box_size: Option<f64>,
    #[serde(default)]
    pub stretch: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct MultilevelVolumeQueryRequest {
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub box_size: Option<f64>,
    #[serde(default = "default_field")]
    pub field: String,
    #[serde(default = "default_resolution")]
    pub resolution: usize,
    #[serde(default)]
    pub cx: f64,
    #[serde(default)]
    pub cy: f64,
    #[serde(default)]
    pub cz: f64,
    #[serde(default)]
    pub half_width_kpc: Option<f64>,
    #[serde(default)]
    pub redshift: Option<f64>,
    #[serde(default = "default_multilevel_encoding")]
    pub encoding: String,
    #[serde(default)]
    pub stretch: Option<String>,
}

fn default_multilevel_encoding() -> String {
    "u8".into()
}

async fn execute_multilevel_volume_request(
    state: AppState,
    req: MultilevelVolumeApiRequest,
) -> Response {
    let Some(field) = VolumeField::from_name(&req.field) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!("Unknown multilevel volume field '{}'. Supported: nH, T, Z, Pth, K, EM, tcool, Mach, HI..FeXVII, SB_<line_id>, stars_gri", req.field)
            })),
        )
            .into_response();
    };

    let object_id_tag = req.object_id.clone();
    let scale_tag = req.scale.clone();

    let (loaded, source) = match resolve_snapshot_for_request(
        &state,
        req.object_id,
        req.scale,
        req.suite,
        req.box_size,
    )
    .await
    {
        Ok(v) => v,
        Err(resp) => return *resp,
    };

    let box_size_kpc = loaded.snapshot.meta.box_size_kpc;
    let half_width_kpc = req
        .half_width_kpc
        .filter(|h| h.is_finite() && *h > 0.0)
        .unwrap_or_else(|| (box_size_kpc * 0.5).max(1e-3));

    let ml_req = MultilevelVolumeRequest {
        center_kpc: req.center_kpc,
        half_width_kpc,
        resolution: req.resolution.clamp(16, 256),
        field,
        redshift: req.redshift,
    };
    let encoding = req.encoding.to_ascii_lowercase();
    let stretch_mode = req
        .stretch
        .as_deref()
        .and_then(StretchMode::from_name)
        .unwrap_or(StretchMode::Manifest);
    let counters = state.counters.clone();

    let res = tokio::task::spawn_blocking(move || {
        let mv = voxelize_multilevel_with_stretch(
            &loaded.snapshot,
            &loaded.index,
            &ml_req,
            None,
            None,
            stretch_mode,
        );
        if let Ok(mut c) = counters.write() {
            c.last_voxelize_ms = Some(mv.elapsed_ms);
            c.total_voxelizations += 1;
        }
        mv
    })
    .await;

    let mv = match res {
        Ok(m) => m,
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("Multilevel voxelizer worker failed: {e}") })),
            )
                .into_response()
        }
    };

    if encoding == "json" {
        let mut headers = HeaderMap::new();
        headers.insert(
            "x-cgs-stretch",
            HeaderValue::from_static(stretch_mode.as_str()),
        );
        let _ =
            HeaderValue::from_str(&format!("{:.6}", mv.lo)).map(|v| headers.insert("x-cgs-z1", v));
        let _ =
            HeaderValue::from_str(&format!("{:.6}", mv.hi)).map(|v| headers.insert("x-cgs-z2", v));
        return (StatusCode::OK, headers, Json(mv)).into_response();
    }

    let mut headers = HeaderMap::new();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/octet-stream"),
    );
    headers.insert(
        "x-cgs-stretch",
        HeaderValue::from_static(stretch_mode.as_str()),
    );
    let _ = HeaderValue::from_str(&format!("{:.6}", mv.lo)).map(|v| headers.insert("x-cgs-z1", v));
    let _ = HeaderValue::from_str(&format!("{:.6}", mv.hi)).map(|v| headers.insert("x-cgs-z2", v));
    let (format_tag, dtype_tag) = if mv.channels == 4 {
        ("raymarch-multilevel-rgba8", "rgba8")
    } else {
        ("raymarch-multilevel-u8", "u8")
    };
    headers.insert("x-cgs-format", HeaderValue::from_static(format_tag));
    headers.insert("x-cgs-dtype", HeaderValue::from_static(dtype_tag));
    headers.insert(
        "x-cgs-quantization",
        HeaderValue::from_static("0=empty,1..255=log10[lo,hi]"),
    );
    let _ = HeaderValue::from_str(&mv.channels.to_string())
        .map(|v| headers.insert("x-cgs-channels", v));
    let _ = HeaderValue::from_str(&mv.levels.len().to_string())
        .map(|v| headers.insert("x-cgs-levels", v));
    let _ = HeaderValue::from_str(&mv.resolution.to_string())
        .map(|v| headers.insert("x-cgs-resolution", v));
    let _ = HeaderValue::from_str(&format!("{:.6}", mv.lo))
        .map(|v| headers.insert("x-cgs-lo", v));
    let _ = HeaderValue::from_str(&format!("{:.6}", mv.hi))
        .map(|v| headers.insert("x-cgs-hi", v));
    let _ = HeaderValue::from_str(&mv.field_name).map(|v| headers.insert("x-cgs-field", v));
    let _ = HeaderValue::from_str(&mv.units).map(|v| headers.insert("x-cgs-units", v));
    let _ = HeaderValue::from_str(&format!("{:.3}", mv.elapsed_ms))
        .map(|v| headers.insert("x-cgs-elapsed-ms", v));
    let _ = HeaderValue::from_str(&source).map(|v| headers.insert("x-cgs-source", v));
    let _ = HeaderValue::from_str(&format!("{box_size_kpc:.6}"))
        .map(|v| headers.insert("x-cgs-box-size-kpc", v));

    let half_widths_str = mv
        .levels
        .iter()
        .map(|l| format!("{:.6}", l.half_width_kpc))
        .collect::<Vec<_>>()
        .join(",");
    let _ = HeaderValue::from_str(&half_widths_str)
        .map(|v| headers.insert("x-cgs-half-widths-kpc", v));

    let level_ranges_str = mv
        .levels
        .iter()
        .map(|l| format!("{:.6},{:.6}", l.lo, l.hi))
        .collect::<Vec<_>>()
        .join(";");
    let _ = HeaderValue::from_str(&level_ranges_str)
        .map(|v| headers.insert("x-cgs-level-ranges", v));

    let active_cells_str = mv
        .levels
        .iter()
        .map(|l| l.active_cells_used.to_string())
        .collect::<Vec<_>>()
        .join(",");
    let _ = HeaderValue::from_str(&active_cells_str)
        .map(|v| headers.insert("x-cgs-active-cells", v));

    if let Some(oid) = object_id_tag.as_deref().filter(|s| !s.trim().is_empty()) {
        let _ = HeaderValue::from_str(oid).map(|v| headers.insert("x-cgs-object-id", v));
    }
    if let Some(sc) = scale_tag.as_deref().filter(|s| !s.trim().is_empty()) {
        let _ = HeaderValue::from_str(sc).map(|v| headers.insert("x-cgs-scale", v));
    }
    if let Some(spec) = mv.field.emission_line_spec() {
        let _ = HeaderValue::from_str(spec.id).map(|v| headers.insert("x-cgs-line-id", v));
        let _ = HeaderValue::from_str(&spec.sb_min.to_string())
            .map(|v| headers.insert("x-cgs-sb-min", v));
        let _ = HeaderValue::from_str(&spec.sb_max.to_string())
            .map(|v| headers.insert("x-cgs-sb-max", v));
    }

    let body = mv.to_concatenated_bytes();
    (StatusCode::OK, headers, body).into_response()
}

async fn volume_multilevel_post_handler(
    State(state): State<AppState>,
    Json(req): Json<MultilevelVolumeApiRequest>,
) -> Response {
    execute_multilevel_volume_request(state, req).await
}

async fn volume_multilevel_get_handler(
    State(state): State<AppState>,
    Query(q): Query<MultilevelVolumeQueryRequest>,
) -> Response {
    let has_loaded = state.loaded.read().ok().and_then(|g| g.as_ref().map(|_| ())).is_some();
    let oid = q
        .object_id
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            if has_loaded {
                None
            } else {
                Some("cgm-488530".to_string())
            }
        });
    let req = MultilevelVolumeApiRequest {
        center_kpc: [q.cx, q.cy, q.cz],
        half_width_kpc: q.half_width_kpc,
        resolution: q.resolution,
        field: q.field,
        redshift: q.redshift,
        encoding: q.encoding,
        object_id: oid,
        scale: q.scale,
        suite: q.suite,
        box_size: q.box_size,
        stretch: q.stretch,
    };
    execute_multilevel_volume_request(state, req).await
}

const BASE64_TABLE: &[u8; 64] =
    b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// Zero-dependency RFC 4648 standard Base64 encoder for lossless `f32`/`u8` plane payloads.
fn encode_base64(input: &[u8]) -> String {
    if input.is_empty() {
        return String::new();
    }
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    let (chunks, rem) = input.as_chunks::<3>();
    for chunk in chunks {
        let n = ((chunk[0] as u32) << 16) | ((chunk[1] as u32) << 8) | (chunk[2] as u32);
        out.push(BASE64_TABLE[((n >> 18) & 0x3f) as usize] as char);
        out.push(BASE64_TABLE[((n >> 12) & 0x3f) as usize] as char);
        out.push(BASE64_TABLE[((n >> 6) & 0x3f) as usize] as char);
        out.push(BASE64_TABLE[(n & 0x3f) as usize] as char);
    }
    match rem.len() {
        1 => {
            let n = (rem[0] as u32) << 16;
            out.push(BASE64_TABLE[((n >> 18) & 0x3f) as usize] as char);
            out.push(BASE64_TABLE[((n >> 12) & 0x3f) as usize] as char);
            out.push('=');
            out.push('=');
        }
        2 => {
            let n = ((rem[0] as u32) << 16) | ((rem[1] as u32) << 8);
            out.push(BASE64_TABLE[((n >> 18) & 0x3f) as usize] as char);
            out.push(BASE64_TABLE[((n >> 12) & 0x3f) as usize] as char);
            out.push(BASE64_TABLE[((n >> 6) & 0x3f) as usize] as char);
            out.push('=');
        }
        _ => {}
    }
    out
}

/// Cached synthetic CGM Voronoi benchmark snapshot for instant `demo_voronoi: true` rendering
/// even before any local simulation file is loaded.
fn demo_voronoi_benchmark_snapshot() -> Arc<LoadedSnapshot> {
    static DEMO_SNAP: OnceLock<Arc<LoadedSnapshot>> = OnceLock::new();
    Arc::clone(DEMO_SNAP.get_or_init(|| {
        let snapshot = GasSnapshot::generate_synthetic_cgm(2048, 180_072);
        let index = SpatialIndex::build(&snapshot);
        Arc::new(LoadedSnapshot {
            snapshot,
            index,
            source: "demo-voronoi-cgm".to_string(),
        })
    }))
}

fn demo_voronoi_origin_index() -> Arc<LocalVoronoiIndex> {
    static DEMO_IDX: OnceLock<Arc<LocalVoronoiIndex>> = OnceLock::new();
    Arc::clone(DEMO_IDX.get_or_init(|| {
        let snap = demo_voronoi_benchmark_snapshot();
        Arc::new(LocalVoronoiIndex::build(&snap.snapshot, [0.0, 0.0, 0.0], None))
    }))
}

fn default_superres_eye() -> [f64; 3] {
    [0.0, 0.0, 350.0]
}

fn default_superres_up() -> [f64; 3] {
    [0.0, 1.0, 0.0]
}

fn default_superres_fov_deg() -> f64 {
    45.0
}

fn default_superres_ortho_half_height() -> f64 {
    220.0
}

fn default_superres_width() -> usize {
    256
}

fn default_superres_height() -> usize {
    256
}

fn default_superres_stride() -> usize {
    1
}

fn default_one_f64() -> f64 {
    1.0
}

fn default_clipmap_half_size_kpc() -> f64 {
    60.0
}

fn default_clipmap_dim() -> usize {
    64
}

fn vec3_is_finite(v: [f64; 3]) -> bool {
    v[0].is_finite() && v[1].is_finite() && v[2].is_finite()
}

/// Request payload for `POST /api/local-viz/superres`.
#[derive(Debug, Deserialize)]
pub struct LocalVizSuperresRequest {
    #[serde(default = "default_superres_eye", alias = "camera_pos")]
    pub eye_kpc: [f64; 3],
    #[serde(default, alias = "camera_target")]
    pub target_kpc: [f64; 3],
    #[serde(default = "default_superres_up", alias = "camera_up")]
    pub up: [f64; 3],
    #[serde(default = "default_superres_fov_deg")]
    pub fov_deg: f64,
    #[serde(default)]
    pub ortho: bool,
    #[serde(default = "default_superres_ortho_half_height")]
    pub ortho_half_height_kpc: f64,
    #[serde(default = "default_superres_width")]
    pub width: usize,
    #[serde(default = "default_superres_height")]
    pub height: usize,
    #[serde(default = "default_superres_stride")]
    pub stride: usize,
    #[serde(default)]
    pub depth_start_frac: f64,
    #[serde(default = "default_one_f64")]
    pub depth_end_frac: f64,
    #[serde(default = "default_field")]
    pub field: String,
    /// Optional render mode hint (`"projection"` or `"slice"`).
    #[serde(default)]
    pub mode: Option<String>,
    /// If `true`, renders a synthetic Voronoi benchmark halo even when no local snapshot is loaded.
    #[serde(default)]
    pub demo_voronoi: bool,
    /// Optional half-extent [kpc] around `target_kpc` for local Voronoi frustum culling.
    #[serde(default)]
    pub half_extent_kpc: Option<f64>,
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub box_size: Option<f64>,
}

/// Compact JSON response for `POST /api/local-viz/superres` with base64 little-endian `f32` plane.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalVizSuperresResponse {
    pub width: usize,
    pub height: usize,
    pub stride: usize,
    pub vmin: f32,
    pub vmax: f32,
    pub sigma_clip_vmin: f32,
    pub sigma_clip_vmax: f32,
    pub cells_visited: u64,
    pub elapsed_ms: f64,
    pub seq: u64,
    pub field: String,
    pub values_b64: String,
}

/// `POST /api/local-viz/superres`: Native Rust Voronoi super-resolution frame renderer.
///
/// Atomically increments `AppState::superres_seq` so any superseded in-flight render
/// aborts within `< 5 ms` via `render_voronoi_frame`'s atomic cancellation token, and
/// executes all KD-tree / raytracing work on `tokio::task::spawn_blocking`.
async fn local_viz_superres_handler(
    State(state): State<AppState>,
    Json(req): Json<LocalVizSuperresRequest>,
) -> Response {
    let t_req = Instant::now();

    let Some(mut voronoi_field) = VoronoiField::from_name(&req.field) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!(
                    "Unknown Voronoi field '{}'. Supported: nH, T, Z, slice_nH, slice_T, Bmag, PlasmaBeta, ComptonY, Ksz, H2, SFR",
                    req.field
                )
            })),
        )
            .into_response();
    };
    if req
        .mode
        .as_deref()
        .is_some_and(|m| m.eq_ignore_ascii_case("slice"))
    {
        voronoi_field = match voronoi_field {
            VoronoiField::ColumnDensityNh => VoronoiField::SliceDensity,
            VoronoiField::MassWeightedTemp => VoronoiField::SliceTemp,
            other => other,
        };
    }

    if !vec3_is_finite(req.eye_kpc)
        || !vec3_is_finite(req.target_kpc)
        || !vec3_is_finite(req.up)
        || !req.fov_deg.is_finite()
        || !req.ortho_half_height_kpc.is_finite()
        || !req.depth_start_frac.is_finite()
        || !req.depth_end_frac.is_finite()
    {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "Camera parameters must all be finite numbers"
            })),
        )
            .into_response();
    }

    let seq = state.next_superres_seq();
    let cancel_token = Arc::clone(&state.superres_seq);

    let has_object_id = req
        .object_id
        .as_deref()
        .map(str::trim)
        .is_some_and(|s| !s.is_empty());

    let loaded = if req.demo_voronoi {
        match tokio::task::spawn_blocking(demo_voronoi_benchmark_snapshot).await {
            Ok(snap) => snap,
            Err(e) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(serde_json::json!({
                        "error": format!("Demo Voronoi snapshot worker failed: {e}")
                    })),
                )
                    .into_response();
            }
        }
    } else if has_object_id {
        match resolve_snapshot_for_request(
            &state,
            req.object_id,
            req.scale,
            req.suite,
            req.box_size,
        )
        .await
        {
            Ok((snap, _)) => snap,
            Err(resp) => return *resp,
        }
    } else if let Some(existing) = state.loaded.read().ok().and_then(|g| g.clone()) {
        existing
    } else {
        return (
            StatusCode::PRECONDITION_FAILED,
            Json(serde_json::json!({
                "error": "No snapshot loaded. Call POST /api/snapshot/open first, pass object_id, or set demo_voronoi: true."
            })),
        )
            .into_response();
    };

    let width = req.width.clamp(1, 2048);
    let height = req.height.clamp(1, 2048);
    let stride = req.stride.clamp(1, 16);
    let depth_start = req.depth_start_frac.clamp(0.0, 1.0);
    let depth_end = req.depth_end_frac.clamp(depth_start, 1.0);
    let half_extent = req.half_extent_kpc.filter(|h| h.is_finite() && *h > 0.0);

    let cam = VoronoiCamera {
        eye_kpc: req.eye_kpc,
        target_kpc: req.target_kpc,
        up: req.up,
        fov_deg: req.fov_deg.clamp(1.0, 175.0),
        ortho: req.ortho,
        ortho_half_height_kpc: req.ortho_half_height_kpc.max(1e-6),
        width,
        height,
        depth_start_frac: depth_start,
        depth_end_frac: depth_end,
        field: voronoi_field,
    };

    let is_demo_origin = req.demo_voronoi
        && half_extent.is_none()
        && cam.target_kpc[0].abs() < 1e-6
        && cam.target_kpc[1].abs() < 1e-6
        && cam.target_kpc[2].abs() < 1e-6;
    let is_active_local = !req.demo_voronoi && !has_object_id;
    let snap_ver = if is_active_local {
        Some(state.current_snapshot_version())
    } else {
        None
    };
    let index_cache = Arc::clone(&state.voronoi_index_cache);
    let cancel_for_worker = Arc::clone(&cancel_token);
    let render_res = tokio::task::spawn_blocking(move || -> Option<LocalVizSuperresResponse> {
        if cancel_for_worker.load(Ordering::Relaxed) > seq {
            return None;
        }
        let cached_idx: Option<Arc<LocalVoronoiIndex>> = if is_demo_origin {
            Some(demo_voronoi_origin_index())
        } else if let Some(ver) = snap_ver {
            index_cache.read().ok().and_then(|guard| {
                guard.as_ref().and_then(|entry| {
                    let same_target = (entry.target_kpc[0] - cam.target_kpc[0]).abs() < 1e-6
                        && (entry.target_kpc[1] - cam.target_kpc[1]).abs() < 1e-6
                        && (entry.target_kpc[2] - cam.target_kpc[2]).abs() < 1e-6;
                    let same_ext = match (entry.half_extent_kpc, half_extent) {
                        (None, None) => true,
                        (Some(a), Some(b)) => (a - b).abs() < 1e-6,
                        _ => false,
                    };
                    if entry.snapshot_version == ver && same_target && same_ext {
                        Some(Arc::clone(&entry.index))
                    } else {
                        None
                    }
                })
            })
        } else {
            None
        };
        let built_idx: Option<Arc<LocalVoronoiIndex>> = if cached_idx.is_none() {
            let idx = Arc::new(LocalVoronoiIndex::build(
                &loaded.snapshot,
                cam.target_kpc,
                half_extent,
            ));
            if let Some(ver) = snap_ver {
                if let Ok(mut guard) = index_cache.write() {
                    *guard = Some(CachedVoronoiIndex {
                        snapshot_version: ver,
                        target_kpc: cam.target_kpc,
                        half_extent_kpc: half_extent,
                        index: Arc::clone(&idx),
                    });
                }
            }
            Some(idx)
        } else {
            None
        };
        let local_index: &LocalVoronoiIndex = cached_idx
            .as_deref()
            .or(built_idx.as_deref())
            .expect("LocalVoronoiIndex initialized");
        if cancel_for_worker.load(Ordering::Relaxed) > seq {
            return None;
        }
        let frame = render_voronoi_frame(
            local_index,
            &loaded.snapshot,
            &cam,
            stride,
            Some(&cancel_for_worker),
            seq,
        )?;

        let raw_bytes = frame.to_f32_le_bytes();
        let values_b64 = encode_base64(&raw_bytes);
        let vmin = if frame.vmin.is_finite() {
            frame.vmin
        } else {
            0.0
        };
        let vmax = if frame.vmax.is_finite() {
            frame.vmax
        } else {
            vmin + 1.0
        };
        let sigma_clip_vmin = if frame.sigma_clip_vmin.is_finite() {
            frame.sigma_clip_vmin
        } else {
            vmin
        };
        let sigma_clip_vmax = if frame.sigma_clip_vmax.is_finite() {
            frame.sigma_clip_vmax
        } else {
            vmax
        };

        Some(LocalVizSuperresResponse {
            width: frame.width,
            height: frame.height,
            stride: frame.stride,
            vmin,
            vmax,
            sigma_clip_vmin,
            sigma_clip_vmax,
            cells_visited: frame.cells_visited,
            elapsed_ms: frame.elapsed_ms,
            seq,
            field: frame.field.canonical_name().to_string(),
            values_b64,
        })
    })
    .await;

    match render_res {
        Ok(Some(payload)) => {
            let mut headers = HeaderMap::new();
            headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            let _ = HeaderValue::from_str(&payload.width.to_string())
                .map(|v| headers.insert("x-cgs-width", v));
            let _ = HeaderValue::from_str(&payload.height.to_string())
                .map(|v| headers.insert("x-cgs-height", v));
            let _ = HeaderValue::from_str(&payload.stride.to_string())
                .map(|v| headers.insert("x-cgs-stride", v));
            let _ = HeaderValue::from_str(&format!("{:.3}", payload.elapsed_ms))
                .map(|v| headers.insert("x-cgs-elapsed-ms", v));
            let _ = HeaderValue::from_str(&payload.vmin.to_string())
                .map(|v| headers.insert("x-cgs-min", v));
            let _ = HeaderValue::from_str(&payload.vmax.to_string())
                .map(|v| headers.insert("x-cgs-max", v));
            let _ = HeaderValue::from_str(&payload.seq.to_string())
                .map(|v| headers.insert("x-cgs-seq", v));
            (StatusCode::OK, headers, Json(payload)).into_response()
        }
        Ok(None) => (
            StatusCode::CONFLICT,
            Json(serde_json::json!({
                "cancelled": true,
                "seq": seq,
                "latest_seq": cancel_token.load(Ordering::Relaxed),
                "elapsed_ms": t_req.elapsed().as_secs_f64() * 1000.0,
                "error": "Superseded by newer camera frame"
            })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({
                "error": format!("Voronoi super-res worker failed: {e}")
            })),
        )
            .into_response(),
    }
}

/// Request payload for `POST /api/local-viz/clipmap`.
#[derive(Debug, Deserialize)]
pub struct LocalVizClipmapRequest {
    #[serde(default)]
    pub center_kpc: [f64; 3],
    #[serde(default = "default_clipmap_half_size_kpc")]
    pub half_size_kpc: f64,
    #[serde(default = "default_clipmap_dim", alias = "resolution")]
    pub dim: usize,
    #[serde(default = "default_field")]
    pub field: String,
    #[serde(default)]
    pub redshift: Option<f64>,
    #[serde(default)]
    pub demo_voronoi: bool,
    /// When `true`, also returns the base64-encoded x-fastest `u8` quantized voxel brick.
    #[serde(default)]
    pub include_data: bool,
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub box_size: Option<f64>,
}

/// Resolution metadata response for `POST /api/local-viz/clipmap`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalVizClipmapResponse {
    pub center_kpc: [f64; 3],
    pub half_size_kpc: f64,
    pub dim: usize,
    pub field: String,
    pub voxel_size_kpc: f64,
    pub voxel_size_pc: f64,
    pub cells_in_frustum: usize,
    pub non_empty_voxels: usize,
    pub min_val: f32,
    pub max_val: f32,
    pub vram_bytes: usize,
    pub elapsed_ms: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quantized_u8_b64: Option<String>,
}

/// `POST /api/local-viz/clipmap`: Re-voxelize a camera-locked adaptive brick around
/// `(center_kpc, half_size_kpc)` at resolution `dim` and return resolution metadata.
async fn local_viz_clipmap_handler(
    State(state): State<AppState>,
    Json(req): Json<LocalVizClipmapRequest>,
) -> Response {
    if !vec3_is_finite(req.center_kpc)
        || !req.half_size_kpc.is_finite()
        || req.half_size_kpc <= 0.0
    {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "center_kpc must be finite and half_size_kpc must be a positive finite number"
            })),
        )
            .into_response();
    }

    let Some(field) = VolumeField::from_name(&req.field) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!(
                    "Unknown clipmap field '{}'. Supported: nH, T, Z, vx, vy, vz, Pth, K, EM, tcool, Mach, HI..FeXVII, SB_<line_id>",
                    req.field
                )
            })),
        )
            .into_response();
    };

    let loaded = if req.demo_voronoi {
        match tokio::task::spawn_blocking(demo_voronoi_benchmark_snapshot).await {
            Ok(snap) => snap,
            Err(e) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(serde_json::json!({
                        "error": format!("Demo clipmap snapshot worker failed: {e}")
                    })),
                )
                    .into_response();
            }
        }
    } else if req
        .object_id
        .as_deref()
        .map(str::trim)
        .is_some_and(|s| !s.is_empty())
    {
        match resolve_snapshot_for_request(
            &state,
            req.object_id,
            req.scale,
            req.suite,
            req.box_size,
        )
        .await
        {
            Ok((snap, _)) => snap,
            Err(resp) => return *resp,
        }
    } else if let Some(existing) = state.loaded.read().ok().and_then(|g| g.clone()) {
        existing
    } else {
        match tokio::task::spawn_blocking(demo_voronoi_benchmark_snapshot).await {
            Ok(snap) => snap,
            Err(e) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(serde_json::json!({
                        "error": format!("Fallback clipmap snapshot worker failed: {e}")
                    })),
                )
                    .into_response();
            }
        }
    };

    let center_kpc = req.center_kpc;
    let half_size_kpc = req.half_size_kpc;
    let dim = req.dim.clamp(16, 256);
    let redshift = req.redshift;
    let include_data = req.include_data;
    let field_label = field.canonical_name();
    let counters = state.counters.clone();

    let res = tokio::task::spawn_blocking(move || {
        let brick = AdaptiveClipmapBrick::build(
            &loaded.snapshot,
            Some(&loaded.index),
            center_kpc,
            half_size_kpc,
            dim,
            field,
            redshift,
        );
        if let Ok(mut c) = counters.write() {
            c.last_voxelize_ms = Some(brick.elapsed_ms);
            c.total_voxelizations += 1;
        }
        let quantized_u8_b64 = if include_data {
            Some(encode_base64(&brick.quantized_u8))
        } else {
            None
        };
        LocalVizClipmapResponse {
            center_kpc: brick.center_kpc,
            half_size_kpc: brick.half_size_kpc,
            dim: brick.resolution,
            field: field_label,
            voxel_size_kpc: brick.voxel_size_kpc,
            voxel_size_pc: brick.voxel_size_kpc * 1000.0,
            cells_in_frustum: brick.active_cells_used,
            non_empty_voxels: brick.non_empty_voxels,
            min_val: brick.min_val,
            max_val: brick.max_val,
            vram_bytes: brick.vram_bytes(),
            elapsed_ms: brick.elapsed_ms,
            quantized_u8_b64,
        }
    })
    .await;

    match res {
        Ok(payload) => {
            let mut headers = HeaderMap::new();
            headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            let _ = HeaderValue::from_str(&format!("{:.3}", payload.voxel_size_pc))
                .map(|v| headers.insert("x-cgs-voxel-size-pc", v));
            let _ = HeaderValue::from_str(&payload.cells_in_frustum.to_string())
                .map(|v| headers.insert("x-cgs-cells-in-frustum", v));
            let _ = HeaderValue::from_str(&format!("{:.3}", payload.elapsed_ms))
                .map(|v| headers.insert("x-cgs-elapsed-ms", v));
            (StatusCode::OK, headers, Json(payload)).into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({
                "error": format!("Adaptive clipmap worker failed: {e}")
            })),
        )
            .into_response(),
    }
}

/// Local-disk-cached Hugging Face streaming proxy for all 4 public atlases:
/// `GET /api/hf/{scale}/{rel_path}` (e.g. `/api/hf/cgm/catalog.json`).
async fn hf_proxy_handler(
    State(state): State<AppState>,
    AxumPath(path): AxumPath<String>,
) -> Response {
    let Some((entry, rel, upstream_url)) = state.registry.resolve_hf_url(&path) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "Invalid HF proxy path. Expected /api/hf/{ism|cgm|icm|igm}/{file_path}"
            })),
        )
            .into_response();
    };

    let content_type = guess_content_type(&rel);

    // 1. Check local disk cache first (with TTL freshness for stale-while-revalidate)
    let mut stale_fallback: Option<Vec<u8>> = None;
    if let Some(read) = state.cache.read_cached_checked(entry.scale, &rel) {
        match read.status {
            DiskCacheEntryStatus::Fresh => {
                state.inc_disk_cache_hit();
                let mut headers = HeaderMap::new();
                headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
                headers.insert("x-cgs-cache", HeaderValue::from_static("HIT"));
                return (StatusCode::OK, headers, read.bytes).into_response();
            }
            DiskCacheEntryStatus::Stale => {
                stale_fallback = Some(read.bytes);
            }
        }
    }

    // 2. Check per-host circuit breaker before hitting upstream
    let host = cache::extract_url_host(&upstream_url);
    if !state.circuit_breaker.allow_request(&host) {
        state.inc_circuit_open_skip();
        if let Some(stale) = stale_fallback {
            state.inc_stale_serve();
            let mut headers = HeaderMap::new();
            headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
            headers.insert("x-cgs-cache", HeaderValue::from_static("STALE"));
            return (StatusCode::OK, headers, stale).into_response();
        }
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(serde_json::json!({
                "error": format!("Upstream circuit breaker open for host {host}")
            })),
        )
            .into_response();
    }

    // 3. Fetch from Hugging Face and store atomically in local disk cache
    let resp = match state.http_client.get(&upstream_url).send().await {
        Ok(r) => r,
        Err(e) => {
            state.circuit_breaker.record_failure(&host);
            if let Some(stale) = stale_fallback {
                state.inc_stale_serve();
                let mut headers = HeaderMap::new();
                headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
                headers.insert("x-cgs-cache", HeaderValue::from_static("STALE"));
                return (StatusCode::OK, headers, stale).into_response();
            }
            return (
                StatusCode::BAD_GATEWAY,
                Json(serde_json::json!({
                    "error": format!("Upstream HF fetch failed for {upstream_url}: {e}")
                })),
            )
                .into_response();
        }
    };

    if !resp.status().is_success() {
        if is_upstream_circuit_failure(resp.status()) {
            state.circuit_breaker.record_failure(&host);
        }
        if let Some(stale) = stale_fallback {
            state.inc_stale_serve();
            let mut headers = HeaderMap::new();
            headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
            headers.insert("x-cgs-cache", HeaderValue::from_static("STALE"));
            return (StatusCode::OK, headers, stale).into_response();
        }
        return (
            StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY),
            Json(serde_json::json!({
                "error": format!("Upstream HF returned HTTP {}", resp.status())
            })),
        )
            .into_response();
    }

    let bytes = match resp.bytes().await {
        Ok(b) => b,
        Err(e) => {
            state.circuit_breaker.record_failure(&host);
            if let Some(stale) = stale_fallback {
                state.inc_stale_serve();
                let mut headers = HeaderMap::new();
                headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
                headers.insert("x-cgs-cache", HeaderValue::from_static("STALE"));
                return (StatusCode::OK, headers, stale).into_response();
            }
            return (
                StatusCode::BAD_GATEWAY,
                Json(serde_json::json!({ "error": format!("Failed reading HF body: {e}") })),
            )
                .into_response();
        }
    };

    state.circuit_breaker.record_success(&host);
    state.inc_disk_cache_miss();
    let _ = state.cache.write_cached(entry.scale, &rel, &bytes);
    state.invalidate_stats_cache();

    let mut headers = HeaderMap::new();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
    headers.insert("x-cgs-cache", HeaderValue::from_static("MISS"));
    (StatusCode::OK, headers, bytes).into_response()
}

#[derive(Debug, Deserialize)]
struct HfCacheQuery {
    url: String,
}

async fn atomic_write_disk_cache(cache: &Arc<DiskCache>, dest: &std::path::Path, bytes: &[u8]) {
    let cache_clone = Arc::clone(cache);
    let dest_owned = dest.to_path_buf();
    let payload = bytes.to_vec();
    let _ = tokio::task::spawn_blocking(move || {
        let _ = cache_clone.write_path_atomic(&dest_owned, &payload);
    })
    .await;
}

/// Sanitize a relative path into safe normal components, rejecting path traversal (`..`, root, prefix).
fn safe_join_relative(base: &std::path::Path, rel: &str) -> Option<PathBuf> {
    let trimmed = rel.trim_start_matches('/');
    if trimmed.is_empty() || trimmed.contains('\0') || trimmed.contains('\\') {
        return None;
    }
    let mut out = base.to_path_buf();
    let mut has_normal = false;
    for comp in std::path::Path::new(trimmed).components() {
        match comp {
            std::path::Component::Normal(seg) => {
                out.push(seg);
                has_normal = true;
            }
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir
            | std::path::Component::RootDir
            | std::path::Component::Prefix(_) => return None,
        }
    }
    if has_normal {
        Some(out)
    } else {
        None
    }
}

/// Transparent local SSD cache proxy for Hugging Face datasets under `tanmay-starslab`:
/// `GET /api/hf-cache?url=https://huggingface.co/datasets/tanmay-starslab/...`
/// Downloads any 256^3 cube or spectrum once to `<cache_dir>/hf/` and serves subsequent
/// requests directly from local SSD in `< 2 ms`.
async fn hf_cache_query_handler(
    State(state): State<AppState>,
    Query(q): Query<HfCacheQuery>,
) -> Response {
    let raw_url = q.url.trim();
    if !raw_url.starts_with(HF_ALLOWED_PREFIX)
        || raw_url.contains('\r')
        || raw_url.contains('\n')
        || raw_url.contains('\0')
    {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "Invalid url: must start with https://huggingface.co/datasets/tanmay-starslab/"
            })),
        )
            .into_response();
    }

    let suffix = &raw_url[HF_ALLOWED_PREFIX.len()..];
    let path_part = suffix.split(['?', '#']).next().unwrap_or("");
    let hf_cache_root = state.cache.root().join("hf");
    let Some(cache_path) = safe_join_relative(&hf_cache_root, path_part) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Invalid Hugging Face cache path" })),
        )
            .into_response();
    };

    let content_type = guess_content_type(path_part);

    // 1. Local SSD cache hit (< 2 ms), with stale fallback if TTL expired
    let mut stale_fallback: Option<Vec<u8>> = None;
    if let Some(read) = state.cache.read_path_checked(&cache_path) {
        match read.status {
            DiskCacheEntryStatus::Fresh => {
                state.inc_disk_cache_hit();
                let mut headers = HeaderMap::new();
                headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
                headers.insert("x-cgs-cache", HeaderValue::from_static("HIT"));
                headers.insert(
                    header::CACHE_CONTROL,
                    HeaderValue::from_static("public, max-age=86400"),
                );
                return (StatusCode::OK, headers, read.bytes).into_response();
            }
            DiskCacheEntryStatus::Stale => {
                stale_fallback = Some(read.bytes);
            }
        }
    }

    // 2. Per-host circuit breaker check
    let host = cache::extract_url_host(raw_url);
    if !state.circuit_breaker.allow_request(&host) {
        state.inc_circuit_open_skip();
        if let Some(stale) = stale_fallback {
            state.inc_stale_serve();
            let mut headers = HeaderMap::new();
            headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
            headers.insert("x-cgs-cache", HeaderValue::from_static("STALE"));
            headers.insert(
                header::CACHE_CONTROL,
                HeaderValue::from_static("public, max-age=300"),
            );
            return (StatusCode::OK, headers, stale).into_response();
        }
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(serde_json::json!({
                "error": format!("Upstream circuit breaker open for host {host}")
            })),
        )
            .into_response();
    }

    // 3. Cache miss or stale revalidation: fetch from Hugging Face and persist atomically
    let resp = match state.http_client.get(raw_url).send().await {
        Ok(r) => r,
        Err(e) => {
            state.circuit_breaker.record_failure(&host);
            if let Some(stale) = stale_fallback {
                state.inc_stale_serve();
                let mut headers = HeaderMap::new();
                headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
                headers.insert("x-cgs-cache", HeaderValue::from_static("STALE"));
                return (StatusCode::OK, headers, stale).into_response();
            }
            return (
                StatusCode::BAD_GATEWAY,
                Json(serde_json::json!({
                    "error": format!("Upstream HF fetch failed for {raw_url}: {e}")
                })),
            )
                .into_response();
        }
    };

    if !resp.status().is_success() {
        if is_upstream_circuit_failure(resp.status()) {
            state.circuit_breaker.record_failure(&host);
        }
        if let Some(stale) = stale_fallback {
            state.inc_stale_serve();
            let mut headers = HeaderMap::new();
            headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
            headers.insert("x-cgs-cache", HeaderValue::from_static("STALE"));
            return (StatusCode::OK, headers, stale).into_response();
        }
        return (
            StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY),
            Json(serde_json::json!({
                "error": format!("Upstream HF returned HTTP {}", resp.status())
            })),
        )
            .into_response();
    }

    let bytes = match resp.bytes().await {
        Ok(b) => b,
        Err(e) => {
            state.circuit_breaker.record_failure(&host);
            if let Some(stale) = stale_fallback {
                state.inc_stale_serve();
                let mut headers = HeaderMap::new();
                headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
                headers.insert("x-cgs-cache", HeaderValue::from_static("STALE"));
                return (StatusCode::OK, headers, stale).into_response();
            }
            return (
                StatusCode::BAD_GATEWAY,
                Json(serde_json::json!({ "error": format!("Failed reading HF body: {e}") })),
            )
                .into_response();
        }
    };

    state.circuit_breaker.record_success(&host);
    state.inc_disk_cache_miss();
    atomic_write_disk_cache(&state.cache, &cache_path, &bytes).await;
    state.invalidate_stats_cache();

    let mut headers = HeaderMap::new();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
    headers.insert("x-cgs-cache", HeaderValue::from_static("MISS"));
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=86400"),
    );
    (StatusCode::OK, headers, bytes).into_response()
}

/// Resolve an upstream fallback URL for large optional portal assets not bundled inside
/// `portals/` (e.g. `vendor/mediapipe/*` weights or static `data/s/*.bin` sightline files).
fn resolve_portal_fallback_url(portal: &str, rel_inside_portal: &str) -> Option<String> {
    if let Some(mp) = rel_inside_portal.strip_prefix("vendor/mediapipe/") {
        return Some(format!("https://galaxies.tanmaysingh.uk/vendor/mediapipe/{mp}"));
    }
    if rel_inside_portal.starts_with("data/s/")
        || rel_inside_portal.starts_with("data/c/")
        || rel_inside_portal.starts_with("data/gal/")
        || rel_inside_portal == "data/components.json"
        || rel_inside_portal == "data/catalog.json"
    {
        if portal == "ism" {
            if let Some(after_data) = rel_inside_portal.strip_prefix("data/") {
                return Some(format!(
                    "https://huggingface.co/datasets/tanmay-starslab/ism-atlas-3d/resolve/main/RTML_50pc/{after_data}"
                ));
            }
        }
        let base = match portal {
            "cgm" => "https://galaxies.tanmaysingh.uk",
            "icm" => "https://tanmay-starslab.github.io/icm-atlas/tng50",
            "igm" => "https://tanmay-starslab.github.io/igm-atlas/igm",
            _ => return None,
        };
        return Some(format!("{base}/{rel_inside_portal}"));
    }
    None
}

/// Serve bundled production web portals from `/portals/{cgm|icm|igm|ism|local3d|unified3d|learn}/*`
/// with transparent `portals/shared/js/*` fallback for deduplicated JS modules, root shared asset
/// aliases (`/portals/{js,fonts,img,data,favicon.ico,site.webmanifest}`) used by relative `../../`
/// imports from `/portals/learn/how-a-spectrum-is-made/`, and local-SSD-cached upstream fallback
/// for large optional assets.
async fn portals_asset_handler(
    State(state): State<AppState>,
    uri: axum::http::Uri,
    AxumPath(raw_path): AxumPath<String>,
) -> Response {
    let trimmed = raw_path.trim_start_matches('/');
    let query_suffix = uri
        .query()
        .map(|q| format!("?{q}"))
        .unwrap_or_default();

    // Redirect bare `/portals/{portal}` -> `/portals/{portal}/index.html` so relative URLs resolve cleanly
    if matches!(trimmed, "cgm" | "icm" | "igm" | "ism" | "local3d" | "unified3d") {
        let mut headers = HeaderMap::new();
        if let Ok(loc) =
            HeaderValue::from_str(&format!("/portals/{trimmed}/index.html{query_suffix}"))
        {
            headers.insert(header::LOCATION, loc);
        }
        return (StatusCode::TEMPORARY_REDIRECT, headers).into_response();
    }

    // Serve root-level shared portal assets resolved via `../../` from `/portals/learn/<story>/`
    // (e.g. `/portals/js/*`, `/portals/fonts/*`, `/portals/img/*`, `/portals/data/*`,
    //  `/portals/favicon.ico`, `/portals/site.webmanifest`).
    if trimmed == "favicon.ico" || trimmed == "site.webmanifest" {
        if let Some(cgm_path) = safe_join_relative(&state.portals_dir.join("cgm"), trimmed) {
            if let Ok(bytes) = tokio::fs::read(&cgm_path).await {
                let mut headers = HeaderMap::new();
                headers.insert(
                    header::CONTENT_TYPE,
                    HeaderValue::from_static(guess_content_type(trimmed)),
                );
                headers.insert("x-cgs-portal-source", HeaderValue::from_static("bundled-cgm"));
                return (StatusCode::OK, headers, bytes).into_response();
            }
        }
    }

    let effective_rel = if trimmed.ends_with('/') {
        format!("{trimmed}index.html")
    } else {
        trimmed.to_string()
    };

    let mut parts = effective_rel.splitn(2, '/');
    let portal = parts.next().unwrap_or("");
    let inside = parts.next().unwrap_or("index.html");

    // Root-level shared prefixes resolved by relative `../../` paths inside `/portals/learn/*`
    if matches!(portal, "js" | "fonts" | "img" | "data") && !inside.is_empty() {
        let content_type = guess_content_type(&effective_rel);
        if portal == "js" {
            let candidates = [
                (
                    state.portals_dir.join("learn").join("shared").join("js"),
                    "bundled-learn-shared",
                ),
                (
                    state.portals_dir.join("shared").join("js"),
                    "bundled-shared",
                ),
                (state.portals_dir.join("cgm").join("js"), "bundled-cgm"),
            ];
            for (dir, source_tag) in candidates {
                if let Some(path) = safe_join_relative(&dir, inside) {
                    if let Ok(bytes) = tokio::fs::read(&path).await {
                        let mut headers = HeaderMap::new();
                        headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
                        headers.insert("x-cgs-portal-source", HeaderValue::from_static(source_tag));
                        return (StatusCode::OK, headers, bytes).into_response();
                    }
                }
            }
        } else if portal == "data" {
            let candidates = [
                (
                    state.portals_dir.join("learn").join("shared").join("data"),
                    "bundled-learn-shared",
                ),
                (state.portals_dir.join("cgm").join("data"), "bundled-cgm"),
            ];
            for (dir, source_tag) in candidates {
                if let Some(path) = safe_join_relative(&dir, inside) {
                    if let Ok(bytes) = tokio::fs::read(&path).await {
                        let mut headers = HeaderMap::new();
                        headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
                        headers.insert("x-cgs-portal-source", HeaderValue::from_static(source_tag));
                        return (StatusCode::OK, headers, bytes).into_response();
                    }
                }
            }
        } else if let Some(cgm_path) =
            safe_join_relative(&state.portals_dir.join("cgm").join(portal), inside)
        {
            if let Ok(bytes) = tokio::fs::read(&cgm_path).await {
                let mut headers = HeaderMap::new();
                headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
                headers.insert("x-cgs-portal-source", HeaderValue::from_static("bundled-cgm"));
                return (StatusCode::OK, headers, bytes).into_response();
            }
        }
        return (StatusCode::NOT_FOUND, "Portal shared asset not found").into_response();
    }

    if !matches!(
        portal,
        "cgm" | "icm" | "igm" | "ism" | "local3d" | "unified3d" | "shared" | "learn"
    ) {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "Unknown portal" })),
        )
            .into_response();
    }

    let Some(local_path) = safe_join_relative(&state.portals_dir, &effective_rel) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Invalid portal path" })),
        )
            .into_response();
    };

    // Redirect bare subdirectory URLs (e.g. `/portals/learn/how-a-spectrum-is-made` or `.../clean`)
    // to their trailing-slash URL so `<base href="../">` and relative fetches resolve cleanly.
    if !trimmed.ends_with('/') && local_path.is_dir() && local_path.join("index.html").is_file() {
        let mut headers = HeaderMap::new();
        if let Ok(loc) = HeaderValue::from_str(&format!("/portals/{trimmed}/{query_suffix}")) {
            headers.insert(header::LOCATION, loc);
        }
        return (StatusCode::TEMPORARY_REDIRECT, headers).into_response();
    }

    let content_type = guess_content_type(&effective_rel);

    // 1. Serve directly from bundled portals/ directory
    if let Ok(bytes) = tokio::fs::read(&local_path).await {
        let mut headers = HeaderMap::new();
        headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
        headers.insert("x-cgs-portal-source", HeaderValue::from_static("bundled"));
        return (StatusCode::OK, headers, bytes).into_response();
    }

    // 1b. For `local3d` and `unified3d`, transparently share static data/css/fonts/vendor assets from `portals/cgm/`
    if portal == "local3d" || portal == "unified3d" {
        if let Some(cgm_path) = safe_join_relative(&state.portals_dir.join("cgm"), inside) {
            if let Ok(bytes) = tokio::fs::read(&cgm_path).await {
                let mut headers = HeaderMap::new();
                headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
                headers.insert("x-cgs-portal-source", HeaderValue::from_static("bundled-cgm"));
                return (StatusCode::OK, headers, bytes).into_response();
            }
        }
    }

    // 1c. Transparent fallback for deduplicated shared JS modules (`portals/shared/js/<name>`)
    //     so relative `import "./..."` inside every portal works without import-path rewrites.
    if portal != "shared" {
        if let Some(js_rel) = inside.strip_prefix("js/") {
            if !js_rel.is_empty() {
                if let Some(shared_path) =
                    safe_join_relative(&state.portals_dir.join("shared").join("js"), js_rel)
                {
                    if let Ok(bytes) = tokio::fs::read(&shared_path).await {
                        let mut headers = HeaderMap::new();
                        headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
                        headers.insert(
                            "x-cgs-portal-source",
                            HeaderValue::from_static("bundled-shared"),
                        );
                        return (StatusCode::OK, headers, bytes).into_response();
                    }
                }
            }
        }
    }

    // 2. Fallback: check local SSD cache, then fetch optional large asset from upstream
    if let Some(upstream_url) = resolve_portal_fallback_url(portal, inside) {
        let fallback_root = state.cache.root().join("portals-fallback");
        if let Some(cache_path) = safe_join_relative(&fallback_root, &effective_rel) {
            let mut stale_fallback: Option<Vec<u8>> = None;
            if let Some(read) = state.cache.read_path_checked(&cache_path) {
                match read.status {
                    DiskCacheEntryStatus::Fresh => {
                        state.inc_disk_cache_hit();
                        let mut headers = HeaderMap::new();
                        headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
                        headers.insert("x-cgs-cache", HeaderValue::from_static("HIT"));
                        return (StatusCode::OK, headers, read.bytes).into_response();
                    }
                    DiskCacheEntryStatus::Stale => {
                        stale_fallback = Some(read.bytes);
                    }
                }
            }

            let host = cache::extract_url_host(&upstream_url);
            if !state.circuit_breaker.allow_request(&host) {
                state.inc_circuit_open_skip();
                if let Some(stale) = stale_fallback {
                    state.inc_stale_serve();
                    let mut headers = HeaderMap::new();
                    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
                    headers.insert("x-cgs-cache", HeaderValue::from_static("STALE"));
                    return (StatusCode::OK, headers, stale).into_response();
                }
            } else {
                match state.http_client.get(&upstream_url).send().await {
                    Ok(resp) if resp.status().is_success() => {
                        if let Ok(bytes) = resp.bytes().await {
                            state.circuit_breaker.record_success(&host);
                            state.inc_disk_cache_miss();
                            atomic_write_disk_cache(&state.cache, &cache_path, &bytes).await;
                            state.invalidate_stats_cache();
                            let mut headers = HeaderMap::new();
                            headers.insert(
                                header::CONTENT_TYPE,
                                HeaderValue::from_static(content_type),
                            );
                            headers.insert("x-cgs-cache", HeaderValue::from_static("MISS"));
                            return (StatusCode::OK, headers, bytes).into_response();
                        }
                        state.circuit_breaker.record_failure(&host);
                    }
                    Ok(resp) => {
                        if is_upstream_circuit_failure(resp.status()) {
                            state.circuit_breaker.record_failure(&host);
                        }
                    }
                    Err(_) => {
                        state.circuit_breaker.record_failure(&host);
                    }
                }
                if let Some(stale) = stale_fallback {
                    state.inc_stale_serve();
                    let mut headers = HeaderMap::new();
                    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
                    headers.insert("x-cgs-cache", HeaderValue::from_static("STALE"));
                    return (StatusCode::OK, headers, stale).into_response();
                }
            }
        }
    }

    (StatusCode::NOT_FOUND, "Portal asset not found").into_response()
}

// =================================================================================================
// Real Hosted Sightline Catalogs, TNGS v1/v2 Binary Decoder & Voigt Component Limit Annotator
// =================================================================================================

pub const TNGS_REGISTRY_KEYS: [&str; 12] = [
    "HI", "MgII", "SiII", "CII", "SiIII", "CIII", "SiIV", "CIV", "NV", "OVI", "NeVIII", "OVII",
];
const TNGS_MAX_WEB_N: usize = 20_001;
const C_KMS: f64 = 299_792.458;

pub const COMP_FLAG_SAT: u32 = 1;
pub const COMP_FLAG_BOUND: u32 = 2;
pub const COMP_FLAG_MAXCOMP: u32 = 4;
pub const COMP_FLAG_POORFIT: u32 = 8;
pub const COMP_FLAG_EDGE: u32 = 16;
pub const COMP_FLAG_NOERR: u32 = 32;
pub const COMP_FLAG_DAMPED: u32 = 64;
pub const COMP_FLAG_BUDGET: u32 = 128;

const DEFAULT_COMP_KEYS: [&str; 9] = [
    "v", "dv", "logN", "dlogN", "b", "db", "region", "flag", "EW",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TngsLine {
    pub n: usize,
    pub u0: f64,
    pub du: f64,
    pub rest: f64,
    pub flux: Vec<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DecodedTngs {
    pub version: u8,
    pub v_sys: Option<f64>,
    pub skipped: Vec<String>,
    pub lines: HashMap<String, TngsLine>,
}

/// Decode a raw or gzip-wrapped `s/<sid>.bin` TNGS sightline binary (versions 1 and 2).
/// Matches `portals/cgm/js/fit.js::decodeTNGS` byte-for-byte, including header validation,
/// trailing-NUL key stripping, UTF-8 non-ASCII -> U+FFFD mapping, duplicate key rejection,
/// unknown key skipping, and exact EOF check.
pub fn decode_tngs_bytes(bytes: &[u8], registry_keys: Option<&[&str]>) -> Result<DecodedTngs, String> {
    let owned_raw: Vec<u8>;
    let raw: &[u8] = if bytes.len() >= 2 && bytes[0] == 0x1f && bytes[1] == 0x8b {
        let mut decoder = flate2::read::GzDecoder::new(bytes);
        let mut decompressed = Vec::new();
        decoder
            .read_to_end(&mut decompressed)
            .map_err(|e| format!("failed to gzip-decompress TNGS binary: {e}"))?;
        owned_raw = decompressed;
        &owned_raw
    } else {
        bytes
    };

    let len = raw.len();
    if len < 8 || &raw[0..4] != b"TNGS" {
        return Err("not a TNGS sightline binary".to_string());
    }

    let reg: HashSet<&str> = match registry_keys {
        Some(keys) => keys.iter().copied().collect(),
        None => TNGS_REGISTRY_KEYS.iter().copied().collect(),
    };
    let ver = raw[4];
    let nl = raw[5] as usize;
    let mut lines: HashMap<String, TngsLine> = HashMap::new();
    let mut skipped: Vec<String> = Vec::new();

    if ver == 1 {
        const V1_KEYS: [&str; 3] = ["OVI", "HILyb", "CIII"];
        if nl != 3 {
            return Err(format!("TNGS v1: expected 3 lines, got {nl}"));
        }
        let mut o = 8usize;
        for &k in &V1_KEYS {
            if o + 36 > len {
                return Err("truncated TNGS binary".to_string());
            }
            let n = u32::from_le_bytes(raw[o..o + 4].try_into().unwrap()) as usize;
            let lam0 = f64::from_le_bytes(raw[o + 4..o + 12].try_into().unwrap());
            let dlg = f64::from_le_bytes(raw[o + 12..o + 20].try_into().unwrap());
            let rest = f64::from_le_bytes(raw[o + 20..o + 28].try_into().unwrap());
            o += 36;
            let payload_bytes = n.checked_mul(2).ok_or_else(|| "TNGS v1 size overflow".to_string())?;
            if o + payload_bytes > len {
                return Err("truncated TNGS binary".to_string());
            }
            if k == "HILyb" || !reg.contains(k) {
                skipped.push(k.to_string());
            } else {
                let mut flux = Vec::with_capacity(n);
                for i in 0..n {
                    let q = u16::from_le_bytes(raw[o + 2 * i..o + 2 * i + 2].try_into().unwrap());
                    flux.push(f64::from(q) / 65535.0);
                }
                let u0 = C_KMS * (lam0 / rest - 1.0);
                let du = C_KMS * dlg / rest;
                lines.insert(k.to_string(), TngsLine { n, u0, du, rest, flux });
            }
            o += payload_bytes;
        }
        if o != len {
            return Err("trailing bytes in TNGS binary".to_string());
        }
        return Ok(DecodedTngs {
            version: 1,
            v_sys: None,
            skipped,
            lines,
        });
    }

    if ver != 2 {
        return Err(format!("unsupported TNGS version {ver}"));
    }
    if len < 16 {
        return Err("truncated TNGS binary".to_string());
    }
    if nl < 1 || nl > reg.len() {
        return Err(format!("TNGS v2: nlines {nl} outside 1..{}", reg.len()));
    }
    let v_sys = f64::from_le_bytes(raw[8..16].try_into().unwrap());
    if !v_sys.is_finite() {
        return Err("TNGS v2: v_sys not finite".to_string());
    }

    let mut o = 16usize;
    let mut seen: HashSet<String> = HashSet::with_capacity(nl);
    for _ in 0..nl {
        if o + 40 > len {
            return Err("truncated TNGS binary".to_string());
        }
        let key_bytes = &raw[o..o + 8];
        let mut end = 8usize;
        while end > 0 && key_bytes[end - 1] == 0 {
            end -= 1;
        }
        let mut key = String::with_capacity(end);
        for &b in &key_bytes[..end] {
            if b < 128 {
                key.push(b as char);
            } else {
                key.push('\u{FFFD}');
            }
        }

        let n = u32::from_le_bytes(raw[o + 8..o + 12].try_into().unwrap()) as usize;
        let u0 = f64::from_le_bytes(raw[o + 16..o + 24].try_into().unwrap());
        let du = f64::from_le_bytes(raw[o + 24..o + 32].try_into().unwrap());
        let rest = f64::from_le_bytes(raw[o + 32..o + 40].try_into().unwrap());
        o += 40;

        if !seen.insert(key.clone()) {
            return Err(format!("duplicate line key {key:?} in TNGS binary"));
        }
        if !(1..=TNGS_MAX_WEB_N).contains(&n) {
            return Err(format!(
                "TNGS v2: line {key:?} has n {n} outside 1..{TNGS_MAX_WEB_N}"
            ));
        }
        if !(u0.is_finite() && du.is_finite() && rest.is_finite()) {
            return Err(format!(
                "TNGS v2: line {key:?} has a non-finite u0, du or rest"
            ));
        }
        if du <= 0.0 {
            return Err(format!("TNGS v2: line {key:?} has du {du} <= 0"));
        }

        let payload_bytes = n.checked_mul(2).ok_or_else(|| "TNGS v2 size overflow".to_string())?;
        if o + payload_bytes > len {
            return Err("truncated TNGS binary".to_string());
        }
        if !reg.contains(key.as_str()) {
            skipped.push(key);
        } else {
            let mut flux = Vec::with_capacity(n);
            for i in 0..n {
                let q = u16::from_le_bytes(raw[o + 2 * i..o + 2 * i + 2].try_into().unwrap());
                flux.push(f64::from(q) / 65535.0);
            }
            lines.insert(key, TngsLine { n, u0, du, rest, flux });
        }
        o += payload_bytes;
    }

    if o != len {
        return Err("trailing bytes in TNGS binary".to_string());
    }

    Ok(DecodedTngs {
        version: 2,
        v_sys: Some(v_sys),
        skipped,
        lines,
    })
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct HostedIonSummary {
    #[serde(default)]
    pub n_comp: Option<i32>,
    #[serde(default)]
    pub min_flux: Option<f64>,
    #[serde(default)]
    pub showcase: Option<bool>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct HostedSightlineEntry {
    pub id: String,
    #[serde(default)]
    pub orientation: String,
    #[serde(default)]
    pub b_kpc: f64,
    #[serde(default)]
    pub azimuth_deg: f64,
    #[serde(default)]
    pub inclination_deg: Option<f64>,
    #[serde(default)]
    pub seed: Option<serde_json::Value>,
    #[serde(default)]
    pub v_sys: f64,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub data_version: Option<i32>,
    #[serde(default)]
    pub lines: Vec<String>,
    #[serde(default, rename = "W_kms")]
    pub w_kms: HashMap<String, Option<f64>>,
    #[serde(default, rename = "logN")]
    pub log_n: HashMap<String, Option<f64>>,
    #[serde(default, rename = "logN_aod")]
    pub log_n_aod: HashMap<String, Option<f64>>,
    #[serde(default)]
    pub ions: HashMap<String, HostedIonSummary>,
    #[serde(default)]
    pub has_components: bool,
    #[serde(default)]
    pub rank: Option<i32>,
    #[serde(default)]
    pub score: Option<f64>,
    #[serde(default)]
    pub n_showcase_ions: Option<i32>,
    #[serde(default)]
    pub star: Option<bool>,
    #[serde(default)]
    pub p0: Option<[f64; 3]>,
    #[serde(default)]
    pub p1: Option<[f64; 3]>,
    #[serde(default)]
    pub n_fit: HashMap<String, Option<i32>>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct HostedCatalog {
    #[serde(default)]
    pub version: Option<i32>,
    #[serde(default)]
    pub registry_tag: Option<String>,
    #[serde(default)]
    pub scoring: Option<String>,
    #[serde(default)]
    pub generation: Option<serde_json::Value>,
    #[serde(default)]
    pub galaxy: Option<serde_json::Value>,
    #[serde(default)]
    pub ions: Vec<String>,
    #[serde(default)]
    pub spectra_source: Option<serde_json::Value>,
    #[serde(default)]
    pub entries: Vec<HostedSightlineEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HostedVoigtComponent {
    pub v: f64,
    pub dv: Option<f64>,
    #[serde(rename = "logN")]
    pub log_n: f64,
    #[serde(rename = "dlogN")]
    pub dlog_n: Option<f64>,
    pub b: f64,
    pub db: Option<f64>,
    pub region: i32,
    pub flag: u32,
    #[serde(rename = "EW")]
    pub ew: Option<f64>,
    #[serde(rename = "logN_lo", skip_serializing_if = "Option::is_none")]
    pub log_n_lo: Option<f64>,
    pub is_lower_limit: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct HostedComponentsParsed {
    pub params_tag: Option<String>,
    pub fitter: Option<String>,
    pub params: Option<serde_json::Value>,
    pub ions: HashMap<String, Vec<HostedVoigtComponent>>,
}

fn round_half_away_from_zero(x: f64, decimals: i32) -> f64 {
    let p = 10_f64.powi(decimals);
    let r = x.signum() * (x.abs() * p + 0.5).floor() / p;
    if r == 0.0 {
        0.0
    } else {
        r
    }
}

pub fn is_component_lower_limit(flag: u32) -> bool {
    (flag & COMP_FLAG_NOERR) != 0 || ((flag & COMP_FLAG_SAT) != 0 && (flag & COMP_FLAG_DAMPED) == 0)
}

fn json_as_finite_f64(v: Option<&serde_json::Value>) -> Option<f64> {
    v.and_then(|x| x.as_f64()).filter(|x| x.is_finite())
}

fn parse_single_component(
    val: &serde_json::Value,
    comp_keys: &[String],
) -> Option<HostedVoigtComponent> {
    let mut map: HashMap<&str, &serde_json::Value> = HashMap::new();
    if let Some(arr) = val.as_array() {
        for (i, k) in comp_keys.iter().enumerate() {
            if let Some(cell) = arr.get(i) {
                map.insert(k.as_str(), cell);
            }
        }
    } else {
        let obj = val.as_object()?;
        for (k, cell) in obj {
            map.insert(k.as_str(), cell);
        }
    }

    let v = json_as_finite_f64(map.get("v").copied())?;
    let log_n = json_as_finite_f64(map.get("logN").copied())?;
    let b = json_as_finite_f64(map.get("b").copied())?;
    let dv = json_as_finite_f64(map.get("dv").copied());
    let dlog_n = json_as_finite_f64(map.get("dlogN").copied());
    let db = json_as_finite_f64(map.get("db").copied());
    let ew = json_as_finite_f64(map.get("EW").copied());
    let region = map
        .get("region")
        .and_then(|x| x.as_i64())
        .unwrap_or(0) as i32;
    let flag = map
        .get("flag")
        .and_then(|x| x.as_u64())
        .unwrap_or(0) as u32;

    Some(HostedVoigtComponent {
        v,
        dv,
        log_n,
        dlog_n,
        b,
        db,
        region,
        flag,
        ew,
        log_n_lo: None,
        is_lower_limit: is_component_lower_limit(flag),
    })
}

/// Mirror of `portals/cgm/js/state.js::annotateLimits` + `shareLimits`.
/// Computes `logN_lo` (rounded half-away-from-zero to 3 decimals) for lower-limit components
/// by distributing each region's `logN_aod` minus measured components' linear `N` in proportion
/// to `10^logN`.
pub fn annotate_component_limits(
    ions: &mut HashMap<String, Vec<HostedVoigtComponent>>,
    aod_map: Option<&serde_json::Map<String, serde_json::Value>>,
) {
    let Some(aod_obj) = aod_map else {
        return;
    };

    for (ion_key, comps) in ions.iter_mut() {
        let mut reg_aod: HashMap<i32, f64> = HashMap::new();
        if let Some(ent) = aod_obj.get(ion_key).and_then(|v| v.as_array()) {
            if let Some(regions) = ent.get(1).and_then(|v| v.as_array()) {
                for g in regions {
                    if let Some(g_arr) = g.as_array() {
                        if g_arr.len() >= 4 {
                            if let (Some(reg_id), Some(aod_val)) = (
                                g_arr[0].as_i64(),
                                g_arr[3].as_f64().filter(|x| x.is_finite()),
                            ) {
                                reg_aod.insert(reg_id as i32, aod_val);
                            }
                        }
                    }
                }
            }
        }
        if reg_aod.is_empty() {
            continue;
        }

        let mut by_region: HashMap<i32, Vec<usize>> = HashMap::new();
        for (idx, c) in comps.iter().enumerate() {
            if reg_aod.contains_key(&c.region) {
                by_region.entry(c.region).or_default().push(idx);
            }
        }

        for (region_id, idxs) in by_region {
            let Some(&a_log) = reg_aod.get(&region_id) else {
                continue;
            };
            let mut m_lin = 0.0_f64;
            let mut w_lin = 0.0_f64;
            for &idx in &idxs {
                let c = &comps[idx];
                if !c.log_n.is_finite() {
                    continue;
                }
                let n_lin = 10_f64.powf(c.log_n);
                if c.is_lower_limit {
                    w_lin += n_lin;
                } else {
                    m_lin += n_lin;
                }
            }
            if w_lin <= 0.0 || !w_lin.is_finite() {
                continue;
            }
            let n_tot = 10_f64.powf(a_log);
            let pool = if n_tot - m_lin > 0.0 {
                n_tot - m_lin
            } else {
                n_tot * w_lin / (w_lin + m_lin)
            };
            if pool <= 0.0 || !pool.is_finite() {
                continue;
            }
            let lp = pool.log10();
            let lw = w_lin.log10();
            for &idx in &idxs {
                let c = &mut comps[idx];
                if c.is_lower_limit && c.log_n.is_finite() {
                    let lo = lp + c.log_n - lw;
                    if lo.is_finite() {
                        c.log_n_lo = Some(round_half_away_from_zero(lo, 3));
                    }
                }
            }
        }
    }
}

/// Extract & annotate a single sightline's components from either a full `components.json`
/// or a per-sightline slice `c/<sid>.json`.
pub fn parse_components_for_sightline(
    raw_json: &serde_json::Value,
    sid: &str,
) -> Option<HostedComponentsParsed> {
    let root = raw_json.as_object()?;
    let comp_keys: Vec<String> = root
        .get("comp_keys")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|s| s.as_str().map(String::from))
                .collect::<Vec<_>>()
        })
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| DEFAULT_COMP_KEYS.iter().map(|s| s.to_string()).collect());

    let entry_val = root
        .get("entries")
        .and_then(|e| e.as_object())
        .and_then(|m| m.get(sid))
        .or_else(|| root.get("components"))?;
    let entry_obj = entry_val.as_object()?;

    let mut ions: HashMap<String, Vec<HostedVoigtComponent>> = HashMap::new();
    for (k, val) in entry_obj {
        if k == "aod" {
            continue;
        }
        let Some(arr) = val.as_array() else {
            continue;
        };
        let parsed: Vec<HostedVoigtComponent> = arr
            .iter()
            .filter_map(|item| parse_single_component(item, &comp_keys))
            .collect();
        ions.insert(k.clone(), parsed);
    }

    let aod_for_sid = root
        .get("aod")
        .and_then(|a| a.as_object())
        .and_then(|m| m.get(sid).and_then(|v| v.as_object()).or(Some(m)))
        .or_else(|| entry_obj.get("aod").and_then(|v| v.as_object()));
    annotate_component_limits(&mut ions, aod_for_sid);

    Some(HostedComponentsParsed {
        params_tag: root
            .get("params_tag")
            .and_then(|v| v.as_str())
            .map(String::from),
        fitter: root.get("fitter").and_then(|v| v.as_str()).map(String::from),
        params: root.get("params").cloned(),
        ions,
    })
}

fn is_valid_sightline_id(sid: &str) -> bool {
    !sid.is_empty()
        && sid.len() <= 128
        && !sid.contains("..")
        && !sid.contains('/')
        && !sid.contains('\\')
        && sid
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
}

fn normalize_hosted_base_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.contains('\0') || trimmed.contains('\r') || trimmed.contains('\n') {
        return None;
    }
    let with_slash = if trimmed.ends_with('/') {
        trimmed.to_string()
    } else {
        format!("{trimmed}/")
    };
    if let Some(suffix) = with_slash.strip_prefix(HF_ALLOWED_PREFIX) {
        let path_part = suffix.split(['?', '#']).next().unwrap_or("");
        safe_join_relative(std::path::Path::new("/"), path_part)?;
        return Some(with_slash);
    }
    if let Some(rest) = with_slash.strip_prefix("/portals/") {
        let portal = rest.split('/').next().unwrap_or("");
        if matches!(portal, "cgm" | "icm" | "igm" | "ism") {
            safe_join_relative(std::path::Path::new("/"), rest)?;
            return Some(with_slash);
        }
    }
    None
}

async fn fetch_hosted_asset_bytes(
    state: &AppState,
    base_url: &str,
    rel_path: &str,
) -> Result<(Vec<u8>, &'static str), (StatusCode, String)> {
    let rel_clean = rel_path.trim_start_matches('/');
    if base_url.starts_with(HF_ALLOWED_PREFIX) {
        let full_url = format!("{base_url}{rel_clean}");
        let suffix = &full_url[HF_ALLOWED_PREFIX.len()..];
        let path_part = suffix.split(['?', '#']).next().unwrap_or("");
        let hf_cache_root = state.cache.root().join("hf");
        let cache_path = safe_join_relative(&hf_cache_root, path_part)
            .ok_or_else(|| (StatusCode::BAD_REQUEST, "Invalid HF cache path".to_string()))?;

        let mut stale_fallback: Option<Vec<u8>> = None;
        if let Some(read) = state.cache.read_path_checked(&cache_path) {
            match read.status {
                DiskCacheEntryStatus::Fresh => {
                    state.inc_disk_cache_hit();
                    return Ok((read.bytes, "HIT"));
                }
                DiskCacheEntryStatus::Stale => {
                    stale_fallback = Some(read.bytes);
                }
            }
        }

        let host = cache::extract_url_host(&full_url);
        if !state.circuit_breaker.allow_request(&host) {
            state.inc_circuit_open_skip();
            if let Some(stale) = stale_fallback {
                state.inc_stale_serve();
                return Ok((stale, "STALE"));
            }
            return Err((
                StatusCode::SERVICE_UNAVAILABLE,
                format!("Upstream circuit breaker open for host {host}"),
            ));
        }

        let resp = match state.http_client.get(&full_url).send().await {
            Ok(r) => r,
            Err(e) => {
                state.circuit_breaker.record_failure(&host);
                if let Some(stale) = stale_fallback {
                    state.inc_stale_serve();
                    return Ok((stale, "STALE"));
                }
                return Err((StatusCode::BAD_GATEWAY, format!("Upstream HF fetch failed: {e}")));
            }
        };
        if !resp.status().is_success() {
            if is_upstream_circuit_failure(resp.status()) {
                state.circuit_breaker.record_failure(&host);
            }
            if let Some(stale) = stale_fallback {
                state.inc_stale_serve();
                return Ok((stale, "STALE"));
            }
            let st = StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
            return Err((st, format!("Upstream HF returned HTTP {}", resp.status())));
        }
        let bytes = match resp.bytes().await {
            Ok(b) => b,
            Err(e) => {
                state.circuit_breaker.record_failure(&host);
                if let Some(stale) = stale_fallback {
                    state.inc_stale_serve();
                    return Ok((stale, "STALE"));
                }
                return Err((StatusCode::BAD_GATEWAY, format!("Failed reading HF body: {e}")));
            }
        };
        state.circuit_breaker.record_success(&host);
        state.inc_disk_cache_miss();
        atomic_write_disk_cache(&state.cache, &cache_path, &bytes).await;
        state.invalidate_stats_cache();
        return Ok((bytes.to_vec(), "MISS"));
    }

    if let Some(portal_rel_base) = base_url.strip_prefix("/portals/") {
        let effective_rel = format!("{portal_rel_base}{rel_clean}");
        let mut parts = effective_rel.splitn(2, '/');
        let portal = parts.next().unwrap_or("");
        let inside = parts.next().unwrap_or("");
        if !matches!(portal, "cgm" | "icm" | "igm" | "ism") {
            return Err((StatusCode::BAD_REQUEST, "Invalid portal".to_string()));
        }
        let local_path = safe_join_relative(&state.portals_dir, &effective_rel)
            .ok_or_else(|| (StatusCode::BAD_REQUEST, "Invalid portal asset path".to_string()))?;

        if let Ok(bytes) = tokio::fs::read(&local_path).await {
            return Ok((bytes, "BUNDLED"));
        }

        if let Some(upstream_url) = resolve_portal_fallback_url(portal, inside) {
            let fallback_root = state.cache.root().join("portals-fallback");
            let cache_path = safe_join_relative(&fallback_root, &effective_rel)
                .ok_or_else(|| (StatusCode::BAD_REQUEST, "Invalid fallback cache path".to_string()))?;
            let mut stale_fallback: Option<Vec<u8>> = None;
            if let Some(read) = state.cache.read_path_checked(&cache_path) {
                match read.status {
                    DiskCacheEntryStatus::Fresh => {
                        state.inc_disk_cache_hit();
                        return Ok((read.bytes, "HIT"));
                    }
                    DiskCacheEntryStatus::Stale => {
                        stale_fallback = Some(read.bytes);
                    }
                }
            }
            let host = cache::extract_url_host(&upstream_url);
            if !state.circuit_breaker.allow_request(&host) {
                state.inc_circuit_open_skip();
                if let Some(stale) = stale_fallback {
                    state.inc_stale_serve();
                    return Ok((stale, "STALE"));
                }
            } else {
                match state.http_client.get(&upstream_url).send().await {
                    Ok(resp) if resp.status().is_success() => {
                        if let Ok(bytes) = resp.bytes().await {
                            state.circuit_breaker.record_success(&host);
                            state.inc_disk_cache_miss();
                            atomic_write_disk_cache(&state.cache, &cache_path, &bytes).await;
                            state.invalidate_stats_cache();
                            return Ok((bytes.to_vec(), "MISS"));
                        }
                        state.circuit_breaker.record_failure(&host);
                    }
                    Ok(resp) => {
                        if is_upstream_circuit_failure(resp.status()) {
                            state.circuit_breaker.record_failure(&host);
                        }
                    }
                    Err(_) => {
                        state.circuit_breaker.record_failure(&host);
                    }
                }
                if let Some(stale) = stale_fallback {
                    state.inc_stale_serve();
                    return Ok((stale, "STALE"));
                }
            }
        }
        return Err((StatusCode::NOT_FOUND, format!("Portal asset not found: {effective_rel}")));
    }

    Err((StatusCode::BAD_REQUEST, "Unsupported base_url".to_string()))
}

#[derive(Debug, Deserialize)]
struct HostedCatalogQuery {
    base_url: String,
}

async fn hosted_catalog_handler(
    State(state): State<AppState>,
    Query(q): Query<HostedCatalogQuery>,
) -> Response {
    let Some(base_url) = normalize_hosted_base_url(&q.base_url) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Invalid hosted base_url" })),
        )
            .into_response();
    };
    match fetch_hosted_asset_bytes(&state, &base_url, "catalog.json").await {
        Ok((bytes, cache_status)) => match serde_json::from_slice::<HostedCatalog>(&bytes) {
            Ok(catalog) => {
                let mut headers = HeaderMap::new();
                headers.insert("x-cgs-cache", HeaderValue::from_static(cache_status));
                (StatusCode::OK, headers, Json(catalog)).into_response()
            }
            Err(e) => (
                StatusCode::BAD_GATEWAY,
                Json(serde_json::json!({ "error": format!("Invalid catalog.json: {e}") })),
            )
                .into_response(),
        },
        Err((status, msg)) => (status, Json(serde_json::json!({ "error": msg }))).into_response(),
    }
}

#[derive(Debug, Deserialize)]
struct HostedSpectrumQuery {
    base_url: String,
    #[serde(default)]
    sid: Option<String>,
    #[serde(default)]
    impact_b: Option<f64>,
    #[serde(default)]
    azimuth_deg: Option<f64>,
    #[serde(default)]
    inclination_deg: Option<f64>,
}

#[derive(Debug, Serialize)]
struct HostedSpectrumResponse {
    provenance: &'static str,
    cache_status: &'static str,
    sid: String,
    entry: HostedSightlineEntry,
    v_sys: f64,
    tngs_version: u8,
    skipped_lines: Vec<String>,
    lines: HashMap<String, TngsLine>,
    components: Option<HostedComponentsParsed>,
}

fn select_hosted_entry<'a>(
    catalog: &'a HostedCatalog,
    requested_sid: Option<&str>,
    impact_b: Option<f64>,
    azimuth_deg: Option<f64>,
    inclination_deg: Option<f64>,
) -> Option<&'a HostedSightlineEntry> {
    if catalog.entries.is_empty() {
        return None;
    }
    if let Some(sid) = requested_sid.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(hit) = catalog.entries.iter().find(|e| e.id == sid) {
            return Some(hit);
        }
    }

    let r200_kpc = catalog
        .galaxy
        .as_ref()
        .and_then(|g| g.get("R200c_kpc"))
        .and_then(|v| v.as_f64())
        .filter(|v| v.is_finite() && *v > 0.0)
        .unwrap_or(246.4);

    if let Some(target_b) = impact_b.filter(|x| x.is_finite()) {
        let target_az = azimuth_deg.filter(|x| x.is_finite()).unwrap_or(0.0);
        let target_inc = inclination_deg.filter(|x| x.is_finite());
        return catalog.entries.iter().min_by(|a, b| {
            let score_of = |e: &HostedSightlineEntry| -> f64 {
                let rho = e.b_kpc / r200_kpc;
                let db = (rho - target_b).abs() / 0.05;
                let daz = (((e.azimuth_deg - target_az + 540.0).rem_euclid(360.0)) - 180.0).abs() / 30.0;
                let dinc = match (target_inc, e.inclination_deg) {
                    (Some(ti), Some(ei)) => (ti - ei).abs() / 25.0,
                    _ => 0.0,
                };
                db + daz + dinc
            };
            score_of(a)
                .partial_cmp(&score_of(b))
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| a.id.cmp(&b.id))
        });
    }

    // Default showcase selection: prioritize starred / showcase / low-rank entries with components
    catalog.entries.iter().max_by(|a, b| {
        let key = |e: &HostedSightlineEntry| {
            (
                i32::from(e.star.unwrap_or(false)),
                e.n_showcase_ions.unwrap_or(0),
                i32::from(e.has_components),
                -(e.rank.unwrap_or(1_000_000)),
            )
        };
        key(a).cmp(&key(b)).then_with(|| b.id.cmp(&a.id))
    })
}

async fn hosted_spectrum_handler(
    State(state): State<AppState>,
    Query(q): Query<HostedSpectrumQuery>,
) -> Response {
    let Some(base_url) = normalize_hosted_base_url(&q.base_url) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Invalid hosted base_url" })),
        )
            .into_response();
    };

    let (cat_bytes, cat_cache) = match fetch_hosted_asset_bytes(&state, &base_url, "catalog.json").await {
        Ok(v) => v,
        Err((st, msg)) => return (st, Json(serde_json::json!({ "error": msg }))).into_response(),
    };
    let catalog: HostedCatalog = match serde_json::from_slice(&cat_bytes) {
        Ok(c) => c,
        Err(e) => {
            return (
                StatusCode::BAD_GATEWAY,
                Json(serde_json::json!({ "error": format!("Invalid catalog.json: {e}") })),
            )
                .into_response();
        }
    };

    let Some(entry) = select_hosted_entry(
        &catalog,
        q.sid.as_deref(),
        q.impact_b,
        q.azimuth_deg,
        q.inclination_deg,
    )
    .cloned()
    else {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "Catalog has no sightline entries" })),
        )
            .into_response();
    };

    if !is_valid_sightline_id(&entry.id) {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Invalid sightline ID in catalog" })),
        )
            .into_response();
    }

    let bin_rel = format!("s/{}.bin", entry.id);
    let (bin_bytes, bin_cache) = match fetch_hosted_asset_bytes(&state, &base_url, &bin_rel).await {
        Ok(v) => v,
        Err((st, msg)) => return (st, Json(serde_json::json!({ "error": msg }))).into_response(),
    };

    let key_refs: Vec<&str> = if catalog.ions.is_empty() {
        TNGS_REGISTRY_KEYS.to_vec()
    } else {
        catalog.ions.iter().map(String::as_str).collect()
    };
    let decoded = match decode_tngs_bytes(&bin_bytes, Some(&key_refs)) {
        Ok(d) => d,
        Err(e) => {
            return (
                StatusCode::BAD_GATEWAY,
                Json(serde_json::json!({ "error": format!("Failed decoding {bin_rel}: {e}") })),
            )
                .into_response();
        }
    };

    // Try lightweight per-sightline slice `c/<sid>.json` first, then fall back to `components.json`
    let slice_rel = format!("c/{}.json", entry.id);
    let components = match fetch_hosted_asset_bytes(&state, &base_url, &slice_rel).await {
        Ok((bytes, _)) => serde_json::from_slice::<serde_json::Value>(&bytes)
            .ok()
            .and_then(|v| parse_components_for_sightline(&v, &entry.id)),
        Err(_) => match fetch_hosted_asset_bytes(&state, &base_url, "components.json").await {
            Ok((bytes, _)) => serde_json::from_slice::<serde_json::Value>(&bytes)
                .ok()
                .and_then(|v| parse_components_for_sightline(&v, &entry.id)),
            Err(_) => None,
        },
    };

    let v_sys = decoded.v_sys.unwrap_or(entry.v_sys);
    let cache_status = if bin_cache == "STALE" || cat_cache == "STALE" {
        "STALE"
    } else if bin_cache == "HIT" || cat_cache == "HIT" {
        "HIT"
    } else {
        bin_cache
    };

    let mut headers = HeaderMap::new();
    headers.insert("x-cgs-cache", HeaderValue::from_static(cache_status));
    let payload = HostedSpectrumResponse {
        provenance: "THOR · CLOUDY c17.03 (HF SSD)",
        cache_status,
        sid: entry.id.clone(),
        entry,
        v_sys,
        tngs_version: decoded.version,
        skipped_lines: decoded.skipped,
        lines: decoded.lines,
        components,
    };
    (StatusCode::OK, headers, Json(payload)).into_response()
}

#[derive(Debug, Deserialize)]
struct FsListQuery {
    #[serde(default)]
    dir: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FsEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size_bytes: u64,
    pub is_hdf5: bool,
    #[serde(default)]
    pub is_simulation: bool,
    #[serde(default)]
    pub is_snapshot_dir: bool,
    #[serde(default)]
    pub shard_count: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub format: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FsShortcut {
    pub label: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FsListResponse {
    pub current_dir: String,
    pub parent_dir: Option<String>,
    pub entries: Vec<FsEntry>,
    pub home_dir: Option<String>,
    pub shortcuts: Vec<FsShortcut>,
}

fn is_hdf5_path(path: &std::path::Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.eq_ignore_ascii_case("hdf5") || ext.eq_ignore_ascii_case("h5"))
        .unwrap_or(false)
}

fn simulation_format_badge(path: &std::path::Path) -> Option<&'static str> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase());
    match ext.as_deref() {
        Some("hdf5" | "h5") => Some("hdf5"),
        Some("fits" | "fit" | "fts") => Some("fits"),
        Some("npz") => Some("npz"),
        Some("npy") => Some("npy"),
        Some("cgs-snap") => Some("cgs1"),
        _ => None,
    }
}

/// Parse `<prefix>.<digits>.(hdf5|h5)` for fast multi-file shard collapsing in `/api/fs/list`.
fn parse_dot_hdf5_shard(file_name: &str) -> Option<(String, u32, String)> {
    let dot_ext = file_name.rfind('.')?;
    let ext = file_name[dot_ext + 1..].to_ascii_lowercase();
    if ext != "hdf5" && ext != "h5" {
        return None;
    }
    let stem = &file_name[..dot_ext];
    let dot_idx = stem.rfind('.')?;
    let prefix = &stem[..dot_idx];
    let digits = &stem[dot_idx + 1..];
    if prefix.is_empty() || digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let idx = digits.parse::<u32>().ok()?;
    Some((prefix.to_string(), idx, ext))
}

/// Fast peek inside a child directory to detect `snapdir_*` / multi-file HDF5 shard folders
/// without opening any HDF5 files or stalling on massive non-simulation directories.
fn peek_snapshot_dir(dir_path: &std::path::Path, dir_name: &str) -> Option<(usize, u64)> {
    if matches!(
        dir_name,
        "node_modules" | "target" | ".git" | "proc" | "sys" | "dev" | "__pycache__"
    ) {
        return None;
    }
    let rd = std::fs::read_dir(dir_path).ok()?;
    let mut groups: HashMap<(String, String), Vec<(u32, PathBuf)>> = HashMap::new();
    let mut scanned = 0usize;

    for item in rd {
        scanned += 1;
        if scanned > 4096 {
            break;
        }
        let Ok(ent) = item else { continue };
        let fname = ent.file_name().to_string_lossy().into_owned();
        if let Some((prefix, idx, ext)) = parse_dot_hdf5_shard(&fname) {
            groups
                .entry((prefix, ext))
                .or_default()
                .push((idx, ent.path()));
        }
    }

    let best = groups.into_values().max_by_key(|v| v.len())?;
    let count = best.len();
    let looks_like_snapdir = dir_name.to_ascii_lowercase().starts_with("snapdir");
    if count >= 2 || (looks_like_snapdir && count >= 1) {
        let total_bytes = if count <= 32 {
            best.iter()
                .filter_map(|(_, p)| std::fs::metadata(p).ok().map(|m| m.len()))
                .sum()
        } else {
            let first_len = best
                .iter()
                .min_by_key(|(idx, _)| *idx)
                .and_then(|(_, p)| std::fs::metadata(p).ok().map(|m| m.len()))
                .unwrap_or(0);
            first_len.saturating_mul(count as u64)
        };
        Some((count, total_bytes))
    } else {
        None
    }
}

fn collect_fs_shortcuts(home_dir: Option<&std::path::Path>) -> Vec<FsShortcut> {
    let mut shortcuts = Vec::new();
    let mut seen = HashSet::new();

    if let Some(home) = home_dir {
        if home.is_dir() && std::fs::read_dir(home).is_ok() {
            let p = home.to_string_lossy().into_owned();
            if seen.insert(p.clone()) {
                shortcuts.push(FsShortcut {
                    label: "Home".to_string(),
                    path: p,
                });
            }
        }
    }

    let scratch_root = std::path::Path::new("/scratch");
    if scratch_root.is_dir() {
        let user_scratch = std::env::var("USER")
            .ok()
            .map(|u| u.trim().to_string())
            .filter(|u| !u.is_empty())
            .map(|u| scratch_root.join(u))
            .filter(|p| p.is_dir() && std::fs::read_dir(p).is_ok());

        let target = if let Some(us) = user_scratch {
            std::fs::canonicalize(&us).ok()
        } else if std::fs::read_dir(scratch_root).is_ok() {
            std::fs::canonicalize(scratch_root).ok()
        } else {
            None
        };

        if let Some(canon) = target {
            let p = canon.to_string_lossy().into_owned();
            if seen.insert(p.clone()) {
                shortcuts.push(FsShortcut {
                    label: "/scratch".to_string(),
                    path: p,
                });
            }
        }
    }

    shortcuts
}

fn list_local_fs_dir(requested_dir: Option<String>) -> Result<FsListResponse, String> {
    let home_dir = std::env::var("HOME")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .and_then(|p| std::fs::canonicalize(p).ok())
        .filter(|p| p.is_dir());

    let canonical = match requested_dir.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => {
            let expanded = if raw == "~" {
                home_dir
                    .clone()
                    .ok_or_else(|| "HOME directory is not set".to_string())?
            } else if let Some(rest) = raw.strip_prefix("~/") {
                home_dir
                    .as_ref()
                    .ok_or_else(|| "HOME directory is not set".to_string())?
                    .join(rest)
            } else {
                PathBuf::from(raw)
            };
            std::fs::canonicalize(&expanded)
                .map_err(|e| format!("Cannot resolve directory '{}': {e}", expanded.display()))?
        }
        None => std::env::current_dir()
            .ok()
            .and_then(|p| std::fs::canonicalize(p).ok())
            .filter(|p| p.is_dir())
            .or_else(|| home_dir.clone())
            .unwrap_or_else(|| PathBuf::from("/")),
    };

    if !canonical.is_dir() {
        return Err(format!("Path is not a directory: {}", canonical.display()));
    }

    let read_dir = std::fs::read_dir(&canonical)
        .map_err(|e| format!("Cannot read directory '{}': {e}", canonical.display()))?;

    let mut entries = Vec::new();
    // Collect dot-indexed HDF5 shard candidates in this directory to collapse >=2 siblings
    // (e.g. snapshot_600.0.hdf5 .. snapshot_600.679.hdf5 -> 1 collapsed entry)
    type ShardGroupKey = (String, String);
    type ShardItem = (u32, String, String, u64);
    let mut shard_groups: HashMap<ShardGroupKey, Vec<ShardItem>> = HashMap::new();

    for item in read_dir {
        let Ok(entry) = item else {
            continue;
        };
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.is_empty() || name.starts_with('.') {
            continue;
        }

        let entry_path = entry.path();
        let file_type = match entry.file_type() {
            Ok(ft) => ft,
            Err(_) => continue,
        };

        let (is_dir, is_file, size_bytes, is_symlink) = if file_type.is_symlink() {
            match std::fs::metadata(&entry_path) {
                Ok(meta) => (
                    meta.is_dir(),
                    meta.is_file(),
                    if meta.is_dir() { 0 } else { meta.len() },
                    true,
                ),
                Err(_) => continue,
            }
        } else if file_type.is_dir() {
            (true, false, 0, false)
        } else if file_type.is_file() {
            if simulation_format_badge(&entry_path).is_none() {
                continue;
            }
            match entry.metadata() {
                Ok(meta) => (false, true, meta.len(), false),
                Err(_) => continue,
            }
        } else {
            continue;
        };

        let fmt_badge = if !is_dir && is_file {
            simulation_format_badge(&entry_path)
        } else {
            None
        };
        if !is_dir && fmt_badge.is_none() {
            continue;
        }

        let resolved_path = if is_symlink {
            match std::fs::canonicalize(&entry_path) {
                Ok(p) => p,
                Err(_) => continue,
            }
        } else {
            canonical.join(&name)
        };

        if is_dir {
            if let Some((shard_count, snap_bytes)) = peek_snapshot_dir(&resolved_path, &name) {
                entries.push(FsEntry {
                    name,
                    path: resolved_path.to_string_lossy().into_owned(),
                    is_dir: true,
                    size_bytes: snap_bytes,
                    is_hdf5: true,
                    is_simulation: true,
                    is_snapshot_dir: true,
                    shard_count,
                    format: Some("hdf5-multifile".to_string()),
                });
            } else {
                entries.push(FsEntry {
                    name,
                    path: resolved_path.to_string_lossy().into_owned(),
                    is_dir: true,
                    size_bytes: 0,
                    is_hdf5: false,
                    is_simulation: false,
                    is_snapshot_dir: false,
                    shard_count: 0,
                    format: None,
                });
            }
            continue;
        }

        // Group numbered HDF5 shard files so 2..680 shards collapse into a single entry
        if is_hdf5_path(&entry_path) {
            if let Some((prefix, idx, ext)) = parse_dot_hdf5_shard(&name) {
                shard_groups.entry((prefix, ext)).or_default().push((
                    idx,
                    name,
                    resolved_path.to_string_lossy().into_owned(),
                    size_bytes,
                ));
                continue;
            }
        }

        let is_hdf5 = is_hdf5_path(&entry_path);
        entries.push(FsEntry {
            name,
            path: resolved_path.to_string_lossy().into_owned(),
            is_dir: false,
            size_bytes,
            is_hdf5,
            is_simulation: true,
            is_snapshot_dir: false,
            shard_count: 1,
            format: fmt_badge.map(String::from),
        });
    }

    for (_group_key, mut shards) in shard_groups {
        shards.sort_by_key(|(idx, _, _, _)| *idx);
        let count = shards.len();
        let total_bytes: u64 = shards.iter().map(|(_, _, _, sz)| *sz).sum();
        let (_, first_name, first_path, _) = shards.remove(0);
        if count >= 2 {
            entries.push(FsEntry {
                name: first_name,
                path: first_path,
                is_dir: false,
                size_bytes: total_bytes,
                is_hdf5: true,
                is_simulation: true,
                is_snapshot_dir: true,
                shard_count: count,
                format: Some("hdf5-multifile".to_string()),
            });
        } else {
            entries.push(FsEntry {
                name: first_name,
                path: first_path,
                is_dir: false,
                size_bytes: total_bytes,
                is_hdf5: true,
                is_simulation: true,
                is_snapshot_dir: false,
                shard_count: 1,
                format: Some("hdf5".to_string()),
            });
        }
    }

    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()))
            .then_with(|| a.name.cmp(&b.name))
    });

    let parent_dir = canonical
        .parent()
        .map(|p| p.to_string_lossy().into_owned());
    let shortcuts = collect_fs_shortcuts(home_dir.as_deref());

    Ok(FsListResponse {
        current_dir: canonical.to_string_lossy().into_owned(),
        parent_dir,
        entries,
        home_dir: home_dir.map(|p| p.to_string_lossy().into_owned()),
        shortcuts,
    })
}

async fn fs_list_handler(Query(query): Query<FsListQuery>) -> Response {
    let dir = query.dir;
    let res = tokio::task::spawn_blocking(move || list_local_fs_dir(dir)).await;
    match res {
        Ok(Ok(payload)) => (StatusCode::OK, Json(payload)).into_response(),
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Filesystem list worker failed: {e}") })),
        )
            .into_response(),
    }
}

fn guess_content_type(path: &str) -> &'static str {
    let lower = path.to_ascii_lowercase();
    if lower.ends_with(".html") || lower.ends_with(".htm") {
        "text/html; charset=utf-8"
    } else if lower.ends_with(".js") || lower.ends_with(".mjs") {
        "application/javascript; charset=utf-8"
    } else if lower.ends_with(".css") {
        "text/css; charset=utf-8"
    } else if lower.ends_with(".json") || lower.ends_with(".webmanifest") {
        "application/json"
    } else if lower.ends_with(".wasm") {
        "application/wasm"
    } else if lower.ends_with(".svg") {
        "image/svg+xml"
    } else if lower.ends_with(".png") {
        "image/png"
    } else if lower.ends_with(".webp") {
        "image/webp"
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        "image/jpeg"
    } else if lower.ends_with(".ico") {
        "image/x-icon"
    } else if lower.ends_with(".woff2") {
        "font/woff2"
    } else if lower.ends_with(".woff") {
        "font/woff"
    } else if lower.ends_with(".ttf") {
        "font/ttf"
    } else if lower.ends_with(".mp3") {
        "audio/mpeg"
    } else if lower.ends_with(".m4a") || lower.ends_with(".mp4") {
        "audio/mp4"
    } else if lower.ends_with(".wav") {
        "audio/wav"
    } else if lower.ends_with(".ogg") {
        "audio/ogg"
    } else if lower.ends_with(".vtt") {
        "text/vtt; charset=utf-8"
    } else if lower.ends_with(".csv") {
        "text/csv"
    } else {
        "application/octet-stream"
    }
}

/// Start the HTTP/WS server on `bind_addr`.
pub async fn serve(bind_addr: &str, state: AppState) -> Result<(), std::io::Error> {
    state.notebook.set_bind_addr(bind_addr);
    prewarm_bridge_inspect_daemon();
    let router = build_router(state);
    let listener = tokio::net::TcpListener::bind(bind_addr).await?;
    tracing::info!("Cosmic Gas Studio server listening on http://{bind_addr}");
    axum::serve(
        listener,
        router.into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::Request;
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    #[tokio::test]
    async fn test_axum_end_to_end_api() {
        let state = AppState::new("ui/dist", "/tmp/cgs-server-test-cache");
        let app = build_router(state);

        // 1. GET /api/health
        let resp = app
            .clone()
            .oneshot(Request::builder().uri("/api/health").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);

        // 2. GET /api/catalogs
        let resp = app
            .clone()
            .oneshot(Request::builder().uri("/api/catalogs").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let cat: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(cat["atlases"].as_array().unwrap().len(), 4);

        // 3. POST /api/snapshot/open (instant demo-cgm)
        let open_body = serde_json::json!({
            "path_or_preset": "demo-cgm",
            "num_cells": 25000
        });
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/snapshot/open")
                    .header("content-type", "application/json")
                    .body(Body::from(open_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);

        // 4. POST /api/ray/cast (native KD-tree + 16-ion Voigt)
        let ray_body = serde_json::json!({
            "ray": {
                "origin_kpc": [20.0, 5.0, -200.0],
                "direction": [0.0, 0.0, 1.0],
                "length_kpc": 400.0,
                "num_samples": 256
            },
            "synthesis": {
                "v_min_kms": -500.0,
                "v_max_kms": 500.0,
                "num_pixels": 401,
                "b_turb_kms": 5.0,
                "resolving_power": 20000.0,
                "snr": 30.0,
                "noise_seed": 42,
                "run_voigt_fit": false
            }
        });
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/ray/cast")
                    .header("content-type", "application/json")
                    .body(Body::from(ray_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let rc: serde_json::Value = serde_json::from_slice(&body).unwrap();
        let los_arr = rc["los_profile"]
            .as_array()
            .expect("/api/ray/cast response must include los_profile array");
        assert!(!los_arr.is_empty(), "los_profile must be non-empty");
        assert!(
            los_arr.len() <= 256,
            "los_profile must be capped at <= 256 samples"
        );
        let mut prev_s = f64::NEG_INFINITY;
        for item in los_arr {
            let s = item["s_kpc"].as_f64().unwrap();
            assert!(s > prev_s, "los_profile s_kpc must be strictly increasing");
            prev_s = s;
            assert!(item["log_nh"].as_f64().is_some());
            assert!(item["log_t"].as_f64().is_some());
            assert!(item["log_z"].as_f64().is_some());
            assert!(item["v_los_kms"].as_f64().is_some());
        }
        let spectra_arr = rc["spectra"].as_array().unwrap();
        assert_eq!(spectra_arr.len(), 16);
        for spec in spectra_arr {
            let kin = &spec["kinematics"];
            assert!(kin.is_object(), "Every /api/ray/cast ion must include kinematics object");
            assert!(kin["ew_ma"].as_f64().unwrap() >= 0.0);
            assert!(kin["ew_err_ma"].as_f64().unwrap() > 0.0);
            assert!(kin["dv90_kms"].as_f64().unwrap() >= 0.0);
            assert!(kin["v05_kms"].as_f64().is_some());
            assert!(kin["v95_kms"].as_f64().is_some());
            assert!(kin["v_centroid_kms"].as_f64().is_some());
            assert!(kin["log_n_aod"].as_f64().is_some());
            assert!(kin["saturated"].as_bool().is_some());
        }

        // 5. POST /api/volume/voxelize (TEMET Pth binary f32 stream)
        let vol_body = serde_json::json!({
            "center_kpc": [0.0, 0.0, 0.0],
            "half_width_kpc": 150.0,
            "resolution": 32,
            "field": "Pth",
            "encoding": "f32"
        });
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/volume/voxelize")
                    .header("content-type", "application/json")
                    .body(Body::from(vol_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers().get("x-cgs-dtype").unwrap().to_str().unwrap(),
            "f32"
        );
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(bytes.len(), 32 * 32 * 32 * 4);

        // 6. GET /api/emission-lines (12 CLOUDY c17.03 lines)
        let resp = app
            .clone()
            .oneshot(Request::builder().uri("/api/emission-lines").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let el: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(el["lines"].as_array().unwrap().len(), 12);
        assert_eq!(el["lines"][0]["id"], "Ha_6563");
        assert_eq!(el["lines"][11]["id"], "FeXXV_1.85");

        // 7. POST /api/volume/voxelize (CLOUDY c17.03 SB_OVII_21.6)
        let sb_body = serde_json::json!({
            "center_kpc": [0.0, 0.0, 0.0],
            "half_width_kpc": 150.0,
            "resolution": 16,
            "field": "SB_OVII_21.6",
            "encoding": "f32"
        });
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/volume/voxelize")
                    .header("content-type", "application/json")
                    .body(Body::from(sb_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers().get("x-cgs-line-id").unwrap().to_str().unwrap(),
            "OVII_21.6"
        );
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(bytes.len(), 16 * 16 * 16 * 4);

        // 8. GET /api/telemetry (verify perf counters updated)
        let resp = app
            .clone()
            .oneshot(Request::builder().uri("/api/telemetry").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let tel: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(tel["total_raycasts"].as_u64().unwrap(), 1);
        assert_eq!(tel["total_voxelizations"].as_u64().unwrap(), 2);
    }

    #[test]
    fn test_semver_comparison() {
        assert!(is_newer_semver("v0.3.1", "0.3.0"));
        assert!(is_newer_semver("0.4.0", "0.3.0"));
        assert!(is_newer_semver("1.0.0", "0.9.9"));
        assert!(!is_newer_semver("v0.3.0", "0.3.0"));
        assert!(!is_newer_semver("0.2.9", "0.3.0"));
    }

    #[tokio::test]
    async fn test_check_update_and_per_object_volume_and_spectrum() {
        let state = AppState::new("ui/dist", "/tmp/cgs-server-test-cache-v3");
        let app = build_router(state);

        // 1. GET /api/check-update (must succeed gracefully even for private repo / offline)
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/check-update")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let upd: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(upd["current_version"], "0.6.0");
        assert!(upd["latest_version"].is_string());
        assert!(upd["update_available"].is_boolean());
        assert!(upd["release_url"]
            .as_str()
            .unwrap()
            .contains("cosmic-gas-studio/releases"));
        assert!(upd["assets"].is_array());
        assert_eq!(upd["platform"], std::env::consts::OS);
        assert_eq!(upd["arch"], std::env::consts::ARCH);
        assert!(upd["status"].is_string());

        // 2. GET /api/volume for two distinct catalog objects -> distinct & deterministic
        let uri_a = "/api/volume?object_id=cgm-488530&scale=CGM&suite=TNG50-1&box_size=492.8&field=nH&resolution=16";
        let uri_b = "/api/volume?object_id=cgm-342447&scale=CGM&suite=TNG50-1&box_size=807.2&field=nH&resolution=16";

        let resp_a1 = app
            .clone()
            .oneshot(Request::builder().uri(uri_a).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(resp_a1.status(), StatusCode::OK);
        assert_eq!(
            resp_a1.headers().get("x-cgs-object-id").unwrap().to_str().unwrap(),
            "cgm-488530"
        );
        let bytes_a1 = resp_a1.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(bytes_a1.len(), 16 * 16 * 16 * 4);

        let resp_a2 = app
            .clone()
            .oneshot(Request::builder().uri(uri_a).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(resp_a2.status(), StatusCode::OK);
        let bytes_a2 = resp_a2.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(bytes_a1, bytes_a2, "Volume synthesis must be deterministic");

        let resp_b = app
            .clone()
            .oneshot(Request::builder().uri(uri_b).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(resp_b.status(), StatusCode::OK);
        let bytes_b = resp_b.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(bytes_b.len(), 16 * 16 * 16 * 4);
        assert_ne!(bytes_a1, bytes_b, "Distinct catalog objects must yield distinct volumes");

        // 3. POST /api/volume with ISM object & box_size scaling
        let vol_ism = serde_json::json!({
            "object_id": "ism-RTML_50pc",
            "scale": "ISM",
            "suite": "RTML-Athena++",
            "box_size": 0.05,
            "field": "T",
            "resolution": 16
        });
        let resp_ism = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/volume")
                    .header("content-type", "application/json")
                    .body(Body::from(vol_ism.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_ism.status(), StatusCode::OK);
        assert_eq!(
            resp_ism.headers().get("x-cgs-scale").unwrap().to_str().unwrap(),
            "ISM"
        );

        // 4. GET /api/spectrum for two distinct catalog objects -> distinct & deterministic 16-ion spectra
        let spec_a_uri = "/api/spectrum?object_id=cgm-488530&scale=CGM&suite=TNG50-1&box_size=492.8&include_samples=false";
        let spec_b_uri = "/api/spectrum?object_id=cgm-342447&scale=CGM&suite=TNG50-1&box_size=807.2&include_samples=false";

        let resp_sa1 = app
            .clone()
            .oneshot(Request::builder().uri(spec_a_uri).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(resp_sa1.status(), StatusCode::OK);
        let sa1: serde_json::Value =
            serde_json::from_slice(&resp_sa1.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(sa1["object_id"], "cgm-488530");
        assert_eq!(sa1["spectra"].as_array().unwrap().len(), 16);

        let resp_sa2 = app
            .clone()
            .oneshot(Request::builder().uri(spec_a_uri).body(Body::empty()).unwrap())
            .await
            .unwrap();
        let sa2: serde_json::Value =
            serde_json::from_slice(&resp_sa2.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(
            sa1["total_nh_cm2"], sa2["total_nh_cm2"],
            "Spectrum synthesis must be deterministic"
        );

        let resp_sb = app
            .clone()
            .oneshot(Request::builder().uri(spec_b_uri).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(resp_sb.status(), StatusCode::OK);
        let sb: serde_json::Value =
            serde_json::from_slice(&resp_sb.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(sb["spectra"].as_array().unwrap().len(), 16);
        assert_ne!(
            sa1["total_nh_cm2"], sb["total_nh_cm2"],
            "Distinct catalog objects must yield distinct spectra"
        );

        // 5. POST /api/spectrum with ICM object
        let spec_icm = serde_json::json!({
            "object_id": "icm-cluster-0",
            "scale": "ICM",
            "suite": "TNG-Cluster",
            "box_size": 3200.0,
            "include_samples": false
        });
        let resp_sicm = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/spectrum")
                    .header("content-type", "application/json")
                    .body(Body::from(spec_icm.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_sicm.status(), StatusCode::OK);
        let sicm: serde_json::Value =
            serde_json::from_slice(&resp_sicm.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(sicm["scale"], "ICM");
        assert_eq!(sicm["box_size_kpc"], 3200.0);
        assert_eq!(sicm["spectra"].as_array().unwrap().len(), 16);
    }

    #[tokio::test]
    async fn test_hf_cache_proxy_validation_and_portal_serving() {
        let tmp_cache = std::env::temp_dir().join("cgs-server-test-hf-cache-v4");
        let _ = std::fs::remove_dir_all(&tmp_cache);
        let hf_cached_file = tmp_cache.join("hf/test-repo/resolve/main/cube.bin");
        std::fs::create_dir_all(hf_cached_file.parent().unwrap()).unwrap();
        std::fs::write(&hf_cached_file, b"CGS_CUBE_BYTES_1234").unwrap();

        let portals_root = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join("portals");
        let state = AppState::new("ui/dist", &tmp_cache).with_portals_dir(&portals_root);
        let app = build_router(state);

        // 1. Reject disallowed host
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/hf-cache?url=https://evil.example/cube.bin")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        // 2. Reject path traversal
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/hf-cache?url=https://huggingface.co/datasets/tanmay-starslab/test/../../etc/passwd")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        // 3. Local SSD cache HIT returns exact bytes
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/hf-cache?url=https://huggingface.co/datasets/tanmay-starslab/test-repo/resolve/main/cube.bin")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers().get("x-cgs-cache").unwrap().to_str().unwrap(),
            "HIT"
        );
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(&bytes[..], b"CGS_CUBE_BYTES_1234");

        // 4. Bundled portals serve index.html if portals/ exists
        if portals_root.join("cgm/index.html").exists() {
            for portal in ["ism", "cgm", "icm", "igm"] {
                let resp = app
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri(format!("/portals/{portal}/index.html"))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp.status(), StatusCode::OK, "portal {portal} should serve 200");
                assert!(
                    resp.headers()
                        .get(header::CONTENT_TYPE)
                        .unwrap()
                        .to_str()
                        .unwrap()
                        .contains("text/html")
                );
            }
        }
        let _ = std::fs::remove_dir_all(&tmp_cache);
    }

    #[tokio::test]
    async fn test_multilevel_volume_endpoints() {
        let state = AppState::new("ui/dist", "/tmp/cgs-server-test-cache-ml");
        let app = build_router(state);

        // Open synthetic CGM snapshot
        let open_body = serde_json::json!({
            "path_or_preset": "demo-cgm",
            "num_cells": 25000
        });
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/snapshot/open")
                    .header("content-type", "application/json")
                    .body(Body::from(open_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);

        // 1. POST /api/volume/multilevel (gas field nH -> 3 * N^3 uint8)
        let n = 16usize;
        let ml_body = serde_json::json!({
            "center_kpc": [0.0, 0.0, 0.0],
            "half_width_kpc": 200.0,
            "resolution": n,
            "field": "nH"
        });
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/volume/multilevel")
                    .header("content-type", "application/json")
                    .body(Body::from(ml_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers().get("x-cgs-dtype").unwrap().to_str().unwrap(),
            "u8"
        );
        assert_eq!(
            resp.headers().get("x-cgs-levels").unwrap().to_str().unwrap(),
            "5"
        );
        assert_eq!(
            resp.headers().get("x-cgs-channels").unwrap().to_str().unwrap(),
            "1"
        );
        let hw_hdr = resp
            .headers()
            .get("x-cgs-half-widths-kpc")
            .unwrap()
            .to_str()
            .unwrap()
            .to_string();
        let hws: Vec<f64> = hw_hdr.split(',').map(|s| s.parse().unwrap()).collect();
        assert_eq!(hws.len(), 5);
        assert!((hws[0] - 200.0).abs() < 1e-4);
        assert!((hws[1] - 50.0).abs() < 1e-4);
        assert!((hws[2] - 12.5).abs() < 1e-4);
        assert!((hws[3] - 3.125).abs() < 1e-4);
        assert!((hws[4] - 0.75).abs() < 1e-4);
        let lo: f32 = resp.headers().get("x-cgs-lo").unwrap().to_str().unwrap().parse().unwrap();
        let hi: f32 = resp.headers().get("x-cgs-hi").unwrap().to_str().unwrap().parse().unwrap();
        assert!(hi > lo);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(bytes.len(), 5 * n * n * n);

        // 2. POST /api/volume/multilevel (stars_gri -> 5 * 4 * N^3 RGBA8)
        let stars_body = serde_json::json!({
            "center_kpc": [0.0, 0.0, 0.0],
            "half_width_kpc": 200.0,
            "resolution": n,
            "field": "stars_gri"
        });
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/volume/multilevel")
                    .header("content-type", "application/json")
                    .body(Body::from(stars_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers().get("x-cgs-dtype").unwrap().to_str().unwrap(),
            "rgba8"
        );
        assert_eq!(
            resp.headers().get("x-cgs-channels").unwrap().to_str().unwrap(),
            "4"
        );
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(bytes.len(), 5 * 4 * n * n * n);

        // 3. GET /api/volume/multilevel (ion OVI + JSON metadata mode)
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/volume/multilevel?field=OVI&resolution=16&encoding=json")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let meta: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(meta["field_name"], "OVI");
        assert_eq!(meta["levels"].as_array().unwrap().len(), 5);
        assert!(meta["levels"][2]["non_empty_voxels"].as_u64().unwrap() > 0);
    }

    #[tokio::test]
    async fn test_local_viz_manifest_and_gzipped_cubes() {
        use flate2::read::GzDecoder;
        use std::io::Read;

        let portals_root = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join("portals");
        let state = AppState::new("ui/dist", "/tmp/cgs-server-test-cache-localviz")
            .with_portals_dir(&portals_root);
        let app = build_router(state);

        // Open a fast synthetic CGM snapshot
        let open_body = serde_json::json!({
            "path_or_preset": "demo-cgm",
            "num_cells": 20000
        });
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/snapshot/open")
                    .header("content-type", "application/json")
                    .body(Body::from(open_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);

        // 1. GET /api/local-viz/manifest_v2.json?n=16
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/local-viz/manifest_v2.json?n=16")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let manifest: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(manifest["schema"], "tng50-viz/2");
        assert_eq!(manifest["levels"]["L0"]["n"], 16);
        assert_eq!(manifest["levels"]["S0"]["n"], 16);
        assert!(manifest["gas"]["fields"]["nH"]["cubes"]["L0"]["webp"].is_null());
        assert!(manifest["gas"]["fields"]["nH"]["cubes"]["L0"]["gz"]["path"]
            .as_str()
            .unwrap()
            .starts_with("gas/L0/nH.u8.gz"));
        assert!(manifest["stars"]["cubes"]["S0"]["gz"]["path"]
            .as_str()
            .unwrap()
            .starts_with("stars/S0/gri.rgba.gz"));

        // 2. GET /api/local-viz/gas/L0/nH.u8.gz?n=16 -> valid gzipped n^3 bytes
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/local-viz/gas/L0/nH.u8.gz?n=16")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers()
                .get(header::CACHE_CONTROL)
                .unwrap()
                .to_str()
                .unwrap(),
            "no-store"
        );
        let gz_bytes = resp.into_body().collect().await.unwrap().to_bytes();
        assert!(gz_bytes.len() >= 2 && gz_bytes[0] == 0x1f && gz_bytes[1] == 0x8b);
        let mut raw_gas = Vec::new();
        GzDecoder::new(&gz_bytes[..])
            .read_to_end(&mut raw_gas)
            .unwrap();
        assert_eq!(raw_gas.len(), 16 * 16 * 16);
        assert!(raw_gas.iter().any(|&b| b > 0));

        // 3. GET /api/local-viz/stars/S0/gri.rgba.gz?n=16 -> valid gzipped 4*n^3 RGBA8 bytes
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/local-viz/stars/S0/gri.rgba.gz?n=16")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let gz_stars = resp.into_body().collect().await.unwrap().to_bytes();
        assert!(gz_stars.len() >= 2 && gz_stars[0] == 0x1f && gz_stars[1] == 0x8b);
        let mut raw_stars = Vec::new();
        GzDecoder::new(&gz_stars[..])
            .read_to_end(&mut raw_stars)
            .unwrap();
        assert_eq!(raw_stars.len(), 4 * 16 * 16 * 16);

        // 4. GET /api/local-viz/luts/luts.json -> 200 JSON (if portals/cgm/data/luts exists)
        if portals_root.join("cgm/data/luts/luts.json").exists() {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/local-viz/luts/luts.json")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
        }

        // 5. Rapid multi-scale switching via object_id preserves query params in cube URLs
        //    and does NOT clobber the active local HDF5 / demo snapshot.
        let resp_ism = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/local-viz/manifest_v2.json?n=16&object_id=ism-RTML_50pc&scale=ISM&suite=RTML&box_size=0.05")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_ism.status(), StatusCode::OK);
        let ism_manifest: serde_json::Value =
            serde_json::from_slice(&resp_ism.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        let ism_cube_path = ism_manifest["gas"]["fields"]["nH"]["cubes"]["L0"]["gz"]["path"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(
            ism_cube_path.contains("object_id=ism-RTML_50pc") && ism_cube_path.contains("scale=ISM"),
            "cube URL must stay self-contained for rapid scale switching: {ism_cube_path}"
        );

        // Fetch ISM cube directly via the returned manifest path while switching to ICM
        let resp_icm = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/local-viz/manifest_v2.json?n=16&object_id=icm-cluster-0&scale=ICM&suite=TNG-Cluster&box_size=3200")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_icm.status(), StatusCode::OK);

        let resp_ism_cube = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/local-viz/{ism_cube_path}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_ism_cube.status(), StatusCode::OK);

        // Active local snapshot (demo-cgm) must still be intact after catalog object_id queries
        let resp_local = app
            .oneshot(
                Request::builder()
                    .uri("/api/local-viz/manifest_v2.json?n=16")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_local.status(), StatusCode::OK);
        let local_manifest: serde_json::Value =
            serde_json::from_slice(&resp_local.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(
            local_manifest["galaxy"]["subhalo_id"],
            manifest["galaxy"]["subhalo_id"],
            "catalog object_id requests must not clobber the active local snapshot"
        );
    }

    type TngsV2LineSpec<'a> = (&'a [u8; 8], f64, f64, f64, &'a [u16]);

    fn build_tngs_v2_sample(v_sys: f64, lines: &[TngsV2LineSpec<'_>]) -> Vec<u8> {
        let mut buf = Vec::new();
        buf.extend_from_slice(b"TNGS");
        buf.push(2u8); // version 2
        buf.push(lines.len() as u8);
        buf.extend_from_slice(&[0u8, 0u8]);
        buf.extend_from_slice(&v_sys.to_le_bytes());
        for (key, u0, du, rest, samples) in lines {
            buf.extend_from_slice(*key);
            buf.extend_from_slice(&(samples.len() as u32).to_le_bytes());
            buf.extend_from_slice(&[0u8; 4]);
            buf.extend_from_slice(&u0.to_le_bytes());
            buf.extend_from_slice(&du.to_le_bytes());
            buf.extend_from_slice(&rest.to_le_bytes());
            for &q in *samples {
                buf.extend_from_slice(&q.to_le_bytes());
            }
        }
        buf
    }

    #[test]
    fn test_decode_tngs_v1_v2_and_gzip() {
        use flate2::write::GzEncoder;
        use flate2::Compression;
        use std::io::Write;

        let raw_v2 = build_tngs_v2_sample(
            29.5,
            &[
                (b"HI\0\0\0\0\0\0", -1500.0, 1.0, 1215.67, &[65535, 32768, 0]),
                (b"OVI\0\0\0\0\0", -1000.0, 1.0, 1031.926, &[65535, 16384]),
                (b"MgX\0\0\0\0\0", -500.0, 1.0, 609.79, &[65535, 65535]), // unknown -> skipped
            ],
        );

        // 1. Raw TNGS v2 decode
        let dec = decode_tngs_bytes(&raw_v2, None).expect("raw v2 decode");
        assert_eq!(dec.version, 2);
        assert_eq!(dec.v_sys, Some(29.5));
        assert_eq!(dec.skipped, vec!["MgX".to_string()]);
        assert_eq!(dec.lines.len(), 2);
        let hi = &dec.lines["HI"];
        assert_eq!(hi.n, 3);
        assert!((hi.flux[0] - 1.0).abs() < 1e-6);
        assert!((hi.flux[1] - 32768.0 / 65535.0).abs() < 1e-6);
        assert!((hi.flux[2] - 0.0).abs() < 1e-6);

        // 2. Gzip-wrapped TNGS v2 decode
        let mut gz = GzEncoder::new(Vec::new(), Compression::default());
        gz.write_all(&raw_v2).unwrap();
        let gz_bytes = gz.finish().unwrap();
        assert_eq!(&gz_bytes[0..2], &[0x1f, 0x8b]);
        let dec_gz = decode_tngs_bytes(&gz_bytes, None).expect("gzip v2 decode");
        assert_eq!(dec_gz.lines["OVI"].n, 2);
        assert!((dec_gz.lines["OVI"].flux[1] - 16384.0 / 65535.0).abs() < 1e-6);

        // 3. Trailing bytes rejected
        let mut trailing = raw_v2.clone();
        trailing.push(0);
        assert!(decode_tngs_bytes(&trailing, None).is_err());

        // 4. Duplicate key rejected
        let dup = build_tngs_v2_sample(
            0.0,
            &[
                (b"HI\0\0\0\0\0\0", -100.0, 1.0, 1215.67, &[65535]),
                (b"HI\0\0\0\0\0\0", -100.0, 1.0, 1215.67, &[65535]),
            ],
        );
        assert!(decode_tngs_bytes(&dup, None).is_err());

        // 5. Legacy TNGS v1 decode
        let mut v1 = Vec::new();
        v1.extend_from_slice(b"TNGS");
        v1.push(1u8);
        v1.push(3u8);
        v1.extend_from_slice(&[0u8, 0u8]);
        for (rest, samples) in [
            (1031.926_f64, &[65535u16, 32768u16][..]),
            (1025.722_f64, &[65535u16][..]), // HILyb skipped
            (977.020_f64, &[0u16, 65535u16][..]),
        ] {
            let lam0 = rest * (1.0 - 500.0 / C_KMS);
            let dlg = rest * (1.0 / C_KMS);
            v1.extend_from_slice(&(samples.len() as u32).to_le_bytes());
            v1.extend_from_slice(&lam0.to_le_bytes());
            v1.extend_from_slice(&dlg.to_le_bytes());
            v1.extend_from_slice(&rest.to_le_bytes());
            v1.extend_from_slice(&[0u8; 8]);
            for &q in samples {
                v1.extend_from_slice(&q.to_le_bytes());
            }
        }
        let dec_v1 = decode_tngs_bytes(&v1, None).expect("v1 decode");
        assert_eq!(dec_v1.version, 1);
        assert_eq!(dec_v1.v_sys, None);
        assert_eq!(dec_v1.skipped, vec!["HILyb".to_string()]);
        assert_eq!(dec_v1.lines.len(), 2);
        assert!((dec_v1.lines["OVI"].u0 + 500.0).abs() < 1e-6);
        assert!((dec_v1.lines["CIII"].du - 1.0).abs() < 1e-6);
    }

    #[test]
    fn test_components_parsing_and_annotate_limits() {
        let raw = serde_json::json!({
            "comp_keys": ["v", "dv", "logN", "dlogN", "b", "db", "region", "flag", "EW"],
            "params_tag": "vpfit/2",
            "fitter": "sbi-vpfit",
            "entries": {
                "rand_b031_a334_s175141482": {
                    "OVI": [
                        [-24.5, 1.2, 14.0, 0.05, 22.0, 1.5, 0, 0, 120.0],
                        [15.0, null, 15.2, null, 18.0, null, 0, 1, 280.0]
                    ],
                    "HI": [
                        { "v": 0.0, "dv": 0.5, "logN": 20.1, "dlogN": 0.03, "b": 30.0, "db": 1.0, "region": 0, "flag": 65, "EW": 1850.0 }
                    ],
                    "aod": {
                        "OVI": [14.7, [[0, -100.0, 100.0, 14.7]]]
                    }
                }
            }
        });
        let parsed = parse_components_for_sightline(&raw, "rand_b031_a334_s175141482")
            .expect("components parsed");
        assert_eq!(parsed.ions["OVI"].len(), 2);
        assert!(!parsed.ions["OVI"][0].is_lower_limit);
        assert!(parsed.ions["OVI"][1].is_lower_limit);
        // N_tot = 10^14.7 = 5.01187e14, M = 10^14.0 = 1e14 -> pool = 4.01187e14 -> log10 = 14.603
        assert_eq!(parsed.ions["OVI"][1].log_n_lo, Some(14.603));
        // HI has SAT|DAMPED (65) -> NOT a lower limit
        assert!(!parsed.ions["HI"][0].is_lower_limit);
        assert_eq!(parsed.ions["HI"][0].log_n_lo, None);
    }

    #[tokio::test]
    async fn test_hosted_catalog_and_spectrum_endpoints() {
        use flate2::write::GzEncoder;
        use flate2::Compression;
        use std::io::Write;

        let portals_root = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join("portals");

        // 1. Validate all 4 bundled portal catalog.json files deserialize cleanly with unknown fields tolerated
        for portal in ["cgm", "ism", "icm", "igm"] {
            let p = portals_root.join(portal).join("data/catalog.json");
            if p.exists() {
                let bytes = std::fs::read(&p).unwrap();
                let cat: HostedCatalog = serde_json::from_slice(&bytes)
                    .unwrap_or_else(|e| panic!("failed parsing {portal}/data/catalog.json: {e}"));
                assert!(
                    !cat.entries.is_empty(),
                    "{portal}/data/catalog.json should contain sightlines"
                );
            }
        }

        // 2. End-to-end SSD-cached HF hosted catalog + gzipped TNGS v2 spectrum + components.json
        let tmp_cache = std::env::temp_dir().join("cgs-server-test-hosted-spectra");
        let _ = std::fs::remove_dir_all(&tmp_cache);
        let hf_obj_dir = tmp_cache.join("hf/tng50-mwm31-web-3/resolve/main/342447");
        std::fs::create_dir_all(hf_obj_dir.join("s")).unwrap();

        let catalog_json = serde_json::json!({
            "version": 2,
            "ions": ["HI", "OVI"],
            "galaxy": { "sim": "TNG50-1", "subhalo_id": 342447, "R200c_kpc": 403.6 },
            "entries": [{
                "id": "rand_b045_a120_s99",
                "orientation": "random",
                "b_kpc": 45.2,
                "azimuth_deg": 120.0,
                "v_sys": 12.5,
                "source": "library",
                "lines": ["HI", "OVI"],
                "logN": { "HI": 17.4, "OVI": 14.55 },
                "has_components": true,
                "rank": 1,
                "n_showcase_ions": 2,
                "star": true
            }]
        });
        std::fs::write(
            hf_obj_dir.join("catalog.json"),
            serde_json::to_vec(&catalog_json).unwrap(),
        )
        .unwrap();

        let raw_bin = build_tngs_v2_sample(
            12.5,
            &[
                (b"HI\0\0\0\0\0\0", -500.0, 1.0, 1215.67, &[65535, 16384, 65535]),
                (b"OVI\0\0\0\0\0", -500.0, 1.0, 1031.926, &[65535, 32768, 65535]),
            ],
        );
        let mut gz = GzEncoder::new(Vec::new(), Compression::default());
        gz.write_all(&raw_bin).unwrap();
        std::fs::write(
            hf_obj_dir.join("s/rand_b045_a120_s99.bin"),
            gz.finish().unwrap(),
        )
        .unwrap();

        let comps_json = serde_json::json!({
            "comp_keys": ["v", "dv", "logN", "dlogN", "b", "db", "region", "flag", "EW"],
            "entries": {
                "rand_b045_a120_s99": {
                    "OVI": [[10.0, 0.8, 14.55, 0.04, 24.0, 1.2, 0, 0, 195.0]]
                }
            }
        });
        std::fs::write(
            hf_obj_dir.join("components.json"),
            serde_json::to_vec(&comps_json).unwrap(),
        )
        .unwrap();

        let state = AppState::new("ui/dist", &tmp_cache).with_portals_dir(&portals_root);
        let app = build_router(state);

        let base_url = "https://huggingface.co/datasets/tanmay-starslab/tng50-mwm31-web-3/resolve/main/342447/";
        let resp_cat = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/hosted/catalog?base_url={base_url}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_cat.status(), StatusCode::OK);
        assert_eq!(resp_cat.headers().get("x-cgs-cache").unwrap(), "HIT");

        let resp_spec = app
            .oneshot(
                Request::builder()
                    .uri(format!(
                        "/api/hosted/spectrum?base_url={base_url}&sid=rand_b045_a120_s99"
                    ))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_spec.status(), StatusCode::OK);
        let body = resp_spec.into_body().collect().await.unwrap().to_bytes();
        let spec: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(spec["provenance"], "THOR · CLOUDY c17.03 (HF SSD)");
        assert_eq!(spec["sid"], "rand_b045_a120_s99");
        assert_eq!(spec["tngs_version"], 2);
        assert_eq!(spec["lines"]["OVI"]["n"], 3);
        assert_eq!(spec["components"]["ions"]["OVI"][0]["logN"], 14.55);

        let _ = std::fs::remove_dir_all(&tmp_cache);
    }

    #[tokio::test]
    async fn test_fs_list_endpoint() {
        let tmp_root = std::env::temp_dir().join(format!(
            "cgs-server-test-fs-list-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_root);
        std::fs::create_dir_all(tmp_root.join("z_folder")).unwrap();
        std::fs::create_dir_all(tmp_root.join("a_folder")).unwrap();
        std::fs::create_dir_all(tmp_root.join(".hidden_dir")).unwrap();
        std::fs::write(tmp_root.join("snap_099.hdf5"), vec![0u8; 2048]).unwrap();
        std::fs::write(tmp_root.join("cutout.H5"), vec![1u8; 512]).unwrap();
        std::fs::write(tmp_root.join(".secret.hdf5"), vec![2u8; 64]).unwrap();
        std::fs::write(tmp_root.join("readme.txt"), b"ignore me").unwrap();

        let canon_root = std::fs::canonicalize(&tmp_root).unwrap();
        let state = AppState::new("ui/dist", "/tmp/cgs-server-test-cache-fs");
        let app = build_router(state);

        // 1. Explicit directory listing: sorted dirs first, then .hdf5/.h5 files, skipping dotfiles & non-HDF5
        let uri = format!("/api/fs/list?dir={}", canon_root.to_string_lossy());
        let resp = app
            .clone()
            .oneshot(Request::builder().uri(&uri).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let parsed: FsListResponse = serde_json::from_slice(&body).unwrap();

        assert_eq!(parsed.current_dir, canon_root.to_string_lossy());
        assert_eq!(
            parsed.parent_dir.as_deref(),
            canon_root.parent().and_then(|p| p.to_str())
        );

        let names: Vec<&str> = parsed.entries.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(
            names,
            vec!["a_folder", "z_folder", "cutout.H5", "snap_099.hdf5"]
        );

        assert!(parsed.entries[0].is_dir && !parsed.entries[0].is_hdf5);
        assert!(parsed.entries[1].is_dir && !parsed.entries[1].is_hdf5);
        assert!(!parsed.entries[2].is_dir && parsed.entries[2].is_hdf5);
        assert_eq!(parsed.entries[2].size_bytes, 512);
        assert!(!parsed.entries[3].is_dir && parsed.entries[3].is_hdf5);
        assert_eq!(parsed.entries[3].size_bytes, 2048);
        assert_eq!(
            parsed.entries[3].path,
            canon_root.join("snap_099.hdf5").to_string_lossy()
        );

        // 2. Default GET /api/fs/list (no dir query) returns valid current working dir / $HOME
        let resp_default = app
            .clone()
            .oneshot(Request::builder().uri("/api/fs/list").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(resp_default.status(), StatusCode::OK);
        let default_body = resp_default.into_body().collect().await.unwrap().to_bytes();
        let default_parsed: FsListResponse = serde_json::from_slice(&default_body).unwrap();
        assert!(!default_parsed.current_dir.is_empty());

        // 3. Nonexistent directory returns 400 BAD_REQUEST
        let resp_bad = app
            .oneshot(
                Request::builder()
                    .uri("/api/fs/list?dir=/nonexistent_cgs_dir_xyz_999999")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bad.status(), StatusCode::BAD_REQUEST);

        let _ = std::fs::remove_dir_all(&tmp_root);
    }

    #[tokio::test]
    async fn test_shared_portal_js_fallback() {
        // 1. Synthetic portals directory: verify `/portals/icm/js/raymarch.js` falls back to
        //    `portals/shared/js/raymarch.js` while portal-local override in `cgm` takes precedence.
        let tmp_portals = std::env::temp_dir().join(format!(
            "cgs-server-test-shared-js-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_portals);
        std::fs::create_dir_all(tmp_portals.join("shared/js")).unwrap();
        std::fs::create_dir_all(tmp_portals.join("cgm/js")).unwrap();
        std::fs::create_dir_all(tmp_portals.join("icm/js")).unwrap();
        std::fs::write(
            tmp_portals.join("shared/js/raymarch.js"),
            b"export const SHARED_RAYMARCH = true;\n",
        )
        .unwrap();
        std::fs::write(
            tmp_portals.join("cgm/js/raymarch.js"),
            b"export const CGM_RAYMARCH = true;\n",
        )
        .unwrap();

        let tmp_state = AppState::new("ui/dist", "/tmp/cgs-server-test-cache-shared-js")
            .with_portals_dir(&tmp_portals);
        let tmp_app = build_router(tmp_state);

        let resp_icm = tmp_app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/portals/icm/js/raymarch.js")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_icm.status(), StatusCode::OK);
        assert!(resp_icm
            .headers()
            .get(header::CONTENT_TYPE)
            .unwrap()
            .to_str()
            .unwrap()
            .contains("application/javascript"));
        assert_eq!(
            resp_icm
                .headers()
                .get("x-cgs-portal-source")
                .unwrap()
                .to_str()
                .unwrap(),
            "bundled-shared"
        );
        let icm_body = resp_icm.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(&icm_body[..], b"export const SHARED_RAYMARCH = true;\n");

        // Portal-specific copy takes precedence over shared copy
        let resp_cgm = tmp_app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/portals/cgm/js/raymarch.js")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_cgm.status(), StatusCode::OK);
        assert_eq!(
            resp_cgm
                .headers()
                .get("x-cgs-portal-source")
                .unwrap()
                .to_str()
                .unwrap(),
            "bundled"
        );
        let cgm_body = resp_cgm.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(&cgm_body[..], b"export const CGM_RAYMARCH = true;\n");

        // Unified3D falls back to CGM first, and to shared when absent in CGM
        std::fs::write(
            tmp_portals.join("shared/js/colormaps.js"),
            b"export const SHARED_CMAP = 1;\n",
        )
        .unwrap();
        let resp_u3d = tmp_app
            .oneshot(
                Request::builder()
                    .uri("/portals/unified3d/js/colormaps.js")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_u3d.status(), StatusCode::OK);
        assert_eq!(
            resp_u3d
                .headers()
                .get("x-cgs-portal-source")
                .unwrap()
                .to_str()
                .unwrap(),
            "bundled-shared"
        );

        let _ = std::fs::remove_dir_all(&tmp_portals);

        // 2. Real workspace `portals/` tree: verify deduplicated shared JS modules serve 200 OK
        //    with `application/javascript` across all portals and preserve per-portal overrides.
        let portals_root = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join("portals");
        let shared_colormaps = portals_root.join("shared/js/colormaps.js");
        if shared_colormaps.exists() {
            let expected_bytes = std::fs::read(&shared_colormaps).unwrap();
            let real_state = AppState::new("ui/dist", "/tmp/cgs-server-test-cache-shared-real")
                .with_portals_dir(&portals_root);
            let real_app = build_router(real_state);

            for uri in [
                "/portals/icm/js/colormaps.js",
                "/portals/cgm/js/colormaps.js",
                "/portals/igm/js/colormaps.js",
                "/portals/ism/js/colormaps.js",
                "/portals/unified3d/js/colormaps.js",
            ] {
                let resp = real_app
                    .clone()
                    .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
                    .await
                    .unwrap();
                assert_eq!(resp.status(), StatusCode::OK, "{uri} should serve 200 OK");
                assert!(resp
                    .headers()
                    .get(header::CONTENT_TYPE)
                    .unwrap()
                    .to_str()
                    .unwrap()
                    .contains("application/javascript"));
                assert_eq!(
                    resp.headers()
                        .get("x-cgs-portal-source")
                        .unwrap()
                        .to_str()
                        .unwrap(),
                    "bundled-shared",
                    "{uri} should be served from portals/shared/js/"
                );
                let body = resp.into_body().collect().await.unwrap().to_bytes();
                assert_eq!(&body[..], &expected_bytes[..]);
            }

            // Portal-specific tfeditor.js in CGM must still serve CGM's local override,
            // while ICM serves the shared deduped copy.
            if portals_root.join("cgm/js/tfeditor.js").exists()
                && portals_root.join("shared/js/tfeditor.js").exists()
            {
                let resp_cgm_tf = real_app
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri("/portals/cgm/js/tfeditor.js")
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp_cgm_tf.status(), StatusCode::OK);
                assert_eq!(
                    resp_cgm_tf
                        .headers()
                        .get("x-cgs-portal-source")
                        .unwrap()
                        .to_str()
                        .unwrap(),
                    "bundled"
                );

                let resp_icm_tf = real_app
                    .oneshot(
                        Request::builder()
                            .uri("/portals/icm/js/tfeditor.js")
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp_icm_tf.status(), StatusCode::OK);
                assert_eq!(
                    resp_icm_tf
                        .headers()
                        .get("x-cgs-portal-source")
                        .unwrap()
                        .to_str()
                        .unwrap(),
                    "bundled-shared"
                );
            }
        }
    }

    #[tokio::test]
    async fn test_portals_learn_offline_story_serving() {
        let portals_root = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../..")
            .join("portals");
        let story_index = portals_root.join("learn/how-a-spectrum-is-made/index.html");
        if !story_index.exists() {
            return;
        }
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-learn-story-test-{}",
            std::process::id()
        ));
        let state = AppState::new("ui/dist", &tmp_cache).with_portals_dir(&portals_root);
        let app = build_router(state);

        // 1. Trailing-slash story root and all 5 original cases serve 200 OK text/html
        for uri in [
            "/portals/learn/how-a-spectrum-is-made/",
            "/portals/learn/how-a-spectrum-is-made/index.html",
            "/portals/learn/how-a-spectrum-is-made/clean/",
            "/portals/learn/how-a-spectrum-is-made/damped/",
            "/portals/learn/how-a-spectrum-is-made/empty/",
            "/portals/learn/how-a-spectrum-is-made/hot/",
            "/portals/learn/how-a-spectrum-is-made/multiphase/",
        ] {
            let resp = app
                .clone()
                .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK, "{uri} should return 200 OK");
            let ct = resp
                .headers()
                .get(header::CONTENT_TYPE)
                .unwrap()
                .to_str()
                .unwrap();
            assert!(ct.starts_with("text/html"), "{uri} content-type={ct}");
        }

        // 2. Bare directory routes redirect to trailing-slash preserving query string
        for (uri, expected_loc) in [
            (
                "/portals/learn/how-a-spectrum-is-made?embed=1",
                "/portals/learn/how-a-spectrum-is-made/?embed=1",
            ),
            (
                "/portals/learn/how-a-spectrum-is-made/clean?embed=1",
                "/portals/learn/how-a-spectrum-is-made/clean/?embed=1",
            ),
        ] {
            let resp = app
                .clone()
                .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(
                resp.status(),
                StatusCode::TEMPORARY_REDIRECT,
                "{uri} should redirect to trailing slash"
            );
            assert_eq!(
                resp.headers()
                    .get(header::LOCATION)
                    .unwrap()
                    .to_str()
                    .unwrap(),
                expected_loc
            );
        }

        // 3. Local Three.js bundle, ../../ shared JS, fonts, icons, and m4a audio serve 200 OK
        for (uri, expected_ct_prefix) in [
            (
                "/portals/learn/how-a-spectrum-is-made/vendor/three/three.module.min.js",
                "application/javascript",
            ),
            (
                "/portals/learn/how-a-spectrum-is-made/vendor/three/three.core.min.js",
                "application/javascript",
            ),
            ("/portals/js/fit.js", "application/javascript"),
            ("/portals/js/vizdata.js", "application/javascript"),
            ("/portals/js/colormaps.js", "application/javascript"),
            ("/portals/js/state.js", "application/javascript"),
            ("/portals/js/raymarch.js", "application/javascript"),
            ("/portals/js/volcore.js", "application/javascript"),
            ("/portals/js/tf.js", "application/javascript"),
            ("/portals/js/liquidbg.js", "application/javascript"),
            ("/portals/fonts/space-grotesk-latin.woff2", "font/woff2"),
            (
                "/portals/fonts/newsreader/newsreader-display-latin.woff2",
                "font/woff2",
            ),
            ("/portals/img/icon/icon.svg", "image/svg+xml"),
            ("/portals/favicon.ico", "image/x-icon"),
            (
                "/portals/data/s/rand_b062_a062.bin",
                "application/octet-stream",
            ),
            (
                "/portals/learn/how-a-spectrum-is-made/media/music_dayone.m4a",
                "audio/mp4",
            ),
        ] {
            let resp = app
                .clone()
                .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK, "{uri} should return 200 OK");
            let ct = resp
                .headers()
                .get(header::CONTENT_TYPE)
                .unwrap()
                .to_str()
                .unwrap();
            assert!(
                ct.starts_with(expected_ct_prefix),
                "{uri} expected {expected_ct_prefix}, got {ct}"
            );
        }
    }

    #[tokio::test]
    async fn test_api_stats_missing_cache_dir() {
        let missing_dir = std::env::temp_dir().join(format!(
            "cgs-server-stats-nonexistent-{}-{}",
            std::process::id(),
            987654321
        ));
        let _ = std::fs::remove_dir_all(&missing_dir);

        let app = build_router(AppState::new("ui/dist", &missing_dir));
        let resp = app
            .oneshot(
                Request::builder()
                    .uri("/api/stats")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);

        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let stats: StatsResponse = serde_json::from_slice(&body).unwrap();
        assert_eq!(stats.cache_files, 0);
        assert_eq!(stats.cache_mb, 0.0);
        assert!(stats.scales.is_empty());
        assert_eq!(stats.core_version, env!("CARGO_PKG_VERSION"));
        if let Some(rss) = stats.process_rss_mb {
            assert!(rss >= 0.0 && rss.is_finite());
        }
    }

    #[tokio::test]
    async fn test_api_stats_populated_cache_dir() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-stats-populated-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_cache);
        std::fs::create_dir_all(tmp_cache.join("cgm/nested")).unwrap();
        std::fs::create_dir_all(tmp_cache.join("hf/icm-atlas")).unwrap();
        std::fs::create_dir_all(tmp_cache.join("ism")).unwrap();

        std::fs::write(tmp_cache.join("cgm/a.bin"), vec![1_u8; 2048]).unwrap();
        std::fs::write(tmp_cache.join("cgm/nested/b.bin"), vec![2_u8; 4096]).unwrap();
        std::fs::write(tmp_cache.join("hf/icm-atlas/c.bin"), vec![3_u8; 8192]).unwrap();
        // Also place a root-level file to ensure total file/byte accounting includes it safely
        std::fs::write(tmp_cache.join("index.json"), vec![b'x'; 1024]).unwrap();

        let app = build_router(AppState::new("ui/dist", &tmp_cache));
        let resp = app
            .oneshot(
                Request::builder()
                    .uri("/api/stats")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);

        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let stats: StatsResponse = serde_json::from_slice(&body).unwrap();
        let expected_bytes = 2048_u64 + 4096 + 8192 + 1024;
        let expected_mb = (expected_bytes as f64) / (1024.0 * 1024.0);

        assert_eq!(stats.cache_files, 4);
        assert!(
            (stats.cache_mb - expected_mb).abs() < 1e-12,
            "cache_mb mismatch: got {}, expected {}",
            stats.cache_mb,
            expected_mb
        );
        assert_eq!(stats.scales.get("cgm"), Some(&2));
        assert_eq!(stats.scales.get("hf"), Some(&1));
        assert_eq!(stats.scales.get("ism"), Some(&0));
        assert_eq!(stats.core_version, env!("CARGO_PKG_VERSION"));
        assert!(stats.process_rss_mb.unwrap_or(0.0) > 0.0);

        let _ = std::fs::remove_dir_all(&tmp_cache);
    }

    #[tokio::test]
    async fn test_api_cloudy_ion_locus_endpoint() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-cloudy-locus-{}",
            std::process::id()
        ));
        let app = build_router(AppState::new("ui/dist", &tmp_cache));

        // 1. Valid OVI query at z=0
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/ion-locus?ion=OVI&z=0")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let slice: CloudyIonSlice = serde_json::from_slice(&body).unwrap();
        assert_eq!(slice.ion, "OVI");
        assert_eq!(slice.z, 0.0);
        assert_eq!(slice.grid.len(), slice.log_t_axis.len());
        assert_eq!(slice.grid[0].len(), slice.log_nh_axis.len());
        assert!(slice.f_max > 0.1, "expected OVI f_max > 0.1, got {}", slice.f_max);
        assert!(
            (5.2..=5.7).contains(&slice.cie_peak_log_t),
            "expected OVI cie_peak_log_t in [5.2, 5.7], got {}",
            slice.cie_peak_log_t
        );

        // 2. Unknown ion returns 400 BAD_REQUEST
        let resp_bad = app
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/ion-locus?ion=NotAnIon&z=0")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bad.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn test_api_cache_clear_endpoint() {
        let pid = std::process::id();
        let tmp_cache = std::env::temp_dir().join(format!("cgs-server-cache-clear-{pid}"));
        let external_dir = std::env::temp_dir().join(format!("cgs-server-cache-external-{pid}"));
        let _ = std::fs::remove_dir_all(&tmp_cache);
        let _ = std::fs::remove_dir_all(&external_dir);

        std::fs::create_dir_all(tmp_cache.join("hf/cgm-atlas")).unwrap();
        std::fs::create_dir_all(tmp_cache.join("ism/nested")).unwrap();
        std::fs::create_dir_all(&external_dir).unwrap();

        std::fs::write(tmp_cache.join("hf/cgm-atlas/cube.bin"), vec![1_u8; 4096]).unwrap();
        std::fs::write(tmp_cache.join("ism/nested/meta.json"), vec![b'a'; 2048]).unwrap();
        std::fs::write(tmp_cache.join("top.bin"), vec![9_u8; 1024]).unwrap();

        let external_file = external_dir.join("do_not_delete.txt");
        std::fs::write(&external_file, b"precious").unwrap();

        #[cfg(unix)]
        {
            let _ = std::os::unix::fs::symlink(
                &external_file,
                tmp_cache.join("external_link.txt"),
            );
        }

        let app = build_router(AppState::new("ui/dist", &tmp_cache));

        // Warm /api/stats first to verify /api/cache/clear invalidates the 5s TTL stats cache.
        let resp_before = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/stats")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_before.status(), StatusCode::OK);
        let before_body = resp_before.into_body().collect().await.unwrap().to_bytes();
        let stats_before: StatsResponse = serde_json::from_slice(&before_body).unwrap();
        assert_eq!(stats_before.cache_files, 3);

        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/cache/clear")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let cleared: CacheClearResponse = serde_json::from_slice(&body).unwrap();
        let expected_bytes = 4096_u64 + 2048 + 1024;
        let expected_mb = (expected_bytes as f64) / (1024.0 * 1024.0);

        assert_eq!(cleared.cleared_files, 3);
        assert!(
            (cleared.freed_mb - expected_mb).abs() < 1e-12,
            "freed_mb mismatch: got {}, expected {}",
            cleared.freed_mb,
            expected_mb
        );

        // Verify /api/stats now reports 0 cached files and external target file is untouched
        let resp_stats = app
            .oneshot(
                Request::builder()
                    .uri("/api/stats")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_stats.status(), StatusCode::OK);
        let stats_body = resp_stats.into_body().collect().await.unwrap().to_bytes();
        let stats: StatsResponse = serde_json::from_slice(&stats_body).unwrap();
        assert_eq!(stats.cache_files, 0);
        assert_eq!(stats.cache_mb, 0.0);
        assert!(external_file.exists(), "external file outside cache_dir must never be touched");
        assert!(tmp_cache.exists(), "cache_dir root directory should remain intact");

        let _ = std::fs::remove_dir_all(&tmp_cache);
        let _ = std::fs::remove_dir_all(&external_dir);
    }

    #[tokio::test]
    async fn test_api_kinematics_cog_valid_and_normalized_ions() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-kinematics-cog-valid-{}",
            std::process::id()
        ));
        let app = build_router(AppState::new("ui/dist", &tmp_cache));

        // 1. Standard OVI query with explicit b=10,25,50
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/kinematics/cog?ion=OVI&b=10,25,50")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let cog: CogResponse = serde_json::from_slice(&body).unwrap();
        assert_eq!(cog.ion, "OVI");
        assert!((cog.lambda0_a - 1031.9261).abs() < 1e-4);
        assert!((cog.f_osc - 0.1325).abs() < 1e-4);
        assert!(cog.gamma_s > 1e8);
        assert_eq!(cog.log_n_grid.len(), 61);
        assert_eq!(cog.curves.len(), 3);
        assert_eq!(
            cog.curves.iter().map(|c| c.b_kms).collect::<Vec<_>>(),
            vec![10.0, 25.0, 50.0]
        );
        for curve in &cog.curves {
            assert_eq!(curve.ew_ma.len(), cog.log_n_grid.len());
            assert_eq!(curve.log_ew_ma.len(), cog.log_n_grid.len());
            for i in 1..curve.ew_ma.len() {
                assert!(curve.ew_ma[i] > curve.ew_ma[i - 1]);
                assert!(curve.log_ew_ma[i].is_finite());
            }
        }

        // 2. Normalized ion aliases ("HI 1216" -> "HI", "MgII 2796" -> "MgII" with default b)
        let resp_hi = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/kinematics/cog?ion=HI%201216&b=10,25,50")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_hi.status(), StatusCode::OK);
        let hi_body = resp_hi.into_body().collect().await.unwrap().to_bytes();
        let hi_cog: CogResponse = serde_json::from_slice(&hi_body).unwrap();
        assert_eq!(hi_cog.ion, "HI");
        assert_eq!(hi_cog.curves.len(), 3);
        // Verify DLA damping wing sqrt(10) scaling on grid indices 54 (20.5) vs 60 (21.5)
        let ew_205 = hi_cog.curves[1].ew_ma[54];
        let ew_215 = hi_cog.curves[1].ew_ma[60];
        assert!(((ew_215 / ew_205) - 10.0_f64.sqrt()).abs() / 10.0_f64.sqrt() < 0.03);

        let resp_mg = app
            .oneshot(
                Request::builder()
                    .uri("/api/kinematics/cog?ion=MgII%202796")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_mg.status(), StatusCode::OK);
        let mg_body = resp_mg.into_body().collect().await.unwrap().to_bytes();
        let mg_cog: CogResponse = serde_json::from_slice(&mg_body).unwrap();
        assert_eq!(mg_cog.ion, "MgII");
        assert_eq!(mg_cog.curves.len(), 3);
    }

    #[tokio::test]
    async fn test_api_kinematics_cog_rejects_unknown_ion_and_invalid_b() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-kinematics-cog-err-{}",
            std::process::id()
        ));
        let app = build_router(AppState::new("ui/dist", &tmp_cache));

        let resp_unknown = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/kinematics/cog?ion=NotAnIon&b=10,25,50")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_unknown.status(), StatusCode::BAD_REQUEST);
        let body_u = resp_unknown.into_body().collect().await.unwrap().to_bytes();
        let err_u: serde_json::Value = serde_json::from_slice(&body_u).unwrap();
        assert!(err_u["error"].as_str().unwrap_or("").contains("Unknown ion"));

        let resp_bad_b = app
            .oneshot(
                Request::builder()
                    .uri("/api/kinematics/cog?ion=OVI&b=-5,abc")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bad_b.status(), StatusCode::BAD_REQUEST);
        let body_b = resp_bad_b.into_body().collect().await.unwrap().to_bytes();
        let err_b: serde_json::Value = serde_json::from_slice(&body_b).unwrap();
        assert!(err_b["error"].as_str().unwrap_or("").contains("Invalid Doppler"));
    }

    #[tokio::test]
    async fn test_api_telemetry_fast_repeat_latency() {
        let state = AppState::new("ui/dist", "/tmp/cgs-server-test-telemetry-latency");
        let app = build_router(state);

        // Warm up OnceLock & TTL caches (page size, total RAM, CPU count, disk stats)
        let warmup = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/telemetry")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(warmup.status(), StatusCode::OK);

        let mut samples = Vec::with_capacity(20);
        for _ in 0..20 {
            let t0 = Instant::now();
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/telemetry")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let body = resp.into_body().collect().await.unwrap().to_bytes();
            let elapsed = t0.elapsed();
            samples.push(elapsed);

            let tel: serde_json::Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(tel["version"].as_str(), Some(ENGINE_VERSION));
            assert!(tel["cpu_cores"].as_u64().unwrap_or(0) > 0);
            assert!(
                tel["ram_used_mb"].as_u64().unwrap_or(0) > 0,
                "expected positive ram_used_mb, got {:?}",
                tel["ram_used_mb"]
            );
            assert!(
                tel["ram_total_mb"].as_u64().unwrap_or(0) > 0,
                "expected positive ram_total_mb, got {:?}",
                tel["ram_total_mb"]
            );
            assert!(tel.get("engine_mode").is_some());
            assert!(tel.get("total_raycasts").is_some());
            assert!(tel.get("total_voxelizations").is_some());
        }

        samples.sort();
        let median = samples[samples.len() / 2];
        eprintln!(
            "[bench] GET /api/telemetry x20: min={:.3} ms median={:.3} ms max={:.3} ms",
            samples[0].as_secs_f64() * 1000.0,
            median.as_secs_f64() * 1000.0,
            samples[samples.len() - 1].as_secs_f64() * 1000.0
        );
        assert!(
            median < Duration::from_secs_f64(0.002),
            "expected GET /api/telemetry median < 2.0 ms, got {:.3} ms",
            median.as_secs_f64() * 1000.0
        );
    }

    #[tokio::test]
    async fn test_api_stats_ttl_cache_repeat_hits_and_invalidation() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-stats-ttl-cache-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_cache);
        std::fs::create_dir_all(tmp_cache.join("cgm")).unwrap();
        std::fs::write(tmp_cache.join("cgm/first.bin"), vec![1_u8; 2048]).unwrap();

        let state = AppState::new("ui/dist", &tmp_cache);
        let app = build_router(state.clone());

        // 1. Cold call populates the 5s TTL cache
        let resp1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/stats")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp1.status(), StatusCode::OK);
        let body1 = resp1.into_body().collect().await.unwrap().to_bytes();
        let stats1: StatsResponse = serde_json::from_slice(&body1).unwrap();
        assert_eq!(stats1.cache_files, 1);
        assert!(stats1.process_rss_mb.unwrap_or(0.0) > 0.0);

        // 2. Mutate directory on disk directly; repeat calls within 5s TTL must serve cached hit
        std::fs::write(tmp_cache.join("cgm/second.bin"), vec![2_u8; 4096]).unwrap();

        let mut hit_samples = Vec::with_capacity(10);
        for _ in 0..10 {
            let t0 = Instant::now();
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/stats")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let body = resp.into_body().collect().await.unwrap().to_bytes();
            hit_samples.push(t0.elapsed());

            let cached: StatsResponse = serde_json::from_slice(&body).unwrap();
            assert_eq!(cached.cache_files, 1);
            assert_eq!(cached.scales.get("cgm"), Some(&1));
            assert_eq!(cached.process_rss_mb, stats1.process_rss_mb);
        }
        hit_samples.sort();
        let hit_median = hit_samples[hit_samples.len() / 2];
        eprintln!(
            "[bench] GET /api/stats (cached hit) x10: min={:.3} ms median={:.3} ms max={:.3} ms",
            hit_samples[0].as_secs_f64() * 1000.0,
            hit_median.as_secs_f64() * 1000.0,
            hit_samples[hit_samples.len() - 1].as_secs_f64() * 1000.0
        );
        assert!(
            hit_median < Duration::from_secs_f64(0.002),
            "expected cached GET /api/stats median < 2.0 ms, got {:.3} ms",
            hit_median.as_secs_f64() * 1000.0
        );

        // 3. Explicit invalidation forces fresh directory scan on next call
        state.invalidate_stats_cache();
        let resp_fresh = app
            .oneshot(
                Request::builder()
                    .uri("/api/stats")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_fresh.status(), StatusCode::OK);
        let body_fresh = resp_fresh.into_body().collect().await.unwrap().to_bytes();
        let fresh: StatsResponse = serde_json::from_slice(&body_fresh).unwrap();
        assert_eq!(fresh.cache_files, 2);
        assert_eq!(fresh.scales.get("cgm"), Some(&2));

        let _ = std::fs::remove_dir_all(&tmp_cache);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn test_linux_proc_memory_readers() {
        let page_size = linux_page_size();
        assert!(page_size >= 4096 && page_size.is_power_of_two());
        let rss_bytes = linux_process_rss_bytes().expect("/proc/self/statm should be readable");
        assert!(rss_bytes > 0);
        let total_bytes =
            linux_total_memory_bytes().expect("/proc/meminfo MemTotal should be readable");
        assert!(total_bytes > 0);
    }

    #[tokio::test]
    async fn test_api_cloudy_ion_ratio_valid_and_defaults() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-cloudy-ratio-valid-{}",
            std::process::id()
        ));
        let app = build_router(AppState::new("ui/dist", &tmp_cache));

        // 1. Default z=0.0, log_z=-0.5 (0.3 Z_sun CGM) for OVI/HI
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/ion-ratio?ion_num=OVI&ion_den=HI")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let ratio: CloudyIonRatio = serde_json::from_slice(&body).unwrap();
        assert_eq!(ratio.ion_num, "OVI");
        assert_eq!(ratio.ion_den, "HI");
        assert_eq!(ratio.z, 0.0);
        assert!((ratio.log_z_sun_assumed - (-0.5)).abs() < 1e-12);
        assert!(ratio.cie_ratio_min <= ratio.cie_ratio_peak);
        assert!(ratio.cie_ratio_peak <= ratio.cie_ratio_max);
        assert_eq!(ratio.cie_log_ratio_min, ratio.cie_ratio_min);
        assert_eq!(ratio.cie_log_ratio_max, ratio.cie_ratio_max);
        assert_eq!(ratio.cie_peak_log_ratio, ratio.cie_ratio_peak);
        assert!(ratio.pie_ratio_min <= ratio.pie_ratio_peak);
        assert!(ratio.pie_ratio_peak <= ratio.pie_ratio_max);
        assert_eq!(ratio.pie_log_ratio_min, ratio.pie_ratio_min);
        assert_eq!(ratio.pie_log_ratio_max, ratio.pie_ratio_max);
        assert_eq!(ratio.pie_peak_log_ratio, ratio.pie_ratio_peak);
        assert!(
            (5.2..=5.7).contains(&ratio.cie_peak_log_t),
            "expected OVI/HI cie_peak_log_t in [5.2, 5.7], got {}",
            ratio.cie_peak_log_t
        );

        // 2. Normalized aliases ("OVI 1032" -> "OVI", "HI 1216" -> "HI") match canonical ratio
        let resp_alias = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/ion-ratio?ion_num=OVI%201032&ion_den=HI%201216&z=0.0")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_alias.status(), StatusCode::OK);
        let body_alias = resp_alias.into_body().collect().await.unwrap().to_bytes();
        let alias_ratio: CloudyIonRatio = serde_json::from_slice(&body_alias).unwrap();
        assert_eq!(alias_ratio.ion_num, "OVI");
        assert_eq!(alias_ratio.ion_den, "HI");
        assert!((alias_ratio.cie_ratio_peak - ratio.cie_ratio_peak).abs() < 1e-12);
        assert!((alias_ratio.pie_ratio_peak - ratio.pie_ratio_peak).abs() < 1e-12);

        // 3. Normalized aliases + explicit z and log_z for CIV / SiIV
        let resp_civ = app
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/ion-ratio?ion_num=C%20IV%201548&ion_den=SiIV%201394&z=0.5&log_z=0.0")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_civ.status(), StatusCode::OK);
        let body_civ = resp_civ.into_body().collect().await.unwrap().to_bytes();
        let civ_ratio: CloudyIonRatio = serde_json::from_slice(&body_civ).unwrap();
        assert_eq!(civ_ratio.ion_num, "CIV");
        assert_eq!(civ_ratio.ion_den, "SiIV");
        assert!((civ_ratio.z - 0.5).abs() < 1e-12);
        assert!((civ_ratio.log_z_sun_assumed - 0.0).abs() < 1e-12);
        assert!((-1.5..=2.5).contains(&civ_ratio.cie_ratio_peak));
    }

    #[tokio::test]
    async fn test_api_cloudy_ion_ratio_rejects_unknown_ion() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-cloudy-ratio-err-{}",
            std::process::id()
        ));
        let app = build_router(AppState::new("ui/dist", &tmp_cache));

        let resp_bad_num = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/ion-ratio?ion_num=NotAnIon&ion_den=HI&z=0.0&log_z=-0.5")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bad_num.status(), StatusCode::BAD_REQUEST);
        let body_n = resp_bad_num.into_body().collect().await.unwrap().to_bytes();
        let err_n: serde_json::Value = serde_json::from_slice(&body_n).unwrap();
        assert!(err_n["error"].as_str().unwrap_or("").contains("Unknown ion"));

        let resp_bad_den = app
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/ion-ratio?ion_num=OVI&ion_den=BogusIon&z=0.0&log_z=-0.5")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bad_den.status(), StatusCode::BAD_REQUEST);
        let body_d = resp_bad_den.into_body().collect().await.unwrap().to_bytes();
        let err_d: serde_json::Value = serde_json::from_slice(&body_d).unwrap();
        assert!(err_d["error"].as_str().unwrap_or("").contains("Unknown ion"));
    }

    #[tokio::test]
    async fn test_live_rpc_get_state_capabilities() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-live-rpc-state-{}",
            std::process::id()
        ));
        let state = AppState::new("ui/dist", &tmp_cache);

        let reply_raw = live_rpc::dispatch_jsonrpc_message(
            &state,
            r#"{"jsonrpc":"2.0","id":1,"method":"get_state","params":{}}"#,
        )
        .await
        .expect("get_state should return a JSON-RPC response");
        let reply: serde_json::Value = serde_json::from_str(&reply_raw).unwrap();
        assert_eq!(reply["jsonrpc"], "2.0");
        assert_eq!(reply["id"], 1);
        assert!(reply.get("error").is_none());
        let res = &reply["result"];
        assert_eq!(res["capabilities"]["projection_bounds_supported"], true);
        assert_eq!(res["capabilities"]["roi_bundle_supported"], true);
        assert_eq!(res["capabilities"]["ions_supported"], 16);
        assert_eq!(res["depth_bounds"]["start_dist"], 0.0);
        assert_eq!(res["depth_bounds"]["dist_max"], 1.0);
        assert_eq!(res["projection"], "perspective");
    }

    #[tokio::test]
    async fn test_live_rpc_set_projection_bounds_and_superseded_guard() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-live-rpc-bounds-{}",
            std::process::id()
        ));
        let state = AppState::new("ui/dist", &tmp_cache);
        let mut rx = state.live_rpc.subscribe();

        // Advance sequence to 5 with valid bounds
        let ok_raw = live_rpc::dispatch_jsonrpc_message(
            &state,
            r#"{"jsonrpc":"2.0","id":2,"method":"set_projection_bounds","params":{"start_dist":0.15,"dist_max":0.85,"sequence":5}}"#,
        )
        .await
        .unwrap();
        let ok_resp: serde_json::Value = serde_json::from_str(&ok_raw).unwrap();
        assert!(ok_resp.get("error").is_none(), "unexpected error: {ok_resp}");
        assert_eq!(ok_resp["result"]["sequence"], 5);
        assert!((ok_resp["result"]["depth_bounds"]["start_dist"].as_f64().unwrap() - 0.15).abs() < 1e-9);
        assert!((ok_resp["result"]["depth_bounds"]["dist_max"].as_f64().unwrap() - 0.85).abs() < 1e-9);

        // Verify connected UI subscriber received the broadcast notification
        let bcast_str = rx.try_recv().expect("expected state_updated broadcast");
        let bcast: serde_json::Value = serde_json::from_str(&bcast_str).unwrap();
        assert_eq!(bcast["method"], "state_updated");
        assert_eq!(bcast["params"]["change"], "projection_bounds");
        assert_eq!(bcast["params"]["state"]["sequence"], 5);

        // Stale sequence (3 <= 5) MUST be rejected with Superseded (-32001)
        let stale_raw = live_rpc::dispatch_jsonrpc_message(
            &state,
            r#"{"jsonrpc":"2.0","id":3,"method":"set_projection_bounds","params":{"start_dist":0.25,"dist_max":0.75,"sequence":3}}"#,
        )
        .await
        .unwrap();
        let stale_resp: serde_json::Value = serde_json::from_str(&stale_raw).unwrap();
        assert_eq!(stale_resp["error"]["code"], live_rpc::RPC_ERR_SUPERSEDED);
        assert_eq!(stale_resp["error"]["message"], "Superseded");
        assert_eq!(stale_resp["error"]["data"]["current_sequence"], 5);

        // Bounds remain unchanged after rejected stale request
        let cur = state.live_rpc.snapshot_state();
        assert!((cur.depth_bounds.start_dist - 0.15).abs() < 1e-9);
        assert!((cur.depth_bounds.dist_max - 0.85).abs() < 1e-9);

        // Stale get_frame (sequence 4 < 5) is also Superseded; current sequence 5 succeeds with float32 payload
        let stale_frame_raw = live_rpc::dispatch_jsonrpc_message(
            &state,
            r#"{"jsonrpc":"2.0","id":4,"method":"get_frame","params":{"nx":4,"ny":4,"sequence":4}}"#,
        )
        .await
        .unwrap();
        let stale_frame: serde_json::Value = serde_json::from_str(&stale_frame_raw).unwrap();
        assert_eq!(stale_frame["error"]["code"], live_rpc::RPC_ERR_SUPERSEDED);
        assert_eq!(stale_frame["error"]["message"], "Superseded");

        let ok_frame_raw = live_rpc::dispatch_jsonrpc_message(
            &state,
            r#"{"jsonrpc":"2.0","id":5,"method":"get_frame","params":{"nx":4,"ny":4,"sequence":5,"components":["value","weight"]}}"#,
        )
        .await
        .unwrap();
        let ok_frame: serde_json::Value = serde_json::from_str(&ok_frame_raw).unwrap();
        assert!(ok_frame.get("error").is_none(), "unexpected get_frame error: {ok_frame}");
        assert_eq!(ok_frame["result"]["nx"], 4);
        assert_eq!(ok_frame["result"]["ny"], 4);
        assert!(ok_frame["result"]["value_f32_b64"].as_str().unwrap().len() > 8);
        assert!(ok_frame["result"]["weight_f32_b64"].as_str().unwrap().len() > 8);
    }

    #[tokio::test]
    async fn test_live_rpc_token_auth_enforcement() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-live-rpc-auth-{}",
            std::process::id()
        ));
        let state = AppState::new("ui/dist", &tmp_cache).with_live_token("secret-thor-token");
        let app = build_router(state);

        // 1. Direct helper check for query param & Authorization Bearer header
        let mut good_headers = HeaderMap::new();
        good_headers.insert(
            header::AUTHORIZATION,
            HeaderValue::from_static("Bearer secret-thor-token"),
        );
        assert!(live_rpc::verify_live_token(
            Some("secret-thor-token"),
            Some("secret-thor-token"),
            &HeaderMap::new()
        ));
        assert!(live_rpc::verify_live_token(
            Some("secret-thor-token"),
            None,
            &good_headers
        ));
        assert!(!live_rpc::verify_live_token(
            Some("secret-thor-token"),
            Some("wrong-token"),
            &HeaderMap::new()
        ));
        assert!(!live_rpc::verify_live_token(
            Some("secret-thor-token"),
            None,
            &HeaderMap::new()
        ));

        // 2. HTTP route /ws/live rejects unauthorized upgrade attempts with 401 UNAUTHORIZED
        let resp_unauth = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/ws/live")
                    .header(header::CONNECTION, "upgrade")
                    .header(header::UPGRADE, "websocket")
                    .header("sec-websocket-version", "13")
                    .header("sec-websocket-key", "dGhlIHNhbXBsZSBub25jZQ==")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_unauth.status(), StatusCode::UNAUTHORIZED);

        // 3. HTTP route /ws/live with wrong query token also returns 401 UNAUTHORIZED
        let resp_wrong = app
            .oneshot(
                Request::builder()
                    .uri("/ws/live?token=nope")
                    .header(header::CONNECTION, "upgrade")
                    .header(header::UPGRADE, "websocket")
                    .header("sec-websocket-version", "13")
                    .header("sec-websocket-key", "dGhlIHNhbXBsZSBub25jZQ==")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_wrong.status(), StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn test_api_roi_histogram_and_ray_bundle_http_200() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-roi-bundle-{}",
            std::process::id()
        ));
        let app = build_router(AppState::new("ui/dist", &tmp_cache));

        // 1. POST /api/roi/histogram returns HTTP 200 with log_nh/log_t/log_z distributions
        let hist_body = serde_json::json!({
            "roi": {
                "x0_kpc": -60.0,
                "y0_kpc": -60.0,
                "x1_kpc": 60.0,
                "y1_kpc": 60.0,
                "depth_start_frac": 0.0,
                "depth_end_frac": 1.0
            },
            "n_bins": 24,
            "object_id": "cgm-488530",
            "scale": "CGM"
        });
        let resp_hist = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/roi/histogram")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(hist_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_hist.status(), StatusCode::OK);
        let bytes_h = resp_hist.into_body().collect().await.unwrap().to_bytes();
        let hist: RoiHistogramResult = serde_json::from_slice(&bytes_h).unwrap();
        assert!(hist.sample_count > 0, "expected non-empty ROI cells");
        assert_eq!(hist.n_bins, 24);
        assert_eq!(hist.log_nh.counts.len(), 24);
        assert_eq!(hist.log_t.counts.len(), 24);
        assert_eq!(hist.log_z.counts.len(), 24);

        // 2. POST /api/ray/bundle returns HTTP 200 with n x n ion absorption summary
        let bundle_body = serde_json::json!({
            "roi": {
                "x0_kpc": -40.0,
                "y0_kpc": -40.0,
                "x1_kpc": 40.0,
                "y1_kpc": 40.0,
                "depth_start_frac": 0.1,
                "depth_end_frac": 0.9
            },
            "grid_n": 2,
            "ion": "OVI",
            "log_n_thresh": 13.5,
            "object_id": "cgm-488530",
            "scale": "CGM"
        });
        let resp_bundle = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/ray/bundle")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(bundle_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bundle.status(), StatusCode::OK);
        let bytes_b = resp_bundle.into_body().collect().await.unwrap().to_bytes();
        let bundle: RayBundleResult = serde_json::from_slice(&bytes_b).unwrap();
        assert_eq!(bundle.grid_n, 2);
        assert_eq!(bundle.summary.n_rays, 4);
        assert_eq!(bundle.summary.ion_name, "OVI");
        assert!(!bundle.summary.v_kms.is_empty());
        assert_eq!(bundle.ray_fluxes.len(), 4);
    }

    #[tokio::test]
    async fn test_api_telemetry_schema_and_cache_invalidation() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-telemetry-schema-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_cache);
        std::fs::create_dir_all(tmp_cache.join("hf/cgm-atlas")).unwrap();
        std::fs::write(tmp_cache.join("hf/cgm-atlas/a.bin"), vec![1_u8; 4096]).unwrap();
        std::fs::write(tmp_cache.join("hf/cgm-atlas/b.bin"), vec![2_u8; 8192]).unwrap();
        std::fs::write(tmp_cache.join("meta.json"), vec![b'z'; 2048]).unwrap();

        let app = build_router(AppState::new("ui/dist", &tmp_cache));

        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/telemetry")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let tel: TelemetryResponse = serde_json::from_slice(&body).unwrap();

        assert!(tel.rss_mb >= 0.0 && tel.rss_mb.is_finite());
        assert_eq!(tel.cache_files, 3);
        let expected_mb = (((14_336.0_f64) / (1024.0 * 1024.0)) * 1000.0).round() / 1000.0;
        assert!(
            (tel.cache_mb - expected_mb).abs() < 1e-9,
            "cache_mb mismatch: got {}, expected {}",
            tel.cache_mb,
            expected_mb
        );
        assert!(tel.uptime_sec <= 60);
        assert_eq!(tel.core_version, ENGINE_VERSION);
        assert_eq!(tel.version, ENGINE_VERSION);
        assert!(tel.cpu_cores >= 1);

        // Clearing cache must invalidate the telemetry TTL cache immediately
        let resp_clear = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/cache/clear")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_clear.status(), StatusCode::OK);

        let resp_after = app
            .oneshot(
                Request::builder()
                    .uri("/api/telemetry")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_after.status(), StatusCode::OK);
        let after_body = resp_after.into_body().collect().await.unwrap().to_bytes();
        let tel_after: TelemetryResponse = serde_json::from_slice(&after_body).unwrap();
        assert_eq!(tel_after.cache_files, 0);
        assert_eq!(tel_after.cache_mb, 0.0);

        let _ = std::fs::remove_dir_all(&tmp_cache);
    }

    #[tokio::test]
    async fn test_api_telemetry_ttl_cache_submillisecond_hit() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-telemetry-ttl-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_cache);
        std::fs::create_dir_all(tmp_cache.join("hf")).unwrap();
        std::fs::write(tmp_cache.join("hf/one.bin"), vec![7_u8; 4096]).unwrap();

        let app = build_router(AppState::new("ui/dist", &tmp_cache));

        // 1. Cold warmup populates the 10s TTL cache
        let warm = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/telemetry")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(warm.status(), StatusCode::OK);
        let warm_body = warm.into_body().collect().await.unwrap().to_bytes();
        let warm_tel: TelemetryResponse = serde_json::from_slice(&warm_body).unwrap();
        assert_eq!(warm_tel.cache_files, 1);

        // 2. Write a new file inside the 10s TTL window: cached polls must NOT re-walk disk
        std::fs::write(tmp_cache.join("hf/two.bin"), vec![9_u8; 8192]).unwrap();

        let mut samples_us: Vec<u128> = Vec::with_capacity(25);
        for _ in 0..25 {
            let t0 = Instant::now();
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/telemetry")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            let dt_us = t0.elapsed().as_micros();
            assert_eq!(resp.status(), StatusCode::OK);
            let body = resp.into_body().collect().await.unwrap().to_bytes();
            let tel: TelemetryResponse = serde_json::from_slice(&body).unwrap();
            assert_eq!(
                tel.cache_files, 1,
                "10s TTL cache should serve cached file count without stalling on disk I/O"
            );
            assert_eq!(tel.core_version, ENGINE_VERSION);
            assert!(tel.rss_mb >= 0.0 && tel.rss_mb.is_finite());
            samples_us.push(dt_us);
        }

        samples_us.sort_unstable();
        let median_us = samples_us[samples_us.len() / 2];
        assert!(
            median_us < 1000,
            "expected sub-millisecond cached /api/telemetry median latency, got {median_us} us (samples={samples_us:?})"
        );

        let _ = std::fs::remove_dir_all(&tmp_cache);
    }

    fn decode_base64_for_test(input: &str) -> Result<Vec<u8>, String> {
        let bytes = input.as_bytes();
        if !bytes.len().is_multiple_of(4) {
            return Err(format!("invalid base64 length {}", bytes.len()));
        }
        let decode_char = |c: u8| -> Result<u8, String> {
            match c {
                b'A'..=b'Z' => Ok(c - b'A'),
                b'a'..=b'z' => Ok(c - b'a' + 26),
                b'0'..=b'9' => Ok(c - b'0' + 52),
                b'+' => Ok(62),
                b'/' => Ok(63),
                _ => Err(format!("invalid base64 byte {c}")),
            }
        };
        let mut out = Vec::with_capacity((bytes.len() / 4) * 3);
        let (chunks, _) = bytes.as_chunks::<4>();
        for chunk in chunks {
            let a = decode_char(chunk[0])?;
            let b = decode_char(chunk[1])?;
            out.push((a << 2) | (b >> 4));
            if chunk[2] != b'=' {
                let c = decode_char(chunk[2])?;
                out.push(((b & 0x0f) << 4) | (c >> 2));
                if chunk[3] != b'=' {
                    let d = decode_char(chunk[3])?;
                    out.push(((c & 0x03) << 6) | d);
                }
            }
        }
        Ok(out)
    }

    #[tokio::test]
    async fn test_api_local_viz_superres_demo_voronoi_strides_4_and_1() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-superres-demo-{}",
            std::process::id()
        ));
        let state = AppState::new("ui/dist", &tmp_cache);
        let app = build_router(state.clone());

        // 1. Without a loaded snapshot and demo_voronoi=false -> 412 PRECONDITION_FAILED
        let resp_unloaded = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/local-viz/superres")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "width": 64,
                            "height": 48,
                            "stride": 4,
                            "field": "nH"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_unloaded.status(), StatusCode::PRECONDITION_FAILED);

        // 2. Coarse pass (stride = 4) with demo_voronoi = true -> HTTP 200 & valid base64 f32 plane
        let resp_coarse = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/local-viz/superres")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "eye_kpc": [0.0, 0.0, 320.0],
                            "target_kpc": [0.0, 0.0, 0.0],
                            "up": [0.0, 1.0, 0.0],
                            "fov_deg": 45.0,
                            "ortho": false,
                            "ortho_half_height_kpc": 200.0,
                            "width": 64,
                            "height": 48,
                            "stride": 4,
                            "depth_start_frac": 0.0,
                            "depth_end_frac": 1.0,
                            "field": "nH",
                            "demo_voronoi": true
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_coarse.status(), StatusCode::OK);
        let body_coarse = resp_coarse.into_body().collect().await.unwrap().to_bytes();
        let frame_coarse: LocalVizSuperresResponse =
            serde_json::from_slice(&body_coarse).unwrap();
        assert_eq!(frame_coarse.width, 16);
        assert_eq!(frame_coarse.height, 12);
        assert_eq!(frame_coarse.stride, 4);
        assert_eq!(frame_coarse.field, "column_density_nh");
        assert!(frame_coarse.vmin.is_finite() && frame_coarse.vmax.is_finite());
        assert!(frame_coarse.vmax >= frame_coarse.vmin);
        assert!(frame_coarse.sigma_clip_vmin.is_finite() && frame_coarse.sigma_clip_vmax.is_finite());
        assert!(frame_coarse.cells_visited > 0);
        assert!(frame_coarse.elapsed_ms >= 0.0);

        let raw_coarse = decode_base64_for_test(&frame_coarse.values_b64).unwrap();
        assert_eq!(raw_coarse.len(), frame_coarse.width * frame_coarse.height * 4);
        let finite_coarse = raw_coarse
            .as_chunks::<4>()
            .0
            .iter()
            .map(|c| f32::from_le_bytes(*c))
            .filter(|v| v.is_finite())
            .count();
        assert!(finite_coarse > 0, "expected finite Voronoi pixels in coarse pass");

        // 3. Full pass (stride = 1) with demo_voronoi = true -> HTTP 200 & 16x more pixels
        let resp_full = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/local-viz/superres")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "eye_kpc": [0.0, 0.0, 320.0],
                            "target_kpc": [0.0, 0.0, 0.0],
                            "up": [0.0, 1.0, 0.0],
                            "fov_deg": 45.0,
                            "ortho": false,
                            "ortho_half_height_kpc": 200.0,
                            "width": 64,
                            "height": 48,
                            "stride": 1,
                            "depth_start_frac": 0.0,
                            "depth_end_frac": 1.0,
                            "field": "nH",
                            "demo_voronoi": true
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_full.status(), StatusCode::OK);
        let body_full = resp_full.into_body().collect().await.unwrap().to_bytes();
        let frame_full: LocalVizSuperresResponse = serde_json::from_slice(&body_full).unwrap();
        assert_eq!(frame_full.width, 64);
        assert_eq!(frame_full.height, 48);
        assert_eq!(frame_full.stride, 1);
        assert!(frame_full.seq > frame_coarse.seq);
        assert!(frame_full.vmin.is_finite() && frame_full.vmax.is_finite());
        assert!(frame_full.cells_visited > frame_coarse.cells_visited);

        let raw_full = decode_base64_for_test(&frame_full.values_b64).unwrap();
        assert_eq!(raw_full.len(), frame_full.width * frame_full.height * 4);

        // 4. Unknown field returns 400 BAD_REQUEST
        let resp_bad = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/local-viz/superres")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "field": "not_a_voronoi_field",
                            "demo_voronoi": true
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bad.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn test_api_local_viz_superres_sequence_cancellation_semantics() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-superres-cancel-{}",
            std::process::id()
        ));
        let state = AppState::new("ui/dist", &tmp_cache);
        let app = build_router(state.clone());

        // Warm up the cached demo snapshot so render timing measures pure Voronoi work.
        let demo = demo_voronoi_benchmark_snapshot();
        assert!(!demo.snapshot.is_empty());

        // 1. Direct atomic cancellation check via AppState::superres_seq (< 5 ms abort).
        let stale_seq = state.next_superres_seq();
        let newer_seq = state.next_superres_seq();
        assert!(newer_seq > stale_seq);

        let local_index = LocalVoronoiIndex::build(&demo.snapshot, [0.0, 0.0, 0.0], None);
        let cam = VoronoiCamera {
            eye_kpc: [0.0, 0.0, 320.0],
            target_kpc: [0.0, 0.0, 0.0],
            up: [0.0, 1.0, 0.0],
            fov_deg: 45.0,
            ortho: false,
            ortho_half_height_kpc: 200.0,
            width: 512,
            height: 512,
            depth_start_frac: 0.0,
            depth_end_frac: 1.0,
            field: VoronoiField::ColumnDensityNh,
        };
        let t_cancel = Instant::now();
        let cancelled_frame = render_voronoi_frame(
            &local_index,
            &demo.snapshot,
            &cam,
            1,
            Some(&state.superres_seq),
            stale_seq,
        );
        let cancel_elapsed = t_cancel.elapsed();
        assert!(
            cancelled_frame.is_none(),
            "stale sequence render must abort when AppState::superres_seq has advanced"
        );
        assert!(
            cancel_elapsed < Duration::from_millis(5),
            "expected < 5 ms cancellation latency, got {:.3} ms",
            cancel_elapsed.as_secs_f64() * 1000.0
        );

        // 2. Concurrent HTTP superseding: launch a heavy full-res frame and immediately
        // supersede it with a newer frame so the older request observes cancellation (409 CONFLICT).
        let heavy_app = app.clone();
        let heavy_task = tokio::spawn(async move {
            heavy_app
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/local-viz/superres")
                        .header("content-type", "application/json")
                        .body(Body::from(
                            serde_json::json!({
                                "eye_kpc": [0.0, 0.0, 320.0],
                                "target_kpc": [0.0, 0.0, 0.0],
                                "width": 512,
                                "height": 512,
                                "stride": 1,
                                "field": "nH",
                                "demo_voronoi": true
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap()
        });

        // Wait briefly until the heavy handler has incremented superres_seq, then fire a newer request.
        let seq_before = state.current_superres_seq();
        for _ in 0..50 {
            if state.current_superres_seq() > seq_before {
                break;
            }
            tokio::time::sleep(Duration::from_millis(1)).await;
        }

        let resp_newer = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/local-viz/superres")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "eye_kpc": [15.0, 0.0, 320.0],
                            "target_kpc": [0.0, 0.0, 0.0],
                            "width": 64,
                            "height": 64,
                            "stride": 4,
                            "field": "nH",
                            "demo_voronoi": true
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_newer.status(), StatusCode::OK);
        let newer_body = resp_newer.into_body().collect().await.unwrap().to_bytes();
        let newer_frame: LocalVizSuperresResponse = serde_json::from_slice(&newer_body).unwrap();
        assert!(newer_frame.seq > seq_before + 1);

        let resp_heavy = heavy_task.await.unwrap();
        assert_eq!(
            resp_heavy.status(),
            StatusCode::CONFLICT,
            "superseded in-flight 512x512 render should abort with 409 CONFLICT"
        );
        let heavy_body = resp_heavy.into_body().collect().await.unwrap().to_bytes();
        let heavy_json: serde_json::Value = serde_json::from_slice(&heavy_body).unwrap();
        assert_eq!(heavy_json["cancelled"].as_bool(), Some(true));
        assert!(heavy_json["latest_seq"].as_u64().unwrap_or(0) > heavy_json["seq"].as_u64().unwrap_or(u64::MAX));
    }

    #[tokio::test]
    async fn test_api_local_viz_clipmap_adaptive_brick_and_zoom_refinement() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-clipmap-{}",
            std::process::id()
        ));
        let state = AppState::new("ui/dist", &tmp_cache);
        let app = build_router(state);

        // 1. Coarse halo clipmap brick (half_size = 100 kpc, dim = 32 -> 6250 pc voxels)
        let resp_wide = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/local-viz/clipmap")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "center_kpc": [0.0, 0.0, 0.0],
                            "half_size_kpc": 100.0,
                            "dim": 32
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_wide.status(), StatusCode::OK);
        let body_wide = resp_wide.into_body().collect().await.unwrap().to_bytes();
        let wide: LocalVizClipmapResponse = serde_json::from_slice(&body_wide).unwrap();
        assert_eq!(wide.dim, 32);
        assert!((wide.voxel_size_pc - 6250.0).abs() < 1e-6);
        assert!(wide.cells_in_frustum > 0);
        assert!(wide.elapsed_ms >= 0.0);
        assert_eq!(wide.vram_bytes, 32 * 32 * 32);
        assert!(wide.quantized_u8_b64.is_none());

        // 2. 10x deeper camera-locked zoom brick around off-center focus (half_size = 10 kpc, dim = 32 -> 625 pc)
        let resp_zoom = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/local-viz/clipmap")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "center_kpc": [4.0, -2.5, 1.0],
                            "half_size_kpc": 10.0,
                            "dim": 32,
                            "field": "nH",
                            "include_data": true
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_zoom.status(), StatusCode::OK);
        let body_zoom = resp_zoom.into_body().collect().await.unwrap().to_bytes();
        let zoom: LocalVizClipmapResponse = serde_json::from_slice(&body_zoom).unwrap();
        assert_eq!(zoom.dim, 32);
        assert!((zoom.voxel_size_pc - 625.0).abs() < 1e-6);
        assert!((wide.voxel_size_pc / zoom.voxel_size_pc - 10.0).abs() < 1e-6);
        assert_eq!(zoom.vram_bytes, wide.vram_bytes);
        assert!(zoom.cells_in_frustum > 0);
        let u8_bytes = decode_base64_for_test(zoom.quantized_u8_b64.as_deref().unwrap()).unwrap();
        assert_eq!(u8_bytes.len(), 32 * 32 * 32);

        // 3. Reject invalid half_size_kpc <= 0
        let resp_bad = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/local-viz/clipmap")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "center_kpc": [0.0, 0.0, 0.0],
                            "half_size_kpc": -5.0,
                            "dim": 32
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bad.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn test_api_local_viz_superres_loaded_snapshot_and_slice_mode() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-superres-loaded-{}",
            std::process::id()
        ));
        let state = AppState::new("ui/dist", &tmp_cache);
        let snap = GasSnapshot::generate_synthetic_cgm(2048, 4242);
        let _ = state.load_snapshot_blocking(snap, "unit-test-cgm".to_string());
        let app = build_router(state);

        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/local-viz/superres")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "eye_kpc": [0.0, 0.0, 260.0],
                            "target_kpc": [0.0, 0.0, 0.0],
                            "up": [0.0, 1.0, 0.0],
                            "ortho": true,
                            "ortho_half_height_kpc": 120.0,
                            "width": 48,
                            "height": 48,
                            "stride": 2,
                            "field": "T",
                            "mode": "slice",
                            "demo_voronoi": false
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let frame: LocalVizSuperresResponse = serde_json::from_slice(&body).unwrap();
        assert_eq!(frame.width, 24);
        assert_eq!(frame.height, 24);
        assert_eq!(frame.stride, 2);
        assert_eq!(frame.field, "slice_temp");
        assert!(frame.vmin.is_finite() && frame.vmax.is_finite());
        assert!(frame.cells_visited > 0);
        let raw = decode_base64_for_test(&frame.values_b64).unwrap();
        assert_eq!(raw.len(), 24 * 24 * 4);
    }

    fn build_test_fits_cube_3d(
        nx: usize,
        ny: usize,
        nz: usize,
        object: &str,
        bunit: &str,
    ) -> Vec<u8> {
        let cards = [
            "SIMPLE  =                    T / Standard FITS".to_string(),
            "BITPIX  =                  -32 / IEEE float32".to_string(),
            "NAXIS   =                    3".to_string(),
            format!("NAXIS1  = {nx:>20}"),
            format!("NAXIS2  = {ny:>20}"),
            format!("NAXIS3  = {nz:>20}"),
            format!("BUNIT   = '{bunit:<18}'"),
            format!("OBJECT  = '{object:<18}'"),
            "CTYPE1  = 'RA---SIN'".to_string(),
            "CTYPE2  = 'DEC--SIN'".to_string(),
            "CTYPE3  = 'VRAD    '".to_string(),
            "CUNIT1  = 'deg     '".to_string(),
            "CUNIT2  = 'deg     '".to_string(),
            "CUNIT3  = 'km/s    '".to_string(),
            "CRVAL1  =   1.854787500000E+02".to_string(),
            "CDELT1  =  -2.777777777778E-03".to_string(),
            "CRPIX1  =   4.000000000000E+00".to_string(),
            "CRVAL3  =   0.000000000000E+00".to_string(),
            "CDELT3  =   2.500000000000E+01".to_string(),
            "CRPIX3  =   4.000000000000E+00".to_string(),
        ];

        let mut hdr = Vec::new();
        for c in &cards {
            let mut card = [b' '; 80];
            let b = c.as_bytes();
            let n = b.len().min(80);
            card[..n].copy_from_slice(&b[..n]);
            hdr.extend_from_slice(&card);
        }
        let mut end_card = [b' '; 80];
        end_card[..3].copy_from_slice(b"END");
        hdr.extend_from_slice(&end_card);
        let rem = hdr.len() % 2880;
        if rem != 0 {
            hdr.resize(hdr.len() + (2880 - rem), b' ');
        }

        let mut payload = Vec::with_capacity(nx * ny * nz * 4);
        let cx = (nx as f32 - 1.0) * 0.5;
        let cy = (ny as f32 - 1.0) * 0.5;
        let cz = (nz as f32 - 1.0) * 0.5;
        for z in 0..nz {
            for y in 0..ny {
                for x in 0..nx {
                    let dx = x as f32 - cx;
                    let dy = y as f32 - cy;
                    let dz = z as f32 - cz;
                    let r2 = dx * dx + dy * dy + dz * dz;
                    let flux = 0.05 + 10.0 * (-r2 / 6.0).exp();
                    payload.extend_from_slice(&flux.to_be_bytes());
                }
            }
        }
        let mut out = hdr;
        out.extend_from_slice(&payload);
        let drem = payload.len() % 2880;
        if drem != 0 {
            out.resize(out.len() + (2880 - drem), 0u8);
        }
        out
    }

    #[tokio::test]
    async fn test_fs_list_multifile_collapsing_and_all_formats() {
        let tmp_root = std::env::temp_dir().join(format!(
            "cgs-server-test-fs-multifile-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_root);
        let snapdir = tmp_root.join("snapdir_600");
        let flat_dir = tmp_root.join("flat_shards");
        std::fs::create_dir_all(&snapdir).unwrap();
        std::fs::create_dir_all(&flat_dir).unwrap();

        // 8 shards + sidecar inside snapdir_600
        for idx in 0..8usize {
            std::fs::write(
                snapdir.join(format!("snapshot_600.{idx}.hdf5")),
                vec![0u8; 1024],
            )
            .unwrap();
        }
        std::fs::write(snapdir.join("snapshot_600.0.hdf5.ewah"), vec![0u8; 256]).unwrap();

        // 16 shards inside flat_shards (simulating 680-shard collapse)
        for idx in 0..16usize {
            std::fs::write(flat_dir.join(format!("snap_099.{idx}.hdf5")), vec![1u8; 512]).unwrap();
        }

        // Single files of every supported format + ignored text file
        std::fs::write(tmp_root.join("alma_m61.fits"), vec![0u8; 2880]).unwrap();
        std::fs::write(tmp_root.join("muse_cube.fit"), vec![0u8; 2880]).unwrap();
        std::fs::write(tmp_root.join("halo.npz"), vec![0u8; 256]).unwrap();
        std::fs::write(tmp_root.join("density.npy"), vec![0u8; 128]).unwrap();
        std::fs::write(tmp_root.join("cutout.hdf5"), vec![0u8; 1024]).unwrap();
        std::fs::write(tmp_root.join("notes.txt"), b"skip").unwrap();

        let canon_root = std::fs::canonicalize(&tmp_root).unwrap();
        let app = build_router(AppState::new("ui/dist", "/tmp/cgs-server-test-cache-fs-mf"));

        // 1. Listing parent directory tags snapdir_600 & flat_shards as snapshot dirs and recognizes all formats
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/fs/list?dir={}", canon_root.to_string_lossy()))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let parsed: FsListResponse = serde_json::from_slice(&body).unwrap();

        let snapdir_entry = parsed
            .entries
            .iter()
            .find(|e| e.name == "snapdir_600")
            .expect("snapdir_600 must be listed");
        assert!(snapdir_entry.is_dir);
        assert!(snapdir_entry.is_snapshot_dir);
        assert!(snapdir_entry.is_simulation);
        assert_eq!(snapdir_entry.shard_count, 8);
        assert_eq!(snapdir_entry.size_bytes, 8 * 1024);
        assert_eq!(snapdir_entry.format.as_deref(), Some("hdf5-multifile"));

        let fmt_for = |fname: &str| {
            parsed
                .entries
                .iter()
                .find(|e| e.name == fname)
                .and_then(|e| e.format.as_deref())
        };
        assert_eq!(fmt_for("alma_m61.fits"), Some("fits"));
        assert_eq!(fmt_for("muse_cube.fit"), Some("fits"));
        assert_eq!(fmt_for("halo.npz"), Some("npz"));
        assert_eq!(fmt_for("density.npy"), Some("npy"));
        assert_eq!(fmt_for("cutout.hdf5"), Some("hdf5"));
        assert!(parsed.entries.iter().all(|e| e.name != "notes.txt"));

        // 2. Listing inside flat_shards collapses all 16 shard files into ONE single entry pointing to shard 0
        let canon_flat = std::fs::canonicalize(&flat_dir).unwrap();
        let resp_flat = app
            .oneshot(
                Request::builder()
                    .uri(format!("/api/fs/list?dir={}", canon_flat.to_string_lossy()))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_flat.status(), StatusCode::OK);
        let flat_body = resp_flat.into_body().collect().await.unwrap().to_bytes();
        let flat_parsed: FsListResponse = serde_json::from_slice(&flat_body).unwrap();

        assert_eq!(
            flat_parsed.entries.len(),
            1,
            "16 multi-file shards must collapse into 1 entry, got {:?}",
            flat_parsed.entries
        );
        let collapsed = &flat_parsed.entries[0];
        assert_eq!(collapsed.name, "snap_099.0.hdf5");
        assert!(collapsed.is_snapshot_dir);
        assert!(collapsed.is_hdf5);
        assert_eq!(collapsed.shard_count, 16);
        assert_eq!(collapsed.size_bytes, 16 * 512);
        assert_eq!(collapsed.format.as_deref(), Some("hdf5-multifile"));

        let _ = std::fs::remove_dir_all(&tmp_root);
    }

    #[tokio::test]
    async fn test_simulation_inspect_synthetic_fits_cube() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "cgs-server-test-sim-inspect-fits-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let fits_path = tmp_dir.join("alma_m61_co21.fits");
        std::fs::write(
            &fits_path,
            build_test_fits_cube_3d(8, 6, 4, "ALMA-M61-CO21", "Jy/beam"),
        )
        .unwrap();

        let app = build_router(AppState::new("ui/dist", "/tmp/cgs-server-test-cache-fits-ins"));
        let req_body = serde_json::json!({ "path": fits_path.to_string_lossy() });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/simulation/inspect")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(req_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let parsed: SimulationInspectResponse = serde_json::from_slice(&body).unwrap();

        assert_eq!(parsed.manifest.format, FileFormat::Fits);
        assert_eq!(parsed.manifest.sim_code, SimCodeKind::FitsCube);
        assert_eq!(parsed.manifest.shard_count, 1);
        assert_eq!(parsed.manifest.grid_dims, Some([8, 6, 4]));
        assert_eq!(parsed.manifest.display_name, "ALMA-M61-CO21");
        assert!(parsed.manifest.inspect_ms < 150.0);
        let hdr = parsed
            .manifest
            .fits_header
            .expect("fits_header must be populated");
        assert_eq!(hdr.bitpix, -32);
        assert_eq!(hdr.unit, "Jy/beam");
        assert_eq!(hdr.ctype, ["RA---SIN", "DEC--SIN", "VRAD"]);

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn test_simulation_open_synthetic_fits_cube_into_local_viz() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "cgs-server-test-sim-open-fits-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let fits_path = tmp_dir.join("muse_lya_cube.fits");
        std::fs::write(
            &fits_path,
            build_test_fits_cube_3d(8, 8, 8, "MUSE-LyA-Halo", "erg/s/cm2"),
        )
        .unwrap();

        let app = build_router(AppState::new(
            "ui/dist",
            "/tmp/cgs-server-test-cache-fits-open",
        ));

        // 1. Open FITS 3D cube purely in Rust (zero Python)
        let req_body = serde_json::json!({ "path": fits_path.to_string_lossy() });
        let resp_open = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/simulation/open")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(req_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_open.status(), StatusCode::OK);
        let open_bytes = resp_open.into_body().collect().await.unwrap().to_bytes();
        let open_parsed: SimulationOpenResponse = serde_json::from_slice(&open_bytes).unwrap();
        assert_eq!(open_parsed.status, "ok");
        assert_eq!(open_parsed.format, "fits");
        assert_eq!(open_parsed.fits_dims, Some([8, 8, 8]));
        assert_eq!(open_parsed.meta.num_cells, 512);
        assert!(open_parsed.meta.name.contains("MUSE-LyA-Halo"));
        assert_eq!(
            open_parsed.local_viz_manifest_url,
            "/api/local-viz/manifest_v2.json"
        );

        // 2. Verify /api/local-viz/manifest_v2.json serves the live FITS cube immediately
        let resp_manifest = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/local-viz/manifest_v2.json?n=16")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_manifest.status(), StatusCode::OK);
        let m_bytes = resp_manifest.into_body().collect().await.unwrap().to_bytes();
        let m_json: serde_json::Value = serde_json::from_slice(&m_bytes).unwrap();
        assert_eq!(m_json["schema"], "tng50-viz/2");
        assert!(m_json["galaxy"]["subhalo_id"]
            .as_str()
            .unwrap_or("")
            .contains("MUSE-LyA-Halo"));

        // 3. Verify /api/local-viz/gas/L0/nH.u8.gz returns a valid non-empty 16^3 voxel cube
        let resp_cube = app
            .oneshot(
                Request::builder()
                    .uri("/api/local-viz/gas/L0/nH.u8.gz?n=16")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_cube.status(), StatusCode::OK);
        let gz_bytes = resp_cube.into_body().collect().await.unwrap().to_bytes();
        let mut decoder = flate2::read::GzDecoder::new(gz_bytes.as_ref());
        let mut raw_cube = Vec::new();
        decoder.read_to_end(&mut raw_cube).unwrap();
        assert_eq!(raw_cube.len(), 16 * 16 * 16);
        assert!(
            raw_cube.iter().any(|&v| v > 128),
            "Expected bright non-zero voxels from synthetic FITS Gaussian core"
        );

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn test_hdf5_open_backward_compat_alias() {
        let app = build_router(AppState::new(
            "ui/dist",
            "/tmp/cgs-server-test-cache-hdf5-compat",
        ));
        let req_body = serde_json::json!({ "path": "demo-cgm", "max_cells": 2048 });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/hdf5/open")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(req_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let parsed: SnapshotOpenResponse = serde_json::from_slice(&body).unwrap();
        assert_eq!(parsed.status, "ok");
        assert_eq!(parsed.meta.num_cells, 2048);
    }

    #[tokio::test]
    async fn test_cors_loopback_tauri_env_allow_and_evil_reject() {
        let state = AppState::new("ui/dist", "/tmp/cgs-server-test-cache-cors");
        let extra = parse_cors_origins_env(" https://lab.example.org , https://viz.starslab.edu/ ");
        let app = build_router_with_cors_origins(state, extra);

        let allowed_origins = [
            "http://127.0.0.1:8795",
            "http://127.0.0.1",
            "http://localhost:5173",
            "http://localhost",
            "http://[::1]:8795",
            "http://[::1]",
            "tauri://localhost",
            "https://tauri.localhost",
            "https://lab.example.org",
            "https://viz.starslab.edu",
        ];

        for origin in allowed_origins {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/health")
                        .header(header::ORIGIN, origin)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let acao = resp
                .headers()
                .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                .and_then(|v| v.to_str().ok());
            assert_eq!(
                acao,
                Some(origin),
                "Expected CORS allow for origin {origin}, got {acao:?}"
            );
        }

        let rejected_origins = [
            "https://evil.example",
            "http://localhost.evil.com",
            "http://127.0.0.1.evil.com",
            "http://localhost:99999",
            "http://127.0.0.1:8795/path",
            "https://attacker.local",
        ];

        for origin in rejected_origins {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/health")
                        .header(header::ORIGIN, origin)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let acao = resp.headers().get(header::ACCESS_CONTROL_ALLOW_ORIGIN);
            assert!(
                acao.is_none(),
                "Expected NO Access-Control-Allow-Origin for evil origin {origin}, got {acao:?}"
            );
        }
    }

    #[tokio::test]
    async fn test_local_viz_progressive_l0_first_and_background_prewarm() {
        use flate2::read::GzDecoder;

        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-test-l0-progressive-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_cache);
        let state = AppState::new("ui/dist", &tmp_cache);
        let snap = GasSnapshot::load_preset("demo-cgm", Some(16_000)).unwrap();
        let _ = state.load_snapshot_blocking(snap, "demo-cgm".to_string());
        let app = build_router(state.clone());

        // 1. Initial L0 request computes ONLY L0 and returns immediately (cache MISS)
        let resp_l0 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/local-viz/gas/L0/nH.u8.gz?n=16")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_l0.status(), StatusCode::OK);
        assert_eq!(
            resp_l0.headers().get("x-cgs-cache").and_then(|v| v.to_str().ok()),
            Some("MISS")
        );
        let l0_gz = resp_l0.into_body().collect().await.unwrap().to_bytes();
        let mut dec = GzDecoder::new(l0_gz.as_ref());
        let mut raw_l0 = Vec::new();
        dec.read_to_end(&mut raw_l0).unwrap();
        assert_eq!(raw_l0.len(), 16 * 16 * 16);

        // 2. Repeat L0 request hits the per-level LRU+TTL cache
        let resp_l0_hit = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/local-viz/gas/L0/nH.u8.gz?n=16")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_l0_hit.status(), StatusCode::OK);
        assert_eq!(
            resp_l0_hit
                .headers()
                .get("x-cgs-cache")
                .and_then(|v| v.to_str().ok()),
            Some("HIT")
        );

        // 3. Background prewarm populates L1..L4 asynchronously without blocking L0
        let ver = state.current_snapshot_version();
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            let all_warm = state.local_viz_cache.read().unwrap().contains_fresh(&(
                ver,
                "nH".to_string(),
                16,
                4,
            ));
            if all_warm || Instant::now() >= deadline {
                break;
            }
            tokio::time::sleep(Duration::from_millis(15)).await;
        }

        for li in 1..5 {
            let uri = format!("/api/local-viz/gas/L{li}/nH.u8.gz?n=16");
            let resp = app
                .clone()
                .oneshot(Request::builder().uri(&uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            assert_eq!(
                resp.headers().get("x-cgs-cache").and_then(|v| v.to_str().ok()),
                Some("HIT"),
                "Expected background-prewarmed L{li} to be a cache HIT"
            );
            let gz = resp.into_body().collect().await.unwrap().to_bytes();
            let mut d = GzDecoder::new(gz.as_ref());
            let mut raw = Vec::new();
            d.read_to_end(&mut raw).unwrap();
            assert_eq!(raw.len(), 16 * 16 * 16);
        }

        // 4. Verify telemetry exposes live local_viz cache hit/miss counters
        let tel_resp = app
            .oneshot(
                Request::builder()
                    .uri("/api/telemetry")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let tel_body = tel_resp.into_body().collect().await.unwrap().to_bytes();
        let tel: TelemetryResponse = serde_json::from_slice(&tel_body).unwrap();
        assert_eq!(tel.local_viz_misses, 1);
        assert!(tel.local_viz_hits >= 5);
        assert_eq!(tel.local_viz_entries, 5);
        assert!(tel.local_viz_bytes > 0);

        let _ = std::fs::remove_dir_all(&tmp_cache);
    }

    #[tokio::test]
    async fn test_hf_stale_while_revalidate_circuit_breaker_and_telemetry() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-test-swr-cb-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_cache);

        // Configure DiskCache with 150ms JSON TTL so seeded catalog.json starts Fresh during
        // seeding (surviving the initial prune_if_due) and then becomes Stale after 200ms,
        // while binary cube remains Fresh (3600s TTL).
        let disk_cache = DiskCache::new(&tmp_cache)
            .with_ttls(Duration::from_millis(150), Duration::from_secs(3600));
        let catalog_payload = br#"{"galaxy":{"R200c_kpc":246.4},"ions":["HI"],"entries":[]}"#;
        disk_cache
            .write_cached(cgs_core::atlas::AtlasScale::Cgm, "catalog.json", catalog_payload)
            .unwrap();
        let hf_catalog_path = tmp_cache.join("hf/cgm-atlas/resolve/main/catalog.json");
        disk_cache
            .write_path_atomic(&hf_catalog_path, catalog_payload)
            .unwrap();
        let hf_fresh_bin = tmp_cache.join("hf/cgm-atlas/resolve/main/cube.bin");
        disk_cache
            .write_path_atomic(&hf_fresh_bin, b"FRESH_BIN_PAYLOAD")
            .unwrap();

        // Trip circuit breaker for huggingface.co (3 failures -> open for 60s)
        let cb = cache::CircuitBreakerRegistry::new(3, Duration::from_secs(60));
        cb.record_failure("huggingface.co");
        cb.record_failure("huggingface.co");
        cb.record_failure("huggingface.co");
        assert_eq!(cb.state("huggingface.co"), cache::CircuitState::Open);

        let state = AppState::new("ui/dist", &tmp_cache)
            .with_disk_cache(disk_cache)
            .with_circuit_breaker(cb);

        // Also exercise object_cache miss + hit
        let _o1 = state.get_or_build_object_snapshot("cgm-488530", Some("CGM"), Some("TNG50-1"), Some(400.0));
        let _o2 = state.get_or_build_object_snapshot("cgm-488530", Some("CGM"), Some("TNG50-1"), Some(400.0));

        let app = build_router(state);

        // 1. Fresh binary cube -> HIT (no network, disk_cache_hits += 1)
        let resp_hit = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/hf-cache?url=https://huggingface.co/datasets/tanmay-starslab/cgm-atlas/resolve/main/cube.bin")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_hit.status(), StatusCode::OK);
        assert_eq!(
            resp_hit.headers().get("x-cgs-cache").and_then(|v| v.to_str().ok()),
            Some("HIT")
        );

        // 2. Wait past the 150ms JSON TTL so catalog.json is Stale, then hit /api/hf/cgm/catalog.json
        // with open circuit -> STALE fallback
        tokio::time::sleep(Duration::from_millis(200)).await;
        let resp_stale_proxy = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/hf/cgm/catalog.json")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_stale_proxy.status(), StatusCode::OK);
        assert_eq!(
            resp_stale_proxy
                .headers()
                .get("x-cgs-cache")
                .and_then(|v| v.to_str().ok()),
            Some("STALE")
        );
        let stale_body = resp_stale_proxy.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(stale_body.as_ref(), catalog_payload);

        // 3. Stale hosted catalog via /api/hosted/catalog with open circuit -> STALE fallback
        let resp_stale_hosted = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/hosted/catalog?base_url=https://huggingface.co/datasets/tanmay-starslab/cgm-atlas/resolve/main")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_stale_hosted.status(), StatusCode::OK);
        assert_eq!(
            resp_stale_hosted
                .headers()
                .get("x-cgs-cache")
                .and_then(|v| v.to_str().ok()),
            Some("STALE")
        );

        // 4. Uncached file with open circuit -> immediate 503 Service Unavailable without network call
        let resp_503 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/hf/cgm/missing_file.bin")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_503.status(), StatusCode::SERVICE_UNAVAILABLE);

        // 5. Verify /api/telemetry exposes all per-tier counters accurately
        let resp_tel = app
            .oneshot(
                Request::builder()
                    .uri("/api/telemetry")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_tel.status(), StatusCode::OK);
        let tel_bytes = resp_tel.into_body().collect().await.unwrap().to_bytes();
        let tel: TelemetryResponse = serde_json::from_slice(&tel_bytes).unwrap();
        assert_eq!(tel.object_cache_misses, 1);
        assert_eq!(tel.object_cache_hits, 1);
        assert_eq!(tel.object_cache_entries, 1);
        assert!(tel.object_cache_bytes > 0);
        assert_eq!(tel.disk_cache_hits, 1);
        assert_eq!(tel.stale_serves, 2);
        assert_eq!(tel.circuit_open_skips, 3);

        let _ = std::fs::remove_dir_all(&tmp_cache);
    }

    #[tokio::test]
    async fn test_api_cloudy_ion_fractions_valid_and_clamping() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-cloudy-fractions-valid-{}",
            std::process::id()
        ));
        let app = build_router(AppState::new("ui/dist", &tmp_cache));

        // 1. Standard warm-hot CGM point with explicit z=0.0
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/ion-fractions?log_nh=-3.8&log_t=5.45&z=0.0")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let data: CloudyIonFractionsResponse = serde_json::from_slice(&body).unwrap();
        assert!((data.log_nh - (-3.8)).abs() < 1e-12);
        assert!((data.log_t - 5.45).abs() < 1e-12);
        assert!((data.z - 0.0).abs() < 1e-12);
        assert_eq!(data.fractions.len(), 16);
        for item in &data.fractions {
            assert!(item.f_ion.is_finite() && (0.0..=1.0).contains(&item.f_ion));
            assert!(item.log_f_ion.is_finite() && (-12.0..=0.0).contains(&item.log_f_ion));
        }
        let ovi = data
            .fractions
            .iter()
            .find(|p| p.ion == "OVI")
            .expect("OVI present");
        assert!(ovi.f_ion > 0.1, "expected OVI > 0.1, got {}", ovi.f_ion);

        // 2. Out-of-range coordinates clamp gracefully to valid CLOUDY table bounds
        let resp_clamped = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/ion-fractions?log_nh=-99.0&log_t=15.0&z=9.0")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_clamped.status(), StatusCode::OK);
        let clamped_body = resp_clamped.into_body().collect().await.unwrap().to_bytes();
        let clamped: CloudyIonFractionsResponse = serde_json::from_slice(&clamped_body).unwrap();
        assert!((clamped.log_nh - (-7.0)).abs() < 1e-12);
        assert!((clamped.log_t - 9.0).abs() < 1e-12);
        assert!((clamped.z - 3.0).abs() < 1e-12);
        assert_eq!(clamped.fractions.len(), 16);

        // 3. Omitting optional z defaults to z=0.0
        let resp_default_z = app
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/ion-fractions?log_nh=0.0&log_t=3.8")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_default_z.status(), StatusCode::OK);
        let default_body = resp_default_z
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes();
        let default_data: CloudyIonFractionsResponse =
            serde_json::from_slice(&default_body).unwrap();
        assert!((default_data.z - 0.0).abs() < 1e-12);
        let hi = default_data
            .fractions
            .iter()
            .find(|p| p.ion == "HI")
            .expect("HI present");
        assert!(hi.f_ion > 0.5);

        let _ = std::fs::remove_dir_all(&tmp_cache);
    }

    #[tokio::test]
    async fn test_api_cloudy_ion_fractions_rejects_non_finite_params() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-cloudy-fractions-err-{}",
            std::process::id()
        ));
        let app = build_router(AppState::new("ui/dist", &tmp_cache));

        for uri in [
            "/api/cloudy/ion-fractions?log_nh=NaN&log_t=5.45&z=0.0",
            "/api/cloudy/ion-fractions?log_nh=-3.8&log_t=inf&z=0.0",
            "/api/cloudy/ion-fractions?log_nh=-3.8&log_t=5.45&z=-Infinity",
            "/api/cloudy/ion-fractions?log_nh=abc&log_t=5.45&z=0.0",
        ] {
            let resp = app
                .clone()
                .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(
                resp.status(),
                StatusCode::BAD_REQUEST,
                "expected 400 BAD_REQUEST for {uri}"
            );
            let body = resp.into_body().collect().await.unwrap().to_bytes();
            let err: serde_json::Value = serde_json::from_slice(&body).unwrap();
            assert!(
                err["error"].as_str().unwrap_or("").contains("finite"),
                "expected descriptive finite-number error for {uri}, got {err}"
            );
        }
        let _ = std::fs::remove_dir_all(&tmp_cache);
    }

    #[tokio::test]
    async fn test_api_cloudy_emissivities_defaults_and_explicit_params() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-cloudy-emissivities-valid-{}",
            std::process::id()
        ));
        let app = build_router(AppState::new("ui/dist", &tmp_cache));

        // 1. Defaults: log_nh=-2.5, log_t=4.5, log_z=-0.5, path_kpc=15.0
        let resp_default = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/emissivities")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_default.status(), StatusCode::OK);
        let default_body = resp_default.into_body().collect().await.unwrap().to_bytes();
        let default_data: CloudyEmissivitiesResponse =
            serde_json::from_slice(&default_body).unwrap();
        assert!((default_data.log_nh - (-2.5)).abs() < 1e-12);
        assert!((default_data.log_t - 4.5).abs() < 1e-12);
        assert!((default_data.log_z_sun - (-0.5)).abs() < 1e-12);
        assert!((default_data.path_kpc - 15.0).abs() < 1e-12);
        assert_eq!(default_data.provenance, CLOUDY_PROVENANCE);
        assert_eq!(default_data.lines.len(), 12);
        for line in &default_data.lines {
            assert!(line.log_emissivity.is_finite());
            assert!(line.log_sb.is_finite());
            assert!(line.wavelength_a > 0.0);
            assert!(!line.reference_facility.is_empty());
            assert_eq!(line.detectable, line.log_sb >= line.facility_limit_log_sb);
        }

        // 2. Explicit parameters and exact +log10(2) path_kpc doubling check
        let resp_10 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/emissivities?log_nh=-2.0&log_t=4.2&log_z=-0.5&path_kpc=10.0")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_10.status(), StatusCode::OK);
        let body_10 = resp_10.into_body().collect().await.unwrap().to_bytes();
        let d10: CloudyEmissivitiesResponse = serde_json::from_slice(&body_10).unwrap();
        assert!((d10.log_nh - (-2.0)).abs() < 1e-12);
        assert!((d10.log_t - 4.2).abs() < 1e-12);
        assert!((d10.log_z_sun - (-0.5)).abs() < 1e-12);
        assert!((d10.path_kpc - 10.0).abs() < 1e-12);
        assert_eq!(d10.lines.len(), 12);

        let resp_20 = app
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/emissivities?log_nh=-2.0&log_t=4.2&log_z=-0.5&path_kpc=20.0")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_20.status(), StatusCode::OK);
        let body_20 = resp_20.into_body().collect().await.unwrap().to_bytes();
        let d20: CloudyEmissivitiesResponse = serde_json::from_slice(&body_20).unwrap();
        let log10_2 = 2.0_f64.log10();
        for (l10, l20) in d10.lines.iter().zip(d20.lines.iter()) {
            assert_eq!(l10.id, l20.id);
            assert!(((l20.log_sb - l10.log_sb) - log10_2).abs() < 1e-6);
        }

        let _ = std::fs::remove_dir_all(&tmp_cache);
    }

    #[tokio::test]
    async fn test_api_cloudy_emissivities_rejects_invalid_params() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-cloudy-emissivities-err-{}",
            std::process::id()
        ));
        let app = build_router(AppState::new("ui/dist", &tmp_cache));

        for uri in [
            "/api/cloudy/emissivities?log_nh=NaN&log_t=4.2&log_z=-0.5&path_kpc=10.0",
            "/api/cloudy/emissivities?log_nh=-2.0&log_t=inf&log_z=-0.5&path_kpc=10.0",
            "/api/cloudy/emissivities?log_nh=-2.0&log_t=4.2&log_z=-Infinity&path_kpc=10.0",
            "/api/cloudy/emissivities?log_nh=-2.0&log_t=4.2&log_z=-0.5&path_kpc=0",
            "/api/cloudy/emissivities?log_nh=-2.0&log_t=4.2&log_z=-0.5&path_kpc=-5.0",
            "/api/cloudy/emissivities?log_nh=-2.0&log_t=4.2&log_z=-0.5&path_kpc=abc",
        ] {
            let resp = app
                .clone()
                .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(
                resp.status(),
                StatusCode::BAD_REQUEST,
                "expected 400 BAD_REQUEST for {uri}"
            );
            let body = resp.into_body().collect().await.unwrap().to_bytes();
            let err: serde_json::Value = serde_json::from_slice(&body).unwrap();
            assert!(
                err["error"].as_str().is_some_and(|s| !s.is_empty()),
                "expected descriptive JSON error for {uri}, got {err}"
            );
        }

        let _ = std::fs::remove_dir_all(&tmp_cache);
    }

    #[tokio::test]
    async fn test_wave20b_stretch_headers_on_volume_multilevel_and_local_viz() {
        let app = build_router(AppState::new(
            "ui/dist",
            "/tmp/cgs-server-test-cache-w20b-stretch",
        ));

        for stretch in ["manifest", "minmax", "zscale", "asinh", "percentile"] {
            let uri = format!(
                "/api/volume?object_id=cgm-488530&scale=CGM&suite=TNG50-1&box_size=492.8&field=nH&resolution=12&encoding=u8&stretch={stretch}"
            );
            let resp = app
                .clone()
                .oneshot(Request::builder().uri(&uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK, "stretch={stretch} failed");
            assert_eq!(
                resp.headers()
                    .get("x-cgs-stretch")
                    .and_then(|v| v.to_str().ok()),
                Some(stretch)
            );
            let z1: f64 = resp
                .headers()
                .get("x-cgs-z1")
                .and_then(|v| v.to_str().ok())
                .and_then(|s| s.parse().ok())
                .expect("x-cgs-z1 header must be finite float");
            let z2: f64 = resp
                .headers()
                .get("x-cgs-z2")
                .and_then(|v| v.to_str().ok())
                .and_then(|s| s.parse().ok())
                .expect("x-cgs-z2 header must be finite float");
            assert!(z1.is_finite() && z2.is_finite() && z2 > z1);
        }

        // Multilevel volume with zscale stretch
        let resp_ml = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/volume/multilevel?object_id=cgm-488530&field=OVI&resolution=16&encoding=u8&stretch=zscale")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_ml.status(), StatusCode::OK);
        assert_eq!(
            resp_ml
                .headers()
                .get("x-cgs-stretch")
                .and_then(|v| v.to_str().ok()),
            Some("zscale")
        );
        assert!(resp_ml.headers().get("x-cgs-z1").is_some());
        assert!(resp_ml.headers().get("x-cgs-z2").is_some());

        // Local-viz manifest + gas cube with asinh stretch
        let resp_m = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/local-viz/manifest_v2.json?n=16&stretch=asinh")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_m.status(), StatusCode::OK);
        assert_eq!(
            resp_m
                .headers()
                .get("x-cgs-stretch")
                .and_then(|v| v.to_str().ok()),
            Some("asinh")
        );
        assert!(resp_m.headers().get("x-cgs-z1").is_some());
        assert!(resp_m.headers().get("x-cgs-z2").is_some());

        let resp_g = app
            .oneshot(
                Request::builder()
                    .uri("/api/local-viz/gas/L0/nH.u8.gz?n=16&stretch=asinh")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_g.status(), StatusCode::OK);
        assert_eq!(
            resp_g
                .headers()
                .get("x-cgs-stretch")
                .and_then(|v| v.to_str().ok()),
            Some("asinh")
        );
        assert!(resp_g.headers().get("x-cgs-z1").is_some());
        assert!(resp_g.headers().get("x-cgs-z2").is_some());
    }

    #[tokio::test]
    async fn test_wave20b_volume_compare_endpoint() {
        let app = build_router(AppState::new(
            "ui/dist",
            "/tmp/cgs-server-test-cache-w20b-compare",
        ));
        let req_body = serde_json::json!({
            "field_a": "HI",
            "field_b": "OVII",
            "object_id_a": "cgm-488530",
            "scale_a": "CGM",
            "suite_a": "TNG50-1",
            "box_size_a": 492.8,
            "resolution": 16,
            "mode": "robust_significance",
            "stretch": "zscale",
            "include_quantized": true,
            "compute_shift_2d": true
        });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/volume/compare")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(req_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert!(resp.headers().get("x-cgs-z1").is_some());
        assert!(resp.headers().get("x-cgs-z2").is_some());
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let parsed: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(parsed["mode"], "robust_significance");
        assert_eq!(parsed["stretch"], "zscale");
        assert_eq!(parsed["resolution"], 16);
        assert_eq!(parsed["same_units"], true);
        assert!(parsed["hi_shared"].as_f64().unwrap() > parsed["lo_shared"].as_f64().unwrap());
        assert!(
            parsed["lo_shared"].as_f64().unwrap() > -13.0,
            "sparse floor should be excluded from shared ZScale bounds: {}",
            parsed["lo_shared"]
        );
        assert!(parsed["overlap_voxels"].as_u64().unwrap() > 0);
        assert!(parsed["quantized_a_b64"].as_str().is_some());
        assert!(parsed["quantized_b_b64"].as_str().is_some());
        assert!(parsed["quantized_delta_b64"].as_str().is_some());
        assert!(parsed["shift_2d"].is_object());

        // Cross-unit comparison (nH vs T) must use independent foreground ZScale ranges
        let cross_req = serde_json::json!({
            "field_a": "nH",
            "field_b": "T",
            "object_id_a": "cgm-488530",
            "scale_a": "CGM",
            "suite_a": "TNG50-1",
            "box_size_a": 492.8,
            "resolution": 16,
            "mode": "diff",
            "stretch": "zscale",
            "include_quantized": true
        });
        let cross_resp = build_router(AppState::new(
            "ui/dist",
            "/tmp/cgs-server-test-cache-w20b-compare",
        ))
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/volume/compare")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(cross_req.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
        assert_eq!(cross_resp.status(), StatusCode::OK);
        assert_eq!(
            cross_resp.headers().get("x-cgs-same-units").and_then(|v| v.to_str().ok()),
            Some("false")
        );
        let cross_body = cross_resp.into_body().collect().await.unwrap().to_bytes();
        let cross_parsed: serde_json::Value = serde_json::from_slice(&cross_body).unwrap();
        assert_eq!(cross_parsed["same_units"], false);
        assert!(cross_parsed["hi_a"].as_f64().unwrap() > cross_parsed["lo_a"].as_f64().unwrap());
        assert!(cross_parsed["hi_b"].as_f64().unwrap() > cross_parsed["lo_b"].as_f64().unwrap());
        assert!(
            cross_parsed["lo_a"].as_f64().unwrap() < 0.0 && cross_parsed["lo_b"].as_f64().unwrap() > 2.0,
            "expected independent nH (<0) and T (>2) ranges, got A=[{}, {}], B=[{}, {}]",
            cross_parsed["lo_a"],
            cross_parsed["hi_a"],
            cross_parsed["lo_b"],
            cross_parsed["hi_b"]
        );
    }

    #[tokio::test]
    async fn test_wave20b_provenance_and_anomalies_on_ray_and_spectrum() {
        let app = build_router(AppState::new(
            "ui/dist",
            "/tmp/cgs-server-test-cache-w20b-prov",
        ));

        let resp_spec = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/spectrum?object_id=cgm-488530&scale=CGM&suite=TNG50-1&box_size=492.8&include_samples=false")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_spec.status(), StatusCode::OK);
        let bytes = resp_spec.into_body().collect().await.unwrap().to_bytes();
        let parsed: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        let prov = parsed
            .get("provenance")
            .expect("/api/spectrum must include provenance capsule");
        assert!(prov["cloudy_table"]
            .as_str()
            .unwrap_or("")
            .contains("CLOUDY"));
        let stars_src = prov["stars_source"].as_str().unwrap_or("");
        assert!(stars_src == "parttype4" || stars_src == "gas-proxy");
        assert!(prov["eeos_applied"].is_boolean());
        assert!(prov["lut_clamped_fraction"].is_number());

        let ray_body = serde_json::json!({
            "object_id": "cgm-488530",
            "scale": "CGM",
            "suite": "TNG50-1",
            "box_size": 492.8,
            "include_samples": false,
            "ray": {
                "origin_kpc": [-200.0, 15.0, 0.0],
                "direction": [1.0, 0.0, 0.0],
                "length_kpc": 400.0,
                "num_samples": 128
            }
        });
        let resp_ray = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/ray/cast")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(ray_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_ray.status(), StatusCode::OK);
        let rbytes = resp_ray.into_body().collect().await.unwrap().to_bytes();
        let rparsed: serde_json::Value = serde_json::from_slice(&rbytes).unwrap();
        assert!(
            rparsed.get("provenance").is_some(),
            "/api/ray/cast must include provenance capsule"
        );
    }

    #[tokio::test]
    async fn test_api_cloudy_models_and_c23_fg20_endpoints() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-cloudy-models-{}",
            std::process::id()
        ));
        let app = build_router(AppState::new("ui/dist", &tmp_cache));

        // 1. GET /api/cloudy/models returns metadata for both c17-fg11 and c23-fg20
        let resp_models = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/models")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_models.status(), StatusCode::OK);
        let body_models = resp_models.into_body().collect().await.unwrap().to_bytes();
        let catalog: CloudyModelsResponse = serde_json::from_slice(&body_models).unwrap();
        assert_eq!(catalog.default_model, "c17-fg11");
        assert_eq!(catalog.models.len(), 2);
        assert_eq!(catalog.models[0].id, "c17-fg11");
        assert_eq!(catalog.models[0].label, "CLOUDY c17.03 / FG11");
        assert_eq!(catalog.models[1].id, "c23-fg20");
        assert_eq!(catalog.models[1].label, "CLOUDY c23.01 / FG20");

        // 2. GET /api/cloudy/ion-locus?ion=OVI&z=0&model=c23-fg20
        let resp_locus_c17 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/ion-locus?ion=OVI&z=0&model=c17-fg11")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_locus_c17.status(), StatusCode::OK);
        let locus_c17: serde_json::Value = serde_json::from_slice(
            &resp_locus_c17.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(locus_c17["model"], "c17-fg11");
        assert_eq!(locus_c17["model_label"], "CLOUDY c17.03 / FG11");

        let resp_locus_c23 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/ion-locus?ion=OVI&z=0&model=c23-fg20")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_locus_c23.status(), StatusCode::OK);
        let locus_c23: serde_json::Value = serde_json::from_slice(
            &resp_locus_c23.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(locus_c23["model"], "c23-fg20");
        assert_eq!(locus_c23["model_label"], "CLOUDY c23.01 / FG20");
        assert!(
            locus_c23["pie_peak_log_nh"].as_f64().unwrap()
                < locus_c17["pie_peak_log_nh"].as_f64().unwrap() - 0.05,
            "Expected c23-fg20 OVI PIE peak log nH to shift lower than c17-fg11"
        );

        // 3. GET /api/cloudy/ion-ratio?ion_num=OVI&ion_den=HI&z=0&model=c23-fg20
        let resp_ratio_c23 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/ion-ratio?ion_num=OVI&ion_den=HI&z=0&model=c23-fg20")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_ratio_c23.status(), StatusCode::OK);
        let ratio_c23: serde_json::Value = serde_json::from_slice(
            &resp_ratio_c23.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(ratio_c23["model"], "c23-fg20");
        assert_eq!(ratio_c23["model_label"], "CLOUDY c23.01 / FG20");
        assert_eq!(ratio_c23["ion_num"], "OVI");
        assert_eq!(ratio_c23["ion_den"], "HI");

        // 4. Unknown model parameter returns 400 BAD_REQUEST
        let resp_bad_model = app
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/ion-locus?ion=OVI&z=0&model=not-a-model")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bad_model.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn test_api_raycast_with_selectable_ionization_model() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-raycast-model-{}",
            std::process::id()
        ));
        let state = AppState::new("ui/dist", &tmp_cache);
        let snap = GasSnapshot::generate_synthetic_cgm(4096, 42);
        state.load_snapshot_blocking(snap, "synthetic-cgm-c23-test".to_string());
        let app = build_router(state);

        let ray_payload = serde_json::json!({
            "ray": {
                "origin_kpc": [45.0, 0.0, -180.0],
                "direction": [0.0, 0.0, 1.0],
                "length_kpc": 360.0,
                "redshift": 0.0
            },
            "include_samples": false
        });

        let resp_c17 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/raycast?model=c17-fg11")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(ray_payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_c17.status(), StatusCode::OK);
        let json_c17: serde_json::Value = serde_json::from_slice(
            &resp_c17.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(json_c17["model"], "c17-fg11");
        assert_eq!(json_c17["model_label"], "CLOUDY c17.03 / FG11");

        let resp_c23 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/raycast?model=c23-fg20")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(ray_payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_c23.status(), StatusCode::OK);
        let json_c23: serde_json::Value = serde_json::from_slice(
            &resp_c23.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(json_c23["model"], "c23-fg20");
        assert_eq!(json_c23["model_label"], "CLOUDY c23.01 / FG20");

        let cols_c17 = json_c17["column_densities_cm2"].as_array().unwrap();
        let cols_c23 = json_c23["column_densities_cm2"].as_array().unwrap();
        assert_eq!(cols_c17.len(), 16);
        assert_eq!(cols_c23.len(), 16);
        let any_shifted = cols_c17.iter().zip(cols_c23.iter()).any(|(a, b)| {
            let va = a.as_f64().unwrap_or(0.0);
            let vb = b.as_f64().unwrap_or(0.0);
            va > 0.0 && ((vb - va).abs() / va) > 1e-3
        });
        assert!(
            any_shifted,
            "Expected raycast column densities to shift measurably between c17-fg11 and c23-fg20"
        );

        // Also verify /api/ray/cast accepts ?model=c23
        let resp_alias = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/ray/cast?model=c23")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(ray_payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_alias.status(), StatusCode::OK);
        let json_alias: serde_json::Value = serde_json::from_slice(
            &resp_alias.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(json_alias["model"], "c23-fg20");
        assert_eq!(json_alias["model_label"], "CLOUDY c23.01 / FG20");
    }

    #[tokio::test]
    async fn test_api_simulation_and_snapshot_open_subvolume_params() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-subvolume-open-{}",
            std::process::id()
        ));
        let state = AppState::new("ui/dist", &tmp_cache);
        let app = build_router(state);

        // 1. Backwards-compatible call without subvolume fields
        let resp_compat = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/simulation/open")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "path": "demo-cgm", "max_cells": 2000 }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_compat.status(), StatusCode::OK);
        let j_compat: serde_json::Value = serde_json::from_slice(
            &resp_compat.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(j_compat["meta"]["num_cells"], 2000);
        assert_eq!(j_compat["streaming_stats"]["cells_loaded"], 2000);
        assert_eq!(j_compat["streaming_stats"]["cropped_by_radius"], false);

        // 2. Spherical radius crop + center_kpc + max_cells via /api/simulation/open
        let resp_crop = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/simulation/open")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "path": "demo-cgm",
                            "center_kpc": [0.0, 0.0, 0.0],
                            "radius_kpc": 80.0,
                            "max_cells": 4000
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_crop.status(), StatusCode::OK);
        let j_crop: serde_json::Value = serde_json::from_slice(
            &resp_crop.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        let cropped_n = j_crop["meta"]["num_cells"].as_u64().unwrap();
        assert!(cropped_n > 0 && cropped_n < 4000);
        assert_eq!(j_crop["streaming_stats"]["cropped_by_radius"], true);
        assert_eq!(j_crop["streaming_stats"]["cells_loaded"], cropped_n);

        // 3. Same optional parameters accepted on /api/snapshot/open
        let resp_snap = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/snapshot/open")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "path_or_preset": "demo-cgm",
                            "radius_kpc": 100.0,
                            "max_cells": 3000
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_snap.status(), StatusCode::OK);
        let j_snap: serde_json::Value = serde_json::from_slice(
            &resp_snap.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        let snap_n = j_snap["meta"]["num_cells"].as_u64().unwrap();
        assert!(snap_n > 0 && snap_n < 3000);
        assert_eq!(j_snap["streaming_stats"]["cropped_by_radius"], true);
    }

    #[tokio::test]
    async fn test_kinematics_xcorr_and_spectrum_export_endpoints() {
        let state = AppState::new(PathBuf::from("nonexistent_ui"), std::env::temp_dir());
        let app = build_router(state);

        let vel: Vec<f64> = (-150..=150).map(|i| (i as f64) * 2.0).collect();
        let flux_a: Vec<f64> = vel
            .iter()
            .map(|&v| (-1.2 * (-0.5 * (v / 20.0).powi(2)).exp()).exp())
            .collect();
        let flux_b: Vec<f64> = vel
            .iter()
            .map(|&v| (-1.2 * (-0.5 * ((v - 42.5) / 20.0).powi(2)).exp()).exp())
            .collect();

        // 1. POST /api/kinematics/xcorr recovers +42.5 km/s shift
        let resp_xc = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/kinematics/xcorr")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "vel_kms": vel,
                            "flux_a": flux_a,
                            "flux_b": flux_b,
                            "max_lag_kms": 150.0
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_xc.status(), StatusCode::OK);
        let j_xc: serde_json::Value = serde_json::from_slice(
            &resp_xc.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        let dv_peak = j_xc["dv_peak_kms"].as_f64().unwrap();
        let r_max = j_xc["r_max"].as_f64().unwrap();
        assert!((dv_peak - 42.5).abs() < 0.5, "got dv_peak={dv_peak}");
        assert!(r_max > 0.98, "got r_max={r_max}");
        assert_eq!(j_xc["aligned"], false);

        // 2. POST /api/spectrum/export (FITS)
        let resp_fits = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/spectrum/export")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "format": "fits",
                            "object": "cgm-488530",
                            "ion": "OVI 1032",
                            "lambda_rest_a": 1031.9261,
                            "redshift": 0.2,
                            "resolving_power": 18000.0,
                            "snr": 25.0,
                            "vel_kms": vel,
                            "flux": flux_a,
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_fits.status(), StatusCode::OK);
        assert_eq!(
            resp_fits.headers().get(header::CONTENT_TYPE).unwrap(),
            "application/fits"
        );
        assert!(resp_fits
            .headers()
            .get(header::CONTENT_DISPOSITION)
            .unwrap()
            .to_str()
            .unwrap()
            .contains(".fits"));
        let fits_bytes = resp_fits.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(fits_bytes.len() % 2880, 0);
        assert!(fits_bytes.starts_with(b"SIMPLE  =                    T"));

        // 3. POST /api/spectrum/export (ASCII)
        let resp_ascii = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/spectrum/export")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "format": "ascii",
                            "object": "cgm-488530",
                            "ion": "OVI 1032",
                            "lambda_rest_a": 1031.9261,
                            "redshift": 0.2,
                            "resolving_power": 18000.0,
                            "snr": 25.0,
                            "vel_kms": vel,
                            "flux": flux_a,
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_ascii.status(), StatusCode::OK);
        assert!(resp_ascii
            .headers()
            .get(header::CONTENT_DISPOSITION)
            .unwrap()
            .to_str()
            .unwrap()
            .contains(".dat"));
        let ascii_text =
            String::from_utf8(resp_ascii.into_body().collect().await.unwrap().to_bytes().to_vec())
                .unwrap();
        assert!(ascii_text.contains("# OBJECT: cgm-488530"));
        assert!(ascii_text.contains("v_kms\tlambda_rest_A\tlambda_obs_A\tflux\terror\ttau"));
    }

    #[tokio::test]
    async fn test_kinematics_azimuthal_endpoint() {
        let state = AppState::new(PathBuf::from("nonexistent_ui"), std::env::temp_dir());
        let app = build_router(state);

        // Bipolar outflow excess: minor-axis (60°-120°, 240°-300°) ~ 14.6 vs major-axis ~ 13.7
        let mut az_deg = Vec::new();
        let mut log_n = Vec::new();
        for i in 0..48 {
            let az = (i as f64) * 7.5 + 3.0;
            let phi = cgs_core::fold_azimuth_deg(az);
            let ln = if phi >= 60.0 {
                14.6 + ((i % 3) as f64) * 0.05
            } else if phi <= 30.0 {
                13.7 + ((i % 3) as f64) * 0.05
            } else {
                14.1
            };
            az_deg.push(az);
            log_n.push(ln);
        }

        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/kinematics/azimuthal")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "az_deg": az_deg,
                            "log_n": log_n,
                            "threshold": 14.0,
                            "n_bins": 6
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let j: serde_json::Value = serde_json::from_slice(
            &resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(j["total_rays"].as_u64().unwrap(), 48);
        assert_eq!(j["bins"].as_array().unwrap().len(), 6);
        let delta = j["delta_log_n"].as_f64().unwrap();
        let p_val = j["p_value"].as_f64().unwrap();
        let z_score = j["mann_whitney_z"].as_f64().unwrap();
        assert!(delta > 0.7, "expected delta_log_n > 0.7, got {delta}");
        assert!(z_score > 3.5, "expected z > 3.5, got {z_score}");
        assert!(p_val < 0.005, "expected p_value < 0.005, got {p_val}");

        // Mismatched lengths -> 400 BAD_REQUEST
        let resp_bad = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/kinematics/azimuthal")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "az_deg": [0.0, 90.0],
                            "log_n": [14.0],
                            "threshold": 14.0
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bad.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn test_api_kinematics_thermal_decomp_single_batch_and_validation() {
        let state = AppState::new(PathBuf::from("nonexistent_ui"), std::env::temp_dir());
        let app = build_router(state);

        let m_hi = 1.00794_f64;
        let m_civ = 12.011_f64;
        let c_t = 0.01650378_f64;
        let b_hi = (c_t * 1.0e4 / m_hi + 64.0).sqrt();
        let b_civ = (c_t * 1.0e4 / m_civ + 64.0).sqrt();

        // 1. Single pair (ion names)
        let resp_single = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/kinematics/thermal-decomp")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "ion_light": "HI 1216",
                            "ion_heavy": "CIV 1548",
                            "b_light_kms": b_hi,
                            "err_b_light_kms": 0.9,
                            "b_heavy_kms": b_civ,
                            "err_b_heavy_kms": 0.6
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_single.status(), StatusCode::OK);
        let j_single: serde_json::Value = serde_json::from_slice(
            &resp_single.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert!((j_single["log_t_k"].as_f64().unwrap() - 4.0).abs() < 0.001);
        assert!((j_single["b_nt_kms"].as_f64().unwrap() - 8.0).abs() < 1e-6);
        assert_eq!(j_single["regime"], "thermally_dominated");
        assert_eq!(j_single["is_upper_limit_t"], false);

        // 2. Batch of velocity-matched pairs
        let resp_batch = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/kinematics/thermal-decomp")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "pairs": [
                                {
                                    "ion_light": "HI",
                                    "ion_heavy": "CIV",
                                    "v_cen_kms": -32.4,
                                    "dv_kms": 2.1,
                                    "b_light_kms": b_hi,
                                    "err_b_light_kms": 0.8,
                                    "b_heavy_kms": b_civ,
                                    "err_b_heavy_kms": 0.5
                                },
                                {
                                    "ion_light": "HI",
                                    "ion_heavy": "MgII",
                                    "v_cen_kms": 15.0,
                                    "dv_kms": -4.0,
                                    "b_light_kms": 22.0,
                                    "err_b_light_kms": 1.0,
                                    "b_heavy_kms": 3.0,
                                    "err_b_heavy_kms": 0.4
                                },
                                {
                                    "ion_light": "HI",
                                    "ion_heavy": "OVI",
                                    "v_cen_kms": 64.5,
                                    "dv_kms": 6.2,
                                    "b_light_kms": 16.0,
                                    "err_b_light_kms": 1.0,
                                    "b_heavy_kms": 21.0,
                                    "err_b_heavy_kms": 1.2
                                }
                            ]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_batch.status(), StatusCode::OK);
        let j_batch: serde_json::Value = serde_json::from_slice(
            &resp_batch.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        let results = j_batch["results"].as_array().unwrap();
        assert_eq!(results.len(), 3);
        assert_eq!(results[0]["regime"], "thermally_dominated");
        assert_eq!(results[1]["regime"], "upper_limit_thermal");
        assert_eq!(results[1]["is_upper_limit_t"], true);
        assert_eq!(results[2]["regime"], "multiphase_unresolved");
        assert!(results[2]["temperature_k"].is_null());

        // 3. Reject same-element degenerate pair
        let resp_bad = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/kinematics/thermal-decomp")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "ion_light": "CII",
                            "ion_heavy": "CIV",
                            "b_light_kms": 18.0,
                            "b_heavy_kms": 12.0
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bad.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn test_simulation_cast_survey_endpoint() {
        let state = AppState::new(PathBuf::from("nonexistent_ui"), std::env::temp_dir());
        let app = build_router(state);

        // 1. Before opening a snapshot -> 412 PRECONDITION_FAILED
        let resp_empty = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/simulation/cast-survey")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"n_rays": 36}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_empty.status(), StatusCode::PRECONDITION_FAILED);

        // 2. Open built-in CGM preset snapshot
        let resp_open = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/simulation/open")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "path": "demo-cgm", "max_cells": 20000 }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_open.status(), StatusCode::OK);

        // 3. Cast 36-ray survey with c17-fg11
        let resp_survey = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/simulation/cast-survey")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "n_rays": 36,
                            "b_min_kpc": 10.0,
                            "b_max_kpc": 180.0,
                            "model": "c17-fg11"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_survey.status(), StatusCode::OK);
        let j: serde_json::Value = serde_json::from_slice(
            &resp_survey.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(j["n_rays"].as_u64().unwrap(), 36);
        assert_eq!(j["model"].as_str().unwrap(), "c17-fg11");
        assert!(j["elapsed_ms"].as_f64().unwrap() >= 0.0);
        let entries = j["entries"].as_array().unwrap();
        assert_eq!(entries.len(), 36);
        let first = &entries[0];
        assert!(first["id"].as_str().unwrap().starts_with("local_b"));
        assert!(first["b_kpc"].as_f64().unwrap() >= 10.0);
        assert!(first["azimuth_deg"].as_f64().unwrap().is_finite());
        assert_eq!(first["p0"].as_array().unwrap().len(), 3);
        assert_eq!(first["p1"].as_array().unwrap().len(), 3);
        let log_n = first["logN"].as_object().unwrap();
        assert_eq!(log_n.len(), 16);
        assert!(log_n["HI"].as_f64().unwrap().is_finite());
        assert!(log_n["OVI"].as_f64().unwrap().is_finite());

        // 4. Cast with c23-fg20
        let resp_c23 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/simulation/cast-survey")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "n_rays": 16, "model": "c23-fg20" }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_c23.status(), StatusCode::OK);
        let j23: serde_json::Value = serde_json::from_slice(
            &resp_c23.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(j23["n_rays"].as_u64().unwrap(), 16);
        assert_eq!(j23["model"].as_str().unwrap(), "c23-fg20");

        // 5. Unknown model -> 400 BAD_REQUEST
        let resp_bad_model = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/simulation/cast-survey")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"n_rays": 16, "model": "unknown-grid"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bad_model.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn test_analysis_radial_profiles_endpoint() {
        let state = AppState::new(PathBuf::from("nonexistent_ui"), std::env::temp_dir());
        let app = build_router(state);

        // 1. Hosted Virial NFW+Beta Reference when no local snapshot is loaded
        let resp_ref = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/analysis/radial-profiles")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "n_bins": 20,
                            "sector": "all_sky",
                            "halo_meta": {
                                "name": "TNG-Cluster-001",
                                "scale": "ICM",
                                "m200c": 5.0e14,
                                "r200c": 1600.0,
                                "redshift": 0.0
                            }
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_ref.status(), StatusCode::OK);
        let j_ref: serde_json::Value = serde_json::from_slice(
            &resp_ref.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(j_ref["source_kind"].as_str().unwrap(), "Virial NFW+Beta Reference");
        assert_eq!(j_ref["bins"].as_array().unwrap().len(), 20);
        assert!(j_ref["csv"].as_str().unwrap().starts_with("r_inner_kpc,"));
        assert!(j_ref["latex"].as_str().unwrap().contains("\\begin{deluxetable}"));
        assert!(j_ref["scorecard"]["min_tcool_tff"].as_f64().unwrap() > 0.0);

        // 2. Open built-in demo-cgm snapshot and verify 3D Voronoi radial profiles + sector toggle
        let resp_open = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/simulation/open")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "path": "demo-cgm", "max_cells": 25000 }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_open.status(), StatusCode::OK);

        let resp_local = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/analysis/radial-profiles")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "n_bins": 24,
                            "sector": "minor_outflow"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_local.status(), StatusCode::OK);
        let j_loc: serde_json::Value = serde_json::from_slice(
            &resp_local.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(j_loc["sector"].as_str().unwrap(), "minor_outflow");
        assert_eq!(j_loc["bins"].as_array().unwrap().len(), 24);
        assert!(j_loc["elapsed_ms"].as_f64().unwrap() >= 0.0);
        assert!(j_loc["r200c_kpc"].as_f64().unwrap() > 0.0);
        assert!(j_loc["r500c_kpc"].as_f64().unwrap() > 0.0);

        // 3. Explicit demo_scale ICM check
        let resp_icm = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/analysis/radial-profiles")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"demo_scale": "icm", "n_bins": 16}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_icm.status(), StatusCode::OK);
        let j_icm: serde_json::Value = serde_json::from_slice(
            &resp_icm.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(j_icm["bins"].as_array().unwrap().len(), 16);
        assert!(j_icm["bins"]
            .as_array()
            .unwrap()
            .iter()
            .any(|b| b["t_sl_kev"].as_f64().is_some()));

        // 4. Invalid radial bounds -> 400 BAD_REQUEST
        let resp_bad = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/analysis/radial-profiles")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"r_min_kpc": 200.0, "r_max_kpc": 50.0}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bad.status(), StatusCode::BAD_REQUEST);
    }

    #[test]
    fn test_is_cors_origin_allowed_windows_tauri_v2_and_rejects_lookalikes() {
        let extra = vec!["https://studio.example.edu".to_string()];

        // Allowed Windows, macOS, and Linux Tauri v2 desktop origins
        assert!(is_cors_origin_allowed("http://tauri.localhost", &[]));
        assert!(is_cors_origin_allowed("http://tauri.localhost/", &[]));
        assert!(is_cors_origin_allowed("HTTP://TAURI.LOCALHOST", &[]));
        assert!(is_cors_origin_allowed("tauri://localhost", &[]));
        assert!(is_cors_origin_allowed("https://tauri.localhost", &[]));

        // Allowed loopback origins
        assert!(is_cors_origin_allowed("http://localhost", &[]));
        assert!(is_cors_origin_allowed("http://localhost:5173", &[]));
        assert!(is_cors_origin_allowed("http://127.0.0.1:8790", &[]));
        assert!(is_cors_origin_allowed("http://[::1]:19043", &[]));

        // Explicit allowlist
        assert!(is_cors_origin_allowed("https://studio.example.edu", &extra));

        // Rejected evil lookalikes, subdomains, invalid ports, and arbitrary origins
        assert!(!is_cors_origin_allowed("http://tauri.localhost.evil.com", &[]));
        assert!(!is_cors_origin_allowed("https://tauri.localhost.evil.com", &[]));
        assert!(!is_cors_origin_allowed("tauri://localhost.evil.com", &[]));
        assert!(!is_cors_origin_allowed("http://localhost.evil.com", &[]));
        assert!(!is_cors_origin_allowed("https://evil.example.com", &[]));
        assert!(!is_cors_origin_allowed("http://127.0.0.1:99999", &[]));
        assert!(!is_cors_origin_allowed("http://127.0.0.1:abc", &[]));
        assert!(!is_cors_origin_allowed("", &[]));
        assert!(!is_cors_origin_allowed("http://tauri.localhost evil", &[]));
    }
}
