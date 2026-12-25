//! HaloSight — Axum + Tokio HTTP/WebSocket Workstation Server (`cgs-server`).

pub mod agama_toolkit_api;
pub mod agent_orchestrator;
pub mod agn_smbh_api;
pub mod ai_workspace;
pub mod api_helpers;
pub mod arepo_sublink_toolkit_api;
pub mod athena_toolkit_api;
pub mod backends_api;
pub mod backends_install;
pub mod envs;
pub mod bayesian_api;
pub(crate) mod binary_payload;
pub mod blazar_neutrino_api;
pub mod blind_finder_api;
pub mod bounded_http;
pub mod cache;
pub mod camb_class_toolkit_api;
pub mod camels_api;
pub mod catalog_api;
pub mod chat;
pub mod chem_evo_api;
pub mod cmb_api;
pub mod colossus_toolkit_api;
pub mod compare_api;
pub mod cosmo_evo_api;
pub use api_helpers::cosmo_igm_upstream;
pub(crate) use api_helpers::NoData;
pub use api_helpers::toolkit_guard;
pub mod cosmic_rays_api;
pub mod dm_halos_api;
pub mod dreams_api;
pub mod dsps_toolkit_api;
pub mod dust_pol_api;
pub mod emcee_dynesty_api;
pub mod wave3d_realtools_api;
pub mod enzo_grackle_api;
pub mod exoplanet_api;
pub mod fits_export_api;
pub mod movie_api;
pub mod frb_api;
pub mod galactic_dynamics_api;
pub mod galaxy_props_api;
pub mod galapy_toolkit_api;
pub mod galax_toolkit_api;
pub mod galfit_toolkit_api;
pub mod galpy_toolkit_api;
pub mod gizmo_fire_toolkit_api;
pub mod grb_afterglow_api;
pub mod grizli_toolkit_api;
pub mod gw_smbh_api;
pub mod habitability_api;
pub mod halox_toolkit_api;
pub mod powderday_toolkit_api;
pub mod history_api;
pub mod bricked_cells;
pub mod hosted_raycast;
pub mod hybrid_zoom;
pub mod igm_eor_api;
pub mod interop_api;
pub mod jupyter_bridge;
pub mod jwst_nebular_api;
pub mod lensing_api;
pub mod lenstronomy_toolkit_api;
pub mod linetools_toolkit_api;
pub mod thor_toolkit_api;
pub mod live_rpc;
pub mod local_viz;
pub mod lss_bao_api;
pub mod radex_toolkit_api;
pub mod rbcodes_toolkit_api;
pub mod lya_mcrt_api;
pub mod macro_api;
pub mod maps_api;
pub mod maps_hosted;
pub mod maps_jobs;
pub mod mesa_toolkit_api;
pub mod mhd_api;
pub mod ml_phase_space_api;
pub mod mock_sps_api;
pub mod morph_env_api;
pub mod msaexp_toolkit_api;
pub mod nebular_sed_api;
pub mod neutron_star_api;
pub mod obs_api;
pub mod obs_archive_api;
pub mod outflows_api;
pub mod packfile_api;
pub mod paper_package_api;
pub mod pdr_astrochem_api;
pub mod pianistpy_toolkit_api;
pub mod provenance;
pub mod perf_api;
pub mod phoebe_toolkit_api;
pub mod project_api;
pub mod proto_disk_api;
pub mod pyigm_toolkit_api;
pub mod pynbody_toolkit_api;
pub mod security;
pub mod pty_api;
pub mod labs_api;
pub mod pyneb_toolkit_api;
pub mod radio_api;
pub mod ramses_toolkit_api;
pub mod rascas_toolkit_api;
pub mod rebound_toolkit_api;
pub mod regions_api;
pub mod reionization_api;
pub mod remote_ssh;
pub mod rockstar_toolkit_api;
pub mod sed_fitter_api;
pub mod selection_api;
pub mod shocks_api;
pub mod slurm_cluster;
pub mod smart_toolkit_api;
pub mod splats_api;
pub use cache::status_cache;
pub mod bridge_worker;
pub mod star_hsml;
pub mod starforge_api;
pub mod stellar_evo_api;
pub mod stellar_wind_api;
pub mod substructure_api;
pub mod svo_api;
pub mod synthetic_ifu_api;
pub mod tap_archive_api;
pub mod terminal_api;
pub mod timeseries_api;
pub mod tng_api;
pub mod tng_spectra;
pub mod transients_api;
pub mod swift_toolkit_api;
pub mod trident_yt_api;
pub mod halotools_toolkit_api;
pub mod universal_import_api;
pub mod upstream_dynamics_api;
pub mod upstream_rt_api;
pub mod upstream_runner;
pub mod upstream_sed_api;
pub mod upstream_spec_api;
pub mod vo_api;
pub mod voigt_api;
pub mod voigtfit_toolkit_api;
pub mod worker_runtime;
pub mod xray_binary_api;
pub mod xray_maps_api;
pub mod xrism_sz_api;
pub mod yt_workbench_api;
pub mod routes_hosted;
pub mod routes_labs;
pub mod routes_simulation;
pub mod routes_spectra;
pub mod routes_system;
pub mod routes_volume;

pub use routes_hosted::{
    annotate_component_limits, decode_tngs_bytes, is_component_lower_limit,
    parse_components_for_sightline, DecodedTngs, HostedCatalog, HostedComponentsParsed,
    HostedIonSummary, HostedSightlineEntry, HostedVoigtComponent, TngsLine, COMP_FLAG_BOUND,
    COMP_FLAG_BUDGET, COMP_FLAG_DAMPED, COMP_FLAG_EDGE, COMP_FLAG_MAXCOMP, COMP_FLAG_NOERR,
    COMP_FLAG_POORFIT, COMP_FLAG_SAT, TNGS_REGISTRY_KEYS,
};
pub use routes_simulation::{
    CastSurveyRequest, CastSurveyResponse, LocalSurveyEntry, SimulationInspectRequest,
    SimulationInspectResponse, SimulationOpenRequest, SimulationOpenResponse, SnapshotOpenRequest,
    SnapshotOpenResponse,
};
pub(crate) use routes_simulation::resolve_python_executable;
pub(crate) use routes_spectra::attach_kinematics;
pub use routes_spectra::{
    CloudyModelsResponse, IonSpectrumWithKinematics, RayBundleApiRequest, RayCastApiRequest,
    RayCastApiResponse, RoiHistogramApiRequest, SpectrumApiResponse, SpectrumPostRequest,
    SpectrumQueryRequest,
};
pub use routes_system::{
    clear_cache_dir_safely, collect_cache_stats, CacheClearResponse, CheckUpdateResponse, FsEntry,
    FsListResponse, FsShortcut, ReleaseAssetInfo, StatsResponse, TelemetryResponse,
};
pub use routes_volume::{
    LocalVizClipmapRequest, LocalVizClipmapResponse, LocalVizSuperresRequest,
    LocalVizSuperresResponse, MultilevelVolumeApiRequest, MultilevelVolumeQueryRequest,
    VolumeApiRequest, VolumeCompareRequest, VolumeCompareResponse, VolumeQueryRequest,
};

use axum::{
    http::HeaderValue,
    routing::{delete, get, post},
    Router,
};
use cgs_core::{
    atlas::{AtlasRegistry, DiskCache},
    derived_cache::{DerivedCacheKey, DerivedDiskCache},
    raycast::SpatialIndex,
    snapshot::GasSnapshot,
    voronoi_render::LocalVoronoiIndex,
    ENGINE_VERSION,
};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Arc, Mutex, OnceLock, RwLock,
};
use std::time::{Duration, Instant};
use tower_http::compression::{CompressionLayer, DefaultPredicate, Predicate};
use tower_http::cors::{AllowHeaders, AllowMethods, AllowOrigin, CorsLayer, ExposeHeaders};
use tower_http::services::{ServeDir, ServeFile};

const GITHUB_RELEASES_API_URL: &str =
    "https://api.github.com/repos/tanmay-starslab/halosight/releases/latest";
const GITHUB_RELEASES_PAGE_URL: &str =
    "https://github.com/tanmay-starslab/halosight/releases";
const HF_ALLOWED_PREFIX: &str = "https://huggingface.co/datasets/tanmay-starslab/";
const OBJECT_CACHE_LIMIT: usize = 16;
const OBJECT_CACHE_MAX_BYTES: usize = 512 * 1024 * 1024;
const OBJECT_CACHE_TTL: Duration = Duration::from_secs(30 * 60);
const OBJECT_SYNTH_CELLS: usize = 24_000;
const STATS_CACHE_TTL: Duration = Duration::from_secs(5);
const SYSINFO_CACHE_TTL: Duration = Duration::from_secs(2);
const TELEMETRY_CACHE_TTL: Duration = Duration::from_secs(10);

/// Resolve the default persistent local SSD cache directory (`~/.cache/cosmic-gas-studio`),
/// falling back to a private user/process-scoped `0700` directory in the OS temp dir if
/// home environment variables are unavailable.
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
    fallback_private_temp_cache_dir()
}

fn fallback_private_temp_cache_dir() -> PathBuf {
    let pid = std::process::id();
    #[cfg(unix)]
    let name = {
        // SAFETY: `libc::geteuid()` is always safe to call and has no preconditions.
        let uid = unsafe { libc::geteuid() };
        format!("cosmic-gas-studio-cache-u{uid}-{pid}")
    };
    #[cfg(not(unix))]
    let name = format!("cosmic-gas-studio-cache-{pid}");

    let dir = std::env::temp_dir().join(name);
    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
        let mut builder = std::fs::DirBuilder::new();
        builder.mode(0o700);
        let _ = builder.create(&dir);
        if let Ok(meta) = std::fs::symlink_metadata(&dir) {
            if !meta.file_type().is_symlink() && meta.is_dir() {
                let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
            }
        }
    }
    #[cfg(not(unix))]
    {
        let _ = std::fs::create_dir_all(&dir);
    }
    dir
}

pub struct LoadedSnapshot {
    pub snapshot: GasSnapshot,
    pub index: SpatialIndex,
    pub source: String,
    /// Immutable snapshot version assigned when this snapshot is published into `AppState::loaded`
    /// (0 for ephemeral/demo/object-cache snapshots not published into `state.loaded`).
    pub version: u64,
}

/// Fast O(1) deterministic SHA-256 fingerprint of an active `GasSnapshot`'s subvolume geometry,
/// frame orientation, cell/star counts, and evenly-spaced particle samples.
fn snapshot_content_fingerprint(snap: &GasSnapshot) -> String {
    #[inline]
    fn push_f64(buf: &mut Vec<u8>, v: f64) {
        let norm = if v == 0.0 { 0.0 } else { v };
        buf.extend_from_slice(&norm.to_bits().to_le_bytes());
    }
    #[inline]
    fn push_f32(buf: &mut Vec<u8>, v: f32) {
        let norm = if v == 0.0 { 0.0 } else { v };
        buf.extend_from_slice(&norm.to_bits().to_le_bytes());
    }

    let mut buf = Vec::with_capacity(1024);
    buf.extend_from_slice(b"cgs-snap-fp-v1\0");
    buf.extend_from_slice(snap.meta.name.as_bytes());
    buf.push(0);
    buf.extend_from_slice(&(snap.len() as u64).to_le_bytes());
    let num_stars = snap.stars.as_ref().map_or(0usize, |s| s.len());
    buf.extend_from_slice(&(num_stars as u64).to_le_bytes());
    push_f64(&mut buf, snap.meta.box_size_kpc);
    for c in snap.meta.center_kpc {
        push_f64(&mut buf, c);
    }
    push_f64(&mut buf, snap.meta.rvir_kpc);
    push_f64(&mut buf, snap.meta.redshift);
    // The star-forming gas rule changes temperatures and H I that the 16 cells sampled below can miss.
    buf.extend_from_slice(snap.cold_phase().as_bytes());
    buf.push(0);
    for vec3 in [snap.meta.xhat, snap.meta.yhat, snap.meta.lhat] {
        for c in vec3 {
            push_f64(&mut buf, c);
        }
    }
    if let Some(basis) = snap.meta.file_to_local_basis {
        buf.push(1);
        for row in basis {
            for c in row {
                push_f64(&mut buf, c);
            }
        }
    } else {
        buf.push(0);
    }
    if let Some(vsys) = snap.meta.vsys_kms {
        buf.push(1);
        for c in vsys {
            push_f64(&mut buf, c);
        }
    } else {
        buf.push(0);
    }

    let n = snap.len();
    if n > 0 {
        const SAMPLES: usize = 16;
        let count = n.min(SAMPLES);
        for k in 0..count {
            let idx = if count == 1 {
                0
            } else {
                (k * (n - 1)) / (count - 1)
            };
            push_f32(&mut buf, snap.x_kpc[idx]);
            push_f32(&mut buf, snap.y_kpc[idx]);
            push_f32(&mut buf, snap.z_kpc[idx]);
            push_f32(&mut buf, snap.nh_cm3[idx]);
            push_f32(&mut buf, snap.temp_k[idx]);
            push_f32(&mut buf, snap.metallicity_zsun[idx]);
        }
    }

    if let Some(ref stars) = snap.stars {
        let ns = stars.len();
        if ns > 0 {
            const STAR_SAMPLES: usize = 8;
            let count = ns.min(STAR_SAMPLES);
            for k in 0..count {
                let idx = if count == 1 {
                    0
                } else {
                    (k * (ns - 1)) / (count - 1)
                };
                push_f32(&mut buf, stars.x_kpc[idx]);
                push_f32(&mut buf, stars.y_kpc[idx]);
                push_f32(&mut buf, stars.z_kpc[idx]);
                push_f32(&mut buf, stars.hsml_kpc[idx]);
            }
        }
    }

    cgs_core::derived_cache::sha256_hex(&buf)
}

const NONE_F64_SENTINEL: u64 = u64::MAX;

#[derive(Debug)]
pub struct PerfCounters {
    last_raycast_ms_bits: AtomicU64,
    last_voigt_ms_bits: AtomicU64,
    last_voxelize_ms_bits: AtomicU64,
    pub total_raycasts: AtomicU64,
    pub total_voxelizations: AtomicU64,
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

impl Default for PerfCounters {
    fn default() -> Self {
        Self {
            last_raycast_ms_bits: AtomicU64::new(NONE_F64_SENTINEL),
            last_voigt_ms_bits: AtomicU64::new(NONE_F64_SENTINEL),
            last_voxelize_ms_bits: AtomicU64::new(NONE_F64_SENTINEL),
            total_raycasts: AtomicU64::new(0),
            total_voxelizations: AtomicU64::new(0),
            object_cache_hits: AtomicU64::new(0),
            object_cache_misses: AtomicU64::new(0),
            object_cache_evictions: AtomicU64::new(0),
            local_viz_hits: AtomicU64::new(0),
            local_viz_misses: AtomicU64::new(0),
            local_viz_evictions: AtomicU64::new(0),
            disk_cache_hits: AtomicU64::new(0),
            disk_cache_misses: AtomicU64::new(0),
            stale_serves: AtomicU64::new(0),
            circuit_open_skips: AtomicU64::new(0),
        }
    }
}

impl PerfCounters {
    #[inline]
    fn store_opt_f64(slot: &AtomicU64, val: f64) {
        if val.is_finite() {
            slot.store(val.to_bits(), Ordering::Relaxed);
        }
    }

    #[inline]
    fn load_opt_f64(slot: &AtomicU64) -> Option<f64> {
        let bits = slot.load(Ordering::Relaxed);
        if bits == NONE_F64_SENTINEL {
            None
        } else {
            Some(f64::from_bits(bits))
        }
    }

    #[inline]
    pub fn set_last_raycast_ms(&self, ms: f64) {
        Self::store_opt_f64(&self.last_raycast_ms_bits, ms);
    }

    #[inline]
    pub fn last_raycast_ms(&self) -> Option<f64> {
        Self::load_opt_f64(&self.last_raycast_ms_bits)
    }

    #[inline]
    pub fn set_last_voigt_ms(&self, ms: f64) {
        Self::store_opt_f64(&self.last_voigt_ms_bits, ms);
    }

    #[inline]
    pub fn last_voigt_ms(&self) -> Option<f64> {
        Self::load_opt_f64(&self.last_voigt_ms_bits)
    }

    #[inline]
    pub fn set_last_voxelize_ms(&self, ms: f64) {
        Self::store_opt_f64(&self.last_voxelize_ms_bits, ms);
    }

    #[inline]
    pub fn last_voxelize_ms(&self) -> Option<f64> {
        Self::load_opt_f64(&self.last_voxelize_ms_bits)
    }

    #[inline]
    pub fn add_raycasts(&self, n: u64) {
        self.total_raycasts.fetch_add(n, Ordering::Relaxed);
    }

    #[inline]
    pub fn add_voxelizations(&self, n: u64) {
        self.total_voxelizations.fetch_add(n, Ordering::Relaxed);
    }
}

impl Clone for PerfCounters {
    fn clone(&self) -> Self {
        Self {
            last_raycast_ms_bits: AtomicU64::new(
                self.last_raycast_ms_bits.load(Ordering::Relaxed),
            ),
            last_voigt_ms_bits: AtomicU64::new(self.last_voigt_ms_bits.load(Ordering::Relaxed)),
            last_voxelize_ms_bits: AtomicU64::new(
                self.last_voxelize_ms_bits.load(Ordering::Relaxed),
            ),
            total_raycasts: AtomicU64::new(self.total_raycasts.load(Ordering::Relaxed)),
            total_voxelizations: AtomicU64::new(self.total_voxelizations.load(Ordering::Relaxed)),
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

/// Bytes per particle of the tree over kernel support spheres (`MortonBvhIndex` arrays and nodes).
pub(crate) const KERNEL_TREE_BYTES: usize = 36;

pub(crate) fn estimate_loaded_snapshot_bytes(loaded: &LoadedSnapshot) -> usize {
    let gas_cells = loaded.snapshot.len();
    // 12 f32 SoA columns (48 B) + kiddo KD-tree node overhead (~64 B) per gas cell
    let kernel_tree = loaded.snapshot.meta.gas_kernel.as_ref().is_some_and(|g| g.has_tree());
    let gas_bytes = gas_cells.saturating_mul(112 + if kernel_tree { KERNEL_TREE_BYTES } else { 0 });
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
pub type ObjectSnapshotInflightMap = Arc<Mutex<HashMap<String, Arc<tokio::sync::Notify>>>>;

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
    pub seq: u64,
    pub target_kpc: [f64; 3],
    pub half_extent_kpc: Option<f64>,
    pub index: Arc<LocalVoronoiIndex>,
}

#[derive(Clone)]
pub struct AppState {
    pub loaded: Arc<RwLock<Option<Arc<LoadedSnapshot>>>>,
    pub snapshot_version: Arc<AtomicU64>,
    /// Stellar 16-NN smoothing lengths deferred by the last HDF5 open (see `star_hsml`).
    pub star_hsml: Arc<star_hsml::DeferredStarHsml>,
    /// Cells of the halo at the centre of the opened snapshot, with the snapshot version they describe.
    pub halo_cells: Arc<RwLock<Option<(u64, cgs_core::io::HaloCells)>>>,
    /// How the last opened snapshot was subsampled, if it was (see [`LoadSamplingNote`]).
    pub load_sampling: Arc<RwLock<Option<LoadSamplingNote>>>,
    pub(crate) kept_map: Arc<maps_jobs::KeptSlot>,
    pub superres_seq: Arc<AtomicU64>,
    pub superres_streams: Arc<Mutex<HashMap<String, Arc<AtomicU64>>>>,
    /// Per-server semaphore bounding concurrent blocking Voronoi super-resolution workers.
    pub superres_render_sem: Arc<tokio::sync::Semaphore>,
    pub voronoi_index_cache: Arc<RwLock<Option<CachedVoronoiIndex>>>,
    pub svo_cache: Arc<RwLock<svo_api::SvoCache>>,
    pub svo_inflight: svo_api::SvoInflightMap,
    pub local_viz_cache: Arc<RwLock<local_viz::LocalVizCache>>,
    pub local_viz_prewarming: Arc<Mutex<HashSet<local_viz::LocalVizPrewarmKey>>>,
    pub local_viz_prewarm_sem: Arc<tokio::sync::Semaphore>,
    pub local_viz_prewarm_gen: Arc<AtomicU64>,
    pub local_viz_inflight: local_viz::LocalVizInflightLevels,
    pub object_cache: Arc<RwLock<cache::LruTtlCache<String, Arc<LoadedSnapshot>>>>,
    pub object_inflight: ObjectSnapshotInflightMap,
    pub counters: Arc<PerfCounters>,
    pub latency_tracker: Arc<cgs_core::perf_accel::EndpointLatencyTracker>,
    pub stats_cache: StatsCache,
    pub started_at: Instant,
    pub telemetry_cache: Arc<RwLock<Option<CachedTelemetryStats>>>,
    pub registry: Arc<AtlasRegistry>,
    pub catalog_store: Arc<RwLock<cgs_core::catalog::JoinedCatalogStore>>,
    pub catalog_mutation_lock: Arc<tokio::sync::Mutex<()>>,
    pub active_history: Arc<RwLock<Option<cgs_core::merger_tree::AssemblyHistory>>>,
    pub active_ifu: Arc<RwLock<Option<Arc<cgs_core::io::ifu::IfuCube>>>>,
    pub active_ifu_gen: Arc<AtomicU64>,
    pub active_timeseries: Arc<RwLock<Option<cgs_core::timeseries::TimeSeriesSession>>>,
    pub custom_obs_surveys: Arc<RwLock<Vec<cgs_core::obs_benchmarks::ObsSurvey>>>,
    pub vo_staged: Arc<RwLock<vo_api::VoStagedStore>>,
    pub cache: Arc<DiskCache>,
    pub derived_cache: Arc<DerivedDiskCache>,
    /// HDF5 bridge CGS1 output cache (`<cache_dir>/snapcache`); `None` when disabled.
    pub snap_cache: Option<Arc<DerivedDiskCache>>,
    pub hf_downloads: routes_hosted::HfDownloadCoordinator,
    pub circuit_breaker: cache::CircuitBreakerRegistry,
    pub http_client: reqwest::Client,
    /// Dedicated redirect-safe HTTP client for hosted asset & Hugging Face fetches so upstream
    /// responses cannot redirect to arbitrary third-party or internal hosts.
    pub hosted_http_client: reqwest::Client,
    /// Redirect-safe HTTP client for hosted-map bundle downloads, with a `read_timeout` strictly
    /// above `maps_hosted::download_timeout_s()` so stalls answer 504 instead of aborting early.
    pub hosted_maps_http_client: reqwest::Client,
    /// Dedicated loopback-only HTTP client (`no_proxy` + `redirect::Policy::none`) for SAMP XML-RPC
    /// calls so the SAMP lockfile `secret` and `samp.private-key` never leak off loopback.
    pub samp_http_client: reqwest::Client,
    pub live_rpc: live_rpc::LiveRpcHub,
    pub chat: chat::ChatState,
    pub ai_workspace: ai_workspace::AiWorkspaceState,
    pub agent_orchestrator: agent_orchestrator::AgentOrchestratorState,
    pub tng_api: tng_api::TngApiConfig,
    pub tng_archive_downloads: tng_spectra::TngArchiveDownloadStore,
    pub remote_ssh: remote_ssh::RemoteSshManager,
    pub slurm_cluster: slurm_cluster::SlurmClusterState,
    pub notebook: jupyter_bridge::NotebookBridgeState,
    pub terminal: terminal_api::TerminalState,
    pub upstream_runner: upstream_runner::UpstreamRunnerState,
    pub labs: labs_api::LabsState,
    pub worker_runtime: worker_runtime::WorkerRuntimeState,
    pub backends: backends_api::BackendsState,
    /// App-managed Python environments for upstream toolkits (`/api/envs*`).
    pub envs: Arc<envs::EnvsManager>,
    /// Per-server 2-slot concurrency semaphore guarding `POST /api/export/fits-2d` before body buffering.
    pub fits_2d_export_sem: Arc<tokio::sync::Semaphore>,
    /// When set (`CGS_AUTH_TOKEN`, used by remote workers), every API/WS/portal route requires it.
    pub auth_token: Option<String>,
    /// Optional Hugging Face Hub Bearer token (`HF_TOKEN` or `HUGGINGFACE_HUB_TOKEN`) sent only
    /// on initial requests to `https://huggingface.co/...` (never forwarded on CDN redirects).
    pub hf_token: Option<String>,
    /// Optional Oracle upstream raycast server base URL (`CGS_ORACLE_RAYCAST_URL`) consulted
    /// by `POST /api/hosted/raycast` before local HF Option B CGS1 resolution.
    pub oracle_raycast_url: Option<String>,
    /// Optional Bearer token (`CGS_ORACLE_RAYCAST_TOKEN`) forwarded to `oracle_raycast_url`.
    pub oracle_raycast_token: Option<String>,
    #[cfg(test)]
    pub(crate) hosted_raycast_prefix_override: Option<String>,
    /// Short-lived, single-use browser authentication handoff tickets minted via
    /// `POST /api/auth/embed-ticket` and redeemed via `GET /auth/embed`.
    pub embed_auth_tickets: Arc<Mutex<HashMap<String, Instant>>>,
    /// Scoped, expiring session tokens minted on `GET /auth/embed` redemption.
    /// Never contains the raw `CGS_AUTH_TOKEN` and cannot invoke privileged host/cluster routes.
    pub embed_sessions: Arc<Mutex<HashMap<String, Instant>>>,
    /// Explicit allowlist of trusted reverse-proxy IPs/CIDRs (`CGS_TRUSTED_PROXIES`).
    /// Empty by default (fail-closed): `X-Forwarded-Proto` / `Forwarded` are ignored unless
    /// the peer IP matches an entry here.
    pub trusted_proxies: Arc<Vec<TrustedProxyNet>>,
    /// Explicit opt-in (`CGS_CORS_ALLOW_LOCALHOST=1`) to permit `http://localhost[:port]` /
    /// loopback origins with credentials on non-loopback (remote) server binds.
    pub allow_localhost_cors_remote: bool,
    /// Optional global HTTP request timeout (`CGS_HTTP_REQUEST_TIMEOUT_SECS`, default 300s; `0` disables).
    /// WebSocket upgrade requests are excluded.
    pub http_request_timeout: Option<Duration>,
    /// Optional global per-peer HTTP token-bucket rate limiter (`CGS_HTTP_RATE_LIMIT_RPS` /
    /// `CGS_HTTP_RATE_LIMIT_BURST`; `0` disables).
    pub http_rate_limit: Option<Arc<HttpRateLimiter>>,
    /// Server-wide graceful shutdown broadcast channel for WebSocket/PTY handlers.
    pub shutdown_tx: Arc<tokio::sync::watch::Sender<bool>>,
    pub ui_dir: Option<PathBuf>,
    pub portals_dir: PathBuf,
    pub docs_dir: PathBuf,
    /// Optional local directory containing `.cgs-pack` (`CGSPACK1`) offline volume packfiles
    /// (configured via `CGS_PACK_DIR` or [`AppState::with_pack_dir`]).
    pub pack_dir: Option<PathBuf>,
    /// Per-server semaphore bounding concurrent blocking `.cgs-pack` entry decodes.
    pub packfile_decode_sem: Arc<tokio::sync::Semaphore>,
    /// Per-server metadata-validated cache of parsed `.cgs-pack` TOC indexes and readers.
    pub packfile_cache: Arc<packfile_api::PackfileCache>,
    /// Optional local directory containing `.cgs-splat` (`CGSSPLT1`) Astro-3DGS packs
    /// (configured via `CGS_SPLAT_DIR` or [`AppState::with_splat_dir`]).
    pub splat_dir: Option<PathBuf>,
    /// Per-server semaphore bounding concurrent blocking `.cgs-splat` status & prefix streams.
    pub splats_stream_sem: Arc<tokio::sync::Semaphore>,
    /// Per-server metadata-validated cache of verified `.cgs-splat` status entries.
    pub splats_status_cache: Arc<splats_api::SplatStatusCache>,
    /// Bounded, thread-safe TTL cache for `GET /api/toolkits/<id>/status` probe responses.
    pub status_probe_cache: Arc<status_cache::StatusProbeCache>,
    /// Cached in-memory summary of currently indexed `.cgs-splat` packfiles
    /// (updated by `GET /api/splats/status` so `GET /api/splats/benchmark-summary`
    /// never performs blocking disk/CPU work on the request path).
    pub splats_index_summary: Arc<RwLock<splats_api::LoadedSplatPackfilesSummary>>,
    /// Per-server semaphore bounding concurrent blocking synthetic IFU cube syntheses.
    pub synthetic_ifu_sem: Arc<tokio::sync::Semaphore>,
    /// Per-server semaphore bounding concurrent heavy 3D volume/multilevel voxelizations.
    pub volume_voxelize_sem: Arc<tokio::sync::Semaphore>,
    /// Test-only one-shot synchronization gate for deterministically testing client-abort
    /// cancellation in `ray_cast_handler` without wall-clock races.
    #[cfg(test)]
    pub(crate) ray_cast_test_gate: Arc<Mutex<Option<routes_spectra::RayCastTestGate>>>,
    /// Test-only one-shot synchronization gate for deterministically testing client-abort
    /// cancellation in `local_viz_superres_handler` without wall-clock races.
    #[cfg(test)]
    pub(crate) superres_test_gate: Arc<Mutex<Option<routes_volume::SuperresTestGate>>>,
    /// Test-only RAII cleanup guards for any `test_temp::unique_test_dir` paths passed into
    /// `AppState::new`, so server tests never leak unique directories in `/tmp`.
    #[cfg(test)]
    _test_temp_guards: Vec<test_temp::TestTempDir>,
}

/// How the snapshot opened last under a cell budget was subsampled, gas and stars apart.
// shortcut: matched to the loaded snapshot by source and cell count, because `LoadedSnapshot`
// (46 literal sites) and `SnapshotMeta` (81) carry no load record; move it there when they do.
#[derive(Clone, Debug)]
pub struct LoadSamplingNote {
    source: String,
    cells_loaded: usize,
    gas: Option<LoadSampling>,
    stars: Option<LoadSampling>,
}

/// `load_sampling` of map and sightline responses: how the particles they were made from were
/// thinned (the stars for a star map, the gas otherwise).
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct LoadSampling {
    /// `"stride"` (every k-th cell) or `"blocks"` (contiguous blocks, patchy coverage).
    pub sampling: String,
    /// Cells (stars) in the selection per one loaded.
    pub stride_factor: f64,
    /// True when the extensive fields of each kept cell (star) were multiplied by the stride, so
    /// totals and mean columns are those of the full set. False: they are the subset's.
    pub extensive_rescaled: bool,
}

impl LoadSampling {
    /// One line for the COMMENT cards of exported files.
    pub(crate) fn comment(&self) -> String {
        format!(
            "Subsampled load ({}, 1 in {:.2}): masses {}",
            self.sampling,
            self.stride_factor,
            if self.extensive_rescaled { "rescaled, totals conserved" } else { "NOT RESCALED" }
        )
    }
}

impl AppState {
    /// Record (or clear) how the snapshot just published as `source` was subsampled.
    pub fn note_load_sampling(
        &self,
        source: &str,
        cells_loaded: usize,
        stats: Option<&cgs_core::io::StreamingLoadStats>,
    ) {
        let block = |sampling: &Option<String>, factor: Option<f64>, rescaled: bool| {
            Some(LoadSampling {
                sampling: sampling.clone().unwrap_or_else(|| "stride".to_string()),
                stride_factor: factor.filter(|f| *f > 1.0)?,
                extensive_rescaled: rescaled,
            })
        };
        let note = stats.map(|s| LoadSamplingNote {
            source: source.to_string(),
            cells_loaded,
            gas: block(&s.sampling, s.stride_factor, s.extensive_rescaled),
            stars: block(&s.star_sampling, s.star_stride_factor, s.star_sampling.as_deref() == Some("stride")),
        });
        if let Ok(mut g) = self.load_sampling.write() {
            *g = note;
        }
    }

    /// The subsampling record of `loaded` for its gas or its stars, when the note was made for it.
    pub fn load_sampling_of(&self, loaded: &LoadedSnapshot, stars: bool) -> Option<LoadSampling> {
        let g = self.load_sampling.read().ok()?;
        let n = g
            .as_ref()
            .filter(|n| n.source == loaded.source && n.cells_loaded == loaded.snapshot.len())?;
        if stars { n.stars.clone() } else { n.gas.clone() }
    }

    pub fn new(ui_dir: impl Into<PathBuf>, cache_dir: impl Into<PathBuf>) -> Self {
        Self::new_inner(Some(ui_dir.into()), cache_dir.into())
    }

    /// Construct an `AppState` that never mounts or serves a static `ui_dir` fallback
    /// (used by the Tauri desktop app, where the UI is served from `tauri://localhost`).
    pub fn without_ui_dir(cache_dir: impl Into<PathBuf>) -> Self {
        Self::new_inner(None, cache_dir.into())
    }

    fn new_inner(ui_dir_buf: Option<PathBuf>, cache_dir_buf: PathBuf) -> Self {
        #[cfg(test)]
        let test_temp_guards = match ui_dir_buf.as_ref() {
            Some(ui) => test_temp::guards_for_paths(&[ui, &cache_dir_buf]),
            None => test_temp::guards_for_paths(&[&cache_dir_buf]),
        };
        let (shutdown_tx, _) = tokio::sync::watch::channel(false);
        let http_client = reqwest::Client::builder()
            .user_agent(format!("halosight/{ENGINE_VERSION}"))
            .redirect(reqwest::redirect::Policy::none())
            .dns_resolver(security::global_ip_dns_resolver())
            .timeout(Duration::from_secs(120))
            .build()
            .expect("failed to build hardened AppState HTTP client");
        let hosted_http_client = routes_hosted::build_hosted_http_client();
        let hosted_maps_http_client =
            routes_hosted::build_hosted_http_client_with_read_timeout(maps_hosted::client_read_timeout());
        let samp_http_client = vo_api::build_samp_loopback_client();

        let remote_ssh = remote_ssh::RemoteSshManager::new(cache_dir_buf.clone(), http_client.clone());
        let slurm_cluster = slurm_cluster::SlurmClusterState::new(cache_dir_buf.join("slurm_jobs"));
        let backends = backends_api::BackendsState::new(cache_dir_buf.clone());
        let auth_token = std::env::var("CGS_AUTH_TOKEN")
            .ok()
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty());
        let hf_token = std::env::var("HF_TOKEN")
            .ok()
            .or_else(|| std::env::var("HUGGINGFACE_HUB_TOKEN").ok())
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty());
        let trusted_proxies = std::env::var("CGS_TRUSTED_PROXIES")
            .map(|raw| parse_trusted_proxies_env(&raw))
            .unwrap_or_default();
        let allow_localhost_cors_remote = env_flag_truthy("CGS_CORS_ALLOW_LOCALHOST");
        // Unit tests start real workers on hosts of any load; those of this limit set their own.
        let http_request_timeout = if cfg!(test) { None } else { parse_http_request_timeout_env() };
        let http_rate_limit = parse_http_rate_limit_env().map(Arc::new);
        let pack_dir = std::env::var("CGS_PACK_DIR")
            .ok()
            .map(|p| p.trim().to_string())
            .filter(|p| !p.is_empty())
            .map(PathBuf::from);
        let splat_dir = std::env::var("CGS_SPLAT_DIR")
            .ok()
            .map(|p| p.trim().to_string())
            .filter(|p| !p.is_empty())
            .map(PathBuf::from);
        let oracle_raycast_url = std::env::var("CGS_ORACLE_RAYCAST_URL")
            .ok()
            .map(|u| u.trim().to_string())
            .filter(|u| u.starts_with("http://") || u.starts_with("https://"));
        let oracle_raycast_token = std::env::var("CGS_ORACLE_RAYCAST_TOKEN")
            .ok()
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty());

        Self {
            loaded: Arc::new(RwLock::new(None)),
            snapshot_version: Arc::new(AtomicU64::new(1)),
            star_hsml: Arc::default(),
            halo_cells: Arc::default(),
            load_sampling: Arc::default(),
            kept_map: Arc::default(),
            superres_seq: Arc::new(AtomicU64::new(0)),
            superres_streams: Arc::new(Mutex::new(HashMap::new())),
            superres_render_sem: Arc::new(tokio::sync::Semaphore::new(
                routes_volume::MAX_CONCURRENT_SUPERRES_RENDERS,
            )),
            voronoi_index_cache: Arc::new(RwLock::new(None)),
            svo_cache: Arc::new(RwLock::new(svo_api::SvoCache::default())),
            svo_inflight: Arc::new(Mutex::new(HashMap::new())),
            local_viz_cache: Arc::new(RwLock::new(local_viz::new_local_viz_cache())),
            local_viz_prewarming: Arc::new(Mutex::new(HashSet::new())),
            local_viz_prewarm_sem: Arc::new(tokio::sync::Semaphore::new(
                local_viz::MAX_CONCURRENT_LOCAL_VIZ_PREWARMS,
            )),
            local_viz_prewarm_gen: Arc::new(AtomicU64::new(0)),
            local_viz_inflight: local_viz::new_local_viz_inflight(),
            object_cache: Arc::new(RwLock::new(cache::LruTtlCache::new(
                OBJECT_CACHE_LIMIT,
                // A multi-GB real-cell bundle must stay cached, or every ray re-parses it.
                OBJECT_CACHE_MAX_BYTES
                    .max(hosted_raycast::hosted_limits(u64::MAX).max_resident_bytes),
                OBJECT_CACHE_TTL,
            ))),
            object_inflight: Arc::new(Mutex::new(HashMap::new())),
            counters: Arc::new(PerfCounters::default()),
            latency_tracker: Arc::new(cgs_core::perf_accel::EndpointLatencyTracker::new()),
            stats_cache: Arc::new(Mutex::new(None)),
            started_at: Instant::now(),
            telemetry_cache: Arc::new(RwLock::new(None)),
            registry: Arc::new(AtlasRegistry::new()),
            catalog_store: Arc::new(RwLock::new(cgs_core::catalog::JoinedCatalogStore::new())),
            catalog_mutation_lock: Arc::new(tokio::sync::Mutex::new(())),
            active_history: Arc::new(RwLock::new(None)),
            active_ifu: Arc::new(RwLock::new(None)),
            active_ifu_gen: Arc::new(AtomicU64::new(0)),
            active_timeseries: Arc::new(RwLock::new(None)),
            custom_obs_surveys: Arc::new(RwLock::new(Vec::new())),
            vo_staged: Arc::new(RwLock::new(vo_api::VoStagedStore::default())),
            cache: Arc::new(DiskCache::new(cache_dir_buf.clone())),
            derived_cache: Arc::new(DerivedDiskCache::new(cache_dir_buf.clone())),
            snap_cache: cgs_core::io::multifile::bridge_snapshot_cache(&cache_dir_buf).map(Arc::new),
            hf_downloads: routes_hosted::HfDownloadCoordinator::new(),
            circuit_breaker: cache::CircuitBreakerRegistry::default(),
            http_client,
            hosted_http_client,
            hosted_maps_http_client,
            samp_http_client,
            live_rpc: live_rpc::LiveRpcHub::new(),
            chat: chat::ChatState::from_env(),
            ai_workspace: ai_workspace::AiWorkspaceState::default(),
            agent_orchestrator: agent_orchestrator::AgentOrchestratorState::with_storage(
                cache_dir_buf.join("orchestrator_dags.json"),
            ),
            tng_api: tng_api::TngApiConfig::from_env(),
            tng_archive_downloads: tng_spectra::TngArchiveDownloadStore::new(),
            remote_ssh,
            slurm_cluster,
            notebook: jupyter_bridge::NotebookBridgeState::new()
                .with_token_protected(auth_token.is_some()),
            terminal: terminal_api::TerminalState::new(),
            upstream_runner: upstream_runner::UpstreamRunnerState::new(cache_dir_buf.clone()),
            labs: labs_api::LabsState::default(),
            worker_runtime: worker_runtime::WorkerRuntimeState::new(cache_dir_buf),
            backends,
            envs: Arc::new(envs::EnvsManager::from_env()),
            fits_2d_export_sem: Arc::new(tokio::sync::Semaphore::new(2)),
            auth_token,
            hf_token,
            oracle_raycast_url,
            oracle_raycast_token,
            #[cfg(test)]
            hosted_raycast_prefix_override: None,
            embed_auth_tickets: Arc::new(Mutex::new(HashMap::new())),
            embed_sessions: Arc::new(Mutex::new(HashMap::new())),
            trusted_proxies: Arc::new(trusted_proxies),
            allow_localhost_cors_remote,
            http_request_timeout,
            http_rate_limit,
            shutdown_tx: Arc::new(shutdown_tx),
            ui_dir: ui_dir_buf,
            portals_dir: PathBuf::from("portals"),
            docs_dir: default_docs_dir(),
            pack_dir,
            packfile_decode_sem: Arc::new(tokio::sync::Semaphore::new(
                packfile_api::MAX_CONCURRENT_PACKFILE_DECODES,
            )),
            packfile_cache: Arc::new(packfile_api::PackfileCache::new()),
            splat_dir,
            splats_stream_sem: Arc::new(tokio::sync::Semaphore::new(
                splats_api::MAX_CONCURRENT_SPLAT_STREAMS,
            )),
            splats_status_cache: Arc::new(splats_api::SplatStatusCache::new()),
            status_probe_cache: Arc::new(status_cache::StatusProbeCache::new()),
            splats_index_summary: Arc::new(RwLock::new(
                splats_api::LoadedSplatPackfilesSummary::default(),
            )),
            synthetic_ifu_sem: Arc::new(tokio::sync::Semaphore::new(
                synthetic_ifu_api::MAX_CONCURRENT_SYNTHETIC_IFU,
            )),
            volume_voxelize_sem: Arc::new(tokio::sync::Semaphore::new(
                routes_volume::MAX_CONCURRENT_VOLUME_VOXELIZATIONS,
            )),
            #[cfg(test)]
            ray_cast_test_gate: Arc::new(Mutex::new(None)),
            #[cfg(test)]
            superres_test_gate: Arc::new(Mutex::new(None)),
            #[cfg(test)]
            _test_temp_guards: test_temp_guards,
        }
    }

    /// Build a persistent derived-cache key incorporating local source file/shard `size` &
    /// `mtime_ns` (across all shards of multi-file snapshots and `snapdir` directories) plus
    /// a deterministic fingerprint of the active subvolume/crop, orientation frame, and cell
    /// budget so different crops or modified shards never collide or serve stale results.
    /// The interpolation rule of the ion tables is part of it: an update must not serve ion cubes
    /// and profiles of the previous rule.
    pub fn derived_cache_key_for_snapshot(
        loaded: &LoadedSnapshot,
        query_params: &str,
    ) -> DerivedCacheKey {
        let snap_fp = snapshot_content_fingerprint(&loaded.snapshot);
        let full_query = format!(
            "{query_params}|snap_fp={snap_fp}|ion_rule={}",
            cgs_core::ionization::ION_INTERPOLATION_RULE
        );
        let src_path = std::path::Path::new(&loaded.source);
        if src_path.exists() {
            if let Ok(shard_set) = cgs_core::io::multifile::resolve_snapshot_shards(src_path) {
                if !shard_set.shards.is_empty() {
                    if let Ok(key) =
                        DerivedCacheKey::from_paths(&shard_set.shards, full_query.as_str())
                    {
                        return key;
                    }
                }
            }
            if src_path.is_file() {
                if let Ok(key) = DerivedCacheKey::from_path(src_path, full_query.as_str()) {
                    return key;
                }
            } else if src_path.is_dir() {
                if let Ok(entries) = std::fs::read_dir(src_path) {
                    let mut files: Vec<PathBuf> = entries
                        .flatten()
                        .map(|e| e.path())
                        .filter(|p| p.is_file())
                        .collect();
                    files.sort();
                    if !files.is_empty() {
                        if let Ok(key) = DerivedCacheKey::from_paths(&files, full_query.as_str()) {
                            return key;
                        }
                    }
                }
            }
        }
        DerivedCacheKey::from_parts(
            format!("{}|{}", loaded.source, loaded.snapshot.meta.name),
            loaded.snapshot.len() as u64,
            0,
            full_query,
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

    /// Return the per-stream cancellation counter for `stream_key`, preventing unrelated
    /// clients, tabs, `demo_voronoi`, or `object_id` requests from cancelling each other.
    pub fn superres_stream_token(&self, stream_key: &str) -> Arc<AtomicU64> {
        const MAX_SUPERRES_STREAMS: usize = 256;
        let Ok(mut guard) = self.superres_streams.lock() else {
            return Arc::new(AtomicU64::new(0));
        };
        if let Some(tok) = guard.get(stream_key) {
            return Arc::clone(tok);
        }
        if guard.len() >= MAX_SUPERRES_STREAMS {
            guard.retain(|_, v| Arc::strong_count(v) > 1);
            if guard.len() >= MAX_SUPERRES_STREAMS {
                if let Some(evict_key) = guard.keys().next().cloned() {
                    guard.remove(&evict_key);
                }
            }
        }
        let tok = Arc::new(AtomicU64::new(0));
        guard.insert(stream_key.to_string(), Arc::clone(&tok));
        tok
    }

    pub fn with_disk_cache(mut self, cache: DiskCache) -> Self {
        let derived_root = cache.root().to_path_buf();
        self.cache = Arc::new(cache);
        self.snap_cache = cgs_core::io::multifile::bridge_snapshot_cache(&derived_root).map(Arc::new);
        self.derived_cache = Arc::new(DerivedDiskCache::new(derived_root));
        self
    }

    pub fn with_circuit_breaker(mut self, cb: cache::CircuitBreakerRegistry) -> Self {
        self.circuit_breaker = cb;
        self
    }

    #[cfg(test)]
    pub(crate) fn with_hf_token(mut self, token: impl Into<String>) -> Self {
        let trimmed = token.into().trim().to_string();
        self.hf_token = (!trimmed.is_empty()).then_some(trimmed);
        self
    }

    pub fn with_oracle_raycast_url(mut self, url: impl Into<String>) -> Self {
        let trimmed = url.into().trim().to_string();
        self.oracle_raycast_url =
            (trimmed.starts_with("http://") || trimmed.starts_with("https://")).then_some(trimmed);
        self
    }

    #[cfg(test)]
    pub(crate) fn with_hosted_raycast_prefix(mut self, prefix: impl Into<String>) -> Self {
        let trimmed = prefix.into().trim().to_string();
        self.hosted_raycast_prefix_override = (!trimmed.is_empty()).then_some(trimmed);
        self
    }

    /// Subscribe to server-wide graceful shutdown notifications.
    pub fn subscribe_shutdown(&self) -> tokio::sync::watch::Receiver<bool> {
        self.shutdown_tx.subscribe()
    }

    /// Signal all active WebSocket/PTY handlers and terminal sessions to shut down promptly.
    pub fn trigger_shutdown(&self) {
        let _ = self.shutdown_tx.send(true);
        self.terminal.shutdown_all_sessions();
    }

    /// Await the server-wide shutdown signal without holding a `!Send` `watch::Ref` guard across
    /// caller `.await` points inside `tokio::select!` arms.
    pub(crate) async fn wait_for_shutdown(rx: &mut tokio::sync::watch::Receiver<bool>) {
        let _ = rx.wait_for(|&stopped| stopped).await;
    }

    /// Configure an explicit `/ws/live` bearer token override (in addition to `CGS_LIVE_TOKEN`).
    pub fn with_live_token(mut self, token: impl Into<String>) -> Self {
        self.live_rpc = self.live_rpc.with_token(token);
        self
    }

    /// Require `token` on every API/WS/portal route (as `CGS_AUTH_TOKEN` does); also disables
    /// local Python execution unless `CGS_ALLOW_LOCAL_PYTHON=1`.
    pub fn with_auth_token(mut self, token: impl Into<String>) -> Self {
        let t = token.into().trim().to_string();
        self.auth_token = (!t.is_empty()).then_some(t);
        self.notebook = self
            .notebook
            .with_token_protected(self.auth_token.is_some())
            .with_embedded_desktop(false);
        self
    }

    /// Require a per-launch `token` on every API/WS/portal route for the Tauri desktop app's
    /// embedded loopback server. Unlike `with_auth_token` (remote HPC workers), local Python
    /// execution remains allowed when bound to loopback (`127.0.0.1` / `[::1]`) and is still
    /// refused on any non-loopback bind.
    pub fn with_desktop_launch_token(mut self, token: impl Into<String>) -> Self {
        let t = token.into().trim().to_string();
        self.auth_token = (!t.is_empty()).then_some(t);
        let has_token = self.auth_token.is_some();
        self.notebook = self
            .notebook
            .with_token_protected(false)
            .with_embedded_desktop(has_token);
        self
    }

    /// Override the Ask Claude chat proxy state (useful for tests or custom rate limits).
    pub fn with_chat_state(mut self, chat: chat::ChatState) -> Self {
        self.chat = chat;
        self
    }

    /// Override the BYO-AI Science Workspace state (useful for offline/mocked tests).
    pub fn with_ai_workspace(mut self, ws: ai_workspace::AiWorkspaceState) -> Self {
        self.ai_workspace = ws;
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

    /// Override the managed-environments manager (tests use a temp root and a fake uv).
    pub fn with_envs_manager(mut self, envs: envs::EnvsManager) -> Self {
        self.envs = Arc::new(envs);
        self
    }

    /// Override the opt-in Local Terminal execution flag (useful for deterministic security tests).
    pub fn with_terminal_enabled(mut self, enabled: bool) -> Self {
        self.terminal = self.terminal.with_enabled_override(enabled);
        self
    }

    /// Configure explicit trusted reverse-proxy IPs/CIDRs whose `X-Forwarded-Proto` / `Forwarded`
    /// headers are honored when determining HTTPS.
    pub fn with_trusted_proxies(mut self, proxies: Vec<TrustedProxyNet>) -> Self {
        self.trusted_proxies = Arc::new(proxies);
        self
    }

    /// Opt in (or out) of allowing `http://localhost[:port]` / loopback CORS origins on remote binds.
    pub fn with_allow_localhost_cors_remote(mut self, allow: bool) -> Self {
        self.allow_localhost_cors_remote = allow;
        self
    }

    /// Override the global HTTP request timeout (`None` disables the timeout layer).
    pub fn with_http_request_timeout(mut self, timeout: Option<Duration>) -> Self {
        self.http_request_timeout = timeout;
        self
    }

    /// Override the global per-peer HTTP rate limiter (`requests_per_sec`, `burst`).
    pub fn with_http_rate_limit(mut self, requests_per_sec: f64, burst: f64) -> Self {
        self.http_rate_limit = Some(Arc::new(HttpRateLimiter::new(requests_per_sec, burst)));
        self
    }

    /// Disable the global HTTP rate limiter (useful for high-volume benchmark/fuzz harnesses).
    pub fn without_http_rate_limit(mut self) -> Self {
        self.http_rate_limit = None;
        self
    }

    /// Returns `true` when `CGS_AUTH_TOKEN` is configured and non-empty.
    pub fn is_auth_enabled(&self) -> bool {
        self.auth_token
            .as_deref()
            .map(str::trim)
            .is_some_and(|t| !t.is_empty())
    }

    /// Check whether any `cgs_token` cookie in `headers` matches an active (non-expired)
    /// embed session token using constant-time comparison.
    pub(crate) fn verify_embed_session_cookie(&self, headers: &axum::http::HeaderMap) -> bool {
        let now = Instant::now();
        let mut guard = self
            .embed_sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        guard.retain(|_, exp| *exp > now);
        if guard.is_empty() {
            return false;
        }
        let mut matched = false;
        for val in live_rpc::cgs_token_cookie_values(headers) {
            for tok in guard.keys() {
                matched |= live_rpc::constant_time_eq(val.as_bytes(), tok.as_bytes());
            }
        }
        matched
    }

    /// Returns `true` if the request carries either a valid root `CGS_AUTH_TOKEN` (Bearer/cookie)
    /// or a valid, non-expired embed session cookie (or when auth is disabled).
    pub(crate) fn is_request_authenticated(&self, headers: &axum::http::HeaderMap) -> bool {
        if !self.is_auth_enabled() {
            return true;
        }
        verify_auth_token(self.auth_token.as_deref(), None, headers)
            || self.verify_embed_session_cookie(headers)
    }

    /// Invalidate the cached `/api/stats` response so the next poll re-scans the cache directory.
    pub fn invalidate_stats_cache(&self) {
        if let Ok(mut guard) = self.stats_cache.lock() {
            *guard = None;
        }
    }

    /// Invalidate all backend and toolkit status-probe TTL caches immediately.
    pub fn invalidate_status_probe_caches(&self) {
        self.status_probe_cache.invalidate_all();
        self.backends.invalidate_probe_cache();
    }

    /// Seed the in-memory backends probe cache with a synthetic offline fallback status
    /// so offline tests can exercise `/api/backends/*` without spawning host Python.
    #[doc(hidden)]
    pub fn seed_offline_backends_probe_cache(&self) {
        self.backends.seed_offline_probe_cache(&self.envs);
    }

    pub fn with_portals_dir(mut self, portals_dir: impl Into<PathBuf>) -> Self {
        self.portals_dir = portals_dir.into();
        self
    }

    pub fn with_docs_dir(mut self, docs_dir: impl Into<PathBuf>) -> Self {
        self.docs_dir = docs_dir.into();
        self
    }

    /// Configure the local `.cgs-pack` offline volume packfile directory (overrides `CGS_PACK_DIR`).
    pub fn with_pack_dir(mut self, pack_dir: impl Into<PathBuf>) -> Self {
        self.pack_dir = Some(pack_dir.into());
        self
    }

    /// Explicitly clear or set the `.cgs-pack` directory (useful in tests to isolate from `CGS_PACK_DIR`).
    pub fn with_pack_dir_opt(mut self, pack_dir: Option<PathBuf>) -> Self {
        self.pack_dir = pack_dir;
        self
    }

    /// Override the maximum number of concurrent blocking `.cgs-pack` entry decodes.
    pub fn with_packfile_decode_concurrency(mut self, max_concurrent: usize) -> Self {
        self.packfile_decode_sem = Arc::new(tokio::sync::Semaphore::new(max_concurrent.max(1)));
        self
    }

    /// Configure the local `.cgs-splat` Astro-3DGS pack directory (overrides `CGS_SPLAT_DIR`).
    pub fn with_splat_dir(mut self, splat_dir: impl Into<PathBuf>) -> Self {
        self.splat_dir = Some(splat_dir.into());
        self.splats_index_summary = Arc::new(RwLock::new(
            splats_api::LoadedSplatPackfilesSummary::default(),
        ));
        self
    }

    /// Explicitly clear or set the `.cgs-splat` directory (useful in tests to isolate from `CGS_SPLAT_DIR`).
    pub fn with_splat_dir_opt(mut self, splat_dir: Option<PathBuf>) -> Self {
        self.splat_dir = splat_dir;
        self.splats_index_summary = Arc::new(RwLock::new(
            splats_api::LoadedSplatPackfilesSummary::default(),
        ));
        self
    }

    /// Override the maximum number of concurrent blocking `.cgs-splat` prefix streams.
    pub fn with_splats_stream_concurrency(mut self, max_concurrent: usize) -> Self {
        self.splats_stream_sem = Arc::new(tokio::sync::Semaphore::new(max_concurrent.max(1)));
        self
    }

    /// Override the maximum number of concurrent blocking synthetic IFU cube syntheses.
    pub fn with_synthetic_ifu_concurrency(mut self, max_concurrent: usize) -> Self {
        self.synthetic_ifu_sem = Arc::new(tokio::sync::Semaphore::new(max_concurrent.max(1)));
        self
    }

    /// Override the maximum number of concurrent heavy 3D volume/multilevel voxelizations.
    pub fn with_volume_voxelize_concurrency(mut self, max_concurrent: usize) -> Self {
        self.volume_voxelize_sem = Arc::new(tokio::sync::Semaphore::new(max_concurrent.max(1)));
        self
    }

    #[inline]
    pub fn inc_object_cache_hit(&self) {
        self.counters
            .object_cache_hits
            .fetch_add(1, Ordering::Relaxed);
    }

    #[inline]
    pub fn inc_object_cache_miss(&self) {
        self.counters
            .object_cache_misses
            .fetch_add(1, Ordering::Relaxed);
    }

    #[inline]
    pub fn add_object_cache_evictions(&self, n: u64) {
        if n > 0 {
            self.counters
                .object_cache_evictions
                .fetch_add(n, Ordering::Relaxed);
        }
    }

    #[inline]
    pub fn inc_local_viz_hit(&self) {
        self.counters.local_viz_hits.fetch_add(1, Ordering::Relaxed);
    }

    #[inline]
    pub fn inc_local_viz_miss(&self) {
        self.counters
            .local_viz_misses
            .fetch_add(1, Ordering::Relaxed);
    }

    #[inline]
    pub fn add_local_viz_evictions(&self, n: u64) {
        if n > 0 {
            self.counters
                .local_viz_evictions
                .fetch_add(n, Ordering::Relaxed);
        }
    }

    #[inline]
    pub fn inc_disk_cache_hit(&self) {
        self.counters
            .disk_cache_hits
            .fetch_add(1, Ordering::Relaxed);
    }

    #[inline]
    pub fn inc_disk_cache_miss(&self) {
        self.counters
            .disk_cache_misses
            .fetch_add(1, Ordering::Relaxed);
    }

    #[inline]
    pub fn inc_stale_serve(&self) {
        self.counters.stale_serves.fetch_add(1, Ordering::Relaxed);
    }

    #[inline]
    pub fn inc_circuit_open_skip(&self) {
        self.counters
            .circuit_open_skips
            .fetch_add(1, Ordering::Relaxed);
    }

    pub fn current_snapshot_version(&self) -> u64 {
        self.snapshot_version.load(Ordering::SeqCst)
    }

    pub fn set_loaded_snapshot_arc(&self, mut entry: Arc<LoadedSnapshot>) -> u64 {
        let ver = {
            let Ok(mut guard) = self.loaded.write() else {
                return self.current_snapshot_version();
            };
            if let Some(existing) = guard.as_ref() {
                if Arc::ptr_eq(existing, &entry) {
                    return if existing.version != 0 {
                        existing.version
                    } else {
                        self.current_snapshot_version()
                    };
                }
            }
            let ver = self.snapshot_version.fetch_add(1, Ordering::SeqCst) + 1;
            if let Some(inner) = Arc::get_mut(&mut entry) {
                inner.version = ver;
            }
            *guard = Some(entry);
            ver
        };
        self.clear_local_viz_caches();
        ver
    }

    /// Install `entry` into `self.loaded` ONLY on cold start (`self.loaded` is `None` AND
    /// `snapshot_version == 1`, its initial value before any snapshot is loaded). Guarding on
    /// `snapshot_version <= 1` prevents a concurrent cold-start bootstrap (e.g. `demo-cgm`
    /// from `local_viz`) from clobbering `self.loaded` while `recenter_loaded_snapshot_if_version`
    /// has temporarily detached the active snapshot for out-of-lock in-place recentering.
    pub fn set_loaded_snapshot_if_empty(
        &self,
        mut entry: Arc<LoadedSnapshot>,
    ) -> (Arc<LoadedSnapshot>, u64) {
        let (active, ver, installed) = {
            let Ok(mut guard) = self.loaded.write() else {
                let ver = if entry.version != 0 {
                    entry.version
                } else {
                    self.current_snapshot_version()
                };
                return (entry, ver);
            };
            if let Some(existing) = guard.as_ref() {
                let ver = if existing.version != 0 {
                    existing.version
                } else {
                    self.current_snapshot_version()
                };
                return (Arc::clone(existing), ver);
            }
            if self.snapshot_version.load(Ordering::SeqCst) > 1 {
                // Another snapshot was already loaded (e.g. detached mid-recenter); do not
                // install the cold-start fallback or bump `snapshot_version`.
                return (entry, 0);
            }
            let ver = self.snapshot_version.fetch_add(1, Ordering::SeqCst) + 1;
            if let Some(inner) = Arc::get_mut(&mut entry) {
                inner.version = ver;
            }
            let active = Arc::clone(&entry);
            *guard = Some(entry);
            (active, ver, true)
        };
        if installed {
            self.clear_local_viz_caches();
        }
        (active, ver)
    }

    /// Swap in `entry` only while `expected` is still the loaded snapshot (check and swap under
    /// one write lock); `None` when another snapshot was opened in the meantime.
    pub fn replace_loaded_snapshot_if(
        &self,
        expected: &Arc<LoadedSnapshot>,
        mut entry: Arc<LoadedSnapshot>,
    ) -> Option<u64> {
        let ver = {
            let mut guard = self.loaded.write().ok()?;
            if !guard.as_ref().is_some_and(|cur| Arc::ptr_eq(cur, expected)) {
                return None;
            }
            let ver = self.snapshot_version.fetch_add(1, Ordering::SeqCst) + 1;
            if let Some(inner) = Arc::get_mut(&mut entry) {
                inner.version = ver;
            }
            *guard = Some(entry);
            ver
        };
        self.clear_local_viz_caches();
        Some(ver)
    }

    /// Swap in `entry` only while the currently loaded snapshot still has `expected_version`.
    /// Keying the CAS on version allows callers to drop their local `Arc<LoadedSnapshot>` before
    /// allocating replacement structures, avoiding duplicate peak memory.
    pub fn replace_loaded_snapshot_if_version(
        &self,
        expected_version: u64,
        mut entry: Arc<LoadedSnapshot>,
    ) -> Option<u64> {
        let ver = {
            let mut guard = self.loaded.write().ok()?;
            if !guard
                .as_ref()
                .is_some_and(|cur| cur.version == expected_version)
            {
                return None;
            }
            let ver = self.snapshot_version.fetch_add(1, Ordering::SeqCst) + 1;
            if let Some(inner) = Arc::get_mut(&mut entry) {
                inner.version = ver;
            }
            *guard = Some(entry);
            ver
        };
        self.clear_local_viz_caches();
        Some(ver)
    }

    /// Apply `frame` to the loaded snapshot iff its version still equals `expected_version`.
    /// When no other reader holds a clone of the `Arc<LoadedSnapshot>` (`strong_count == 1`),
    /// detaches the `Arc` under a brief write lock (never holding `self.loaded` across CPU work),
    /// drops the old `SpatialIndex` first, and mutates `GasSnapshot` in-place (zero snapshot
    /// clone, avoiding 2x peak RAM on multi-million-cell HDF5 snapshots). Falls back to
    /// out-of-lock clone + version-CAS when concurrent readers are active.
    pub fn recenter_loaded_snapshot_if_version(
        &self,
        expected_version: u64,
        frame: &cgs_core::frame::GalaxyFrame,
    ) -> Option<(cgs_core::snapshot::SnapshotMeta, bool)> {
        let taken_or_shared = {
            let mut guard = self.loaded.write().ok()?;
            let cur = guard.as_ref()?;
            if cur.version != expected_version {
                return None;
            }
            if Arc::strong_count(cur) == 1 {
                let old = guard.take()?;
                let claim_ver = self.snapshot_version.fetch_add(1, Ordering::SeqCst) + 1;
                Ok((old, claim_ver))
            } else {
                Err(Arc::clone(cur))
            }
        };

        match taken_or_shared {
            Ok((old, claim_ver)) => {
                // Lock is released before heavy CPU work so concurrent HTTP readers never stall
                // and a panic in `apply_frame` / `SpatialIndex::build` cannot poison `self.loaded`.
                let LoadedSnapshot {
                    mut snapshot,
                    index,
                    source,
                    version: _,
                } = Arc::try_unwrap(old).ok()?;
                // Free the old KD-tree before applying the frame and building the new index.
                drop(index);
                snapshot.apply_frame(frame);
                let meta = snapshot.meta.clone();
                let new_index = SpatialIndex::build(&snapshot);

                let installed = {
                    let mut guard = self.loaded.write().ok()?;
                    if guard.is_none() && self.snapshot_version.load(Ordering::SeqCst) == claim_ver {
                        let ver = self.snapshot_version.fetch_add(1, Ordering::SeqCst) + 1;
                        *guard = Some(Arc::new(LoadedSnapshot {
                            snapshot,
                            index: new_index,
                            source,
                            version: ver,
                        }));
                        true
                    } else {
                        false
                    }
                };
                if !installed {
                    return None;
                }
                self.clear_local_viz_caches();
                Some((meta, true))
            }
            Err(shared_fallback) => {
                // Concurrent reader holds an Arc clone: clone snapshot out-of-lock, drop our ref to
                // the old Arc before building the new KD-tree, then CAS-swap by version.
                let source = shared_fallback.source.clone();
                let mut snapshot = shared_fallback.snapshot.clone();
                drop(shared_fallback);
                snapshot.apply_frame(frame);
                let meta = snapshot.meta.clone();
                let index = SpatialIndex::build(&snapshot);
                let entry = Arc::new(LoadedSnapshot {
                    snapshot,
                    index,
                    source,
                    version: 0,
                });
                self.replace_loaded_snapshot_if_version(expected_version, entry)?;
                Some((meta, false))
            }
        }
    }

    /// Record the halo cell ranges of the snapshot that is loaded now (`None`: it has none).
    pub(crate) fn set_halo_cells(&self, cells: Option<cgs_core::io::HaloCells>) {
        let version = self.loaded.read().ok().and_then(|g| g.as_ref().map(|l| l.version));
        if let Ok(mut g) = self.halo_cells.write() {
            *g = version.zip(cells);
        }
    }

    /// Recentring keeps the cells and their order but publishes a new version.
    pub(crate) fn keep_halo_cells_after_recenter(&self, old_version: u64) {
        let kept = self.halo_cells.read().ok().and_then(|g| g.clone()).filter(|(v, _)| *v == old_version);
        if let Some((_, cells)) = kept {
            self.set_halo_cells(Some(cells));
        }
    }

    /// Halo cell ranges of `loaded`, only when they were recorded for exactly this snapshot.
    pub(crate) fn halo_cells_of(&self, loaded: &LoadedSnapshot) -> Option<cgs_core::io::HaloCells> {
        let g = self.halo_cells.read().ok()?;
        let (version, cells) = g.as_ref()?;
        (loaded.version == *version && cells.n_cells == loaded.snapshot.len()).then(|| cells.clone())
    }

    fn clear_local_viz_caches(&self) {
        self.kept_map.clear();
        self.local_viz_prewarm_gen.fetch_add(1, Ordering::AcqRel);
        if let Ok(mut cache) = self.local_viz_cache.write() {
            cache.clear();
        }
        if let Ok(mut inflight) = self.local_viz_prewarming.lock() {
            inflight.clear();
        }
        if let Ok(mut voronoi) = self.voronoi_index_cache.write() {
            *voronoi = None;
        }
    }

    pub fn load_snapshot_blocking(
        &self,
        snapshot: GasSnapshot,
        source: String,
    ) -> SnapshotOpenResponse {
        let index = SpatialIndex::build(&snapshot);
        self.install_indexed_snapshot(snapshot, index, source)
    }

    /// Install a snapshot whose KD-tree was already built, so a caller can check for
    /// cancellation between the (slow) build and the swap.
    pub fn install_indexed_snapshot(
        &self,
        snapshot: GasSnapshot,
        index: SpatialIndex,
        source: String,
    ) -> SnapshotOpenResponse {
        let build_ms = index.build_ms;
        let meta = snapshot.meta.clone();
        let entry = Arc::new(LoadedSnapshot {
            snapshot,
            index,
            source: source.clone(),
            version: 0,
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

    /// This state with the CGM demo opened.
    #[cfg(test)]
    pub(crate) fn with_demo(self) -> Self {
        let snap = GasSnapshot::load_preset("demo-cgm", Some(8_000)).expect("built-in preset");
        self.load_snapshot_blocking(snap, "demo-cgm".into());
        self
    }

    /// The opened snapshot to compute with, or why there is none.
    pub(crate) fn active_snapshot(&self) -> Result<Arc<LoadedSnapshot>, NoData> {
        let loaded = self.loaded.read().ok().and_then(|g| g.clone()).ok_or(NoData::Snapshot)?;
        match loaded.snapshot.meta.format {
            cgs_core::SimFormat::FitsCube => Err(NoData::NotGas),
            _ => Ok(loaded),
        }
    }

    /// The opened snapshot when the request asks for it, `None` when it asks for something else.
    pub(crate) fn active_if(&self, wanted: bool) -> Result<Option<Arc<LoadedSnapshot>>, NoData> {
        wanted.then(|| self.active_snapshot()).transpose()
    }

    /// Demo gas for an id that asks for it by name (`demo-cgm`, `demo-<any id>`), cached with its KD-tree.
    /// The generator would give any other id made-up gas under a real name, so those are refused.
    pub fn get_or_build_object_snapshot(
        &self,
        object_id: &str,
        scale: Option<&str>,
        suite: Option<&str>,
        box_size: Option<f64>,
    ) -> Result<Arc<LoadedSnapshot>, NoData> {
        let id_clean = demo_id(object_id)?;
        let scale_clean = scale.map(str::trim).unwrap_or("");
        let suite_clean = suite.map(str::trim).unwrap_or("");
        let box_key = box_size.filter(|b| b.is_finite() && *b > 0.0).unwrap_or(0.0);
        let cache_key = format!("{id_clean}|{scale_clean}|{suite_clean}|{box_key:.6}");

        let (hit, expired_evicted) = cache::lookup_rwlock_cache(&self.object_cache, &cache_key);
        if expired_evicted > 0 {
            self.add_object_cache_evictions(expired_evicted as u64);
        }
        if let Some(hit) = hit {
            self.inc_object_cache_hit();
            return Ok(hit);
        }

        self.inc_object_cache_miss();
        let snapshot = demo_object_gas(id_clean, scale, suite, box_size);
        let index = SpatialIndex::build(&snapshot);
        let entry = Arc::new(LoadedSnapshot {
            snapshot,
            index,
            source: id_clean.to_string(),
            version: 0,
        });
        let byte_size = estimate_loaded_snapshot_bytes(&entry);

        if let Ok(mut guard) = self.object_cache.write() {
            let evicted = guard.insert(cache_key, Arc::clone(&entry), byte_size);
            if evicted > 0 {
                self.add_object_cache_evictions(evicted as u64);
            }
        }

        Ok(entry)
    }

    /// Async single-flight version of [`Self::get_or_build_object_snapshot`]:
    /// coalesces concurrent cache misses for the same `(object_id, scale, suite, box_size)`
    /// and runs deterministic snapshot synthesis + KD-tree construction inside
    /// `tokio::task::spawn_blocking` so Tokio async worker threads are never blocked.
    pub async fn get_or_build_object_snapshot_async(
        &self,
        object_id: &str,
        scale: Option<&str>,
        suite: Option<&str>,
        box_size: Option<f64>,
    ) -> Result<Arc<LoadedSnapshot>, NoData> {
        let id_clean = demo_id(object_id)?.to_string();
        let scale_clean = scale.map(str::trim).unwrap_or("");
        let suite_clean = suite.map(str::trim).unwrap_or("");
        let box_key = box_size.filter(|b| b.is_finite() && *b > 0.0).unwrap_or(0.0);
        let cache_key = format!("{id_clean}|{scale_clean}|{suite_clean}|{box_key:.6}");

        enum ObjectInflightSlot {
            Leader(ObjectInflightGuard),
            Follower(std::pin::Pin<Box<tokio::sync::futures::OwnedNotified>>),
        }

        struct ObjectInflightGuard {
            inflight: ObjectSnapshotInflightMap,
            key: String,
            notify: Arc<tokio::sync::Notify>,
        }

        impl Drop for ObjectInflightGuard {
            fn drop(&mut self) {
                let mut map = self.inflight.lock().unwrap_or_else(|e| e.into_inner());
                map.remove(&self.key);
                drop(map);
                self.notify.notify_waiters();
            }
        }

        loop {
            let (hit, expired_evicted) = cache::lookup_rwlock_cache(&self.object_cache, &cache_key);
            if expired_evicted > 0 {
                self.add_object_cache_evictions(expired_evicted as u64);
            }
            if let Some(hit) = hit {
                self.inc_object_cache_hit();
                return Ok(hit);
            }

            let slot = {
                let mut map = self
                    .object_inflight
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                if let Some(notify) = map.get(&cache_key) {
                    // Pin and register the waiter while still holding `map` so a leader dropping
                    // `ObjectInflightGuard` immediately after lookup cannot lose our wakeup.
                    let mut notified = Box::pin(Arc::clone(notify).notified_owned());
                    notified.as_mut().enable();
                    ObjectInflightSlot::Follower(notified)
                } else {
                    let notify = Arc::new(tokio::sync::Notify::new());
                    map.insert(cache_key.clone(), Arc::clone(&notify));
                    ObjectInflightSlot::Leader(ObjectInflightGuard {
                        inflight: Arc::clone(&self.object_inflight),
                        key: cache_key.clone(),
                        notify,
                    })
                }
            };

            let _inflight_guard = match slot {
                ObjectInflightSlot::Follower(notified) => {
                    notified.await;
                    continue;
                }
                ObjectInflightSlot::Leader(guard) => guard,
            };

            // Re-check cache in case a sibling populated it just before we took the leader slot.
            let (hit, expired_evicted) = cache::lookup_rwlock_cache(&self.object_cache, &cache_key);
            if expired_evicted > 0 {
                self.add_object_cache_evictions(expired_evicted as u64);
            }
            if let Some(hit) = hit {
                self.inc_object_cache_hit();
                return Ok(hit);
            }

            self.inc_object_cache_miss();
            let id_w = id_clean.clone();
            let scale_w = scale.map(str::to_string);
            let suite_w = suite.map(str::to_string);
            let entry = tokio::task::spawn_blocking(move || {
                let snapshot = demo_object_gas(&id_w, scale_w.as_deref(), suite_w.as_deref(), box_size);
                let index = SpatialIndex::build(&snapshot);
                Arc::new(LoadedSnapshot {
                    snapshot,
                    index,
                    source: id_w,
                    version: 0,
                })
            })
            .await
            .unwrap_or_else(|_| {
                let snapshot = demo_object_gas(&id_clean, scale, suite, box_size);
                let index = SpatialIndex::build(&snapshot);
                Arc::new(LoadedSnapshot {
                    snapshot,
                    index,
                    source: id_clean.to_string(),
                    version: 0,
                })
            });

            let byte_size = estimate_loaded_snapshot_bytes(&entry);
            if let Ok(mut guard) = self.object_cache.write() {
                let evicted = guard.insert(cache_key, Arc::clone(&entry), byte_size);
                if evicted > 0 {
                    self.add_object_cache_evictions(evicted as u64);
                }
            }

            return Ok(entry);
        }
    }
}

/// `id` when it names a demo (starts with `demo-`).
fn demo_id(id: &str) -> Result<&str, NoData> {
    let id = id.trim();
    match id.get(..5) {
        Some(p) if p.eq_ignore_ascii_case("demo-") && id.len() > 5 => Ok(id),
        _ => Err(NoData::Object(id.to_string())),
    }
}

/// The preset of that name, else the gas generated from what follows `demo-`.
fn demo_object_gas(id: &str, scale: Option<&str>, suite: Option<&str>, box_size: Option<f64>) -> GasSnapshot {
    GasSnapshot::load_preset(id, Some(OBJECT_SYNTH_CELLS)).unwrap_or_else(|| {
        let mut snap = GasSnapshot::generate_for_object(&id[5..], scale, suite, box_size, OBJECT_SYNTH_CELLS);
        snap.meta.name = format!("Demo {}", snap.meta.name);
        snap
    })
}

/// Parse a boolean environment flag (`1`, `true`, `yes`, `on`).
fn env_flag_truthy(name: &str) -> bool {
    std::env::var(name)
        .ok()
        .map(|v| v.trim().to_ascii_lowercase())
        .is_some_and(|v| matches!(v.as_str(), "1" | "true" | "yes" | "on"))
}

/// Default global HTTP request timeout (300 seconds; `CGS_HTTP_REQUEST_TIMEOUT_SECS=0` disables).
pub const DEFAULT_HTTP_REQUEST_TIMEOUT_SECS: u64 = 300;
/// Default global per-peer HTTP rate limit (refill rate in requests/sec; `0` disables).
pub const DEFAULT_HTTP_RATE_LIMIT_RPS: f64 = 300.0;
/// Default global per-peer HTTP rate limit burst capacity.
pub const DEFAULT_HTTP_RATE_LIMIT_BURST: f64 = 1200.0;
/// Maximum number of distinct peer keys tracked in the global HTTP rate limiter map.
const MAX_RATE_LIMIT_TRACKED_KEYS: usize = 8192;

fn parse_http_request_timeout_env() -> Option<Duration> {
    match std::env::var("CGS_HTTP_REQUEST_TIMEOUT_SECS") {
        Ok(raw) => {
            let trimmed = raw.trim();
            if trimmed == "0" || trimmed.eq_ignore_ascii_case("off") || trimmed.eq_ignore_ascii_case("none") {
                None
            } else {
                trimmed
                    .parse::<u64>()
                    .ok()
                    .filter(|&s| s > 0)
                    .map(Duration::from_secs)
                    .or(Some(Duration::from_secs(DEFAULT_HTTP_REQUEST_TIMEOUT_SECS)))
            }
        }
        Err(_) => Some(Duration::from_secs(DEFAULT_HTTP_REQUEST_TIMEOUT_SECS)),
    }
}

fn parse_http_rate_limit_env() -> Option<HttpRateLimiter> {
    let rps = match std::env::var("CGS_HTTP_RATE_LIMIT_RPS") {
        Ok(raw) => {
            let trimmed = raw.trim();
            if trimmed == "0" || trimmed.eq_ignore_ascii_case("off") || trimmed.eq_ignore_ascii_case("none") {
                return None;
            }
            trimmed
                .parse::<f64>()
                .ok()
                .filter(|v| v.is_finite() && *v > 0.0)
                .unwrap_or(DEFAULT_HTTP_RATE_LIMIT_RPS)
        }
        Err(_) => DEFAULT_HTTP_RATE_LIMIT_RPS,
    };
    let burst = std::env::var("CGS_HTTP_RATE_LIMIT_BURST")
        .ok()
        .and_then(|raw| raw.trim().parse::<f64>().ok())
        .filter(|v| v.is_finite() && *v >= 1.0)
        .unwrap_or_else(|| (rps * 4.0).max(DEFAULT_HTTP_RATE_LIMIT_BURST));
    Some(HttpRateLimiter::new(rps, burst))
}

/// Trusted reverse-proxy IP address or CIDR block (`CGS_TRUSTED_PROXIES`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrustedProxyNet {
    V4 { network: u32, mask: u32 },
    V6 { network: u128, mask: u128 },
}

impl TrustedProxyNet {
    /// Parse a single IP (`127.0.0.1`, `::1`) or CIDR (`10.0.0.0/8`, `fc00::/7`).
    pub fn parse(raw: &str) -> Option<Self> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return None;
        }
        let (ip_str, prefix_opt) = match trimmed.split_once('/') {
            Some((ip, p)) => (ip.trim(), Some(p.trim())),
            None => (trimmed, None),
        };
        let ip: std::net::IpAddr = ip_str.parse().ok()?;
        match ip {
            std::net::IpAddr::V4(v4) => {
                let prefix = match prefix_opt {
                    Some(p) => p.parse::<u32>().ok()?,
                    None => 32,
                };
                if prefix > 32 {
                    return None;
                }
                let mask = if prefix == 0 {
                    0u32
                } else {
                    u32::MAX << (32 - prefix)
                };
                let network = u32::from(v4) & mask;
                Some(Self::V4 { network, mask })
            }
            std::net::IpAddr::V6(v6) => {
                let prefix = match prefix_opt {
                    Some(p) => p.parse::<u32>().ok()?,
                    None => 128,
                };
                if prefix > 128 {
                    return None;
                }
                let mask = if prefix == 0 {
                    0u128
                } else {
                    u128::MAX << (128 - prefix)
                };
                let network = u128::from(v6) & mask;
                Some(Self::V6 { network, mask })
            }
        }
    }

    /// Returns `true` iff `ip` falls within this trusted proxy network.
    pub fn matches(&self, ip: std::net::IpAddr) -> bool {
        match (*self, ip) {
            (Self::V4 { network, mask }, std::net::IpAddr::V4(v4)) => {
                (u32::from(v4) & mask) == network
            }
            (Self::V4 { network, mask }, std::net::IpAddr::V6(v6)) => v6
                .to_ipv4_mapped()
                .is_some_and(|v4| (u32::from(v4) & mask) == network),
            (Self::V6 { network, mask }, std::net::IpAddr::V6(v6)) => {
                (u128::from(v6) & mask) == network
            }
            (Self::V6 { .. }, std::net::IpAddr::V4(_)) => false,
        }
    }
}

/// Parse comma-separated trusted reverse-proxy IPs/CIDRs from `CGS_TRUSTED_PROXIES`.
pub fn parse_trusted_proxies_env(raw: &str) -> Vec<TrustedProxyNet> {
    raw.split(',')
        .filter_map(TrustedProxyNet::parse)
        .collect()
}

/// Returns `true` iff `peer_ip` matches at least one configured trusted reverse proxy.
pub fn is_trusted_proxy_ip(peer_ip: std::net::IpAddr, trusted_proxies: &[TrustedProxyNet]) -> bool {
    trusted_proxies.iter().any(|net| net.matches(peer_ip))
}

#[derive(Debug, Clone)]
struct TokenBucket {
    tokens: f64,
    last_refill: Instant,
}

/// Bounded per-peer token-bucket HTTP rate limiter.
#[derive(Debug)]
pub struct HttpRateLimiter {
    refill_per_sec: f64,
    burst: f64,
    buckets: Mutex<HashMap<std::net::IpAddr, TokenBucket>>,
}

impl HttpRateLimiter {
    pub fn new(refill_per_sec: f64, burst: f64) -> Self {
        Self {
            refill_per_sec: refill_per_sec.max(0.01),
            burst: burst.max(1.0),
            buckets: Mutex::new(HashMap::new()),
        }
    }

    /// Attempt to consume one request token for `peer`. Returns `Ok(())` if allowed,
    /// or `Err(retry_after_secs)` if the bucket is exhausted.
    pub fn check(&self, peer: std::net::IpAddr) -> Result<(), u64> {
        let now = Instant::now();
        let mut guard = self.buckets.lock().unwrap_or_else(|e| e.into_inner());
        if guard.len() >= MAX_RATE_LIMIT_TRACKED_KEYS && !guard.contains_key(&peer) {
            let stale_cutoff = Duration::from_secs(60);
            guard.retain(|_, b| now.saturating_duration_since(b.last_refill) < stale_cutoff);
            if guard.len() >= MAX_RATE_LIMIT_TRACKED_KEYS {
                if let Some(oldest_key) = guard
                    .iter()
                    .min_by_key(|(_, b)| b.last_refill)
                    .map(|(k, _)| *k)
                {
                    guard.remove(&oldest_key);
                }
            }
        }
        let bucket = guard.entry(peer).or_insert_with(|| TokenBucket {
            tokens: self.burst,
            last_refill: now,
        });
        let elapsed = now.saturating_duration_since(bucket.last_refill).as_secs_f64();
        if elapsed > 0.0 {
            bucket.tokens = (bucket.tokens + elapsed * self.refill_per_sec).min(self.burst);
            bucket.last_refill = now;
        }
        if bucket.tokens >= 1.0 {
            bucket.tokens -= 1.0;
            Ok(())
        } else {
            let needed = 1.0 - bucket.tokens;
            let retry_secs = (needed / self.refill_per_sec).ceil().max(1.0) as u64;
            Err(retry_secs)
        }
    }
}

fn normalize_cors_origin_entry(raw: &str) -> Option<String> {
    if raw.bytes().any(|b| b.is_ascii_control()) {
        return None;
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.bytes().any(|b| b.is_ascii_whitespace()) {
        return None;
    }
    let normalized = trimmed
        .strip_suffix('/')
        .unwrap_or(trimmed)
        .to_ascii_lowercase();
    if normalized.is_empty()
        || matches!(normalized.as_str(), "*" | "null")
        || normalized.ends_with('/')
        || !normalized.contains("://")
    {
        return None;
    }
    Some(normalized)
}

/// Parse comma-separated extra CORS origins from `CGS_CORS_ORIGINS`.
pub fn parse_cors_origins_env(raw: &str) -> Vec<String> {
    raw.split(',')
        .map(str::trim)
        .filter_map(normalize_cors_origin_entry)
        .collect()
}

fn is_valid_numeric_port(port: &str) -> bool {
    !port.is_empty()
        && !port.starts_with('0')
        && port.bytes().all(|b| b.is_ascii_digit())
        && port.parse::<u16>().is_ok()
}

/// Strict CORS origin predicate: permits loopback (`http://localhost[:port]`,
/// `http://<loopback IP>[:port]`, e.g. `127.0.0.2` or `[::1]`) when `allow_loopback_origins` is
/// `true`, Tauri desktop origins (`tauri://localhost`, `https://tauri.localhost`, and Windows
/// Tauri v2 `http://tauri.localhost`), and explicit entries configured via `CGS_CORS_ORIGINS`.
/// Rejects arbitrary third-party websites, and on non-loopback (remote) servers restricts default
/// `localhost` origins unless explicitly opted in (`CGS_CORS_ALLOW_LOCALHOST=1` or listed in
/// `CGS_CORS_ORIGINS`).
pub fn is_cors_origin_allowed_for_bind(
    origin: &str,
    extra_origins: &[String],
    allow_loopback_origins: bool,
) -> bool {
    let Some(normalized) = normalize_cors_origin_entry(origin) else {
        return false;
    };
    if matches!(
        normalized.as_str(),
        "tauri://localhost" | "http://tauri.localhost" | "https://tauri.localhost"
    ) {
        return true;
    }
    if allow_loopback_origins {
        if normalized == "http://localhost" {
            return true;
        }
        if let Some(port) = normalized.strip_prefix("http://localhost:") {
            return is_valid_numeric_port(port);
        }
        if let Some(authority) = normalized.strip_prefix("http://") {
            if let Some(host) = parse_authority_host(authority) {
                if is_loopback_ip_host(&host) {
                    return true;
                }
            }
        }
    }
    extra_origins.iter().any(|allowed| allowed == &normalized)
}

/// Strict CORS origin predicate (loopback-bind default; see [`is_cors_origin_allowed_for_bind`]
/// for bind-aware enforcement on remote servers).
pub fn is_cors_origin_allowed(origin: &str, extra_origins: &[String]) -> bool {
    is_cors_origin_allowed_for_bind(origin, extra_origins, true)
}

/// Parse and validate the host part of an `authority` (`host[:port]` or `[v6][:port]`),
/// lowercased and without the port. Rejects malformed ports or trailing garbage after `]`.
fn parse_authority_host(authority: &str) -> Option<String> {
    let a = authority.trim().to_ascii_lowercase();
    if a.is_empty() || a.bytes().any(|b| b.is_ascii_whitespace()) {
        return None;
    }
    if a.starts_with('[') {
        let close = a.find(']')?;
        let host = &a[..=close];
        let rest = &a[close + 1..];
        let port_ok = rest
            .strip_prefix(':')
            .map_or(rest.is_empty(), is_valid_numeric_port);
        if !port_ok {
            return None;
        }
        return Some(host.to_string());
    }
    if a.contains('[') || a.contains(']') {
        return None;
    }
    if let Some((host, port)) = a.split_once(':') {
        if host.is_empty() || !is_valid_numeric_port(port) {
            return None;
        }
        return Some(host.to_string());
    }
    Some(a)
}

/// `127.0.0.0/8` or `[::1]` literal (as returned by [`parse_authority_host`]); a rebound page carries its own domain.
fn is_loopback_ip_host(host: &str) -> bool {
    let ip = host.strip_prefix('[').and_then(|h| h.strip_suffix(']')).unwrap_or(host);
    ip.parse::<std::net::IpAddr>().is_ok_and(|ip| ip.is_loopback())
}

/// DNS-rebinding and cross-site guard applied to every route (API, WebSockets, static files).
///
/// 1. A request carrying an `Origin` header must come from an allowed origin
///    ([`is_cors_origin_allowed`]). This blocks cross-site POSTs and `/ws/live` hijacking,
///    which CORS alone cannot: CORS hides responses but never stops the request.
/// 2. On a loopback bind the `Host` header must name a loopback IP, `localhost`, Tauri or the host of a
///    `CGS_CORS_ORIGINS` entry, so a rebound attacker domain cannot reach the API.
///    A request without `Host` is let through: browsers always send it, so only
///    non-browser clients (CLI, tests) omit it. Non-loopback binds skip rule 2 because
///    they are reached by arbitrary hostnames and already refuse notebook execution.
pub fn is_request_host_origin_allowed_with_policy(
    host: Option<&str>,
    origin: Option<&str>,
    loopback_bind: bool,
    extra_origins: &[String],
    allow_loopback_origins: bool,
) -> bool {
    if origin.is_some_and(|o| {
        !is_cors_origin_allowed_for_bind(o, extra_origins, allow_loopback_origins)
    }) {
        return false;
    }
    let Some(host) = host.filter(|_| loopback_bind) else {
        return true;
    };
    let Some(host) = parse_authority_host(host) else {
        return false;
    };
    is_loopback_ip_host(&host)
        || matches!(host.as_str(), "localhost" | "tauri.localhost")
        || extra_origins.iter().any(|o| {
            let authority = o.split_once("://").map_or(o.as_str(), |(_, rest)| rest);
            parse_authority_host(authority.split('/').next().unwrap_or_default())
                .is_some_and(|allowed_host| allowed_host == host)
        })
}

pub fn is_request_host_origin_allowed(
    host: Option<&str>,
    origin: Option<&str>,
    loopback_bind: bool,
    extra_origins: &[String],
) -> bool {
    is_request_host_origin_allowed_with_policy(
        host,
        origin,
        loopback_bind,
        extra_origins,
        loopback_bind,
    )
}

async fn host_origin_guard(
    axum::extract::State((state, extra_origins)): axum::extract::State<(
        AppState,
        Arc<Vec<String>>,
    )>,
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    use axum::response::IntoResponse;
    // Scoped so no borrow of `req` is held across the await (keeps the future `Send`).
    let allowed = {
        let loopback = jupyter_bridge::is_loopback_bind_addr(&state.notebook.bind_addr());
        let allow_loopback_origins = loopback || state.allow_localhost_cors_remote;
        // Inspect every Host and Origin header so duplicate/ambiguous values cannot bypass checks.
        let mut hosts = req.headers().get_all(axum::http::header::HOST).iter();
        let host_ok = match (hosts.next(), hosts.next()) {
            (_, Some(_)) => false,
            (first, None) => {
                // Non-UTF-8 values map to "\0", which no allowlist entry matches.
                let host = first.map(|v| v.to_str().unwrap_or("\0"));
                is_request_host_origin_allowed_with_policy(
                    host,
                    None,
                    loopback,
                    &extra_origins,
                    allow_loopback_origins,
                )
            }
        };
        let origins_ok = req
            .headers()
            .get_all(axum::http::header::ORIGIN)
            .iter()
            .all(|v| {
                v.to_str().is_ok_and(|o| {
                    is_cors_origin_allowed_for_bind(o, &extra_origins, allow_loopback_origins)
                })
            });
        host_ok && origins_ok
    };
    if allowed {
        return next.run(req).await;
    }
    (
        axum::http::StatusCode::FORBIDDEN,
        axum::Json(serde_json::json!({
            "error": "Forbidden: Host or Origin not allowed (add the origin to CGS_CORS_ORIGINS)"
        })),
    )
        .into_response()
}


/// Build the complete Axum router with explicit extra CORS origin allowlist entries.
pub fn build_router_with_cors_origins(state: AppState, extra_origins: Vec<String>) -> Router {
    let ui_dir = state.ui_dir.clone();
    let extra_origins_arc: Arc<Vec<String>> = Arc::new(
        extra_origins
            .into_iter()
            .filter_map(|s| normalize_cors_origin_entry(&s))
            .collect(),
    );

    let core_routes = Router::new()
        // Health, Chat, Telemetry, Performance & Cache Administration
        .route("/api/health", get(routes_system::health_handler))
        .route("/docs", get(docs_index_no_slash_handler))
        .route("/docs/", get(docs_index_handler))
        .route("/docs/{*path}", get(docs_asset_handler))
        .route("/api/auth/embed-ticket", post(auth_embed_ticket_handler))
        .route("/auth/embed", get(auth_embed_redeem_handler))
        .route("/api/chat", post(chat::chat_post_handler))
        .route("/api/chat/status", get(chat::chat_status_handler))
        // Orca-Style Extensible BYO-AI Science Workspace
        .route("/api/ai/tools", get(ai_workspace::tools_get_handler))
        .route(
            "/api/ai/tasks",
            get(ai_workspace::tasks_get_handler).post(ai_workspace::tasks_post_handler),
        )
        .route(
            "/api/ai/tasks/{id}/cancel",
            post(ai_workspace::tasks_cancel_handler),
        )
        .route(
            "/api/ai/artifacts",
            get(ai_workspace::artifacts_get_handler).post(ai_workspace::artifacts_post_handler),
        )
        .route(
            "/api/ai/skills",
            get(ai_workspace::skills_get_handler).post(ai_workspace::skills_post_handler),
        )
        .route(
            "/api/ai/automations",
            get(ai_workspace::automations_get_handler).post(ai_workspace::automations_post_handler),
        )
        .route(
            "/api/ai/automations/{id}/run",
            post(ai_workspace::automations_run_handler),
        )
        .route("/api/ai/proxy", post(ai_workspace::proxy_post_handler))
        .route("/api/ai/proxy/test", post(ai_workspace::proxy_test_handler))
        .route(
            "/api/ai/providers/detect",
            get(ai_workspace::providers_detect_handler),
        )
        .route(
            "/api/ai/oauth/openrouter/exchange",
            post(ai_workspace::openrouter_pkce_exchange_handler),
        )
        .route("/api/ai/execute", post(ai_workspace::execute_post_handler))
        .route(
            "/api/ai/agent/plan-and-run",
            post(ai_workspace::agent_plan_and_run_handler),
        )
        // Phase A4: HPC / Slurm Cluster Orchestrator
        .route(
            "/api/cluster/status",
            get(slurm_cluster::cluster_status_handler),
        )
        .route(
            "/api/cluster/sbatch/preview",
            post(slurm_cluster::sbatch_preview_handler),
        )
        .route(
            "/api/cluster/sbatch/submit",
            post(slurm_cluster::sbatch_submit_handler),
        )
        .route(
            "/api/cluster/jobs/{id}/logs",
            get(slurm_cluster::job_logs_handler),
        )
        .route(
            "/api/cluster/jobs/{id}/cancel",
            post(slurm_cluster::job_cancel_handler),
        )
        // Phase A5: Astro-Orca Multi-Agent Science DAG Orchestrator
        .route(
            "/api/orchestrator/templates",
            get(agent_orchestrator::templates_get_handler),
        )
        .route(
            "/api/orchestrator/dags",
            get(agent_orchestrator::dags_get_handler).post(agent_orchestrator::dags_post_handler),
        )
        .route(
            "/api/orchestrator/dags/{id}/run",
            post(agent_orchestrator::dag_run_handler),
        )
        .route(
            "/api/orchestrator/dags/{id}/nodes/{node_id}/approve",
            post(agent_orchestrator::dag_node_approve_handler),
        )
        .route(
            "/api/orchestrator/dags/{id}/nodes/{node_id}/retry",
            post(agent_orchestrator::dag_node_retry_handler),
        )
        .route(
            "/api/orchestrator/dags/{id}/nodes/{node_id}/slurm-status",
            get(agent_orchestrator::dag_node_slurm_status_handler),
        )
        .route(
            "/api/orchestrator/dags/{id}/cancel",
            post(agent_orchestrator::dag_cancel_handler),
        )
        // Phase C2: Astro-Orca Multi-Agent Worker Runtime & Supervision
        .route("/api/workers", get(worker_runtime::workers_list_handler))
        .route(
            "/api/workers/spawn",
            post(worker_runtime::workers_spawn_handler),
        )
        .route(
            "/api/workers/health",
            get(worker_runtime::workers_health_handler),
        )
        .route(
            "/api/workers/{id}",
            get(worker_runtime::workers_get_handler),
        )
        .route(
            "/api/workers/{id}/message",
            post(worker_runtime::workers_message_handler),
        )
        .route(
            "/api/workers/{id}/kill",
            post(worker_runtime::workers_kill_handler),
        )
        .route("/api/check-update", get(routes_system::check_update_handler))
        .route("/api/telemetry", get(routes_system::telemetry_handler))
        .route("/api/perf/telemetry", get(perf_api::perf_telemetry_handler))
        .route("/api/perf/benchmark", post(perf_api::perf_benchmark_handler))
        .route("/api/perf/hdf5-plan", post(perf_api::perf_hdf5_plan_handler))
        .route("/api/packfile/status", get(packfile_api::packfile_status_handler))
        .route("/api/packfile/entry", get(packfile_api::packfile_entry_handler))
        .route("/api/splats/status", get(splats_api::splats_status_handler))
        .route("/api/splats/prefix", get(splats_api::splats_prefix_handler))
        .route("/api/splats/range", get(splats_api::splats_range_handler))
        .route(
            "/api/splats/benchmark-summary",
            get(splats_api::splats_benchmark_summary_handler),
        )
        .route("/api/stats", get(routes_system::stats_handler))
        .route("/api/cache/clear", post(routes_system::cache_clear_handler))
        .route("/api/cache/quota", post(routes_system::cache_quota_handler))
        .route("/api/catalogs", get(routes_system::catalogs_handler))
        .route("/api/ions", get(routes_system::ions_handler))
        .route("/api/lines", get(routes_system::lines_handler))
        .route("/api/emission-lines", get(routes_system::emission_lines_handler))
        .route("/api/fs/list", get(routes_system::fs_list_handler))
        .route("/api/fs/read", get(routes_system::fs_read_handler))
        // Scientific Backends & Upstream Dependency Manager (Phase A1)
        .route("/api/toolkit-engines", get(toolkit_guard::engines_handler))
        .route("/api/backends/status", get(backends_api::backends_status_handler))
        .route("/api/backends/mode", post(backends_api::backends_mode_handler))
        .route("/api/backends/install", post(backends_install::backends_install_handler))
        .route("/api/envs", get(envs::envs_status_handler))
        .route("/api/envs/cache", delete(envs::envs_clear_cache_handler))
        .route("/api/envs/ops/{op}/events", get(envs::envs_events_handler))
        .route("/api/envs/ops/{op}/cancel", post(envs::envs_cancel_handler))
        .route("/api/envs/{group}/{action}", post(envs::envs_action_handler))
        // Cloudy Ionization, Absorption Kinematics, Radial Profiles, Raycast & Spectra
        .route("/api/cloudy/models", get(routes_spectra::cloudy_models_handler))
        .route("/api/cloudy/ion-locus", get(routes_spectra::cloudy_ion_locus_handler))
        .route("/api/cloudy/ion-ratio", get(routes_spectra::cloudy_ion_ratio_handler))
        .route(
            "/api/cloudy/ion-fractions",
            get(routes_spectra::cloudy_ion_fractions_handler),
        )
        .route(
            "/api/cloudy/emissivities",
            get(routes_spectra::cloudy_emissivities_handler),
        )
        .route("/api/toolkits/cloudy/run", post(cloudy_toolkit_run_handler))
        .route("/api/toolkits/cloudy/status", get(cloudy_toolkit_status_handler))
        .route(
            "/api/toolkits/rebound/run",
            post(rebound_toolkit_api::rebound_toolkit_run_handler),
        )
        .route(
            "/api/toolkits/rebound/status",
            get(rebound_toolkit_api::rebound_toolkit_status_handler),
        )
        .route(
            "/api/toolkits/colossus/run",
            post(colossus_toolkit_api::colossus_run_handler),
        )
        .route(
            "/api/toolkits/colossus/status",
            get(colossus_toolkit_api::colossus_status_handler),
        )
        .route(
            "/api/toolkits/colossus/upstream",
            post(cosmo_igm_upstream::colossus_upstream_handler),
        )
        .route(
            "/api/toolkits/pynbody-tangos/run",
            post(pynbody_toolkit_api::pynbody_run_handler),
        )
        .route(
            "/api/toolkits/pynbody-tangos/status",
            get(pynbody_toolkit_api::pynbody_status_handler),
        )
        .route(
            "/api/toolkits/pynbody-tangos/upstream",
            post(pynbody_toolkit_api::pynbody_upstream_handler),
        )
        .route(
            "/api/toolkits/rockstar/run",
            post(rockstar_toolkit_api::rockstar_toolkit_run_handler),
        )
        .route(
            "/api/toolkits/rockstar/status",
            get(rockstar_toolkit_api::rockstar_toolkit_status_handler),
        )
        .route(
            "/api/toolkits/rockstar/upstream",
            post(rockstar_toolkit_api::rockstar_toolkit_upstream_handler),
        )
        .route("/api/kinematics/cog", get(routes_spectra::kinematics_cog_handler))
        .route("/api/kinematics/xcorr", post(routes_spectra::kinematics_xcorr_handler))
        .route(
            "/api/spectra/continuum-fit",
            post(routes_spectra::spectra_continuum_fit_handler),
        )
        .route(
            "/api/kinematics/azimuthal",
            post(routes_spectra::kinematics_azimuthal_handler),
        )
        .route(
            "/api/kinematics/thermal-decomp",
            post(routes_spectra::kinematics_thermal_decomp_handler),
        )
        .route(
            "/api/analysis/radial-profiles",
            post(routes_spectra::analysis_radial_profiles_handler),
        )
        .route("/api/ray/cast", post(routes_spectra::ray_cast_handler))
        .route("/api/raycast", post(routes_spectra::ray_cast_handler))
        .route(
            "/api/raycast/compound",
            post(routes_spectra::compound_ray_cast_handler),
        )
        .route("/api/roi/histogram", post(routes_spectra::roi_histogram_handler))
        .route("/api/ray/bundle", post(routes_spectra::ray_bundle_handler))
        .route(
            "/api/spectrum",
            get(routes_spectra::spectrum_get_handler).post(routes_spectra::spectrum_post_handler),
        )
        .route("/api/spectrum/export", post(routes_spectra::spectrum_export_handler))
        // Simulation & Snapshot Inspect / Open / Survey
        .route(
            "/api/simulation/inspect",
            post(routes_simulation::simulation_inspect_handler),
        )
        .route(
            "/api/simulation/open",
            post(routes_simulation::simulation_open_handler),
        )
        .route(
            "/api/simulation/cast-survey",
            post(routes_simulation::simulation_cast_survey_handler),
        )
        .route(
            "/api/survey/absorber-catalog",
            post(routes_simulation::survey_absorber_catalog_handler),
        )
        .route(
            "/api/simulation/recenter",
            post(routes_simulation::simulation_recenter_handler),
        )
        .route("/api/hdf5/open", post(routes_simulation::simulation_open_handler))
        .route(
            "/api/snapshot/open",
            post(routes_simulation::snapshot_open_handler),
        )
        // General temet-style 2D field maps
        .route("/api/maps/render", post(maps_api::maps_render_handler))
        .route("/api/maps/limits", get(maps_api::maps_limits_handler))
        .route("/api/maps/estimate", get(maps_jobs::maps_estimate_handler))
        .route("/api/maps/hosted/preflight", get(maps_hosted::maps_hosted_preflight_handler))
        .route("/api/maps/jobs", post(maps_jobs::maps_job_create_handler))
        .route(
            "/api/maps/jobs/{id}",
            get(maps_jobs::maps_job_get_handler).delete(maps_jobs::maps_job_delete_handler),
        )
        .route("/api/maps/fits", post(maps_api::maps_fits_handler))
        .route("/api/maps/export", post(maps_api::maps_export_handler))
        .route(
            "/api/maps/panel-grid",
            post(maps_api::maps_panel_grid_handler),
        )
        // 3D Volume Voxelization, Multilevel & Local Viz Streaming
        .route(
            "/api/volume",
            get(routes_volume::volume_get_handler).post(routes_volume::volume_post_handler),
        )
        .route(
            "/api/volume/voxelize",
            post(routes_volume::volume_voxelize_handler),
        )
        .route(
            "/api/volume/compare",
            post(routes_volume::volume_compare_handler),
        )
        .route(
            "/api/volume/multilevel",
            get(routes_volume::volume_multilevel_get_handler)
                .post(routes_volume::volume_multilevel_post_handler),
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
        .route(
            "/api/local-viz/superres",
            post(routes_volume::local_viz_superres_handler),
        )
        .route(
            "/api/local-viz/clipmap",
            post(routes_volume::local_viz_clipmap_handler),
        )
        .route(
            "/api/hybrid-zoom/{dataset}/meta",
            get(hybrid_zoom::meta_handler),
        )
        .route(
            "/api/hybrid-zoom/{dataset}/brick",
            post(hybrid_zoom::brick_handler),
        )
        // Remote SSH HPC Cluster & Jupyter Notebook Bridge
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
        // Opt-In Local Terminal & Interactive Science Terminal Workbench (Phase B / Phase C1)
        .route(
            "/api/terminal/status",
            get(terminal_api::terminal_status_handler),
        )
        .route(
            "/api/terminal/exec",
            post(terminal_api::terminal_exec_handler),
        )
        .route(
            "/api/terminal/sessions",
            get(terminal_api::list_sessions_handler).post(terminal_api::create_session_handler),
        )
        .route(
            "/api/terminal/sessions/{id}",
            delete(terminal_api::delete_session_handler),
        )
        .route(
            "/api/terminal/sessions/{id}/exec",
            post(terminal_api::session_exec_handler),
        )
        .route(
            "/api/terminal/sessions/{id}/output",
            get(terminal_api::session_output_handler),
        )
        .route(
            "/api/terminal/sessions/{id}/stream",
            get(terminal_api::session_stream_handler),
        )
        .route(
            "/api/terminal/sessions/{id}/interrupt",
            post(terminal_api::session_interrupt_handler),
        )
        .route(
            "/api/terminal/sessions/{id}/cancel",
            post(terminal_api::session_cancel_handler),
        )
        .route(
            "/api/terminal/sessions/{id}/clear",
            post(terminal_api::session_clear_handler),
        )
        .route("/api/terminal/pty", get(pty_api::pty_ws_handler))
        // Toolkits: Bagpipes Dual-Engine Spectro-Photometric Galaxy Studio
        .route("/api/toolkits/bagpipes/run", post(bagpipes_run_handler))
        .route(
            "/api/toolkits/bagpipes/status",
            get(bagpipes_status_handler),
        )
        .route(
            "/api/toolkits/bagpipes/upstream",
            post(bagpipes_upstream_handler),
        )
        // PyNeb Nebular Diagnostics & Ionic Abundance Studio (Dual-Engine)
        .route(
            "/api/toolkits/pyneb/status",
            get(pyneb_toolkit_api::pyneb_toolkit_status_handler),
        )
        .route(
            "/api/toolkits/pyneb/run",
            post(pyneb_toolkit_api::pyneb_toolkit_run_handler),
        )
        // Scientific Toolkits
        .route(
            "/api/toolkits/ppxf/run",
            post(ppxf_toolkit_api::ppxf_toolkit_run_handler),
        )
        .route(
            "/api/toolkits/ppxf/status",
            get(ppxf_toolkit_api::ppxf_toolkit_status_handler),
        )
        // Athena++ / PLUTO Grid MHD Simulation Studio (Stone+20, Mignone+07)
        .route(
            "/api/toolkits/athena/run",
            post(athena_toolkit_api::athena_run_handler),
        )
        .route(
            "/api/toolkits/athena/status",
            get(athena_toolkit_api::athena_status_handler),
        )
        .route(
            "/api/toolkits/athena/upstream",
            post(athena_toolkit_api::athena_upstream_handler),
        )
        // Prospector Dual-Engine SED Studio (Johnson et al. 2021)
        .route("/api/toolkits/prospector/run", post(prospector_run_handler))
        .route(
            "/api/toolkits/prospector/bridge",
            get(prospector_bridge_handler),
        )
        .route(
            "/api/toolkits/prospector/status",
            get(prospector_bridge_handler),
        )
        .route(
            "/api/toolkits/prospector/upstream",
            post(prospector_upstream_handler),
        )
        // RADEX / DESPOTIC Non-LTE Molecular Line RT Studio (van der Tak+07, Krumholz 2014)
        .route(
            "/api/toolkits/radex/run",
            post(radex_toolkit_api::radex_run_handler),
        )
        .route(
            "/api/toolkits/radex/status",
            get(radex_toolkit_api::radex_status_handler),
        )
        .route(
            "/api/toolkits/radex/upload",
            post(radex_toolkit_api::radex_upload_handler),
        )
        // External Astronomy Toolkits: PHOEBE Eclipsing Binary Studio
        .route(
            "/api/toolkits/phoebe/status",
            get(phoebe_toolkit_api::phoebe_status_handler),
        )
        .route(
            "/api/toolkits/phoebe/run",
            post(phoebe_toolkit_api::phoebe_run_handler),
        )
        .route(
            "/api/toolkits/phoebe/upload",
            post(phoebe_toolkit_api::phoebe_upload_handler),
        )
        // SKIRT / RADMC-3D 3D Dust Radiative Transfer Studio
        .route("/api/toolkits/skirt/run", post(skirt_toolkit_run_handler))
        .route(
            "/api/toolkits/skirt/engines",
            get(skirt_toolkit_engines_handler),
        )
        .route(
            "/api/toolkits/skirt/status",
            get(skirt_toolkit_engines_handler),
        )
        // VPFIT / VoigtFit Multi-Component Absorber Studio
        .route("/api/toolkits/vpfit/run", post(vpfit_toolkit_run_handler))
        .route("/api/toolkits/vpfit/bridge", get(vpfit_toolkit_bridge_handler))
        .route("/api/toolkits/vpfit/status", get(vpfit_toolkit_bridge_handler))
        // Wave 32 Scientific Toolkits: GALFIT / statmorph 2D Morphology Studio
        .route(
            "/api/toolkits/galfit/run",
            post(galfit_toolkit_api::galfit_toolkit_run_handler),
        )
        .route(
            "/api/toolkits/galfit/upstream",
            post(galfit_toolkit_api::galfit_upstream_handler),
        )
        .route(
            "/api/toolkits/galfit/status",
            get(galfit_toolkit_status_handler),
        )
        // External Astronomy Toolkits: yt / Trident / SALSA Multi-Code Studio
        .route(
            "/api/toolkits/trident-yt/status",
            get(trident_yt_api::trident_yt_status_handler),
        )
        .route(
            "/api/toolkits/trident-yt/run",
            post(trident_yt_api::trident_yt_run_handler),
        )
        .route(
            "/api/toolkits/trident-yt/upstream",
            post(trident_yt_api::trident_yt_upstream_handler),
        )
        // Phase B1: Full Native yt Workbench GUI
        .route(
            "/api/yt-workbench/status",
            get(yt_workbench_api::yt_workbench_status_handler),
        )
        .route(
            "/api/yt-workbench/browse",
            get(yt_workbench_api::yt_workbench_browse_handler),
        )
        .route(
            "/api/yt-workbench/load",
            post(yt_workbench_api::yt_workbench_load_handler),
        )
        .route(
            "/api/yt-workbench/execute",
            post(yt_workbench_api::yt_workbench_execute_handler),
        )
        // External Astronomy Toolkits: SWIFT / swiftsimio Cosmological SPH Studio
        .route(
            "/api/toolkits/swift/status",
            get(swift_toolkit_api::swift_toolkit_status_handler),
        )
        .route(
            "/api/toolkits/swift/run",
            post(swift_toolkit_api::swift_toolkit_run_handler),
        )
        .route(
            "/api/toolkits/swift/upstream",
            post(swift_toolkit_api::swift_upstream_handler),
        )
        // MESA 1D Stellar Evolution & Kippenhahn Studio (Paxton+11/19)
        .route(
            "/api/toolkits/mesa/status",
            get(mesa_toolkit_api::mesa_status_handler),
        )
        .route(
            "/api/toolkits/mesa/run",
            post(mesa_toolkit_api::mesa_run_handler),
        )
        .route(
            "/api/toolkits/mesa/upload",
            post(mesa_toolkit_api::mesa_upload_handler),
        )
        // External Astronomy Toolkits: halotools / halomod HOD & Galaxy-Halo Clustering Studio
        .route(
            "/api/toolkits/halotools/status",
            get(halotools_toolkit_api::halotools_status_handler),
        )
        .route(
            "/api/toolkits/halotools/run",
            post(halotools_toolkit_api::halotools_run_handler),
        )
        .route(
            "/api/toolkits/halotools/upstream",
            post(cosmo_igm_upstream::halotools_upstream_handler),
        )
        // External Astronomy Toolkits: halox Differentiable HMF, Bias & Sensitivity Studio (fkeruzore/halox)
        .route(
            "/api/toolkits/halox/status",
            get(halox_toolkit_api::halox_status_handler),
        )
        .route(
            "/api/toolkits/halox/run",
            post(halox_toolkit_api::halox_run_handler),
        )
        // External Astronomy Toolkits: DSPS / Diffstar Differentiable SPS & SFH Studio (ArgonneCPAC/dsps)
        .route(
            "/api/toolkits/dsps/status",
            get(dsps_toolkit_api::dsps_status_handler),
        )
        .route(
            "/api/toolkits/dsps/run",
            post(dsps_toolkit_api::dsps_run_handler),
        )
        // External Astronomy Toolkits: Powderday / Firefly 3D Dust-RT & Full-Spectrum Inversion Studio
        .route(
            "/api/toolkits/powderday/status",
            get(powderday_toolkit_api::powderday_status_handler),
        )
        .route(
            "/api/toolkits/powderday/run",
            post(powderday_toolkit_api::powderday_run_handler),
        )
        // External Astronomy Toolkits: grizli JWST/HST Slitless Grism Studio (gbrammer/grizli)
        .route(
            "/api/toolkits/grizli/status",
            get(grizli_toolkit_api::grizli_status_handler),
        )
        .route(
            "/api/toolkits/grizli/run",
            post(grizli_toolkit_api::grizli_run_handler),
        )
        // External Astronomy Toolkits: galpy / gala Galactic Potential & Action-Angle Studio
        .route(
            "/api/toolkits/galpy-gala/status",
            get(galpy_toolkit_api::galpy_status_handler),
        )
        .route(
            "/api/toolkits/galpy-gala/run",
            post(galpy_toolkit_api::galpy_run_handler),
        )
        // Dual-Engine rbcodes CGM Absorption-Line Spectroscopy Toolkit (rongmon/rbcodes)
        .route(
            "/api/toolkits/rbcodes/status",
            get(rbcodes_toolkit_api::rbcodes_status_handler),
        )
        .route(
            "/api/toolkits/rbcodes/run",
            post(rbcodes_toolkit_api::rbcodes_run_handler),
        )
        // Phase B2: Real Upstream Absorption Spectroscopy Pipeline Wrapper
        .route(
            "/api/upstream-spec/status",
            get(upstream_spec_api::upstream_spec_status_handler),
        )
        .route(
            "/api/upstream-spec/load-spectrum",
            post(upstream_spec_api::upstream_spec_load_spectrum_handler),
        )
        .route(
            "/api/upstream-spec/run-step",
            post(upstream_spec_api::upstream_spec_run_step_handler),
        )
        // External Astronomy Toolkits: galax (GalacticDynamics/galax) Differentiable Galactic Dynamics
        .route(
            "/api/toolkits/galax/status",
            get(galax_toolkit_api::galax_status_handler),
        )
        .route(
            "/api/toolkits/galax/run",
            post(galax_toolkit_api::galax_run_handler),
        )
        // External Astronomy Toolkits: PIANISTpy Anisotropic Phase-Space Halo & N-Body IC Studio
        .route(
            "/api/toolkits/pianistpy/status",
            get(pianistpy_toolkit_api::pianistpy_status_handler),
        )
        .route(
            "/api/toolkits/pianistpy/run",
            post(pianistpy_toolkit_api::pianistpy_run_handler),
        )
        // External Astronomy Toolkits: Agama Action-Angle & Self-Consistent Galaxy Studio
        .route(
            "/api/toolkits/agama/status",
            get(agama_toolkit_api::agama_status_handler),
        )
        .route(
            "/api/toolkits/agama/run",
            post(agama_toolkit_api::agama_run_handler),
        )
        // GIZMO / FIRE-2 Feedback & Outflow Analysis Studio (Hopkins 2015, Wetzel+23)
        .route(
            "/api/toolkits/gizmo-fire/status",
            get(gizmo_fire_toolkit_api::gizmo_fire_status_handler),
        )
        .route(
            "/api/toolkits/gizmo-fire/run",
            post(gizmo_fire_toolkit_api::gizmo_fire_run_handler),
        )
        .route(
            "/api/toolkits/gizmo-fire/upstream",
            post(gizmo_fire_toolkit_api::gizmo_fire_upstream_handler),
        )
        // Dual-Engine msaexp JWST NIRSpec MSA Spectroscopy & Redshift Studio (Brammer 2022)
        .route(
            "/api/toolkits/msaexp/status",
            get(msaexp_toolkit_api::msaexp_status_handler),
        )
        .route(
            "/api/toolkits/msaexp/run",
            post(msaexp_toolkit_api::msaexp_run_handler),
        )
        // Dual-Engine linetools UV/Optical CGM Absorption Line Studio (Prochaska+17, Morton 03, Cashman+17)
        .route(
            "/api/toolkits/linetools/status",
            get(linetools_toolkit_api::linetools_status_handler),
        )
        .route(
            "/api/toolkits/linetools/run",
            post(linetools_toolkit_api::linetools_run_handler),
        )
        // Dual-Engine SMART Bayesian MCMC Radiative-Transfer SED Fitter (Varnava & Efstathiou 2024)
        .route(
            "/api/toolkits/smart/status",
            get(smart_toolkit_api::smart_status_handler),
        )
        .route(
            "/api/toolkits/smart/run",
            post(smart_toolkit_api::smart_run_handler),
        )
        // Dual-Engine GalaPy Panchromatic UV-to-Radio SED & Dust Attenuation Studio (Ronconi+24, Charlot & Fall 00)
        .route(
            "/api/toolkits/galapy/status",
            get(galapy_toolkit_api::galapy_status_handler),
        )
        .route(
            "/api/toolkits/galapy/run",
            post(galapy_toolkit_api::galapy_run_handler),
        )
        // VoigtFit QSO / CGM / DLA Multi-Component Absorber Fitter (Krogager 2018)
        .route(
            "/api/toolkits/voigtfit/status",
            get(voigtfit_toolkit_api::voigtfit_status_handler),
        )
        .route(
            "/api/toolkits/voigtfit/run",
            post(voigtfit_toolkit_api::voigtfit_run_handler),
        )
        .route(
            "/api/toolkits/voigtfit/upstream",
            post(voigtfit_toolkit_api::voigtfit_upstream_handler),
        )
        // Dual-Engine RASCAS / COLT Cosmological Resonant-Line MCRT & Mock MUSE/KCWI IFU Studio
        .route(
            "/api/toolkits/rascas/status",
            get(rascas_toolkit_api::rascas_status_handler),
        )
        .route(
            "/api/toolkits/rascas/run",
            post(rascas_toolkit_api::rascas_run_handler),
        )
        // Dual-Engine THOR Voronoi Monte Carlo Radiative Transfer Studio (Byrohl & Nelson 2023)
        .route(
            "/api/toolkits/thor/status",
            get(thor_toolkit_api::thor_status_handler),
        )
        .route(
            "/api/toolkits/thor/run",
            post(thor_toolkit_api::thor_run_handler),
        )
        // pyigm IGM/CGM H I CDDF, Incidence, Covering Fraction & Mean Free Path Studio
        .route(
            "/api/toolkits/pyigm/status",
            get(pyigm_toolkit_api::pyigm_status_handler),
        )
        .route(
            "/api/toolkits/pyigm/run",
            post(pyigm_toolkit_api::pyigm_run_handler),
        )
        .route(
            "/api/toolkits/pyigm/upstream",
            post(cosmo_igm_upstream::pyigm_upstream_handler),
        )
        // Phase A2: Universal Async Upstream Job Runner, Local Data Browser & Live Python Introspector
        .route("/api/upstream/run", post(upstream_runner::upstream_run_handler))
        .route("/api/upstream/jobs", get(upstream_runner::upstream_jobs_list_handler))
        .route(
            "/api/upstream/jobs/{id}",
            get(upstream_runner::upstream_job_get_handler),
        )
        .route(
            "/api/upstream/jobs/{id}/cancel",
            post(upstream_runner::upstream_job_cancel_handler),
        )
        .route(
            "/api/upstream/jobs/{id}/artifacts/{filename}",
            get(upstream_runner::upstream_job_artifact_handler),
        )
        .route(
            "/api/upstream/inspect",
            get(upstream_runner::upstream_inspect_handler),
        )
        .route(
            "/api/upstream/browse",
            get(upstream_runner::upstream_browse_handler),
        )
        // Shared lab framework: manifest-driven toolkits run their upstream package as jobs
        .route("/api/labs", get(labs_api::labs_list_handler))
        .route("/api/labs/run", post(labs_api::lab_run_handler))
        .route("/api/labs/jobs", get(labs_api::lab_jobs_list_handler))
        .route("/api/labs/jobs/{id}", get(labs_api::lab_job_get_handler))
        .route("/api/labs/jobs/{id}/cancel", post(labs_api::lab_job_cancel_handler))
        .route("/api/labs/jobs/{id}/log", get(labs_api::lab_job_log_handler))
        .route("/api/labs/jobs/{id}/export", get(labs_api::lab_job_export_handler))
        .route("/api/labs/jobs/{id}/files/{*path}", get(labs_api::lab_job_file_handler))
        .route("/api/labs/sessions", get(labs_api::lab_sessions_list_handler))
        .route(
            "/api/labs/sessions/{sid}",
            get(labs_api::lab_session_get_handler).put(labs_api::lab_session_put_handler),
        )
        .route(
            "/api/labs/sessions/{sid}/inputs/{slot}",
            post(labs_api::lab_upload_handler)
                .layer(axum::extract::DefaultBodyLimit::max(labs_api::MAX_UPLOAD_BYTES as usize)),
        )
        .route("/api/labs/{id}", get(labs_api::lab_get_handler))
        // Phase B3: Real Upstream Photoionization, Radiative Transfer & Nebular Pipeline Wrapper
        .route(
            "/api/upstream-rt/status",
            get(upstream_rt_api::upstream_rt_status_handler),
        )
        .route(
            "/api/upstream-rt/generate-deck",
            post(upstream_rt_api::upstream_rt_generate_deck_handler),
        )
        .route(
            "/api/upstream-rt/upload-input",
            post(upstream_rt_api::upstream_rt_upload_input_handler),
        )
        .route(
            "/api/upstream-rt/run",
            post(upstream_rt_api::upstream_rt_run_handler),
        )
        // Phase B4: Real Upstream Galactic Dynamics & Dark Matter Halo Workbench Wrapper
        .route(
            "/api/upstream-dynamics/status",
            get(upstream_dynamics_api::status_handler),
        )
        .route(
            "/api/upstream-dynamics/load-ic",
            post(upstream_dynamics_api::load_ic_handler),
        )
        .route(
            "/api/upstream-dynamics/upload-ic",
            post(upstream_dynamics_api::upload_ic_handler)
                .layer(axum::extract::DefaultBodyLimit::max(5 * 1024 * 1024)),
        )
        .route(
            "/api/upstream-dynamics/run",
            post(upstream_dynamics_api::run_handler),
        )
        // Phase B5: Upstream JWST Spectroscopy, Broadband SED & Cosmology Workbench Wrapper
        .route(
            "/api/upstream-sed/status",
            get(upstream_sed_api::upstream_sed_status_handler),
        )
        .route(
            "/api/upstream-sed/load-photometry",
            post(upstream_sed_api::upstream_sed_load_photometry_handler),
        )
        .route(
            "/api/upstream-sed/run",
            post(upstream_sed_api::upstream_sed_run_handler),
        )
        // Broadband SED Bayesian MCMC Fitter Lab
        .route("/api/sed-fitter/run", post(sed_fitter_api::sed_fitter_run_handler))
        .route(
            "/api/sed-fitter/presets",
            get(sed_fitter_api::sed_fitter_presets_handler),
        )
        // Hugging Face Disk-Cached Proxy, Hosted Sightlines, Portals & WebSockets
        .route("/api/hf-cache", get(routes_hosted::hf_cache_query_handler))
        .route("/api/hf/{*path}", get(routes_hosted::hf_proxy_handler))
        .route("/api/hosted/catalog", get(routes_hosted::hosted_catalog_handler))
        .route("/api/hosted/spectrum", get(routes_hosted::hosted_spectrum_handler))
        .route(
            "/api/hosted/raycast",
            post(hosted_raycast::hosted_raycast_handler),
        )
        // Observational Spectrum Archive Fetcher (SSRF-safe allowlisted MAST/ESO/KOA/SDSS)
        .route(
            "/api/obs-archive/catalog",
            get(obs_archive_api::obs_archive_catalog_handler),
        )
        .route(
            "/api/obs-archive/fetch",
            post(obs_archive_api::obs_archive_fetch_handler),
        )
        .route("/portals/{*path}", get(routes_hosted::portals_asset_handler))
        .route(
            "/api/jwst-nebular/presets",
            get(jwst_nebular_api::presets_handler),
        )
        .route(
            "/api/jwst-nebular/analyze",
            post(jwst_nebular_api::analyze_handler),
        )
        .route("/ws/telemetry", get(routes_system::ws_telemetry_handler))
        .route("/ws/live", get(live_rpc::ws_live_handler))
        // EAZY Photo-z & SExtractor/SEP Source Extraction Studio
        .route(
            "/api/toolkits/eazy-sextractor/run",
            post(eazy_sextractor_run_handler),
        )
        .route(
            "/api/toolkits/eazy-sextractor/engines",
            get(eazy_sextractor_engines_handler),
        )
        .route(
            "/api/toolkits/eazy-sextractor/status",
            get(eazy_sextractor_engines_handler),
        )
        // CIGALE UV-to-Radio Energy-Balance SED Studio (Dual-Engine)
        .route("/api/toolkits/cigale/run", post(cigale_toolkit_run_handler))
        .route("/api/toolkits/cigale/status", get(cigale_toolkit_status_handler))
        .route(
            "/api/toolkits/cigale/upstream",
            post(cosmo_igm_upstream::cigale_upstream_handler),
        )
        // Enzo / Grackle Cosmological AMR & Primordial Cooling Studio (Dual-Engine)
        .route(
            "/api/toolkits/enzo-grackle/run",
            post(enzo_grackle_api::enzo_grackle_run_handler),
        )
        .route(
            "/api/toolkits/enzo-grackle/status",
            get(enzo_grackle_api::enzo_grackle_status_handler),
        )
        .route(
            "/api/toolkits/enzo-grackle/upstream",
            post(enzo_grackle_api::enzo_grackle_upstream_handler),
        )
        // RAMSES / Pymses AMR Octree Hydrodynamics Studio (Dual-Engine)
        .route(
            "/api/toolkits/ramses/run",
            post(ramses_toolkit_api::ramses_toolkit_run_handler),
        )
        .route(
            "/api/toolkits/ramses/status",
            get(ramses_toolkit_api::ramses_toolkit_status_handler),
        )
        .route(
            "/api/toolkits/ramses/upstream",
            post(ramses_toolkit_api::ramses_toolkit_upstream_handler),
        )
        // CAMB / CLASS Boltzmann Cosmology Studio (Dual-Engine)
        .route(
            "/api/toolkits/camb-class/run",
            post(camb_class_toolkit_api::camb_class_toolkit_run_handler),
        )
        .route(
            "/api/toolkits/camb-class/status",
            get(camb_class_toolkit_api::camb_class_toolkit_status_handler),
        )
        .route(
            "/api/toolkits/camb-class/upstream",
            post(cosmo_igm_upstream::camb_class_upstream_handler),
        )
        // lenstronomy Strong Gravitational Lensing Studio (Upstream + Analytical Preview)
        .route(
            "/api/toolkits/lenstronomy/run",
            post(lenstronomy_toolkit_api::lenstronomy_toolkit_run_handler),
        )
        .route(
            "/api/toolkits/lenstronomy/status",
            get(lenstronomy_toolkit_api::lenstronomy_toolkit_status_handler),
        )
        .route(
            "/api/toolkits/lenstronomy/upload",
            post(lenstronomy_toolkit_api::lenstronomy_toolkit_upload_handler),
        )
        // AREPO / SubLink Moving-Mesh Voronoi & Merger-Tree Studio (Dual-Engine)
        .route(
            "/api/toolkits/arepo-sublink/run",
            post(arepo_sublink_toolkit_api::arepo_sublink_run_handler),
        )
        .route(
            "/api/toolkits/arepo-sublink/status",
            get(arepo_sublink_toolkit_api::arepo_sublink_status_handler),
        )
        .route(
            "/api/toolkits/arepo-sublink/upstream",
            post(arepo_sublink_toolkit_api::arepo_sublink_upstream_handler),
        )
        // XSPEC / Sherpa X-Ray Spectral Fitting Studio (Dual-Engine)
        .route("/api/toolkits/xspec/run", post(xspec_toolkit_run_handler))
        .route("/api/toolkits/xspec/status", get(xspec_toolkit_status_handler))
        // emcee / dynesty Bayesian MCMC & Nested Sampling Studio (Dual-Engine)
        .route(
            "/api/toolkits/emcee-dynesty/run",
            post(emcee_dynesty_api::emcee_dynesty_run_handler),
        )
        .route(
            "/api/toolkits/emcee-dynesty/status",
            get(emcee_dynesty_api::emcee_dynesty_status_handler),
        )
        .route(
            "/api/mcmc-sim/inspect-upload",
            post(emcee_dynesty_api::mcmc_sim_inspect_upload_handler),
        )
        .route(
            "/api/mcmc-sim/upstream-run",
            post(emcee_dynesty_api::mcmc_sim_upstream_run_handler),
        )
        .route(
            "/api/wave3d/inspect-upload",
            post(wave3d_realtools_api::wave3d_inspect_upload_handler),
        )
        .route(
            "/api/wave3d/upstream-run",
            post(wave3d_realtools_api::wave3d_upstream_run_handler),
        )
        .route("/api/camels/analyze", post(camels_api::camels_analyze_handler))
        .route("/api/camels/export", post(camels_api::camels_export_handler))
        // The DREAMS Project & Mass-Varied Suite (arXiv:2612.02576)
        .route("/api/dreams/catalog", get(dreams_api::dreams_catalog_handler))
        .route(
            "/api/dreams/globus-plan",
            post(dreams_api::dreams_globus_plan_handler),
        )
        .route(
            "/api/dreams/scaling-reconstruct",
            post(dreams_api::dreams_scaling_reconstruct_handler),
        );

    let guard_state = (state.clone(), Arc::clone(&extra_origins_arc));
    let cors_state = state.clone();
    let auth_state = state.clone();
    let timeout_state = state.clone();
    let rate_limit_state = state.clone();
    let api = routes_labs::mount_science_lab_routes(core_routes, state.fits_2d_export_sem.clone())
        .layer(axum::middleware::from_fn_with_state(
            state.clone(),
            toolkit_engine_used_middleware,
        ))
        .layer(axum::middleware::from_fn(toolkit_guard::retryable_marker_middleware))
        .layer(axum::middleware::from_fn(
            toolkit_guard::toolkit_input_guard_middleware,
        ))
        .layer(axum::middleware::from_fn_with_state(
            state.clone(),
            status_cache::status_probe_cache_middleware,
        ))
        // Outside the status cache: the engine block follows the saved backend mode now, not 60 s ago.
        .layer(axum::middleware::from_fn_with_state(
            state.clone(),
            toolkit_guard::toolkit_status_engine_middleware,
        ))
        .layer(axum::middleware::from_fn_with_state(
            state.clone(),
            remote_ssh::remote_tunnel_proxy_middleware,
        ))
        .layer(axum::middleware::from_fn_with_state(
            state.clone(),
            perf_api::latency_tracking_middleware,
        ))
        .with_state(state);

    let router = if let Some(ui_dir) = ui_dir.filter(|dir| dir.exists()) {
        let index_html = ui_dir.join("index.html");
        let static_service = ServeDir::new(&ui_dir).not_found_service(ServeFile::new(index_html));
        let static_router = Router::new()
            .fallback_service(static_service)
            .layer(axum::middleware::from_fn(static_ui_cache_headers_middleware))
            .layer(axum::middleware::from_fn(
                reject_unmatched_api_ws_fallback_middleware,
            ));
        api.fallback_service(static_router)
    } else {
        api
    };

    let exposed_headers = [
        axum::http::header::CACHE_CONTROL,
        axum::http::header::CONTENT_DISPOSITION,
        axum::http::header::CONTENT_LENGTH,
        axum::http::header::CONTENT_TYPE,
        axum::http::header::ETAG,
        axum::http::HeaderName::from_static("x-cgs-active-cells"),
        axum::http::HeaderName::from_static("x-cgs-box-size-kpc"),
        axum::http::HeaderName::from_static("x-cgs-cache"),
        axum::http::HeaderName::from_static("x-cgs-cells-in-frustum"),
        axum::http::HeaderName::from_static("x-cgs-center-kpc"),
        axum::http::HeaderName::from_static("x-cgs-channels"),
        axum::http::HeaderName::from_static("x-cgs-columnar-batches"),
        axum::http::HeaderName::from_static("x-cgs-columnar-cols"),
        axum::http::HeaderName::from_static("x-cgs-columnar-rows"),
        axum::http::HeaderName::from_static("x-cgs-compare-mode"),
        axum::http::HeaderName::from_static("x-cgs-compute-target"),
        axum::http::HeaderName::from_static("x-cgs-delta-max"),
        axum::http::HeaderName::from_static("x-cgs-delta-min"),
        axum::http::HeaderName::from_static("x-cgs-deposition"),
        axum::http::HeaderName::from_static("x-cgs-derived-cache"),
        axum::http::HeaderName::from_static("x-cgs-dim"),
        axum::http::HeaderName::from_static("x-cgs-dtype"),
        axum::http::HeaderName::from_static("x-cgs-elapsed-ms"),
        axum::http::HeaderName::from_static("x-cgs-field"),
        axum::http::HeaderName::from_static("x-cgs-fits-blocks"),
        axum::http::HeaderName::from_static("x-cgs-fits-shape"),
        axum::http::HeaderName::from_static("x-cgs-format"),
        axum::http::HeaderName::from_static("x-cgs-half-size-kpc"),
        axum::http::HeaderName::from_static("x-cgs-half-widths-kpc"),
        axum::http::HeaderName::from_static("x-cgs-height"),
        axum::http::HeaderName::from_static("x-cgs-hi"),
        axum::http::HeaderName::from_static("x-cgs-hi-source"),
        axum::http::HeaderName::from_static("x-cgs-cold-phase"),
        axum::http::HeaderName::from_static("x-cgs-sfr-estimate"),
        axum::http::HeaderName::from_static("x-cgs-eps-ref"),
        axum::http::HeaderName::from_static("x-cgs-ionization-model"),
        axum::http::HeaderName::from_static("x-cgs-level-ranges"),
        axum::http::HeaderName::from_static("x-cgs-levels"),
        axum::http::HeaderName::from_static("x-cgs-line-id"),
        axum::http::HeaderName::from_static("x-cgs-lo"),
        axum::http::HeaderName::from_static("x-cgs-max"),
        axum::http::HeaderName::from_static("x-cgs-min"),
        axum::http::HeaderName::from_static("x-cgs-non-empty-voxels"),
        axum::http::HeaderName::from_static("x-cgs-object-id"),
        axum::http::HeaderName::from_static("x-cgs-pack-dims"),
        axum::http::HeaderName::from_static("x-cgs-pack-dtype"),
        axum::http::HeaderName::from_static("x-cgs-pack-lookup-us"),
        axum::http::HeaderName::from_static("x-cgs-package-files"),
        axum::http::HeaderName::from_static("x-cgs-package-rows"),
        axum::http::HeaderName::from_static("x-cgs-portal-source"),
        axum::http::HeaderName::from_static("x-cgs-precompressed"),
        axum::http::HeaderName::from_static("x-cgs-proxied"),
        axum::http::HeaderName::from_static("x-cgs-quantization"),
        axum::http::HeaderName::from_static("x-cgs-resolution"),
        axum::http::HeaderName::from_static("x-cgs-same-units"),
        axum::http::HeaderName::from_static("x-cgs-sb-max"),
        axum::http::HeaderName::from_static("x-cgs-sb-min"),
        axum::http::HeaderName::from_static("x-cgs-scale"),
        axum::http::HeaderName::from_static("x-cgs-seq"),
        axum::http::HeaderName::from_static("x-cgs-sigma-mad"),
        axum::http::HeaderName::from_static("x-cgs-sigma-max"),
        axum::http::HeaderName::from_static("x-cgs-sigma-min"),
        axum::http::HeaderName::from_static("x-cgs-source"),
        axum::http::HeaderName::from_static("x-cgs-splat-fraction"),
        axum::http::HeaderName::from_static("x-cgs-splat-returned"),
        axum::http::HeaderName::from_static("x-cgs-splat-start"),
        axum::http::HeaderName::from_static("x-cgs-splat-total"),
        axum::http::HeaderName::from_static("x-cgs-stretch"),
        axum::http::HeaderName::from_static("x-cgs-stride"),
        axum::http::HeaderName::from_static("x-cgs-units"),
        axum::http::HeaderName::from_static("x-cgs-uvb-warning"),
        axum::http::HeaderName::from_static("x-cgs-voxel-size-kpc"),
        axum::http::HeaderName::from_static("x-cgs-voxel-size-pc"),
        axum::http::HeaderName::from_static("x-cgs-vram-bytes"),
        axum::http::HeaderName::from_static("x-cgs-width"),
        axum::http::HeaderName::from_static("x-cgs-z1"),
        axum::http::HeaderName::from_static("x-cgs-z2"),
    ];
    let cors = CorsLayer::new()
        .allow_origin(AllowOrigin::predicate(
            move |origin: &HeaderValue, _parts: &axum::http::request::Parts| {
                let loopback =
                    jupyter_bridge::is_loopback_bind_addr(&cors_state.notebook.bind_addr());
                let allow_loopback_origins = loopback || cors_state.allow_localhost_cors_remote;
                origin.to_str().is_ok_and(|o| {
                    is_cors_origin_allowed_for_bind(o, &extra_origins_arc, allow_loopback_origins)
                })
            },
        ))
        .allow_methods(AllowMethods::list([
            axum::http::Method::GET,
            axum::http::Method::POST,
            axum::http::Method::PUT,
            axum::http::Method::PATCH,
            axum::http::Method::DELETE,
            axum::http::Method::HEAD,
            axum::http::Method::OPTIONS,
        ]))
        .allow_headers(AllowHeaders::mirror_request())
        .expose_headers(ExposeHeaders::list(exposed_headers))
        .allow_credentials(true);

    // Layer order (innermost -> outermost):
    //   auth_token_middleware -> normalize_api_error_response_middleware ->
    //   request_timeout_middleware -> CompressionLayer -> http_rate_limit_middleware ->
    //   CorsLayer -> host_origin_guard
    //
    // Critically:
    // - `auth_token_middleware` wraps BOTH matched routes and `static_router` fallback so
    //   unmatched `/api/*` and `/ws/*` paths never bypass authentication or return `200 index.html`.
    // - `host_origin_guard` sits OUTSIDE `CorsLayer` so preflight `OPTIONS` requests from
    //   disallowed origins or hosts are rejected before CORS processing.
    router
        .layer(axum::middleware::from_fn_with_state(
            auth_state,
            auth_token_middleware,
        ))
        .layer(axum::middleware::from_fn(
            normalize_api_error_response_middleware,
        ))
        .layer(axum::middleware::from_fn_with_state(
            timeout_state,
            request_timeout_middleware,
        ))
        .layer(CompressionLayer::new().compress_when(CgsCompressionPredicate::default()))
        .layer(axum::middleware::from_fn_with_state(
            rate_limit_state,
            http_rate_limit_middleware,
        ))
        .layer(cors)
        .layer(axum::middleware::from_fn_with_state(
            guard_state,
            host_origin_guard,
        ))
}

/// Never allow unmatched `/api/*`, `/ws*`, or `/live*` requests to fall back to the SPA
/// `index.html` (`200 OK`) when `ui_dir` exists; return a clean `404 Not Found` JSON error.
async fn reject_unmatched_api_ws_fallback_middleware(
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    use axum::response::IntoResponse;
    if is_protected_api_or_ws_path(req.uri().path()) {
        return (
            axum::http::StatusCode::NOT_FOUND,
            axum::Json(serde_json::json!({ "error": "Not Found" })),
        )
            .into_response();
    }
    next.run(req).await
}

/// Global configurable HTTP request timeout middleware (skips WebSocket upgrades and long movie encode/download routes).
async fn request_timeout_middleware(
    axum::extract::State(state): axum::extract::State<AppState>,
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    use axum::response::IntoResponse;
    let Some(timeout) = state.http_request_timeout else {
        return next.run(req).await;
    };
    let path = req.uri().path();
    let is_ws = req
        .headers()
        .get(axum::http::header::UPGRADE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.eq_ignore_ascii_case("websocket"))
        || path_matches_segment(path, "/ws")
        || path == "/api/terminal/pty";
    // `POST /api/remote/connect` has its own bounded `QUEUE_TIMEOUT_SECS` (1800s) and
    // explicit cancellation via `POST /api/remote/disconnect`; do not abort it at 300s.
    let is_long_running_connect =
        req.method() == axum::http::Method::POST && path == "/api/remote/connect";
    // Movie encode runs up to FFMPEG_TIMEOUT (1800s) and multi-GB 4K MP4 downloads stream via ReaderStream.
    let is_movie_long_op = path == "/api/movie/finish" || path == "/api/movie/mp4";
    if is_ws || is_long_running_connect || is_movie_long_op {
        return next.run(req).await;
    }
    match tokio::time::timeout(timeout, next.run(req)).await {
        Ok(resp) => resp,
        Err(_) => (
            axum::http::StatusCode::REQUEST_TIMEOUT,
            axum::Json(serde_json::json!({
                "error": format!("Request timed out after {}s", timeout.as_secs())
            })),
        )
            .into_response(),
    }
}

/// Global configurable per-peer HTTP rate-limiting middleware.
async fn http_rate_limit_middleware(
    axum::extract::State(state): axum::extract::State<AppState>,
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    use axum::response::IntoResponse;
    let Some(limiter) = state.http_rate_limit.as_ref() else {
        return next.run(req).await;
    };
    let peer_ip = req
        .extensions()
        .get::<axum::extract::ConnectInfo<std::net::SocketAddr>>()
        .map(|ci| ci.0.ip())
        .unwrap_or(std::net::IpAddr::V4(std::net::Ipv4Addr::LOCALHOST));
    match limiter.check(peer_ip) {
        Ok(()) => next.run(req).await,
        Err(retry_after) => {
            let mut resp = (
                axum::http::StatusCode::TOO_MANY_REQUESTS,
                axum::Json(serde_json::json!({
                    "error": "Too Many Requests: HTTP rate limit exceeded"
                })),
            )
                .into_response();
            if let Ok(val) = HeaderValue::from_str(&retry_after.to_string()) {
                resp.headers_mut().insert(axum::http::header::RETRY_AFTER, val);
            }
            resp
        }
    }
}

/// Sanitize plain-text Axum extractor rejections (e.g. `JsonRejection`, `QueryRejection`,
/// `PathRejection`) so `/api/*` responses never expose internal Rust/serde type names.
fn sanitize_plain_text_api_error(status: axum::http::StatusCode, raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return status
            .canonical_reason()
            .unwrap_or("Request failed")
            .to_string();
    }
    if trimmed.starts_with("Failed to parse the request body as JSON") {
        return "Malformed JSON request body".to_string();
    }
    if trimmed.starts_with("Failed to deserialize the JSON body into the target type") {
        return "Invalid JSON request body: missing or invalid field value".to_string();
    }
    if trimmed.starts_with("Expected request with `Content-Type: application/json`") {
        return "Expected request with Content-Type: application/json".to_string();
    }
    if trimmed.starts_with("Failed to deserialize query string") {
        return "Invalid query parameters".to_string();
    }
    if trimmed.starts_with("Failed to parse path") || trimmed.starts_with("Invalid URL") {
        return "Invalid path parameter".to_string();
    }
    if trimmed.starts_with("Failed to buffer the request body") {
        return "Failed to read request body".to_string();
    }
    if trimmed.contains("cgs_core::")
        || trimmed.contains("cgs_server::")
        || trimmed.contains("expected struct ")
        || trimmed.contains("expected enum ")
        || trimmed.contains("unknown variant `")
        || trimmed.contains("missing field `")
    {
        return status
            .canonical_reason()
            .unwrap_or("Invalid request")
            .to_string();
    }
    if trimmed.len() > 256 {
        trimmed.chars().take(256).collect()
    } else {
        trimmed.to_string()
    }
}

/// Value of `engine_used` for a toolkit `/run` response whose handler did not set one.
///
/// Only the pyneb (`external_pyneb`) and rbcodes (`python_rbcodes_bridge`) handlers can hand a run
/// to the upstream package, and both set `engine_used` themselves; every other `/run` handler
/// computes in `cgs-core` (docs/TOOLKIT_UPSTREAM_MATRIX.md).
pub const TOOLKIT_ENGINE_USED_BUILTIN: &str = "builtin_rust";

/// Request (and "Run Upstream" response) size buffered by `toolkit_engine_used_middleware`: above
/// every route's own limit, so each route still answers an oversized body itself.
const MAX_TOOLKIT_REQUEST_BYTES: usize = 64 * 1024 * 1024;

/// Maximum response body size buffered by `toolkit_engine_used_middleware` (16 MiB).
pub const MAX_TOOLKIT_ENGINE_USED_BODY_BYTES: usize = 16 * 1024 * 1024;

/// Splice `"engine_used":"builtin_rust"` into a 2xx JSON toolkit response using a bounded byte cap.
pub(crate) async fn apply_toolkit_engine_used_with_limit(
    resp: axum::response::Response,
    max_bytes: usize,
) -> axum::response::Response {
    use axum::response::IntoResponse;
    if !resp.status().is_success() {
        return resp;
    }
    let is_json = resp
        .headers()
        .get(axum::http::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|ct| {
            ct.split(';')
                .next()
                .unwrap_or("")
                .trim()
                .eq_ignore_ascii_case("application/json")
        });
    if !is_json {
        return resp;
    }
    if let Some(cl) = resp
        .headers()
        .get(axum::http::header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.trim().parse::<usize>().ok())
    {
        if cl > max_bytes {
            return (
                axum::http::StatusCode::INTERNAL_SERVER_ERROR,
                axum::Json(serde_json::json!({
                    "error": format!(
                        "Toolkit response body ({cl} bytes) exceeds maximum allowed limit ({max_bytes} bytes)"
                    )
                })),
            )
                .into_response();
        }
    }
    let (mut parts, body) = resp.into_parts();
    let bytes = match axum::body::to_bytes(body, max_bytes).await {
        Ok(b) => b,
        Err(e) => {
            return (
                axum::http::StatusCode::INTERNAL_SERVER_ERROR,
                axum::Json(serde_json::json!({
                    "error": format!("Toolkit response read failed (limit {max_bytes} bytes): {e}")
                })),
            )
                .into_response();
        }
    };
    match with_default_engine_used(&bytes) {
        Some(spliced) => {
            parts.headers.remove(axum::http::header::CONTENT_LENGTH);
            axum::response::Response::from_parts(parts, axum::body::Body::from(spliced))
        }
        None => axum::response::Response::from_parts(parts, axum::body::Body::from(bytes)),
    }
}

/// Add `engine_used` and `engine_provenance` to `POST /api/toolkits/<slug>/run` JSON object
/// responses, and make the verified labs try their real upstream package unless the caller chose an
/// engine (`prefer_upstream`, `engine_mode`), so every toolkit run reports what produced the numbers.
async fn toolkit_engine_used_middleware(
    axum::extract::State(state): axum::extract::State<AppState>,
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    let post = req.method() == axum::http::Method::POST;
    let path = req.uri().path().to_string();
    let run_slug = post
        .then(|| {
            path.strip_prefix("/api/")
                .and_then(|rest| rest.strip_prefix("toolkits/"))
                .and_then(|rest| rest.strip_suffix("/run"))
                .filter(|slug| !slug.is_empty() && !slug.contains('/'))
                .map(str::to_string)
        })
        .flatten();
    if run_slug.is_none() && !(post && provenance::is_action_path(&path)) {
        return next.run(req).await;
    }
    let (mut parts, body) = req.into_parts();
    let bytes = match axum::body::to_bytes(body, MAX_TOOLKIT_REQUEST_BYTES).await {
        Ok(b) => b,
        Err(_) => {
            return axum::response::IntoResponse::into_response((
                axum::http::StatusCode::PAYLOAD_TOO_LARGE,
                axum::Json(serde_json::json!({ "error": "Request body too large" })),
            ))
        }
    };
    let Some(slug) = run_slug else {
        let request = serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null);
        let slug = provenance::action_slug(&path, &request);
        let started = std::time::Instant::now();
        let resp = next.run(axum::extract::Request::from_parts(parts, axum::body::Body::from(bytes))).await;
        let Some(slug) = slug else { return resp };
        let ms = started.elapsed().as_millis();
        return splice_json_response(resp, MAX_TOOLKIT_REQUEST_BYTES, |b| provenance::splice_action(b, &slug, ms)).await;
    };
    let bytes = match provenance::with_default_upstream(&slug, &bytes) {
        Some(b) => {
            parts.headers.remove(axum::http::header::CONTENT_LENGTH);
            axum::body::Bytes::from(b)
        }
        None => bytes,
    };
    let choice = toolkit_guard::choose_engine_for(
        &slug,
        toolkit_guard::backend_mode(&state, &slug),
        &serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null),
    );
    let req = axum::extract::Request::from_parts(parts, axum::body::Body::from(bytes));
    let started = std::time::Instant::now();
    let (resp, noted) = provenance::UPSTREAM_REASON
        .scope(std::cell::RefCell::new(None), async {
            let resp = next.run(req).await;
            (resp, provenance::UPSTREAM_REASON.with(|c| c.borrow_mut().take()))
        })
        .await;
    let ms = started.elapsed().as_millis();
    let env_missing = envs::group_for_toolkit(&slug).is_some()
        && state.envs.managed_python_for_toolkit(&slug).is_none();
    let resp = apply_provenance_with_limit(
        resp,
        &slug,
        ms,
        provenance::Extra { noted, env_missing, choice },
        MAX_TOOLKIT_ENGINE_USED_BODY_BYTES,
    )
    .await;
    apply_toolkit_engine_used_with_limit(resp, MAX_TOOLKIT_ENGINE_USED_BODY_BYTES).await
}

/// Rewrite the bytes of a 2xx JSON response (bounded read); `None` from `edit` leaves it as it was.
async fn splice_json_response(
    resp: axum::response::Response,
    max_bytes: usize,
    edit: impl FnOnce(&[u8]) -> Option<Vec<u8>>,
) -> axum::response::Response {
    let is_json = resp.status().is_success()
        && resp
            .headers()
            .get(axum::http::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|ct| ct.trim_start().to_ascii_lowercase().starts_with("application/json"));
    if !is_json {
        return resp;
    }
    let (mut parts, body) = resp.into_parts();
    let Ok(bytes) = axum::body::to_bytes(body, max_bytes).await else {
        return axum::response::IntoResponse::into_response((
            axum::http::StatusCode::INTERNAL_SERVER_ERROR,
            axum::Json(serde_json::json!({ "error": "Toolkit response too large" })),
        ));
    };
    match edit(&bytes) {
        Some(b) => {
            parts.headers.remove(axum::http::header::CONTENT_LENGTH);
            axum::response::Response::from_parts(parts, axum::body::Body::from(b))
        }
        None => axum::response::Response::from_parts(parts, axum::body::Body::from(bytes)),
    }
}

/// Splice the provenance record into a 2xx JSON object response of `/run`.
async fn apply_provenance_with_limit(
    resp: axum::response::Response,
    slug: &str,
    run_ms: u128,
    extra: provenance::Extra,
    max_bytes: usize,
) -> axum::response::Response {
    let mut unmet = None;
    let out = splice_json_response(resp, max_bytes, |b| {
        let strict = extra.choice == toolkit_guard::EngineChoice::RequireUpstream;
        let spliced = provenance::splice(b, slug, run_ms, extra)?;
        if strict {
            unmet = provenance::unmet_upstream(&spliced);
        }
        Some(spliced)
    })
    .await;
    // Upstream was required and the built-in model answered: an error, never a quiet preview.
    match unmet {
        Some(error) => axum::response::IntoResponse::into_response((
            axum::http::StatusCode::SERVICE_UNAVAILABLE,
            axum::Json(serde_json::json!({ "error": error })),
        )),
        None => out,
    }
}

/// Return `body` with `"engine_used":"builtin_rust"` spliced in as the first key when `body` is a
/// JSON object without a top-level `engine_used`; `None` leaves the response untouched. The bytes are
/// spliced rather than re-serialized so floating-point output is not re-rounded.
fn with_default_engine_used(body: &[u8]) -> Option<Vec<u8>> {
    let keys: std::collections::HashMap<String, serde::de::IgnoredAny> =
        serde_json::from_slice(body).ok()?;
    if keys.contains_key("engine_used") {
        return None;
    }
    let open = body.iter().position(|b| !b.is_ascii_whitespace())?;
    let field = format!("\"engine_used\":\"{TOOLKIT_ENGINE_USED_BUILTIN}\"");
    let sep = if keys.is_empty() { "" } else { "," };
    let mut out = Vec::with_capacity(body.len() + field.len() + 1);
    out.extend_from_slice(&body[..=open]);
    out.extend_from_slice(field.as_bytes());
    out.extend_from_slice(sep.as_bytes());
    out.extend_from_slice(&body[open + 1..]);
    Some(out)
}

/// Normalize all `/api/*` 4xx/5xx responses into a consistent `application/json`
/// `{"error": "..."}` envelope (including Axum `Json`/`Query`/`Path` rejections and 404/405).
async fn normalize_api_error_response_middleware(
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    use axum::response::IntoResponse;
    let path = req.uri().path().to_string();
    let is_api = path == "/api" || path.starts_with("/api/");
    let resp = next.run(req).await;
    if !is_api {
        return resp;
    }
    let status = resp.status();
    if !status.is_client_error() && !status.is_server_error() {
        return resp;
    }

    let is_json = resp
        .headers()
        .get(axum::http::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|ct| {
            ct.split(';')
                .next()
                .unwrap_or("")
                .trim()
                .eq_ignore_ascii_case("application/json")
        });

    let (mut parts, body) = resp.into_parts();
    if is_json {
        let Ok(bytes) = axum::body::to_bytes(body, 4 * 1024 * 1024).await else {
            return (
                status,
                axum::Json(serde_json::json!({
                    "error": status.canonical_reason().unwrap_or("Request failed")
                })),
            )
                .into_response();
        };
        if let Ok(serde_json::Value::Object(mut map)) =
            serde_json::from_slice::<serde_json::Value>(&bytes)
        {
            if map.get("error").and_then(|v| v.as_str()).is_some() {
                return axum::response::Response::from_parts(parts, axum::body::Body::from(bytes));
            }
            map.insert(
                "error".to_string(),
                serde_json::Value::String(
                    status
                        .canonical_reason()
                        .unwrap_or("Request failed")
                        .to_string(),
                ),
            );
            parts.headers.remove(axum::http::header::CONTENT_LENGTH);
            let encoded = serde_json::to_vec(&serde_json::Value::Object(map)).unwrap_or_else(|_| {
                format!(
                    "{{\"error\":\"{}\"}}",
                    status.canonical_reason().unwrap_or("Request failed")
                )
                .into_bytes()
            });
            return axum::response::Response::from_parts(parts, axum::body::Body::from(encoded));
        }
        return axum::response::Response::from_parts(parts, axum::body::Body::from(bytes));
    }

    let raw = match axum::body::to_bytes(body, 16 * 1024).await {
        Ok(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
        Err(_) => String::new(),
    };
    let msg = sanitize_plain_text_api_error(status, &raw);
    parts.headers.remove(axum::http::header::CONTENT_LENGTH);
    parts.headers.insert(
        axum::http::header::CONTENT_TYPE,
        HeaderValue::from_static("application/json"),
    );
    let encoded = serde_json::to_vec(&serde_json::json!({ "error": msg })).unwrap_or_else(|_| {
        b"{\"error\":\"Request failed\"}".to_vec()
    });
    axum::response::Response::from_parts(parts, axum::body::Body::from(encoded))
}

/// Custom HTTP compression predicate that skips already-compressed or incompressible binary
/// payloads (`application/octet-stream`, `application/gzip`, `font/woff2`, `audio/*`, `video/*`,
/// or responses carrying `x-cgs-precompressed`), while preserving gzip compression for JSON,
/// HTML, JS, CSS, SVG, CSV, and other compressible responses.
#[derive(Clone, Default)]
pub(crate) struct CgsCompressionPredicate {
    default: DefaultPredicate,
}

impl Predicate for CgsCompressionPredicate {
    fn should_compress<B>(&self, response: &axum::http::Response<B>) -> bool
    where
        B: axum::body::HttpBody,
    {
        if response.headers().contains_key("x-cgs-precompressed") {
            return false;
        }
        if let Some(ct) = response
            .headers()
            .get(axum::http::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
        {
            let mime = ct.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
            if matches!(
                mime.as_str(),
                "application/octet-stream"
                    | "application/gzip"
                    | "application/x-gzip"
                    | "font/woff2"
                    | "font/woff"
            ) || mime.starts_with("audio/")
                || mime.starts_with("video/")
            {
                return false;
            }
        }
        self.default.should_compress(response)
    }
}

/// Default static documentation directory (`docs-site`), falling back to the workspace root
/// when invoked from a crate subdirectory (e.g., `cargo test`).
pub fn default_docs_dir() -> PathBuf {
    let local = PathBuf::from("docs-site");
    if local.is_dir() {
        return local;
    }
    let workspace_docs = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .join("docs-site");
    if workspace_docs.is_dir() {
        return workspace_docs;
    }
    local
}

fn docs_content_type_for_path(path: &std::path::Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("html") | Some("htm") => "text/html; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("js") | Some("mjs") => "application/javascript; charset=utf-8",
        Some("json") => "application/json; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("ico") => "image/x-icon",
        Some("txt") | Some("md") => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn safe_join_docs_rel(base: &std::path::Path, rel: &str) -> Option<PathBuf> {
    if rel.is_empty() || rel.contains('\0') || rel.contains('\\') {
        return None;
    }
    let mut joined = base.to_path_buf();
    for component in std::path::Path::new(rel).components() {
        match component {
            std::path::Component::Normal(seg) => joined.push(seg),
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir
            | std::path::Component::RootDir
            | std::path::Component::Prefix(_) => return None,
        }
    }
    Some(joined)
}

async fn serve_docs_file(
    docs_dir: &std::path::Path,
    rel: &str,
    inject_base_href: bool,
    workbench_available: bool,
) -> axum::response::Response {
    use axum::http::{header, StatusCode};
    use axum::response::IntoResponse;

    let Some(candidate) = safe_join_docs_rel(docs_dir, rel) else {
        return (StatusCode::FORBIDDEN, "Forbidden documentation path").into_response();
    };

    let Ok(canonical_base) = tokio::fs::canonicalize(docs_dir).await else {
        return (StatusCode::NOT_FOUND, "Documentation site not found").into_response();
    };
    let Ok(canonical_target) = tokio::fs::canonicalize(&candidate).await else {
        return (StatusCode::NOT_FOUND, "Documentation asset not found").into_response();
    };

    if !canonical_target.starts_with(&canonical_base) {
        return (StatusCode::FORBIDDEN, "Forbidden documentation path").into_response();
    }

    let final_target = if canonical_target.is_dir() {
        let index_candidate = canonical_target.join("index.html");
        match tokio::fs::canonicalize(&index_candidate).await {
            Ok(idx) if idx.starts_with(&canonical_base) && idx.is_file() => idx,
            _ => return (StatusCode::NOT_FOUND, "Documentation index not found").into_response(),
        }
    } else if canonical_target.is_file() {
        canonical_target
    } else {
        return (StatusCode::NOT_FOUND, "Documentation asset not found").into_response();
    };

    const MAX_DOCS_ASSET_BYTES: u64 = 16 * 1024 * 1024;
    let Ok(meta) = tokio::fs::metadata(&final_target).await else {
        return (StatusCode::NOT_FOUND, "Failed to inspect documentation asset").into_response();
    };
    if meta.len() > MAX_DOCS_ASSET_BYTES {
        return (
            StatusCode::PAYLOAD_TOO_LARGE,
            "Documentation asset exceeds maximum allowed size",
        )
            .into_response();
    }

    let Ok(mut bytes) = tokio::fs::read(&final_target).await else {
        return (StatusCode::NOT_FOUND, "Failed to read documentation asset").into_response();
    };

    let content_type = docs_content_type_for_path(&final_target);
    if content_type.starts_with("text/html") {
        let needs_base = inject_base_href;
        let needs_workbench_meta = !workbench_available;
        if needs_base || needs_workbench_meta {
            if let Ok(html) = String::from_utf8(bytes.clone()) {
                let mut injection = String::new();
                if needs_base && !html.contains("<base ") {
                    injection.push_str("\n  <base href=\"/docs/\">");
                }
                if needs_workbench_meta && !html.contains("cgs-workbench-available") {
                    injection.push_str("\n  <meta name=\"cgs-workbench-available\" content=\"0\">");
                }
                if !injection.is_empty() {
                    if let Some(pos) = html.find("<head>") {
                        let insert_at = pos + "<head>".len();
                        let mut rewritten = String::with_capacity(html.len() + injection.len());
                        rewritten.push_str(&html[..insert_at]);
                        rewritten.push_str(&injection);
                        rewritten.push_str(&html[insert_at..]);
                        bytes = rewritten.into_bytes();
                    }
                }
            }
        }
    }

    let cache_control = if content_type.starts_with("text/html") {
        "no-cache"
    } else {
        "public, max-age=3600"
    };

    let mut resp = (StatusCode::OK, bytes).into_response();
    let headers = resp.headers_mut();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache_control));
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    resp
}

async fn docs_index_no_slash_handler(
    axum::extract::State(state): axum::extract::State<AppState>,
) -> axum::response::Response {
    serve_docs_file(&state.docs_dir, "index.html", true, state.ui_dir.is_some()).await
}

async fn docs_index_handler(
    axum::extract::State(state): axum::extract::State<AppState>,
) -> axum::response::Response {
    serve_docs_file(&state.docs_dir, "index.html", false, state.ui_dir.is_some()).await
}

async fn docs_asset_handler(
    axum::extract::State(state): axum::extract::State<AppState>,
    axum::extract::Path(path): axum::extract::Path<String>,
) -> axum::response::Response {
    let trimmed = path.trim_start_matches('/');
    if trimmed.is_empty() {
        return serve_docs_file(&state.docs_dir, "index.html", false, state.ui_dir.is_some()).await;
    }
    serve_docs_file(&state.docs_dir, trimmed, false, state.ui_dir.is_some()).await
}

/// Attach `Cache-Control` headers to `ui/dist` static assets served via `ServeDir`:
/// - Vite content-hashed `/assets/*` bundles get `public, max-age=31536000, immutable`
/// - `index.html`, `/`, and HTML fallbacks get `no-cache`
/// - Other static files get `public, max-age=3600` if not already set.
async fn static_ui_cache_headers_middleware(
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    let path = req.uri().path().to_string();
    let mut resp = next.run(req).await;
    if !resp.status().is_success() {
        return resp;
    }
    if resp.headers().contains_key(axum::http::header::CACHE_CONTROL) {
        return resp;
    }
    let is_html = resp
        .headers()
        .get(axum::http::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|ct| ct.to_ascii_lowercase().starts_with("text/html"));
    let cc = if path.starts_with("/assets/") && !is_html {
        HeaderValue::from_static("public, max-age=31536000, immutable")
    } else if is_html || path == "/" || path.ends_with(".html") {
        HeaderValue::from_static("no-cache")
    } else {
        HeaderValue::from_static("public, max-age=3600")
    };
    resp.headers_mut()
        .insert(axum::http::header::CACHE_CONTROL, cc);
    resp
}

/// Fast deterministic strong ETag (`"<fnv1a64>-<len>"`) for static/immutable HTTP responses.
pub(crate) fn compute_etag(bytes: &[u8]) -> String {
    let mut h: u64 = 0xcbf29ce484222325;
    for &b in bytes {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    format!("\"{h:016x}-{}\"", bytes.len())
}

/// Deterministic strong ETag using a 128-bit SHA-256 hex prefix (`"<32-hex>"`).
pub(crate) fn compute_sha256_etag(bytes: &[u8]) -> String {
    let digest = cgs_core::derived_cache::sha256_hex(bytes);
    format!("\"{}\"", &digest[..32])
}

/// Deterministic weak ETag using a 128-bit SHA-256 hex prefix (`W/"<32-hex>"`).
pub(crate) fn compute_weak_sha256_etag(bytes: &[u8]) -> String {
    let digest = cgs_core::derived_cache::sha256_hex(bytes);
    format!("W/\"{}\"", &digest[..32])
}

/// Split an `If-None-Match` header value on commas outside double-quoted entity-tags
/// (RFC 9110 §8.8.3 & §13.1.2).
fn split_if_none_match_items(raw: &str) -> Vec<&str> {
    let mut items = Vec::new();
    let mut in_quotes = false;
    let mut start = 0usize;
    for (idx, ch) in raw.char_indices() {
        match ch {
            '"' => in_quotes = !in_quotes,
            ',' if !in_quotes => {
                let piece = raw[start..idx].trim();
                if !piece.is_empty() {
                    items.push(piece);
                }
                start = idx + 1;
            }
            _ => {}
        }
    }
    let tail = raw[start..].trim();
    if !tail.is_empty() {
        items.push(tail);
    }
    items
}

/// Normalize an entity-tag to its opaque-tag for RFC 9110 §8.8.3.2 weak comparison.
/// The weak prefix `W/` is case-sensitive per RFC 9110 §8.8.3.
fn normalize_weak_etag(tag: &str) -> &str {
    let trimmed = tag.trim();
    trimmed.strip_prefix("W/").unwrap_or(trimmed)
}

/// Return `true` when the request `If-None-Match` header matches `etag` per RFC 9110 §13.1.2
/// (weak comparison, comma-separated entity-tag lists including quoted commas, weak `W/"..."`
/// tags, multiple header lines, and wildcard `*`).
pub(crate) fn if_none_match_matches(headers: &axum::http::HeaderMap, etag: &str) -> bool {
    let target = normalize_weak_etag(etag);
    if target.is_empty() {
        return false;
    }
    for hdr in headers.get_all(axum::http::header::IF_NONE_MATCH) {
        let Ok(raw) = hdr.to_str() else {
            continue;
        };
        for clean in split_if_none_match_items(raw) {
            if clean == "*" {
                return true;
            }
            let normalized = normalize_weak_etag(clean);
            if !normalized.is_empty() && normalized == target {
                return true;
            }
        }
    }
    false
}

/// Build an RFC 9110 `304 Not Modified` response with empty body, `ETag`, `Cache-Control`,
/// and `x-cgs-cache: HIT`.
pub(crate) fn not_modified_response(
    etag: &str,
    cache_control: &'static str,
) -> axum::response::Response {
    use axum::http::{header, HeaderMap, StatusCode};
    use axum::response::IntoResponse;

    let mut headers = HeaderMap::with_capacity(3);
    headers.insert("x-cgs-cache", HeaderValue::from_static("HIT"));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache_control));
    if let Ok(etag_val) = HeaderValue::from_str(etag) {
        headers.insert(header::ETAG, etag_val);
    }
    (StatusCode::NOT_MODIFIED, headers).into_response()
}

/// Build an RFC 9110 JSON response from pre-serialized bytes and a precomputed SHA-256 `ETag`,
/// returning `304 Not Modified` with empty body when `If-None-Match` matches.
pub(crate) fn bytes_sha256_etag_response(
    req_headers: &axum::http::HeaderMap,
    bytes: axum::body::Bytes,
    etag: &str,
    cache_control: &'static str,
) -> axum::response::Response {
    use axum::http::{header, HeaderMap, StatusCode};
    use axum::response::IntoResponse;

    if if_none_match_matches(req_headers, etag) {
        return not_modified_response(etag, cache_control);
    }
    let mut headers = HeaderMap::with_capacity(4);
    headers.insert("x-cgs-cache", HeaderValue::from_static("MISS"));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache_control));
    if let Ok(etag_val) = HeaderValue::from_str(etag) {
        headers.insert(header::ETAG, etag_val);
    }
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/json"),
    );
    (StatusCode::OK, headers, bytes).into_response()
}

/// Serialize `payload` to JSON and return an RFC 9110 response with a deterministic strong
/// SHA-256 `ETag`, `Cache-Control`, `x-cgs-cache`, and `304 Not Modified` handling.
pub(crate) fn json_sha256_etag_response<T: Serialize>(
    req_headers: &axum::http::HeaderMap,
    payload: &T,
    cache_control: &'static str,
) -> axum::response::Response {
    use axum::http::StatusCode;
    use axum::response::IntoResponse;

    match serde_json::to_vec(payload) {
        Ok(bytes) => {
            let etag = compute_sha256_etag(&bytes);
            bytes_sha256_etag_response(
                req_headers,
                axum::body::Bytes::from(bytes),
                &etag,
                cache_control,
            )
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            axum::Json(serde_json::json!({ "error": format!("JSON serialization failed: {e}") })),
        )
            .into_response(),
    }
}

/// Build an HTTP response for static/immutable bytes with `Cache-Control`, `ETag`, and
/// `304 Not Modified` handling when `If-None-Match` matches.
pub(crate) fn bytes_cached_with_etag(
    req_headers: &axum::http::HeaderMap,
    content_type: &'static str,
    cache_control: &'static str,
    extra_headers: &[(&'static str, &'static str)],
    bytes: Vec<u8>,
) -> axum::response::Response {
    use axum::http::{header, HeaderMap, StatusCode};
    use axum::response::IntoResponse;

    let etag = compute_etag(&bytes);
    let mut headers = HeaderMap::new();
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static(cache_control),
    );
    if let Ok(etag_val) = HeaderValue::from_str(&etag) {
        headers.insert(header::ETAG, etag_val);
    }
    for &(name, val) in extra_headers {
        if let Ok(hn) = header::HeaderName::from_bytes(name.as_bytes()) {
            headers.insert(hn, HeaderValue::from_static(val));
        }
    }
    if if_none_match_matches(req_headers, &etag) {
        return (StatusCode::NOT_MODIFIED, headers).into_response();
    }
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
    (StatusCode::OK, headers, bytes).into_response()
}

/// Serialize `payload` to JSON with `Cache-Control: public, max-age=<max_age_secs>`, strong `ETag`,
/// and `304 Not Modified` support on `If-None-Match`.
pub(crate) fn json_cached_with_etag<T: Serialize>(
    req_headers: &axum::http::HeaderMap,
    payload: &T,
    cache_control: &'static str,
) -> axum::response::Response {
    use axum::http::StatusCode;
    use axum::response::IntoResponse;

    match serde_json::to_vec(payload) {
        Ok(bytes) => {
            bytes_cached_with_etag(req_headers, "application/json", cache_control, &[], bytes)
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            axum::Json(serde_json::json!({ "error": format!("JSON serialization failed: {e}") })),
        )
            .into_response(),
    }
}

/// Pre-serialized immutable JSON payload with a precomputed strong `ETag`.
///
/// Avoids re-building `serde_json::Value` trees, re-serializing JSON, and re-hashing
/// ETags on every request to static metadata endpoints (`/api/ions`, `/api/emission-lines`,
/// `/api/import/formats`). Cloning `axum::body::Bytes` is an O(1) atomic refcount bump.
pub(crate) struct StaticJsonResponse {
    bytes: axum::body::Bytes,
    etag: String,
    etag_header: Option<HeaderValue>,
}

impl StaticJsonResponse {
    pub(crate) fn from_serializable<T: Serialize>(payload: &T) -> Self {
        let raw = serde_json::to_vec(payload).unwrap_or_else(|_| b"{}".to_vec());
        let etag = compute_etag(&raw);
        let etag_header = HeaderValue::from_str(&etag).ok();
        Self {
            bytes: axum::body::Bytes::from(raw),
            etag,
            etag_header,
        }
    }

    pub(crate) fn to_cached_response(
        &self,
        req_headers: &axum::http::HeaderMap,
        cache_control: &'static str,
    ) -> axum::response::Response {
        use axum::http::{header, HeaderMap, StatusCode};
        use axum::response::IntoResponse;

        let mut headers = HeaderMap::with_capacity(3);
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache_control));
        if let Some(etag_val) = &self.etag_header {
            headers.insert(header::ETAG, etag_val.clone());
        }
        if if_none_match_matches(req_headers, &self.etag) {
            return (StatusCode::NOT_MODIFIED, headers).into_response();
        }
        headers.insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/json"),
        );
        (StatusCode::OK, headers, self.bytes.clone()).into_response()
    }

    pub(crate) fn to_json_response(&self) -> axum::response::Response {
        use axum::http::{header, StatusCode};
        use axum::response::IntoResponse;

        (
            StatusCode::OK,
            [(
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/json"),
            )],
            self.bytes.clone(),
        )
            .into_response()
    }
}

/// Zero-allocation ASCII case-insensitive byte comparison matching
/// `a.to_ascii_lowercase().cmp(&b.to_ascii_lowercase())`.
#[inline]
pub(crate) fn cmp_ascii_case_insensitive(a: &str, b: &str) -> std::cmp::Ordering {
    a.bytes()
        .map(|byte| byte.to_ascii_lowercase())
        .cmp(b.bytes().map(|byte| byte.to_ascii_lowercase()))
}

#[derive(serde::Deserialize)]
struct AuthTokenQuery {
    token: Option<String>,
}

/// Check `CGS_AUTH_TOKEN` via `Authorization: Bearer`, `cgs_token` cookie, or
/// `?token=` (only when `query_token` is supplied for WebSocket routes) using
/// constant-time comparison. Unset/empty token keeps local dev open.
fn verify_auth_token(
    expected_token: Option<&str>,
    query_token: Option<&str>,
    headers: &axum::http::HeaderMap,
) -> bool {
    live_rpc::verify_live_token(expected_token, query_token, headers)
}

/// Only WebSocket endpoints accept `?token=` in the URL query string (browsers cannot attach
/// `Authorization` headers to WebSocket upgrades). General HTTP `/api/*` routes must use
/// `Authorization: Bearer` or the `HttpOnly` `cgs_token` cookie so long-lived tokens are not
/// leaked into proxy access logs, `Referer` headers, or browser history.
fn allows_query_token_auth(path: &str, headers: &axum::http::HeaderMap) -> bool {
    if matches!(path, "/ws/live" | "/ws/telemetry" | "/api/terminal/pty") {
        return true;
    }
    let is_ws_upgrade = headers
        .get(axum::http::header::UPGRADE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.eq_ignore_ascii_case("websocket"));
    is_ws_upgrade && path.starts_with("/ws/")
}

/// Detect whether the client-facing request arrived over HTTPS (direct scheme or reverse-proxy
/// `X-Forwarded-Proto: https` / RFC 7239 `Forwarded: proto=https` ONLY when `peer_ip` matches
/// an explicit `CGS_TRUSTED_PROXIES` entry).
pub(crate) fn is_request_https(
    headers: &axum::http::HeaderMap,
    uri_scheme: Option<&str>,
    peer_ip: Option<std::net::IpAddr>,
    trusted_proxies: &[TrustedProxyNet],
) -> bool {
    if uri_scheme.is_some_and(|s| s.eq_ignore_ascii_case("https")) {
        return true;
    }
    let trusted_peer = peer_ip.is_some_and(|ip| is_trusted_proxy_ip(ip, trusted_proxies));
    if !trusted_peer {
        return false;
    }
    if let Some(xfp) = headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
    {
        return xfp
            .split(',')
            .next()
            .map(str::trim)
            .is_some_and(|proto| proto.eq_ignore_ascii_case("https"));
    }
    if let Some(fwd) = headers
        .get(axum::http::header::FORWARDED)
        .and_then(|v| v.to_str().ok())
    {
        if let Some(first_entry) = fwd.split(',').next() {
            for param in first_entry.split(';') {
                if let Some((k, v)) = param.split_once('=') {
                    if k.trim().eq_ignore_ascii_case("proto")
                        && v.trim().trim_matches('"').eq_ignore_ascii_case("https")
                    {
                        return true;
                    }
                }
            }
        }
    }
    false
}

pub(crate) fn set_sensitive_auth_headers(headers: &mut axum::http::HeaderMap) {
    headers.insert(
        axum::http::header::CACHE_CONTROL,
        HeaderValue::from_static("no-store"),
    );
    headers.insert(
        axum::http::header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
}

/// Build the `Set-Cookie` header for `cgs_token`.
///
/// Over HTTPS (direct TLS or behind a trusted HTTPS reverse proxy), sets `; Secure` and uses
/// `SameSite=None; Secure` for cross-site `/auth/embed` iframes so JupyterLab embeds receive
/// the session cookie. Over plain HTTP (local dev), keeps `SameSite=Lax` without `Secure`
/// because browsers reject `SameSite=None` without `Secure`.
fn build_cgs_token_cookie(
    token: &str,
    is_https: bool,
    cross_site_embed: bool,
    max_age_secs: Option<u64>,
) -> Option<HeaderValue> {
    let safe_cookie_val = !token
        .bytes()
        .any(|b| b <= 0x20 || b == b';' || b == b',' || b == b'"' || b == b'\\' || b >= 0x7f);
    if !safe_cookie_val || token.is_empty() {
        return None;
    }
    let max_age_attr = max_age_secs
        .map(|s| format!("; Max-Age={s}"))
        .unwrap_or_default();
    let cookie = match (is_https, cross_site_embed) {
        (true, true) => {
            format!("cgs_token={token}; Path=/{max_age_attr}; HttpOnly; SameSite=None; Secure")
        }
        (true, false) => {
            format!("cgs_token={token}; Path=/{max_age_attr}; HttpOnly; SameSite=Lax; Secure")
        }
        (false, _) => format!("cgs_token={token}; Path=/{max_age_attr}; HttpOnly; SameSite=Lax"),
    };
    HeaderValue::from_str(&cookie).ok()
}

pub(crate) fn path_matches_segment(path: &str, prefix: &str) -> bool {
    path == prefix
        || path
            .strip_prefix(prefix)
            .is_some_and(|rest| rest.starts_with('/'))
}

/// Returns `true` for any API, WebSocket, or Live RPC path (matched or unmatched) that must
/// pass authentication and must never fall back to the SPA `index.html`.
pub(crate) fn is_protected_api_or_ws_path(path: &str) -> bool {
    path_matches_segment(path, "/api")
        || path_matches_segment(path, "/ws")
        || path_matches_segment(path, "/live")
}

/// Privileged host/filesystem/cluster/exec/admin routes that scoped `/auth/embed` session
/// cookies are forbidden from invoking (they require the full root `CGS_AUTH_TOKEN`).
pub(crate) fn is_embed_session_forbidden_path(path: &str) -> bool {
    let blocked_prefix = [
        "/api/auth",
        "/api/fs",
        "/api/cluster",
        "/api/remote",
        "/api/terminal",
        "/api/notebook",
        "/api/backends",
        "/api/envs",
        "/api/workers",
        "/api/upstream",
        "/api/upstream-spec",
        "/api/upstream-rt",
        "/api/upstream-dynamics",
        "/api/upstream-sed",
        "/api/yt-workbench",
        "/api/labs",
        "/api/cache",
        "/api/orchestrator",
        "/api/ai",
        "/api/samp",
        "/api/vo/samp",
        "/api/vo/temp",
        "/api/mcmc-sim",
        "/api/wave3d",
        "/api/toolkit-upload",
        "/api/cosmo-evo/scan-dir",
        "/api/movie",
    ]
    .iter()
    .any(|prefix| path_matches_segment(path, prefix));
    if blocked_prefix {
        return true;
    }
    let mut segs = path.split('/').filter(|s| !s.is_empty());
    matches!(segs.next(), Some("api"))
        && matches!(segs.next(), Some("toolkits"))
        && segs.next().is_some()
        && matches!(segs.next(), Some("upstream" | "upload"))
}

/// Downgrade `public` Cache-Control directives to `private` so token-protected responses
/// are never stored by a shared reverse proxy when `CGS_AUTH_TOKEN` is enabled.
fn rewrite_public_cache_control_to_private(raw: &str) -> Option<String> {
    let mut changed = false;
    let parts: Vec<&str> = raw
        .split(',')
        .map(|part| {
            let trimmed = part.trim();
            if trimmed.eq_ignore_ascii_case("public") {
                changed = true;
                "private"
            } else {
                trimmed
            }
        })
        .filter(|part| !part.is_empty())
        .collect();
    if changed {
        Some(parts.join(", "))
    } else {
        None
    }
}

fn strip_token_query_param(raw_query: Option<&str>) -> Option<String> {
    let q = raw_query?;
    let kept: Vec<&str> = q
        .split('&')
        .filter(|part| {
            if part.is_empty() {
                return false;
            }
            let key = part.split_once('=').map_or(*part, |(k, _)| k);
            !key.eq_ignore_ascii_case("token")
        })
        .collect();
    if kept.is_empty() {
        None
    } else {
        Some(kept.join("&"))
    }
}

/// Reject API/WS requests lacking `CGS_AUTH_TOKEN` (Bearer header, `cgs_token` cookie,
/// or `?token=` for WebSockets). Public static UI, `/docs/*`, and `/portals/*` bundled
/// read-only assets stay unauthenticated so cross-site desktop WKWebView iframes can load cleanly.
/// Opening `GET /?token=<token>` validates the token, sets an `HttpOnly` `cgs_token` cookie,
/// and redirects (`303 See Other`) to `/` without the secret in the URL.
/// Unmatched `/api/*`, `/ws*`, and `/live*` paths are intercepted here before any static SPA fallback.
async fn auth_token_middleware(
    axum::extract::State(state): axum::extract::State<AppState>,
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    use axum::response::IntoResponse;
    // `/auth/embed` performs its own constant-time single-use ticket verification before minting
    // a scoped, expiring `HttpOnly` `cgs_token` embed session cookie. Static UI assets, `/docs/*`,
    // and bundled `/portals/*` assets stay public (remote `/portals/*` fallback writes are gated
    // inside `portals_asset_handler` when `CGS_AUTH_TOKEN` is set). All `/api*`, `/ws*`, and
    // `/live*` paths — matched or unmatched — are strictly authenticated here.
    let req_path = req.uri().path().to_string();
    let peer_ip = req
        .extensions()
        .get::<axum::extract::ConnectInfo<std::net::SocketAddr>>()
        .map(|ci| ci.0.ip());
    let req_is_https = is_request_https(
        req.headers(),
        req.uri().scheme_str(),
        peer_ip,
        &state.trusted_proxies,
    );
    let auth_enabled = state.is_auth_enabled();

    if req.method() == axum::http::Method::GET
        && req_path == "/"
        && auth_enabled
        && req
            .uri()
            .query()
            .is_some_and(|q| q.split('&').any(|p| p == "token" || p.starts_with("token=")))
    {
        let presented = axum::extract::Query::<AuthTokenQuery>::try_from_uri(req.uri())
            .ok()
            .and_then(|q| q.0.token);
        let qtok = presented
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let expected = state
            .auth_token
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let matches = matches!(
            (qtok, expected),
            (Some(tok), Some(exp)) if live_rpc::constant_time_eq(tok.as_bytes(), exp.as_bytes())
        );
        if !matches {
            let mut resp = (
                axum::http::StatusCode::UNAUTHORIZED,
                axum::Json(serde_json::json!({
                    "error": "Unauthorized: invalid authentication token"
                })),
            )
                .into_response();
            set_sensitive_auth_headers(resp.headers_mut());
            return resp;
        }
        let Some(cookie_val) =
            build_cgs_token_cookie(qtok.unwrap_or_default(), req_is_https, false, None)
        else {
            let mut resp = (
                axum::http::StatusCode::BAD_REQUEST,
                axum::Json(serde_json::json!({
                    "error": "CGS_AUTH_TOKEN contains characters invalid in HTTP cookies; use /auth/embed or Authorization: Bearer"
                })),
            )
                .into_response();
            set_sensitive_auth_headers(resp.headers_mut());
            return resp;
        };
        let next_loc = match strip_token_query_param(req.uri().query()) {
            Some(q) => format!("/?{q}"),
            None => "/".to_string(),
        };
        let location_val =
            HeaderValue::from_str(&next_loc).unwrap_or_else(|_| HeaderValue::from_static("/"));
        let mut resp = (axum::http::StatusCode::SEE_OTHER, "").into_response();
        resp.headers_mut()
            .insert(axum::http::header::LOCATION, location_val);
        set_sensitive_auth_headers(resp.headers_mut());
        resp.headers_mut()
            .append(axum::http::header::SET_COOKIE, cookie_val);
        return resp;
    }

    if !is_protected_api_or_ws_path(&req_path) {
        return next.run(req).await;
    }
    let query_allowed = allows_query_token_auth(&req_path, req.headers());
    let query = if query_allowed {
        axum::extract::Query::<AuthTokenQuery>::try_from_uri(req.uri())
            .ok()
            .and_then(|q| q.0.token)
    } else {
        None
    };
    let root_authed = verify_auth_token(state.auth_token.as_deref(), query.as_deref(), req.headers());
    let embed_authed =
        !root_authed && auth_enabled && state.verify_embed_session_cookie(req.headers());
    // When `/ws/live` has a distinct `CGS_LIVE_TOKEN`, allow requests carrying that live token
    // through `auth_token_middleware` so `ws_live_handler` can enforce it without deadlocking
    // against `CGS_AUTH_TOKEN`. When `CGS_LIVE_TOKEN` is unset, `state.auth_token` still gates `/ws/live`.
    let live_ws_authed = !root_authed
        && !embed_authed
        && req_path == "/ws/live"
        && state.live_rpc.active_token().as_deref().is_some_and(|live_tok| {
            live_rpc::verify_live_token(Some(live_tok), query.as_deref(), req.headers())
        });
    if embed_authed && is_embed_session_forbidden_path(&req_path) {
        let mut resp = (
            axum::http::StatusCode::FORBIDDEN,
            axum::Json(serde_json::json!({
                "error": "Forbidden: embed session tokens cannot access privileged host, filesystem, or cluster routes"
            })),
        )
            .into_response();
        set_sensitive_auth_headers(resp.headers_mut());
        return resp;
    }
    if root_authed || embed_authed || live_ws_authed {
        let mut resp = next.run(req).await;
        if auth_enabled {
            if let Some(new_cc) = resp
                .headers()
                .get(axum::http::header::CACHE_CONTROL)
                .and_then(|v| v.to_str().ok())
                .and_then(rewrite_public_cache_control_to_private)
            {
                if let Ok(val) = HeaderValue::from_str(&new_cc) {
                    resp.headers_mut()
                        .insert(axum::http::header::CACHE_CONTROL, val);
                }
            }
            if root_authed {
                if let Some(qtok) = query.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    let matches_expected = state
                        .auth_token
                        .as_deref()
                        .map(str::trim)
                        .is_some_and(|expected| {
                            live_rpc::constant_time_eq(qtok.as_bytes(), expected.as_bytes())
                        });
                    if matches_expected {
                        if let Some(cookie_val) =
                            build_cgs_token_cookie(qtok, req_is_https, false, None)
                        {
                            resp.headers_mut()
                                .append(axum::http::header::SET_COOKIE, cookie_val);
                        }
                    }
                }
            }
        }
        return resp;
    }
    let mut resp = (
        axum::http::StatusCode::UNAUTHORIZED,
        axum::Json(
            serde_json::json!({ "error": "Unauthorized: this server requires CGS_AUTH_TOKEN" }),
        ),
    )
        .into_response();
    set_sensitive_auth_headers(resp.headers_mut());
    resp
}

const EMBED_AUTH_TICKET_TTL: Duration = Duration::from_secs(60);
const MAX_PENDING_EMBED_AUTH_TICKETS: usize = 128;
const EMBED_SESSION_TTL: Duration = Duration::from_secs(3600);
const MAX_ACTIVE_EMBED_SESSIONS: usize = 256;
const EMBED_SESSION_PREFIX: &str = "cgs_embed_";

#[derive(Debug, serde::Deserialize)]
struct EmbedRedeemQuery {
    ticket: Option<String>,
    next: Option<String>,
}

fn generate_embed_auth_ticket() -> Result<String, String> {
    let mut buf = [0u8; 32];
    getrandom::fill(&mut buf)
        .map_err(|e| format!("failed generating cryptographically random embed ticket: {e}"))?;
    Ok(buf.iter().map(|b| format!("{b:02x}")).collect())
}

fn sanitize_embed_next(raw: Option<&str>) -> String {
    let Some(candidate) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return "/".to_string();
    };
    if !candidate.starts_with('/')
        || candidate.starts_with("//")
        || candidate.starts_with("/\\")
        || candidate.contains('\\')
        || candidate.bytes().any(|b| b < 0x20 || b == 0x7f)
    {
        return "/".to_string();
    }
    candidate.to_string()
}

/// Mint a short-lived, single-use browser authentication handoff ticket so JupyterLab / IPython
/// `CgsClient.embed()` iframes can establish an `HttpOnly` `cgs_token` cookie without ever placing
/// `CGS_AUTH_TOKEN` into HTML or notebook outputs.
async fn auth_embed_ticket_handler(
    axum::extract::State(state): axum::extract::State<AppState>,
) -> axum::response::Response {
    use axum::response::IntoResponse;

    if !state.is_auth_enabled() {
        let mut resp = axum::Json(serde_json::json!({
            "auth_required": false,
            "ticket": serde_json::Value::Null,
            "expires_in_secs": 0,
            "redeem_path": "/auth/embed",
        }))
        .into_response();
        set_sensitive_auth_headers(resp.headers_mut());
        return resp;
    }

    let ticket = match generate_embed_auth_ticket() {
        Ok(t) => t,
        Err(err) => {
            let mut resp = (
                axum::http::StatusCode::INTERNAL_SERVER_ERROR,
                axum::Json(serde_json::json!({ "error": err })),
            )
                .into_response();
            set_sensitive_auth_headers(resp.headers_mut());
            return resp;
        }
    };

    let now = Instant::now();
    let expires_at = now + EMBED_AUTH_TICKET_TTL;
    {
        let mut guard = state
            .embed_auth_tickets
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        guard.retain(|_, exp| *exp > now);
        if guard.len() >= MAX_PENDING_EMBED_AUTH_TICKETS {
            if let Some(oldest_key) = guard
                .iter()
                .min_by_key(|(_, exp)| *exp)
                .map(|(k, _)| k.clone())
            {
                guard.remove(&oldest_key);
            }
        }
        guard.insert(ticket.clone(), expires_at);
    }

    let mut resp = axum::Json(serde_json::json!({
        "auth_required": true,
        "ticket": ticket,
        "expires_in_secs": EMBED_AUTH_TICKET_TTL.as_secs(),
        "redeem_path": "/auth/embed",
    }))
    .into_response();
    set_sensitive_auth_headers(resp.headers_mut());
    resp
}

/// Redeem a single-use embed handoff ticket, mint a scoped, expiring `HttpOnly` `cgs_token`
/// session cookie (never exposing the raw `CGS_AUTH_TOKEN`; `SameSite=None; Secure` behind
/// trusted HTTPS proxies for cross-site JupyterLab embeds, or `SameSite=Lax` over plain HTTP),
/// and redirect to the requested local workbench path (`next`).
async fn auth_embed_redeem_handler(
    axum::extract::State(state): axum::extract::State<AppState>,
    headers: axum::http::HeaderMap,
    uri: axum::http::Uri,
    extensions: axum::http::Extensions,
    query: Result<axum::extract::Query<EmbedRedeemQuery>, axum::extract::rejection::QueryRejection>,
) -> axum::response::Response {
    use axum::response::IntoResponse;

    let Ok(axum::extract::Query(query)) = query else {
        let mut resp = if state.is_auth_enabled() {
            (
                axum::http::StatusCode::UNAUTHORIZED,
                axum::Json(serde_json::json!({
                    "error": "Unauthorized: invalid or expired embed authentication ticket"
                })),
            )
                .into_response()
        } else {
            (
                axum::http::StatusCode::BAD_REQUEST,
                axum::Json(serde_json::json!({
                    "error": "Invalid query parameters"
                })),
            )
                .into_response()
        };
        set_sensitive_auth_headers(resp.headers_mut());
        return resp;
    };

    let next_target = sanitize_embed_next(query.next.as_deref());
    let location_val =
        HeaderValue::from_str(&next_target).unwrap_or_else(|_| HeaderValue::from_static("/"));
    let peer_ip = extensions
        .get::<axum::extract::ConnectInfo<std::net::SocketAddr>>()
        .map(|ci| ci.0.ip());
    let req_is_https = is_request_https(&headers, uri.scheme_str(), peer_ip, &state.trusted_proxies);

    if !state.is_auth_enabled() {
        let mut resp = (axum::http::StatusCode::SEE_OTHER, "").into_response();
        resp.headers_mut()
            .insert(axum::http::header::LOCATION, location_val);
        set_sensitive_auth_headers(resp.headers_mut());
        return resp;
    }

    let Some(presented) = query
        .ticket
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        let mut resp = (
            axum::http::StatusCode::UNAUTHORIZED,
            axum::Json(serde_json::json!({
                "error": "Unauthorized: missing embed authentication ticket"
            })),
        )
            .into_response();
        set_sensitive_auth_headers(resp.headers_mut());
        return resp;
    };

    let now = Instant::now();
    let consumed = {
        let mut guard = state
            .embed_auth_tickets
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        guard.retain(|_, exp| *exp > now);
        let mut matched_key: Option<String> = None;
        for k in guard.keys() {
            if live_rpc::constant_time_eq(presented.as_bytes(), k.as_bytes()) {
                matched_key = Some(k.clone());
            }
        }
        if let Some(key) = matched_key {
            guard.remove(&key).is_some()
        } else {
            false
        }
    };

    if !consumed {
        let mut resp = (
            axum::http::StatusCode::UNAUTHORIZED,
            axum::Json(serde_json::json!({
                "error": "Unauthorized: invalid or expired embed authentication ticket"
            })),
        )
            .into_response();
        set_sensitive_auth_headers(resp.headers_mut());
        return resp;
    }

    let session_secret = match generate_embed_auth_ticket() {
        Ok(raw) => format!("{EMBED_SESSION_PREFIX}{raw}"),
        Err(err) => {
            let mut resp = (
                axum::http::StatusCode::INTERNAL_SERVER_ERROR,
                axum::Json(serde_json::json!({ "error": err })),
            )
                .into_response();
            set_sensitive_auth_headers(resp.headers_mut());
            return resp;
        }
    };
    {
        let mut guard = state
            .embed_sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        guard.retain(|_, exp| *exp > now);
        if guard.len() >= MAX_ACTIVE_EMBED_SESSIONS {
            if let Some(oldest_key) = guard
                .iter()
                .min_by_key(|(_, exp)| *exp)
                .map(|(k, _)| k.clone())
            {
                guard.remove(&oldest_key);
            }
        }
        guard.insert(session_secret.clone(), now + EMBED_SESSION_TTL);
    }

    let Some(cookie_val) = build_cgs_token_cookie(
        &session_secret,
        req_is_https,
        true,
        Some(EMBED_SESSION_TTL.as_secs()),
    ) else {
        let mut resp = (
            axum::http::StatusCode::INTERNAL_SERVER_ERROR,
            axum::Json(serde_json::json!({
                "error": "Failed to encode embed session cookie"
            })),
        )
            .into_response();
        set_sensitive_auth_headers(resp.headers_mut());
        return resp;
    };

    let mut resp = (axum::http::StatusCode::SEE_OTHER, "").into_response();
    resp.headers_mut()
        .insert(axum::http::header::LOCATION, location_val);
    set_sensitive_auth_headers(resp.headers_mut());
    resp.headers_mut()
        .append(axum::http::header::SET_COOKIE, cookie_val);
    resp
}

const TOOLKIT_STATUS_CACHE_TTL: Duration = Duration::from_secs(60);
const TOOLKIT_STATUS_PROBE_TIMEOUT: Duration = Duration::from_secs(3);

type GalfitStatusCacheEntry = (
    Option<String>,
    Instant,
    cgs_core::ExternalMorphologyBridgeStatus,
);

type CloudyStatusCacheKey = (Option<std::ffi::OsString>, Option<std::ffi::OsString>);
type CloudyStatusCacheEntry = (
    CloudyStatusCacheKey,
    Instant,
    cgs_core::cloudy_toolkit::CloudyExternalBridgeStatus,
);

static GALFIT_STATUS_CACHE: OnceLock<tokio::sync::Mutex<Option<GalfitStatusCacheEntry>>> =
    OnceLock::new();
static CLOUDY_STATUS_CACHE: OnceLock<tokio::sync::Mutex<Option<CloudyStatusCacheEntry>>> =
    OnceLock::new();
static SKIRT_STATUS_CACHE: OnceLock<
    tokio::sync::Mutex<Option<(Instant, cgs_core::skirt_toolkit::SkirtExternalEngineStatus)>>,
> = OnceLock::new();

async fn cached_toolkit_status_response<T, F, Fallback>(
    cache: &'static OnceLock<tokio::sync::Mutex<Option<(Instant, T)>>>,
    probe: F,
    fallback: Fallback,
) -> axum::response::Response
where
    T: Clone + Serialize + Send + 'static,
    F: FnOnce() -> T + Send + 'static,
    Fallback: FnOnce() -> T,
{
    use axum::response::IntoResponse;
    let mutex = cache.get_or_init(|| tokio::sync::Mutex::new(None));
    let mut guard = mutex.lock().await;
    if let Some((cached_at, ref status)) = *guard {
        if cached_at.elapsed() < TOOLKIT_STATUS_CACHE_TTL {
            let mut headers = axum::http::HeaderMap::new();
            headers.insert(
                axum::http::header::CACHE_CONTROL,
                HeaderValue::from_static("public, max-age=60"),
            );
            return (axum::http::StatusCode::OK, headers, axum::Json(status.clone()))
                .into_response();
        }
    }
    let status = match tokio::time::timeout(
        TOOLKIT_STATUS_PROBE_TIMEOUT,
        tokio::task::spawn_blocking(probe),
    )
    .await
    {
        Ok(Ok(detected)) => detected,
        _ => fallback(),
    };
    *guard = Some((Instant::now(), status.clone()));
    let mut headers = axum::http::HeaderMap::new();
    headers.insert(
        axum::http::header::CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=60"),
    );
    (axum::http::StatusCode::OK, headers, axum::Json(status)).into_response()
}

fn fallback_galfit_status() -> cgs_core::ExternalMorphologyBridgeStatus {
    cgs_core::ExternalMorphologyBridgeStatus {
        engine_mode: "native_rust".to_string(),
        native_engine: "HaloSight Rust 2D Sersic LM + CAS/Gini-M20".to_string(),
        galfit_available: false,
        galfit_path: None,
        statmorph_available: false,
        python_path: None,
        install_hint: "pip install statmorph photutils astropy  |  galfit: https://users.obs.carnegiescience.edu/peng/work/galfit/galfit.html".to_string(),
    }
}

fn fallback_cloudy_status() -> cgs_core::cloudy_toolkit::CloudyExternalBridgeStatus {
    cgs_core::cloudy_toolkit::CloudyExternalBridgeStatus {
        available: false,
        binary_path: None,
        engine_mode: "Analytical Preview".to_string(),
        install_hint: "Install CLOUDY c23.01 (mamba install -c conda-forge cloudy or https://gitlab.nublado.org/cloudy/cloudy) or set CLOUDY_EXE to enable local runs.".to_string(),
        upstream_executed: false,
        upstream_version: None,
        upstream_note: None,
    }
}

fn fallback_skirt_status() -> cgs_core::skirt_toolkit::SkirtExternalEngineStatus {
    cgs_core::skirt_toolkit::SkirtExternalEngineStatus::default()
}

/// Canonical alphabetically sorted dual-engine toolkit slugs mounted under `/api/toolkits/{slug}`.
pub const CANONICAL_TOOLKIT_SLUGS: &[&str] = &[
    "agama",
    "arepo-sublink",
    "athena",
    "bagpipes",
    "camb-class",
    "cigale",
    "cloudy",
    "colossus",
    "dsps",
    "eazy-sextractor",
    "emcee-dynesty",
    "enzo-grackle",
    "galapy",
    "galax",
    "galfit",
    "galpy-gala",
    "gizmo-fire",
    "grizli",
    "halotools",
    "halox",
    "lenstronomy",
    "linetools",
    "mesa",
    "msaexp",
    "phoebe",
    "pianistpy",
    "powderday",
    "ppxf",
    "prospector",
    "pyigm",
    "pynbody-tangos",
    "pyneb",
    "radex",
    "ramses",
    "rascas",
    "rbcodes",
    "rebound",
    "rockstar",
    "skirt",
    "smart",
    "swift",
    "thor",
    "trident-yt",
    "voigtfit",
    "vpfit",
    "xspec",
];

/// Canonical alphabetically sorted subset of `CANONICAL_TOOLKIT_SLUGS` (35/46) supporting
/// direct `uv`-managed real upstream Python execution via `/api/toolkits/{slug}/run`
/// (`prefer_upstream: true` / `engine_mode: "upstream"`).
pub const REAL_UPSTREAM_TOOLKIT_SLUGS: &[&str] = &[
    "agama",
    "arepo-sublink",
    "bagpipes",
    "camb-class",
    "cigale",
    "colossus",
    "dsps",
    "eazy-sextractor",
    "emcee-dynesty",
    "galapy",
    "galax",
    "galfit",
    "galpy-gala",
    "gizmo-fire",
    "grizli",
    "halotools",
    "halox",
    "lenstronomy",
    "linetools",
    "msaexp",
    "phoebe",
    "pianistpy",
    "ppxf",
    "prospector",
    "pyigm",
    "pynbody-tangos",
    "pyneb",
    "radex",
    "ramses",
    "rbcodes",
    "rebound",
    "rockstar",
    "swift",
    "trident-yt",
    "voigtfit",
];

/// Return true if `slug` supports direct `uv`-managed real upstream execution.
pub fn toolkit_supports_real_upstream(slug: &str) -> bool {
    REAL_UPSTREAM_TOOLKIT_SLUGS.contains(&slug)
}

/// Return the status route subpath (`status`, `bridge`, or `engines`) for a canonical toolkit slug.
pub fn toolkit_status_subpath(slug: &str) -> &'static str {
    match slug {
        "prospector" | "vpfit" => "bridge",
        "skirt" | "eazy-sextractor" => "engines",
        _ => "status",
    }
}

/// In-process API handle: the router is built once and shared by every call and clone.
///
/// Building the router costs far more than most requests, so anything that calls the API in a loop
/// should hold one of these. All mutable server state lives in [`AppState`], not in the router, so
/// a reused router and a fresh one built from the same state answer identically.
#[derive(Clone)]
pub struct LocalApi {
    router: Router,
    bearer: Option<String>,
}

impl LocalApi {
    pub fn new(state: AppState) -> Self {
        let bearer = state
            .auth_token
            .as_deref()
            .filter(|t| !t.is_empty())
            .map(|t| format!("Bearer {t}"));
        Self {
            router: build_router(state),
            bearer,
        }
    }

    /// Call a route without binding a TCP port, returning raw status code, Content-Type header,
    /// and response bytes.
    pub async fn raw(
        &self,
        method: &str,
        uri: &str,
        content_type: Option<&str>,
        body: Vec<u8>,
    ) -> Result<(u16, String, Vec<u8>), String> {
        use axum::body::Body;
        use axum::http::{header, Request};
        use http_body_util::BodyExt;
        use tower::ServiceExt;

        let mut req_builder = Request::builder().method(method).uri(uri);
        if let Some(bearer) = &self.bearer {
            req_builder = req_builder.header(header::AUTHORIZATION, bearer);
        }
        if let Some(ctype) = content_type {
            req_builder = req_builder.header(header::CONTENT_TYPE, ctype);
        }
        let req_body = if body.is_empty() {
            Body::empty()
        } else {
            Body::from(body)
        };
        let req = req_builder
            .body(req_body)
            .map_err(|e| format!("Failed to construct local API request: {e}"))?;
        let resp = self
            .router
            .clone()
            .oneshot(req)
            .await
            .map_err(|e| format!("Local API dispatch error: {e}"))?;
        let status = resp.status().as_u16();
        let resp_ctype = resp
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_string();
        let raw_bytes = resp
            .into_body()
            .collect()
            .await
            .map_err(|e| format!("Failed to read local API response body: {e}"))?
            .to_bytes();
        Ok((status, resp_ctype, raw_bytes.to_vec()))
    }

    /// Call a route with a JSON request body, returning raw status code, Content-Type header, and
    /// response bytes (e.g., FITS or ZIP exports).
    pub async fn bytes(
        &self,
        method: &str,
        uri: &str,
        body: Option<serde_json::Value>,
    ) -> Result<(u16, String, Vec<u8>), String> {
        let (ctype, bytes) = if let Some(val) = body {
            let vec = serde_json::to_vec(&val)
                .map_err(|e| format!("Failed to serialize JSON body: {e}"))?;
            (Some("application/json"), vec)
        } else {
            (None, Vec::new())
        };
        self.raw(method, uri, ctype, bytes).await
    }

    /// Call a route with a JSON request body and parse the reply as JSON.
    pub async fn json(
        &self,
        method: &str,
        uri: &str,
        body: Option<serde_json::Value>,
    ) -> Result<(u16, serde_json::Value), String> {
        let (status, _, raw_bytes) = self.bytes(method, uri, body).await?;
        if raw_bytes.is_empty() {
            return Ok((status, serde_json::json!({})));
        }
        match serde_json::from_slice::<serde_json::Value>(&raw_bytes) {
            Ok(val) => Ok((status, val)),
            Err(_) => Ok((
                status,
                serde_json::json!({ "text": String::from_utf8_lossy(&raw_bytes).to_string() }),
            )),
        }
    }
}

/// One-off [`LocalApi::bytes`]: builds the whole router for this single call. In a loop, keep a
/// [`LocalApi`] instead.
pub async fn invoke_local_api_bytes(
    state: AppState,
    method: &str,
    uri: &str,
    body: Option<serde_json::Value>,
) -> Result<(u16, String, Vec<u8>), String> {
    LocalApi::new(state).bytes(method, uri, body).await
}

/// One-off [`LocalApi::json`]; see [`invoke_local_api_bytes`] for the cost.
///
/// Used by `cgs-cli` for generic `cgs toolkit <slug>` and offline workflow commands so CLI
/// execution shares identical validation, serialization, and route parity with `cgs-server`.
pub async fn invoke_local_api_json(
    state: AppState,
    method: &str,
    uri: &str,
    body: Option<serde_json::Value>,
) -> Result<(u16, serde_json::Value), String> {
    LocalApi::new(state).json(method, uri, body).await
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

/// Return a startup warning when `cgs-server` listens off loopback with no `CGS_AUTH_TOKEN`.
pub(crate) fn non_loopback_unauthenticated_warning(
    bind_addr: &str,
    auth_token: Option<&str>,
) -> Option<String> {
    let has_token = auth_token.map(str::trim).is_some_and(|t| !t.is_empty());
    if has_token || jupyter_bridge::is_loopback_bind_addr(bind_addr) {
        return None;
    }
    Some(format!(
        "HaloSight is listening on non-loopback address {bind_addr} with no CGS_AUTH_TOKEN set; anyone who can reach this port has unauthenticated access. Set CGS_AUTH_TOKEN before exposing beyond 127.0.0.1."
    ))
}

/// Atomically write the bound TCP port to `path` (`0600` on Unix) so launchers using `:0` can
/// discover the kernel-assigned port without a probe-release-rebind race.
pub(crate) fn write_bound_port_file(path: &std::path::Path, port: u16) -> Result<(), std::io::Error> {
    use std::io::Write;

    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| std::path::Path::new("."));
    std::fs::create_dir_all(parent)?;
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_path = parent.join(format!(
        ".cgs-port-{}-{nanos}.tmp",
        std::process::id()
    ));

    let write_res = (|| -> Result<(), std::io::Error> {
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut file = opts.open(&tmp_path)?;
        writeln!(file, "{port}")?;
        file.sync_all()?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(err);
    }

    if let Err(err) = std::fs::rename(&tmp_path, path) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(err);
    }
    Ok(())
}

/// Validate whether `serve()` may bind `bind_addr` with the given `auth_token`.
///
/// Non-loopback binds without `CGS_AUTH_TOKEN` fail closed unless `allow_unauthenticated_remote`
/// (`CGS_ALLOW_UNAUTHENTICATED_REMOTE=1`) is explicitly set.
pub(crate) fn validate_non_loopback_auth(
    bind_addr: &str,
    auth_token: Option<&str>,
    allow_unauthenticated_remote: bool,
) -> Result<Option<String>, String> {
    let Some(warning) = non_loopback_unauthenticated_warning(bind_addr, auth_token) else {
        return Ok(None);
    };
    if allow_unauthenticated_remote {
        return Ok(Some(warning));
    }
    Err(format!(
        "Refusing to bind non-loopback address {bind_addr} without CGS_AUTH_TOKEN. Set CGS_AUTH_TOKEN before exposing beyond loopback, or set CGS_ALLOW_UNAUTHENTICATED_REMOTE=1 to explicitly opt in."
    ))
}

/// Start the HTTP/WS server on `bind_addr`.
pub async fn serve(bind_addr: &str, state: AppState) -> Result<(), std::io::Error> {
    let allow_unauth_remote = env_flag_truthy("CGS_ALLOW_UNAUTHENTICATED_REMOTE");
    if let Err(err) = validate_non_loopback_auth(
        bind_addr,
        state.auth_token.as_deref(),
        allow_unauth_remote,
    ) {
        return Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied, err));
    }
    routes_simulation::prewarm_bridge_inspect_daemon();
    let listener = tokio::net::TcpListener::bind(bind_addr).await?;
    let local_addr = listener.local_addr()?;
    let actual_bind = local_addr.to_string();
    match validate_non_loopback_auth(
        &actual_bind,
        state.auth_token.as_deref(),
        allow_unauth_remote,
    ) {
        Ok(Some(warning)) => {
            tracing::warn!("{warning}");
            eprintln!("WARNING: {warning}");
        }
        Ok(None) => {}
        Err(err) => {
            return Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied, err));
        }
    }
    state.notebook.set_bind_addr(&actual_bind);
    let router = build_router(state);
    if let Some(port_file) = std::env::var_os("CGS_PORT_FILE").filter(|v| !v.is_empty()) {
        write_bound_port_file(std::path::Path::new(&port_file), local_addr.port())?;
    }
    tracing::info!("HaloSight server listening on http://{actual_bind}");
    axum::serve(
        listener,
        router.into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .await
}

/// Handler for `POST /api/toolkits/eazy-sextractor/run`.
async fn eazy_sextractor_run_handler(
    axum::extract::State(state): axum::extract::State<AppState>,
    axum::Json(raw): axum::Json<serde_json::Value>,
) -> Result<
    axum::Json<serde_json::Value>,
    (axum::http::StatusCode, axum::Json<serde_json::Value>),
> {
    if !raw.is_object() {
        return Err((
            axum::http::StatusCode::BAD_REQUEST,
            axum::Json(serde_json::json!({ "error": "eazy-sextractor request body must be a JSON object" })),
        ));
    }
    let backend_pref = crate::toolkit_guard::backend_mode(&state, "eazy-sextractor");
    let prefer_upstream = cosmo_igm_upstream::prefer_upstream_from_request(backend_pref, &raw);
    let req = serde_json::from_value::<cgs_core::eazy_sextractor_toolkit::EazySextractorRequest>(
        raw.clone(),
    )
    .map_err(|e| {
        (
            axum::http::StatusCode::BAD_REQUEST,
            axum::Json(serde_json::json!({ "error": format!("Invalid EAZY/SExtractor request: {e}") })),
        )
    })?;
    let (python_exe, _) = state
        .envs
        .toolkit_python("eazy-sextractor", resolve_python_executable);
    let req_for_worker = req.clone();
    let resp = tokio::task::spawn_blocking(move || {
        cgs_core::eazy_sextractor_toolkit::run_eazy_sextractor_toolkit_with_python(
            &req,
            Some(python_exe.as_str()),
        )
    })
    .await
    .map_err(|e| {
        (
            axum::http::StatusCode::INTERNAL_SERVER_ERROR,
            axum::Json(serde_json::json!({ "error": format!("EAZY/SExtractor task failed: {e}") })),
        )
    })?;

    if prefer_upstream {
        // sep extracts from the image on screen, not from one of its own.
        let input = serde_json::json!({ "request": req_for_worker.sextractor, "result": resp.sextractor });
        let mut answer = serde_json::json!(resp);
        match cosmo_igm_upstream::show_package_values(&state, "eazy-sextractor", input, &mut answer).await {
            Ok(()) => {
                answer["engine"]["active_engine"] = answer["engine_used"].clone();
                answer["engine"]["fallback_reason"] = serde_json::Value::Null;
                return Ok(axum::Json(answer));
            }
            Err(why) if backend_pref == backends_api::BackendExecutionMode::Upstream => {
                return Err((
                    axum::http::StatusCode::SERVICE_UNAVAILABLE,
                    axum::Json(serde_json::json!({ "error": why })),
                ));
            }
            Err(_) => {}
        }
    }

    let val = serde_json::to_value(&resp).map_err(|e| {
        (
            axum::http::StatusCode::INTERNAL_SERVER_ERROR,
            axum::Json(serde_json::json!({ "error": format!("Serialization failed: {e}") })),
        )
    })?;
    Ok(axum::Json(val))
}

/// Handler for `GET /api/toolkits/eazy-sextractor/engines` (and `/status`).
async fn eazy_sextractor_engines_handler(
    axum::extract::State(state): axum::extract::State<AppState>,
) -> Result<
    axum::Json<cgs_core::eazy_sextractor_toolkit::ExternalEngineProbe>,
    (axum::http::StatusCode, axum::Json<serde_json::Value>),
> {
    let (python_exe, _) = state
        .envs
        .toolkit_python("eazy-sextractor", resolve_python_executable);
    let probe = tokio::task::spawn_blocking(move || {
        cgs_core::eazy_sextractor_toolkit::detect_external_engines_with_python(Some(
            python_exe.as_str(),
        ))
    })
    .await
    .map_err(|e| {
        (
            axum::http::StatusCode::INTERNAL_SERVER_ERROR,
            axum::Json(serde_json::json!({ "error": format!("Engine probe failed: {e}") })),
        )
    })?;
    Ok(axum::Json(probe))
}

fn validate_bagpipes_request(req: &cgs_core::BagpipesRunRequest) -> Result<(), String> {
    let preset = req.preset_id.trim();
    if !preset.is_empty()
        && !matches!(
            preset,
            "quiescent_z1" | "star_forming_z2" | "post_starburst_z07" | "jwst_highz_z6" | "custom"
        )
    {
        return Err(format!("Unknown Bagpipes preset_id '{preset}'"));
    }
    let floats: [(&str, f64); 15] = [
        ("redshift", req.redshift),
        ("log10_mass_formed", req.log10_mass_formed),
        ("metallicity_zsun", req.metallicity_zsun),
        ("tau_gyr", req.tau_gyr),
        ("alpha", req.alpha),
        ("beta", req.beta),
        ("age_gyr", req.age_gyr),
        ("log_u", req.log_u),
        ("av_mag", req.av_mag),
        ("salim_delta", req.salim_delta),
        ("salim_bump", req.salim_bump),
        ("dust_eta", req.dust_eta),
        ("velocity_dispersion_kms", req.velocity_dispersion_kms),
        ("spec_snr", req.spec_snr),
        ("phot_snr", req.phot_snr),
    ];
    for (name, val) in floats {
        if !val.is_finite() {
            return Err(format!("{name} must be finite, got {val}"));
        }
    }
    // Same bounds the core clamps to (tau_gyr/age_gyr vs. cosmic age are clamped and reported).
    if let Some(msg) = req.range_error() {
        return Err(msg);
    }
    Ok(())
}

/// POST `/api/toolkits/bagpipes/run` — Bagpipes Spectro-Photometric Galaxy Studio.
///
/// Defaults are seeded from `preset_id` (e.g. `{"preset_id": "jwst_highz_z6"}` runs that preset)
/// and any explicitly supplied JSON keys override them.
async fn bagpipes_run_handler(
    axum::extract::State(state): axum::extract::State<AppState>,
    axum::Json(raw_payload): axum::Json<serde_json::Value>,
) -> Result<
    axum::Json<serde_json::Value>,
    (axum::http::StatusCode, axum::Json<serde_json::Value>),
> {
    let Some(override_map) = raw_payload.as_object() else {
        return Err((
            axum::http::StatusCode::BAD_REQUEST,
            axum::Json(serde_json::json!({
                "error": "Invalid Bagpipes request: expected a JSON object"
            })),
        ));
    };
    let backend_pref = crate::toolkit_guard::backend_mode(&state, "bagpipes");
    let prefer_upstream =
        cosmo_igm_upstream::prefer_upstream_from_request(backend_pref, &raw_payload);
    let preset_id = override_map
        .get("preset_id")
        .and_then(|v| v.as_str())
        .unwrap_or("quiescent_z1");
    let mut base = serde_json::to_value(cgs_core::BagpipesRunRequest::preset(preset_id))
        .unwrap_or_else(|_| serde_json::json!({}));
    if let Some(base_map) = base.as_object_mut() {
        for (k, v) in override_map {
            if !v.is_null() {
                base_map.insert(k.clone(), v.clone());
            }
        }
    }
    let req: cgs_core::BagpipesRunRequest = serde_json::from_value(base).map_err(|err| {
        (
            axum::http::StatusCode::BAD_REQUEST,
            axum::Json(serde_json::json!({ "error": format!("Invalid Bagpipes request: {err}") })),
        )
    })?;
    if let Err(msg) = validate_bagpipes_request(&req) {
        return Err((
            axum::http::StatusCode::BAD_REQUEST,
            axum::Json(serde_json::json!({ "error": msg })),
        ));
    }
    let req_clone = req.clone();
    let result = tokio::task::spawn_blocking(move || cgs_core::run_bagpipes_studio(&req_clone))
        .await
        .map_err(|e| {
            (
                axum::http::StatusCode::INTERNAL_SERVER_ERROR,
                axum::Json(serde_json::json!({ "error": format!("Bagpipes worker failed: {e}") })),
            )
        })?;

    if prefer_upstream {
        let mut answer = serde_json::json!(result);
        let input = cgs_core::bagpipes_toolkit::upstream_input(&result);
        let shown = match cosmo_igm_upstream::show_package_values(&state, "bagpipes", input, &mut answer).await {
            Ok(()) => {
                let version = answer["upstream_version"].as_str().unwrap_or("").to_string();
                cgs_core::bagpipes_toolkit::refresh_mock_files(&mut answer, &version)
            }
            Err(why) => Err(why),
        };
        match shown {
            Ok(()) => return Ok(axum::Json(answer)),
            Err(why) if backend_pref == backends_api::BackendExecutionMode::Upstream => {
                return Err((
                    axum::http::StatusCode::SERVICE_UNAVAILABLE,
                    axum::Json(serde_json::json!({ "error": why })),
                ));
            }
            Err(_) => {}
        }
    }

    let mut out_val = serde_json::to_value(&result).map_err(|e| {
        (
            axum::http::StatusCode::INTERNAL_SERVER_ERROR,
            axum::Json(serde_json::json!({ "error": format!("Serialization failed: {e}") })),
        )
    })?;
    if let Some(obj) = out_val.as_object_mut() {
        obj.insert(
            "engine_mode".to_string(),
            serde_json::json!("analytical_preview"),
        );
        obj.insert("engine_used".to_string(), serde_json::json!("builtin_rust"));
    }
    Ok(axum::Json(out_val))
}

/// POST `/api/toolkits/bagpipes/upstream` — Direct real upstream BAGPIPES execution in managed `sed` env.
async fn bagpipes_upstream_handler(
    axum::extract::State(state): axum::extract::State<AppState>,
    axum::Json(payload): axum::Json<serde_json::Value>,
) -> (axum::http::StatusCode, axum::Json<serde_json::Value>) {
    let (status, val) = cosmo_igm_upstream::run_managed_python_worker_value(
        &state,
        "bagpipes",
        "upstream_bagpipes_prospector_worker.py",
        &["--toolkit", "bagpipes"],
        payload,
    )
    .await;
    if status == axum::http::StatusCode::OK && val.get("ok").and_then(|v| v.as_bool()) == Some(false)
    {
        return (axum::http::StatusCode::BAD_REQUEST, axum::Json(val));
    }
    (status, axum::Json(val))
}

/// GET `/api/toolkits/bagpipes/status` — Detect optional local Python `bagpipes` engine bridge.
async fn bagpipes_status_handler(
    axum::extract::State(state): axum::extract::State<AppState>,
) -> axum::Json<cgs_core::BagpipesEngineStatus> {
    let managed_py = state
        .envs
        .managed_python_for_toolkit("bagpipes")
        .map(|(_, p)| p.to_string_lossy().into_owned());
    let mut status = tokio::task::spawn_blocking(move || {
        cgs_core::detect_local_bagpipes_engine_with_python(managed_py.as_deref())
    })
    .await
    .unwrap_or_else(|_| cgs_core::BagpipesEngineStatus {
        active_engine: "native_rust".to_string(),
        external_available: false,
        external_version: None,
        python_executable: None,
        note: "Native Rust engine active.".to_string(),
    });
    status.python_executable = None;
    axum::Json(status)
}

/// Run the Prospector Dual-Engine SED Studio (Johnson et al. 2021).
///
/// Accepts a JSON payload matching [`cgs_core::ProspectorRunRequest`]. If `preset` is
/// supplied, preset defaults are seeded first and any explicitly supplied JSON keys override them.
async fn prospector_run_handler(
    axum::extract::State(state): axum::extract::State<AppState>,
    axum::Json(raw_payload): axum::Json<serde_json::Value>,
) -> Result<
    axum::Json<serde_json::Value>,
    (axum::http::StatusCode, axum::Json<serde_json::Value>),
> {
    let Some(override_map) = raw_payload.as_object() else {
        return Err((
            axum::http::StatusCode::BAD_REQUEST,
            axum::Json(serde_json::json!({
                "error": "Invalid Prospector request: expected a JSON object"
            })),
        ));
    };
    let backend_pref = crate::toolkit_guard::backend_mode(&state, "prospector");
    let prefer_upstream =
        cosmo_igm_upstream::prefer_upstream_from_request(backend_pref, &raw_payload);
    let mut base = if let Some(preset_name) = override_map.get("preset").and_then(|v| v.as_str()) {
        serde_json::to_value(cgs_core::ProspectorRunRequest::from_preset(preset_name))
            .unwrap_or_else(|_| serde_json::json!({}))
    } else {
        serde_json::to_value(cgs_core::ProspectorRunRequest::default())
            .unwrap_or_else(|_| serde_json::json!({}))
    };

    if let Some(base_map) = base.as_object_mut() {
        for (k, v) in override_map {
            if !v.is_null() {
                base_map.insert(k.clone(), v.clone());
            }
        }
    }

    let req: cgs_core::ProspectorRunRequest = serde_json::from_value(base).map_err(|err| {
        (
            axum::http::StatusCode::BAD_REQUEST,
            axum::Json(serde_json::json!({ "error": format!("Invalid Prospector request: {err}") })),
        )
    })?;
    if let Some(msg) = req.observed_photometry_error() {
        return Err((
            axum::http::StatusCode::BAD_REQUEST,
            axum::Json(serde_json::json!({ "error": format!("Invalid Prospector request: {msg}") })),
        ));
    }

    let req_clone = req.clone();
    let mut resp = tokio::task::spawn_blocking(move || cgs_core::run_prospector_studio(&req_clone))
        .await
        .map_err(|err| {
            (
                axum::http::StatusCode::INTERNAL_SERVER_ERROR,
                axum::Json(serde_json::json!({ "error": format!("Prospector task failed: {err}") })),
            )
        })?;

    if prefer_upstream {
        let up_req = serde_json::to_value(&req).unwrap_or_else(|_| serde_json::json!({}));
        let (status, val) = cosmo_igm_upstream::run_managed_python_worker_value(
            &state,
            "prospector",
            "upstream_bagpipes_prospector_worker.py",
            &["--toolkit", "prospector"],
            up_req,
        )
        .await;
        if status == axum::http::StatusCode::OK
            && val.get("ok").and_then(|v| v.as_bool()) == Some(true)
            && val.get("engine_mode").and_then(|v| v.as_str()) == Some("upstream")
        {
            let ver = val
                .get("version")
                .and_then(|v| v.as_str())
                .unwrap_or("installed");
            let eng_used = format!("upstream_prospector ({ver})");
            resp.engine_mode = "upstream".to_string();
            if let Ok(mut out_val) = serde_json::to_value(&resp) {
                if let Some(obj) = out_val.as_object_mut() {
                    obj.insert("engine_used".to_string(), serde_json::json!(eng_used));
                    obj.insert("upstream_version".to_string(), serde_json::json!(ver));
                    if let Some(note) = val.get("provenance_note") {
                        obj.insert("provenance_note".to_string(), note.clone());
                    }
                    if let Some(eg) = val.get("env_group") {
                        obj.insert("env_group".to_string(), eg.clone());
                    }
                    obj.insert("upstream_prospector".to_string(), val);
                }
                return Ok(axum::Json(out_val));
            }
        } else if backend_pref == backends_api::BackendExecutionMode::Upstream {
            let raw_err = val
                .get("error")
                .and_then(|v| v.as_str())
                .unwrap_or("Backend execution mode for prospector is set to 'upstream', but astro-prospector is not installed in the managed 'sed' environment.");
            let err_msg = upstream_sed_api::translate_prospector_error(raw_err);
            return Err((
                axum::http::StatusCode::SERVICE_UNAVAILABLE,
                axum::Json(serde_json::json!({ "error": err_msg })),
            ));
        }
    }

    let val = serde_json::to_value(&resp).map_err(|e| {
        (
            axum::http::StatusCode::INTERNAL_SERVER_ERROR,
            axum::Json(serde_json::json!({ "error": format!("Serialization failed: {e}") })),
        )
    })?;
    Ok(axum::Json(val))
}

/// POST `/api/toolkits/prospector/upstream` — Direct real upstream Prospector execution in managed `sed` env.
async fn prospector_upstream_handler(
    axum::extract::State(state): axum::extract::State<AppState>,
    axum::Json(payload): axum::Json<serde_json::Value>,
) -> (axum::http::StatusCode, axum::Json<serde_json::Value>) {
    let (status, mut val) = cosmo_igm_upstream::run_managed_python_worker_value(
        &state,
        "prospector",
        "upstream_bagpipes_prospector_worker.py",
        &["--toolkit", "prospector"],
        payload,
    )
    .await;
    if let Some(obj) = val.as_object_mut() {
        if let Some(raw_err) = obj.get("error").and_then(|v| v.as_str()).map(str::to_owned) {
            obj.insert(
                "error".to_string(),
                serde_json::Value::String(upstream_sed_api::translate_prospector_error(&raw_err)),
            );
        }
    }
    if status == axum::http::StatusCode::OK && val.get("ok").and_then(|v| v.as_bool()) == Some(false)
    {
        return (axum::http::StatusCode::BAD_REQUEST, axum::Json(val));
    }
    (status, axum::Json(val))
}

/// Detect whether local external Prospector (`prospect`, `fsps`, `dynesty`) packages are available.
async fn prospector_bridge_handler(
    axum::extract::State(state): axum::extract::State<AppState>,
) -> Result<
    axum::Json<cgs_core::ProspectorBridgeStatus>,
    (axum::http::StatusCode, axum::Json<serde_json::Value>),
> {
    let managed_py = state
        .envs
        .managed_python_for_toolkit("prospector")
        .map(|(_, p)| p.to_string_lossy().into_owned());
    let status = tokio::task::spawn_blocking(move || {
        cgs_core::detect_prospector_bridge_with_python(managed_py.as_deref())
    })
    .await
    .map_err(|err| {
        (
            axum::http::StatusCode::INTERNAL_SERVER_ERROR,
            axum::Json(serde_json::json!({ "error": format!("Prospector bridge probe failed: {err}") })),
        )
    })?;
    Ok(axum::Json(status))
}

pub use galfit_toolkit_api::{galfit_toolkit_run_handler, galfit_upstream_handler};

/// `GET /api/toolkits/galfit/status` — Detect local external GALFIT / `statmorph`
/// availability for the Dual-Engine bridge (read-only, zero user-controlled arguments).
/// Uses the managed `sed` uv environment when installed and invalidates the cache
/// immediately when the managed `sed` interpreter path changes.
pub async fn galfit_toolkit_status_handler(
    axum::extract::State(state): axum::extract::State<AppState>,
) -> impl axum::response::IntoResponse {
    use axum::response::IntoResponse;
    let managed_py = state
        .envs
        .managed_python_for_toolkit("galfit")
        .map(|(_, p)| p.to_string_lossy().into_owned());
    let py_key = managed_py
        .clone()
        .or_else(|| std::env::var("CGS_PYTHON").ok().filter(|s| !s.trim().is_empty()))
        .unwrap_or_default();
    let galfit_exe_key = std::env::var("GALFIT_EXE").unwrap_or_default();
    let path_key = std::env::var("PATH").unwrap_or_default();
    let cache_key = Some(format!("{py_key}|{galfit_exe_key}|{path_key}"));
    let mutex = GALFIT_STATUS_CACHE.get_or_init(|| tokio::sync::Mutex::new(None));
    let mut guard = mutex.lock().await;
    if let Some((ref cached_key, cached_at, ref status)) = *guard {
        if *cached_key == cache_key && cached_at.elapsed() < TOOLKIT_STATUS_CACHE_TTL {
            let mut headers = axum::http::HeaderMap::new();
            headers.insert(
                axum::http::header::CACHE_CONTROL,
                HeaderValue::from_static("public, max-age=60"),
            );
            return (axum::http::StatusCode::OK, headers, axum::Json(status.clone()))
                .into_response();
        }
    }
    let py_for_probe = managed_py;
    let status = match tokio::time::timeout(
        TOOLKIT_STATUS_PROBE_TIMEOUT,
        tokio::task::spawn_blocking(move || {
            cgs_core::detect_external_galfit_bridge_with_python(py_for_probe.as_deref())
        }),
    )
    .await
    {
        Ok(Ok(detected)) => detected,
        _ => fallback_galfit_status(),
    };
    *guard = Some((cache_key, Instant::now(), status.clone()));
    let mut headers = axum::http::HeaderMap::new();
    headers.insert(
        axum::http::header::CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=60"),
    );
    (axum::http::StatusCode::OK, headers, axum::Json(status)).into_response()
}

async fn xspec_toolkit_run_handler(
    axum::extract::State(state): axum::extract::State<AppState>,
    axum::Json(req): axum::Json<cgs_core::xspec_toolkit::XspecToolkitRequest>,
) -> axum::response::Response {
    use crate::backends_api::BackendExecutionMode;
    use axum::response::IntoResponse;

    let mode = crate::toolkit_guard::backend_mode(&state, "xspec");
    let want_upstream = crate::toolkit_guard::wants_upstream(mode, req.prefer_upstream);

    let mut resp =
        match tokio::task::spawn_blocking(move || cgs_core::xspec_toolkit::run_xspec_toolkit(&req))
            .await
        {
            Ok(Ok(resp)) => resp,
            Ok(Err(msg)) => {
                return (
                    axum::http::StatusCode::BAD_REQUEST,
                    axum::Json(serde_json::json!({ "error": msg })),
                )
                    .into_response();
            }
            Err(err) => {
                return (
                    axum::http::StatusCode::INTERNAL_SERVER_ERROR,
                    axum::Json(serde_json::json!({ "error": format!("XSPEC worker failed: {err}") })),
                )
                    .into_response();
            }
        };

    if want_upstream {
        let bin_opt = cgs_core::xspec_toolkit::resolve_xspec_binary();
        match bin_opt {
            Some(bin_path) => {
                let exec_res = tokio::task::spawn_blocking(move || {
                    let r = cgs_core::xspec_toolkit::execute_local_xspec_binary(
                        &bin_path,
                        &mut resp,
                        cgs_core::xspec_toolkit::LOCAL_XSPEC_TIMEOUT,
                    );
                    (resp, r)
                })
                .await;
                match exec_res {
                    Ok((updated, Ok(()))) => {
                        return (axum::http::StatusCode::OK, axum::Json(updated)).into_response();
                    }
                    Ok((updated, Err(reason))) => {
                        if mode == BackendExecutionMode::Upstream {
                            return (
                                axum::http::StatusCode::SERVICE_UNAVAILABLE,
                                axum::Json(serde_json::json!({
                                    "error": format!("Upstream XSPEC execution did not succeed in 'upstream' mode: {reason}"),
                                    "engine_mode": "analytical_preview",
                                    "upstream_executed": false,
                                })),
                            )
                                .into_response();
                        }
                        return (axum::http::StatusCode::OK, axum::Json(updated)).into_response();
                    }
                    Err(join_err) => {
                        return (
                            axum::http::StatusCode::INTERNAL_SERVER_ERROR,
                            axum::Json(serde_json::json!({
                                "error": format!("Local XSPEC execution task failed: {join_err}")
                            })),
                        )
                            .into_response();
                    }
                }
            }
            None => {
                let reason =
                    "No local HEASoft xspec binary detected on $HEADAS/bin/xspec, XSPEC_EXE, or PATH; showing Analytical Preview."
                        .to_string();
                if mode == BackendExecutionMode::Upstream {
                    return (
                        axum::http::StatusCode::SERVICE_UNAVAILABLE,
                        axum::Json(serde_json::json!({
                            "error": format!("Upstream XSPEC unavailable in 'upstream' mode: {reason}"),
                            "engine_mode": "analytical_preview",
                            "upstream_executed": false,
                        })),
                    )
                        .into_response();
                }
                resp.upstream_note = Some(reason);
            }
        }
    }

    (axum::http::StatusCode::OK, axum::Json(resp)).into_response()
}

async fn xspec_toolkit_status_handler() -> axum::Json<cgs_core::xspec_toolkit::XspecBridgeStatus> {
    let status = tokio::task::spawn_blocking(cgs_core::xspec_toolkit::detect_external_xspec_bridge)
        .await
        .unwrap_or_else(|_| cgs_core::xspec_toolkit::XspecBridgeStatus {
            native_engine: "cgs-core::xspec_toolkit".to_string(),
            native_available: true,
            xspec_available: false,
            sherpa_available: false,
            sherpa_version: None,
            active_mode: "native_rust".to_string(),
            export_formats: vec![
                "xspec_fit.xcm".to_string(),
                "run_sherpa.py".to_string(),
                "xspec_sherpa_refs.bib".to_string(),
            ],
        });
    axum::Json(status)
}

const VPFIT_BRIDGE_CACHE_TTL: Duration = Duration::from_secs(60);
const VPFIT_BRIDGE_PROBE_TIMEOUT: Duration = Duration::from_secs(3);

static VPFIT_BRIDGE_CACHE: std::sync::OnceLock<
    tokio::sync::Mutex<Option<(String, std::time::Instant, cgs_core::VpfitBridgeStatus)>>,
> = std::sync::OnceLock::new();

async fn vpfit_toolkit_run_handler(
    axum::extract::State(state): axum::extract::State<AppState>,
    axum::Json(req): axum::Json<cgs_core::VpfitRequest>,
) -> impl axum::response::IntoResponse {
    use crate::backends_api::BackendExecutionMode;

    let mode = crate::toolkit_guard::backend_mode(&state, "vpfit");
    let want_upstream = crate::toolkit_guard::wants_upstream(mode, req.prefer_upstream);

    let mut res = match tokio::task::spawn_blocking(move || cgs_core::evaluate_vpfit_studio(&req))
        .await
    {
        Ok(Ok(res)) => res,
        Ok(Err(msg)) => {
            return (
                axum::http::StatusCode::BAD_REQUEST,
                axum::Json(serde_json::json!({ "error": msg })),
            );
        }
        Err(_) => {
            return (
                axum::http::StatusCode::INTERNAL_SERVER_ERROR,
                axum::Json(serde_json::json!({ "error": "VPFIT evaluation task failed" })),
            );
        }
    };

    if want_upstream {
        match cgs_core::vpfit_toolkit::resolve_vpfit_binary() {
            Some(bin_path) => {
                let exec_res = tokio::task::spawn_blocking(move || {
                    let r = cgs_core::vpfit_toolkit::execute_local_vpfit_binary(
                        &bin_path,
                        &mut res,
                        cgs_core::vpfit_toolkit::LOCAL_VPFIT_TIMEOUT,
                    );
                    (res, r)
                })
                .await;
                match exec_res {
                    Ok((updated, Ok(()))) => {
                        return (axum::http::StatusCode::OK, axum::Json(serde_json::json!(updated)));
                    }
                    Ok((updated, Err(reason))) => {
                        if mode == BackendExecutionMode::Upstream {
                            return (
                                axum::http::StatusCode::SERVICE_UNAVAILABLE,
                                axum::Json(serde_json::json!({
                                    "error": format!("Upstream VPFIT execution did not succeed in 'upstream' mode: {reason}"),
                                    "engine_mode": "analytical_preview",
                                    "upstream_executed": false,
                                })),
                            );
                        }
                        return (axum::http::StatusCode::OK, axum::Json(serde_json::json!(updated)));
                    }
                    Err(_) => {
                        return (
                            axum::http::StatusCode::INTERNAL_SERVER_ERROR,
                            axum::Json(serde_json::json!({
                                "error": "Local VPFIT execution task failed"
                            })),
                        );
                    }
                }
            }
            None => {
                let reason =
                    "No local VPFIT binary detected on VPFIT_EXE or PATH; showing Analytical Preview."
                        .to_string();
                if mode == BackendExecutionMode::Upstream {
                    return (
                        axum::http::StatusCode::SERVICE_UNAVAILABLE,
                        axum::Json(serde_json::json!({
                            "error": format!("Upstream VPFIT unavailable in 'upstream' mode: {reason}"),
                            "engine_mode": "analytical_preview",
                            "upstream_executed": false,
                        })),
                    );
                }
                res.upstream_note = Some(reason);
            }
        }
    }

    (axum::http::StatusCode::OK, axum::Json(serde_json::json!(res)))
}

fn fallback_vpfit_bridge_status() -> cgs_core::VpfitBridgeStatus {
    cgs_core::VpfitBridgeStatus {
        native_engine: "HaloSight Native Rust Faddeeva/Voigt Engine".to_string(),
        native_available: true,
        vpfit: cgs_core::VpfitExternalToolStatus {
            name: "VPFIT (Carswell & Webb 2014)".to_string(),
            available: false,
            executable_path: None,
            install_hint: "Install VPFIT v12+ from https://people.ast.cam.ac.uk/~rfc/vpfit.html"
                .to_string(),
            invocation_example: "vpfit < vpfit.f26".to_string(),
        },
        voigtfit: cgs_core::VpfitExternalToolStatus {
            name: "VoigtFit (Krogager 2018)".to_string(),
            available: false,
            executable_path: None,
            install_hint: "pip install VoigtFit".to_string(),
            invocation_example: "python3 run_voigtfit.py".to_string(),
        },
        recommended_mode: "native_rust".to_string(),
        workflow_note: "Evaluate tied thermal/turbulent models instantaneously in the native Rust engine, then export vpfit.f26 or run_voigtfit.py for local full-covariance minimization."
            .to_string(),
    }
}

fn detect_vpfit_bridge_status(preferred_python: Option<&str>) -> cgs_core::VpfitBridgeStatus {
    let vpfit_cmd = cgs_core::probe_external_binary(Some("VPFIT_EXE"), &["vpfit", "vpfit12"])
        .map(|p| cgs_core::path_free_binary_label(&p, "vpfit"));
    let vf_bridge =
        cgs_core::voigtfit_toolkit::detect_local_voigtfit_bridge_with_python(preferred_python);
    let voigtfit_available = vf_bridge.python_voigtfit_available;
    let voigtfit_cmd = if voigtfit_available {
        Some(
            vf_bridge
                .python_voigtfit_version
                .map(|v| format!("python3 (VoigtFit {v})"))
                .unwrap_or_else(|| "python3".to_string()),
        )
    } else {
        None
    };

    let vpfit_available = vpfit_cmd.is_some();
    let recommended_mode = if vpfit_available || voigtfit_available {
        "dual_engine_bridge"
    } else {
        "native_rust"
    }
    .to_string();

    cgs_core::VpfitBridgeStatus {
        native_engine: "HaloSight Native Rust Faddeeva/Voigt Engine".to_string(),
        native_available: true,
        vpfit: cgs_core::VpfitExternalToolStatus {
            name: "VPFIT (Carswell & Webb 2014)".to_string(),
            available: vpfit_available,
            executable_path: vpfit_cmd,
            install_hint: "Install VPFIT v12+ from https://people.ast.cam.ac.uk/~rfc/vpfit.html"
                .to_string(),
            invocation_example: "vpfit < vpfit.f26".to_string(),
        },
        voigtfit: cgs_core::VpfitExternalToolStatus {
            name: "VoigtFit (Krogager 2018)".to_string(),
            available: voigtfit_available,
            executable_path: voigtfit_cmd,
            install_hint: "pip install VoigtFit".to_string(),
            invocation_example: "python3 run_voigtfit.py".to_string(),
        },
        recommended_mode,
        workflow_note: "Evaluate tied thermal/turbulent models instantaneously in the native Rust engine, then export vpfit.f26 or run_voigtfit.py for local full-covariance minimization."
            .to_string(),
    }
}

async fn vpfit_toolkit_bridge_handler(
    axum::extract::State(state): axum::extract::State<AppState>,
) -> impl axum::response::IntoResponse {
    let managed_py = state
        .envs
        .managed_python_for_toolkit("voigtfit")
        .map(|(_, p)| p.to_string_lossy().into_owned());
    let cache_key = format!(
        "{}|{}|{}",
        cgs_core::python_env_cache_key(managed_py.as_deref()),
        std::env::var("VPFIT_EXE").unwrap_or_default(),
        std::env::var("PATH").unwrap_or_default(),
    );
    let cache = VPFIT_BRIDGE_CACHE.get_or_init(|| tokio::sync::Mutex::new(None));
    let mut guard = cache.lock().await;
    let mut headers = axum::http::HeaderMap::new();
    headers.insert(
        axum::http::header::CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=60"),
    );
    if let Some((ref cached_key, cached_at, ref status)) = *guard {
        if *cached_key == cache_key && cached_at.elapsed() < VPFIT_BRIDGE_CACHE_TTL {
            return (axum::http::StatusCode::OK, headers, axum::Json(status.clone()));
        }
    }
    let status = match tokio::time::timeout(
        VPFIT_BRIDGE_PROBE_TIMEOUT,
        tokio::task::spawn_blocking(move || detect_vpfit_bridge_status(managed_py.as_deref())),
    )
    .await
    {
        Ok(Ok(detected)) => detected,
        _ => fallback_vpfit_bridge_status(),
    };
    *guard = Some((cache_key, std::time::Instant::now(), status.clone()));
    (axum::http::StatusCode::OK, headers, axum::Json(status))
}

/// Strip raw host filesystem paths from CLOUDY external bridge status before serializing HTTP responses.
fn redact_cloudy_bridge_status(
    mut status: cgs_core::cloudy_toolkit::CloudyExternalBridgeStatus,
) -> cgs_core::cloudy_toolkit::CloudyExternalBridgeStatus {
    status.binary_path = None;
    status
}

/// Run the CLOUDY Photoionization & Cooling Studio (`POST /api/toolkits/cloudy/run`).
async fn cloudy_toolkit_run_handler(
    axum::extract::State(state): axum::extract::State<AppState>,
    axum::Json(req): axum::Json<cgs_core::cloudy_toolkit::CloudyToolkitRequest>,
) -> axum::response::Response {
    use axum::response::IntoResponse;
    let mode = crate::toolkit_guard::backend_mode(&state, "cloudy");
    let allow_upstream = crate::toolkit_guard::wants_upstream(mode, req.prefer_upstream);
    let mut resp = match tokio::task::spawn_blocking(move || {
        cgs_core::cloudy_toolkit::run_cloudy_toolkit_with_mode(&req, allow_upstream)
    })
    .await
    {
        Ok(resp) => resp,
        Err(e) => {
            return (
                axum::http::StatusCode::INTERNAL_SERVER_ERROR,
                axum::Json(serde_json::json!({
                    "error": format!("CLOUDY toolkit worker failed: {e}")
                })),
            )
                .into_response();
        }
    };

    resp.external_bridge = redact_cloudy_bridge_status(resp.external_bridge);
    (axum::http::StatusCode::OK, axum::Json(resp)).into_response()
}

/// Report local external CLOUDY engine bridge status (`GET /api/toolkits/cloudy/status`).
async fn cloudy_toolkit_status_handler() -> axum::response::Response {
    use axum::response::IntoResponse;
    let env_key: CloudyStatusCacheKey = (std::env::var_os("CLOUDY_EXE"), std::env::var_os("PATH"));
    let mutex = CLOUDY_STATUS_CACHE.get_or_init(|| tokio::sync::Mutex::new(None));
    let mut guard = mutex.lock().await;
    if let Some((ref cached_key, cached_at, ref status)) = *guard {
        if *cached_key == env_key && cached_at.elapsed() < TOOLKIT_STATUS_CACHE_TTL {
            let mut headers = axum::http::HeaderMap::new();
            headers.insert(
                axum::http::header::CACHE_CONTROL,
                HeaderValue::from_static("public, max-age=60"),
            );
            return (axum::http::StatusCode::OK, headers, axum::Json(status.clone()))
                .into_response();
        }
    }
    let status = match tokio::time::timeout(
        TOOLKIT_STATUS_PROBE_TIMEOUT,
        tokio::task::spawn_blocking(|| {
            redact_cloudy_bridge_status(cgs_core::cloudy_toolkit::detect_local_cloudy_bridge())
        }),
    )
    .await
    {
        Ok(Ok(detected)) => detected,
        _ => fallback_cloudy_status(),
    };
    *guard = Some((env_key, Instant::now(), status.clone()));
    let mut headers = axum::http::HeaderMap::new();
    headers.insert(
        axum::http::header::CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=60"),
    );
    (axum::http::StatusCode::OK, headers, axum::Json(status)).into_response()
}

#[derive(Debug, serde::Deserialize, Default)]
pub struct CigaleToolkitApiRequest {
    #[serde(default)]
    pub preset: Option<String>,
    #[serde(default)]
    pub redshift: Option<f64>,
    #[serde(default)]
    pub log10_mstar_msun: Option<f64>,
    #[serde(default)]
    pub sfr_msun_yr: Option<f64>,
    #[serde(default)]
    pub age_gyr: Option<f64>,
    #[serde(default)]
    pub tau_main_gyr: Option<f64>,
    #[serde(default)]
    pub metallicity: Option<f64>,
    #[serde(default)]
    pub av_mag: Option<f64>,
    #[serde(default)]
    pub uv_bump_amplitude: Option<f64>,
    #[serde(default)]
    pub powerlaw_slope: Option<f64>,
    #[serde(default)]
    pub dust_model: Option<String>,
    #[serde(default)]
    pub q_pah: Option<f64>,
    #[serde(default)]
    pub u_min: Option<f64>,
    #[serde(default)]
    pub gamma_dust: Option<f64>,
    #[serde(default)]
    pub alpha_dale: Option<f64>,
    #[serde(default)]
    pub agn_model: Option<String>,
    #[serde(default)]
    pub frac_agn: Option<f64>,
    #[serde(default)]
    pub viewing_angle_deg: Option<f64>,
    #[serde(default)]
    pub tau_97: Option<f64>,
    #[serde(default)]
    pub q_ir: Option<f64>,
    #[serde(default)]
    pub alpha_sync: Option<f64>,
    #[serde(default)]
    pub r_agn_radio: Option<f64>,
    #[serde(default)]
    pub num_points: Option<usize>,
    #[serde(default)]
    pub pcigale_ini: Option<String>,
    #[serde(default)]
    pub uploaded_rows: Option<Vec<serde_json::Value>>,
    #[serde(default)]
    pub prefer_upstream: Option<bool>,
    #[serde(default)]
    pub engine_mode: Option<String>,
}

/// `POST /api/toolkits/cigale/run` — Run the CIGALE UV-to-Radio Energy-Balance SED engine
/// (native Rust Analytical Preview, or real `uv`-managed upstream `pcigale` when
/// `BackendExecutionMode::Upstream`, `prefer_upstream=true`, or `engine_mode="upstream"`).
pub async fn cigale_toolkit_run_handler(
    axum::extract::State(state): axum::extract::State<AppState>,
    axum::Json(raw): axum::Json<serde_json::Value>,
) -> axum::response::Response {
    use axum::response::IntoResponse;
    use cgs_core::cigale_toolkit::{
        run_cigale_sed, CigaleAgnModel, CigaleDustModel, CigalePreset,
    };

    if !raw.is_object() {
        return (
            axum::http::StatusCode::BAD_REQUEST,
            axum::Json(serde_json::json!({ "error": "cigale request body must be a JSON object" })),
        )
            .into_response();
    }

    let mode = crate::toolkit_guard::backend_mode(&state, "cigale");
    let want_upstream = cosmo_igm_upstream::prefer_upstream_from_request(mode, &raw);

    let payload = match serde_json::from_value::<CigaleToolkitApiRequest>(raw) {
        Ok(p) => p,
        Err(e) => {
            return (
                axum::http::StatusCode::BAD_REQUEST,
                axum::Json(serde_json::json!({
                    "error": format!("Invalid CIGALE request payload: {e}")
                })),
            )
                .into_response();
        }
    };

    let preset = match payload.preset.as_deref() {
        Some(raw) if !raw.trim().is_empty() => match CigalePreset::from_name(raw) {
            Some(p) => p,
            None => {
                return (
                    axum::http::StatusCode::BAD_REQUEST,
                    axum::Json(serde_json::json!({
                        "error": format!("Unsupported CIGALE preset '{raw}'")
                    })),
                )
                    .into_response();
            }
        },
        _ => CigalePreset::StarFormingSpiral,
    };

    let mut req = preset.default_request();
    if let Some(raw) = payload.dust_model.as_deref().filter(|s| !s.trim().is_empty()) {
        match CigaleDustModel::from_name(raw) {
            Some(m) => req.dust_model = m,
            None => {
                return (
                    axum::http::StatusCode::BAD_REQUEST,
                    axum::Json(serde_json::json!({
                        "error": format!("Unsupported CIGALE dust_model '{raw}'")
                    })),
                )
                    .into_response();
            }
        }
    }
    if let Some(raw) = payload.agn_model.as_deref().filter(|s| !s.trim().is_empty()) {
        match CigaleAgnModel::from_name(raw) {
            Some(m) => req.agn_model = m,
            None => {
                return (
                    axum::http::StatusCode::BAD_REQUEST,
                    axum::Json(serde_json::json!({
                        "error": format!("Unsupported CIGALE agn_model '{raw}'")
                    })),
                )
                    .into_response();
            }
        }
    }

    if let Some(v) = payload.redshift.filter(|v| v.is_finite()) {
        req.redshift = v;
    }
    if let Some(v) = payload.log10_mstar_msun.filter(|v| v.is_finite()) {
        req.log10_mstar_msun = v;
    }
    if let Some(v) = payload.sfr_msun_yr.filter(|v| v.is_finite()) {
        req.sfr_msun_yr = v;
    }
    if let Some(v) = payload.age_gyr.filter(|v| v.is_finite()) {
        req.age_gyr = v;
    }
    if let Some(v) = payload.tau_main_gyr.filter(|v| v.is_finite()) {
        req.tau_main_gyr = v;
    }
    if let Some(v) = payload.metallicity.filter(|v| v.is_finite()) {
        req.metallicity = v;
    }
    if let Some(v) = payload.av_mag.filter(|v| v.is_finite()) {
        req.av_mag = v;
    }
    if let Some(v) = payload.uv_bump_amplitude.filter(|v| v.is_finite()) {
        req.uv_bump_amplitude = v;
    }
    if let Some(v) = payload.powerlaw_slope.filter(|v| v.is_finite()) {
        req.powerlaw_slope = v;
    }
    if let Some(v) = payload.q_pah.filter(|v| v.is_finite()) {
        req.q_pah = v;
    }
    if let Some(v) = payload.u_min.filter(|v| v.is_finite()) {
        req.u_min = v;
    }
    if let Some(v) = payload.gamma_dust.filter(|v| v.is_finite()) {
        req.gamma_dust = v;
    }
    if let Some(v) = payload.alpha_dale.filter(|v| v.is_finite()) {
        req.alpha_dale = v;
    }
    if let Some(v) = payload.frac_agn.filter(|v| v.is_finite()) {
        req.frac_agn = v;
    }
    if let Some(v) = payload.viewing_angle_deg.filter(|v| v.is_finite()) {
        req.viewing_angle_deg = v;
    }
    if let Some(v) = payload.tau_97.filter(|v| v.is_finite()) {
        req.tau_97 = v;
    }
    if let Some(v) = payload.q_ir.filter(|v| v.is_finite()) {
        req.q_ir = v;
    }
    if let Some(v) = payload.alpha_sync.filter(|v| v.is_finite()) {
        req.alpha_sync = v;
    }
    if let Some(v) = payload.r_agn_radio.filter(|v| v.is_finite()) {
        req.r_agn_radio = v;
    }
    if let Some(n) = payload.num_points {
        req.num_points = n;
    }

    let result = match tokio::task::spawn_blocking(move || run_cigale_sed(&req)).await {
        Ok(result) => result,
        Err(join_err) => {
            return (
                axum::http::StatusCode::INTERNAL_SERVER_ERROR,
                axum::Json(serde_json::json!({
                    "error": format!("CIGALE solver task failed: {join_err}")
                })),
            )
                .into_response();
        }
    };

    let mut fallback_reason: Option<String> = None;
    if want_upstream {
        let ini_for_worker = payload
            .pcigale_ini
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&result.pcigale_ini);
        let worker_payload = serde_json::json!({
            "pcigale_ini": ini_for_worker,
            "redshift": result.redshift,
            "uploaded_rows": payload.uploaded_rows.clone().unwrap_or_default(),
        });
        let (status, worker_out) = cosmo_igm_upstream::run_managed_python_worker_value(
            &state,
            "cigale",
            "upstream_cosmo_igm_worker.py",
            &["--toolkit", "cigale"],
            worker_payload,
        )
        .await;
        if status == axum::http::StatusCode::OK
            && worker_out.get("ok").and_then(|v| v.as_bool()) == Some(true)
            && worker_out.get("engine_mode").and_then(|v| v.as_str()) == Some("upstream")
        {
            if let Ok(mut out_val) = serde_json::to_value(&result) {
                if let Some(obj) = out_val.as_object_mut() {
                    let ver = worker_out
                        .get("version")
                        .and_then(|v| v.as_str())
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .unwrap_or("installed");
                    obj.insert("engine_mode".to_string(), serde_json::json!("upstream"));
                    obj.insert(
                        "engine_used".to_string(),
                        serde_json::json!(format!("upstream_pcigale ({ver})")),
                    );
                    obj.insert("upstream_package".to_string(), serde_json::json!("pcigale"));
                    obj.insert("upstream_version".to_string(), serde_json::json!(ver));
                    obj.insert(
                        "provenance_note".to_string(),
                        serde_json::json!(format!(
                            "Executed real upstream pcigale {ver} (pcigale check + pcigale run) in managed 'cigale' environment."
                        )),
                    );
                    obj.insert("upstream_result".to_string(), worker_out.clone());
                    if let Some(eg) = worker_out.get("env_group") {
                        obj.insert("env_group".to_string(), eg.clone());
                    }
                    return (axum::http::StatusCode::OK, axum::Json(out_val)).into_response();
                }
            }
        } else {
            let reason = worker_out
                .get("error")
                .and_then(|v| v.as_str())
                .unwrap_or("pcigale is not installed in the managed 'cigale' environment")
                .to_string();
            if mode == backends_api::BackendExecutionMode::Upstream {
                return (
                    axum::http::StatusCode::SERVICE_UNAVAILABLE,
                    axum::Json(serde_json::json!({
                        "error": format!("Upstream pcigale execution did not succeed in 'upstream' mode: {reason}"),
                        "engine_mode": "analytical_preview",
                    })),
                )
                    .into_response();
            }
            fallback_reason = Some(reason);
        }
    }

    match serde_json::to_value(&result) {
        Ok(mut out_val) => {
            if let Some(obj) = out_val.as_object_mut() {
                obj.insert(
                    "engine_mode".to_string(),
                    serde_json::json!("analytical_preview"),
                );
                obj.insert(
                    "engine_used".to_string(),
                    serde_json::json!("Analytical Preview (cgs-core::cigale_toolkit)"),
                );
                if let Some(reason) = fallback_reason {
                    obj.insert(
                        "upstream_fallback_reason".to_string(),
                        serde_json::json!(reason),
                    );
                }
            }
            (axum::http::StatusCode::OK, axum::Json(out_val)).into_response()
        }
        Err(_) => (axum::http::StatusCode::OK, axum::Json(result)).into_response(),
    }
}

/// Dual-engine status payload for the CIGALE toolkit (native Rust + optional local `pcigale` CLI).
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct CigaleEngineStatus {
    pub toolkit: String,
    pub native_engine: String,
    pub native_available: bool,
    pub external_engine: String,
    pub external_available: bool,
    pub external_binary: Option<String>,
    pub external_version: Option<String>,
    pub export_format: String,
    pub mode: String,
    #[serde(default)]
    pub env_group: Option<String>,
}

async fn probe_pcigale_cli_version(python_exe: &str) -> Option<String> {
    let py_path = std::path::Path::new(python_exe);
    let candidate = py_path.parent()?.join("pcigale");
    if !candidate.is_file() {
        return None;
    }
    let probed = crate::pyneb_toolkit_api::run_bounded_command(
        &candidate,
        &["--version"],
        std::time::Duration::from_secs(2),
        crate::pyneb_toolkit_api::TOOLKIT_PROBE_MAX_STDOUT_BYTES,
        8 * 1024,
    )
    .await
    .ok()?;
    if !probed.status.success() {
        return None;
    }
    let combined = if !probed.stdout.is_empty() {
        String::from_utf8_lossy(&probed.stdout).into_owned()
    } else {
        String::from_utf8_lossy(&probed.stderr).into_owned()
    };
    combined
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .map(|l| l.chars().take(120).collect())
}

/// `GET /api/toolkits/cigale/status` — Report Dual-Engine availability (Analytical Preview + optional `pcigale`
/// in the exact Python interpreter that `POST /api/toolkits/cigale/upstream` executes).
pub async fn cigale_toolkit_status_handler(
    axum::extract::State(state): axum::extract::State<AppState>,
) -> axum::Json<CigaleEngineStatus> {
    let probe = cosmo_igm_upstream::probe_managed_packages(&state, "cigale", &["pcigale"]).await;
    let mut external_available = false;
    let mut external_version = probe.packages.get("pcigale").cloned().flatten();
    if external_version.is_some() {
        external_available = true;
        if external_version.as_deref() == Some("installed") {
            let (python_exe, _) = state
                .envs
                .toolkit_python("cigale", crate::resolve_python_executable);
            if let Some(cli_ver) = probe_pcigale_cli_version(&python_exe).await {
                external_version = Some(cli_ver);
            }
        }
    }

    axum::Json(CigaleEngineStatus {
        toolkit: "cigale".to_string(),
        native_engine: "cgs-core::cigale_toolkit".to_string(),
        native_available: true,
        external_engine: "pcigale".to_string(),
        external_available,
        // Never leak raw host filesystem paths in API responses.
        external_binary: if external_available {
            Some("pcigale".to_string())
        } else {
            None
        },
        external_version,
        export_format: "pcigale.ini".to_string(),
        mode: "dual_engine".to_string(),
        env_group: probe.env_group.map(str::to_string),
    })
}


#[cfg(test)]
#[path = "lib_tests.rs"]
mod tests;

/// `POST /api/toolkits/skirt/run` — Run SKIRT / RADMC-3D 3D Dust Radiative Transfer preview
/// (or local SKIRT 9 binary when installed and allowed) and generate `halosight.ski`,
/// `radmc3d.inp`, `run_radmc3d.py`, and BibTeX exports.
async fn skirt_toolkit_run_handler(
    axum::extract::State(state): axum::extract::State<AppState>,
    axum::Json(req): axum::Json<cgs_core::skirt_toolkit::SkirtToolkitRequest>,
) -> axum::response::Response {
    use axum::response::IntoResponse;
    let mode = crate::toolkit_guard::backend_mode(&state, "skirt");
    let allow_upstream = crate::toolkit_guard::wants_upstream(mode, req.prefer_upstream);

    match tokio::task::spawn_blocking(move || {
        cgs_core::skirt_toolkit::run_skirt_toolkit_with_mode(&req, allow_upstream)
    })
    .await
    {
        Ok(resp) => (axum::http::StatusCode::OK, axum::Json(resp)).into_response(),
        Err(join_err) => (
            axum::http::StatusCode::INTERNAL_SERVER_ERROR,
            axum::Json(serde_json::json!({
                "error": format!("SKIRT toolkit worker failed: {join_err}")
            })),
        )
            .into_response(),
    }
}

/// `GET /api/toolkits/skirt/engines` — Report Dual-Engine availability for native Rust preview
/// and optional local `skirt` / `radmc3d` binaries on `PATH`.
async fn skirt_toolkit_engines_handler() -> axum::response::Response {
    cached_toolkit_status_response(
        &SKIRT_STATUS_CACHE,
        cgs_core::skirt_toolkit::detect_local_rt_engines,
        fallback_skirt_status,
    )
    .await
}

#[cfg(test)]
pub(crate) mod test_temp {
    use std::collections::HashMap;
    use std::path::{Component, Path, PathBuf};
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::{Arc, Mutex, OnceLock, Weak};

    static TEST_TMP_SEQ: AtomicU64 = AtomicU64::new(0);
    static ACTIVE_GUARDS: OnceLock<Mutex<HashMap<PathBuf, Weak<TestTempDirInner>>>> =
        OnceLock::new();

    fn active_guards() -> &'static Mutex<HashMap<PathBuf, Weak<TestTempDirInner>>> {
        ACTIVE_GUARDS.get_or_init(|| Mutex::new(HashMap::new()))
    }

    fn run_root() -> PathBuf {
        std::env::temp_dir().join(format!("cgs-test-run-{}", std::process::id()))
    }

    /// Return a unique test directory path scoped by PID and a process-wide atomic counter,
    /// preventing collisions across parallel tests, concurrent `cargo test` runs, and multiple
    /// users on shared hosts. Passing this path (or any descendant) to `AppState::new`
    /// automatically attaches a refcounted RAII cleanup guard.
    pub(crate) fn unique_test_dir(tag: &str) -> PathBuf {
        let seq = TEST_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        run_root().join(format!("{tag}-{seq}"))
    }

    struct TestTempDirInner(PathBuf);

    impl Drop for TestTempDirInner {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
            if let Ok(mut map) = active_guards().lock() {
                if map.get(&self.0).is_some_and(|w| w.strong_count() == 0) {
                    map.remove(&self.0);
                }
            }
            // Remove the process-scoped run root once its last test directory is gone.
            let _ = std::fs::remove_dir(run_root());
        }
    }

    /// Refcounted RAII-managed unique test directory that cleans itself up once the last
    /// owner (explicit guard or `AppState`) drops.
    #[derive(Clone)]
    pub(crate) struct TestTempDir(Arc<TestTempDirInner>);

    impl TestTempDir {
        pub(crate) fn new(tag: &str) -> Self {
            let path = unique_test_dir(tag);
            let _ = std::fs::create_dir_all(&path);
            guard_for_path(&path).expect("unique_test_dir is always under run_root")
        }

        pub(crate) fn path(&self) -> &Path {
            &self.0 .0
        }
    }

    impl AsRef<Path> for TestTempDir {
        fn as_ref(&self) -> &Path {
            &self.0 .0
        }
    }

    pub(crate) fn guard_for_path(path: &Path) -> Option<TestTempDir> {
        let root = run_root();
        let rel = path.strip_prefix(&root).ok()?;
        let first = rel.components().find_map(|c| match c {
            Component::Normal(name) => Some(name),
            _ => None,
        })?;
        let dir = root.join(first);
        let mut map = active_guards().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(existing) = map.get(&dir).and_then(Weak::upgrade) {
            return Some(TestTempDir(existing));
        }
        let inner = Arc::new(TestTempDirInner(dir.clone()));
        map.insert(dir, Arc::downgrade(&inner));
        Some(TestTempDir(inner))
    }

    pub(crate) fn guards_for_paths(paths: &[&Path]) -> Vec<TestTempDir> {
        let mut guards: Vec<TestTempDir> = Vec::new();
        for path in paths {
            if let Some(g) = guard_for_path(path) {
                if !guards.iter().any(|existing| Arc::ptr_eq(&existing.0, &g.0)) {
                    guards.push(g);
                }
            }
        }
        guards
    }

    #[test]
    fn unique_test_dir_scopes_by_pid_and_monotonic_counter() {
        let a = unique_test_dir("cgs-scope-check");
        let b = unique_test_dir("cgs-scope-check");
        assert_ne!(a, b);
        let pid = std::process::id().to_string();
        assert!(a.to_string_lossy().contains(&pid));
        assert!(b.to_string_lossy().contains(&pid));
    }

    #[test]
    fn test_temp_dir_creates_and_cleans_up_on_drop() {
        let dir_path = {
            let dir = TestTempDir::new("cgs-raii-check");
            let p = dir.path().to_path_buf();
            assert!(p.is_dir());
            std::fs::write(p.join("marker.txt"), b"ok").unwrap();
            p
        };
        assert!(!dir_path.exists());
    }

    #[test]
    fn app_state_cleans_up_unique_test_dir_on_drop() {
        let root_dir = unique_test_dir("cgs-appstate-cleanup");
        let cache_sub = root_dir.join("cache");
        std::fs::create_dir_all(&cache_sub).unwrap();
        std::fs::write(cache_sub.join("artifact.bin"), b"123").unwrap();

        let state_a = crate::AppState::new(root_dir.join("ui-nonexistent"), &cache_sub);
        let state_b = crate::AppState::new(&root_dir, &root_dir);
        assert!(root_dir.is_dir());

        drop(state_a);
        assert!(
            root_dir.is_dir(),
            "shared unique_test_dir must remain alive while another AppState references it"
        );

        drop(state_b);
        assert!(
            !root_dir.exists(),
            "unique_test_dir must be removed once the last referencing AppState drops"
        );
    }

    #[tokio::test]
    async fn serve_docs_file_rejects_oversized_asset_with_payload_too_large() {
        let dir = TestTempDir::new("cgs-docs-oversize");
        let big_file = dir.path().join("huge.bin");
        let f = std::fs::File::create(&big_file).unwrap();
        // Sparse 17 MiB file (> 16 MiB MAX_DOCS_ASSET_BYTES) without writing 17 MiB to disk.
        f.set_len(17 * 1024 * 1024).unwrap();
        drop(f);

        let resp = crate::serve_docs_file(dir.path(), "huge.bin", false, true).await;
        assert_eq!(resp.status(), axum::http::StatusCode::PAYLOAD_TOO_LARGE);
    }

    #[test]
    fn default_engine_used_is_spliced_without_touching_other_bytes() {
        let body = br#" {"a":0.1000000000000000055511151231257827,"b":[1,2]}"#;
        let out = crate::with_default_engine_used(body).expect("object without engine_used");
        assert_eq!(
            std::str::from_utf8(&out).unwrap(),
            r#" {"engine_used":"builtin_rust","a":0.1000000000000000055511151231257827,"b":[1,2]}"#
        );
        assert_eq!(
            crate::with_default_engine_used(b"{}").as_deref(),
            Some(&br#"{"engine_used":"builtin_rust"}"#[..])
        );
        // A handler that reports its own engine (pyneb, rbcodes) keeps it; nested keys do not count.
        assert!(crate::with_default_engine_used(br#"{"engine_used":"external_pyneb"}"#).is_none());
        let nested = crate::with_default_engine_used(br#"{"x":{"engine_used":"y"}}"#).unwrap();
        assert!(nested.starts_with(br#"{"engine_used":"builtin_rust","#));
        assert!(crate::with_default_engine_used(b"[1,2]").is_none());
        assert!(crate::with_default_engine_used(b"not json").is_none());
    }
}

pub mod ppxf_toolkit_api {
    // Axum HTTP handlers for the pPXF Full-Spectrum Stellar Kinematics & Gas Fitting Studio:
    // - `GET /api/toolkits/ppxf/status`: reports the built-in Rust Analytical Preview engine and
    //   whether Python `ppxf` is installed (checking `CGS_PYTHON`, HaloSight's managed `ppxf` env,
    //   and `PATH`).
    // - `POST /api/toolkits/ppxf/run`: validates all numeric inputs and custom spectra (400 on
    //   invalid parameters or non-positive `flux_err`), then:
    //   - When `engine_mode` is `"upstream"` or (`"auto"` and upstream `ppxf` is available): invokes
    //     `scripts/upstream_ppxf_worker.py` in the resolved Python environment (with managed-env
    //     isolation and sanitized env) to run real upstream `ppxf.ppxf.ppxf` + `ppxf_util.log_rebin`
    //     + `ppxf_util.emission_lines`, returning `engine_mode = "upstream"`.
    //   - When `engine_mode` is `"preview"` or (`"auto"` and upstream `ppxf` is absent): runs the
    //     built-in Rust VarPro-LM kernel and returns `engine_mode = "analytical_preview"`.

    use axum::{
        extract::State,
        http::StatusCode,
        response::{IntoResponse, Response},
        Json,
    };
    use cgs_core::ppxf_toolkit::{
        detect_external_ppxf_with_python, format_ppxf_bibtex, generate_run_ppxf_script,
        prepare_ppxf_input, run_ppxf_fit, stellar_features, LosvdSample, PpxfEmissionLineResult,
        PpxfFitRequest, PpxfFitResult, PpxfGasKinematics, PpxfStellarKinematics, PpxfTemplateWeight,
        PreparedPpxfInput,
    };
    use serde::Deserialize;
    use std::path::PathBuf;
    use std::process::Stdio;
    use std::time::Duration;
    use tokio::io::AsyncWriteExt;
    use tokio::process::Command;

    use crate::{resolve_python_executable, AppState};

    const UPSTREAM_PPXF_TIMEOUT_SECS: u64 = 120;
    const MAX_WORKER_STDOUT_BYTES: usize = 8 * 1024 * 1024;
    const ALLOWED_WORKER_ENV_VARS: &[&str] = &[
        "PATH",
        "HOME",
        "USER",
        "LANG",
        "LC_ALL",
        "LC_CTYPE",
        "TMPDIR",
        "TEMP",
        "TMP",
        "VIRTUAL_ENV",
        "CONDA_PREFIX",
        "PYTHONPATH",
    ];

    #[derive(Debug, Deserialize)]
    struct UpstreamPpxfWorkerOutput {
        engine_mode: String,
        engine_label: String,
        upstream_version: Option<String>,
        velscale_kms: f64,
        n_pixels: usize,
        degree: i32,
        mdegree: usize,
        fit_gas: bool,
        stellar: PpxfStellarKinematics,
        gas: PpxfGasKinematics,
        chi2: f64,
        dof: usize,
        reduced_chi2: f64,
        rms_residual: f64,
        iterations: usize,
        converged: bool,
        wavelength_a: Vec<f64>,
        data_flux: Vec<f64>,
        flux_err: Vec<f64>,
        best_fit: Vec<f64>,
        stellar_component: Vec<f64>,
        gas_component: Vec<f64>,
        residual: Vec<f64>,
        emission_lines: Vec<PpxfEmissionLineResult>,
        template_weights: Vec<PpxfTemplateWeight>,
        losvd_profile: Vec<LosvdSample>,
        elapsed_ms: f64,
    }

    fn resolve_ppxf_worker_script() -> Result<PathBuf, String> {
        if let Ok(env_path) = std::env::var("CGS_UPSTREAM_PPXF_WORKER") {
            let p = PathBuf::from(env_path.trim());
            if p.is_file() {
                return Ok(std::fs::canonicalize(&p).unwrap_or(p));
            }
        }
        for c in crate::api_helpers::script_candidates("upstream_ppxf_worker.py") {
            if c.is_file() {
                return Ok(std::fs::canonicalize(&c).unwrap_or(c));
            }
        }
        Err(
            "Could not locate scripts/upstream_ppxf_worker.py; set CGS_UPSTREAM_PPXF_WORKER"
                .to_string(),
        )
    }

    async fn run_upstream_ppxf_worker(
        state: &AppState,
        prepared: &PreparedPpxfInput,
    ) -> Result<PpxfFitResult, (StatusCode, String)> {
        let worker_script =
            resolve_ppxf_worker_script().map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;

        let (python_exe, env_group) = state
            .envs
            .toolkit_python("ppxf", resolve_python_executable);

        let (start_v, start_sig, start_gv, start_gs) = match &prepared.truth_opt {
            Some(t) => (t.v_kms, t.sigma_kms, t.gas_v_kms, t.gas_sigma_kms),
            None => (0.0, 150.0, 0.0, 100.0),
        };

        let (template_wave, templates) = cgs_core::ppxf_toolkit::stellar_templates_for_upstream(prepared);
        let stdin_json = serde_json::json!({
            "stellar_template_wave": template_wave,
            "stellar_templates": templates,
            "wavelength_a": prepared.wavelength_a,
            "flux": prepared.data_flux,
            "flux_err": prepared.flux_err,
            "velscale_kms": prepared.velscale_kms,
            "degree": prepared.degree,
            "mdegree": prepared.mdegree,
            "fit_gas": prepared.fit_gas,
            "tie_gas_kinematics": prepared.tie_gas,
            "fit_moments_4": prepared.fit_moments_4,
            "start_v_kms": start_v,
            "start_sigma_kms": start_sig,
            "start_gas_v_kms": start_gv,
            "start_gas_sigma_kms": start_gs,
        })
        .to_string();

        let mut cmd = Command::new(&python_exe);
        cmd.env_clear();
        for key in ALLOWED_WORKER_ENV_VARS {
            if let Ok(val) = std::env::var(key) {
                cmd.env(key, val);
            }
        }
        crate::envs::isolate_managed_python(&mut cmd, env_group);
        cmd.env("PYTHONUNBUFFERED", "1")
            .arg(&worker_script)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        crate::security::prepare_isolated_subprocess(&mut cmd);

        let mut child = cmd.spawn().map_err(|e| {
            (
                StatusCode::BAD_GATEWAY,
                format!("failed to spawn upstream ppxf worker: {e}"),
            )
        })?;
        let mut pg_guard = crate::security::ChildProcessGroupGuard::new(child.id());

        let stdin_pipe = child.stdin.take();
        let stdout_pipe = child.stdout.take();
        let stderr_pipe = child.stderr.take();
        let wait_res = tokio::time::timeout(Duration::from_secs(UPSTREAM_PPXF_TIMEOUT_SECS), async {
            let write_fut = async {
                if let Some(mut stdin) = stdin_pipe {
                    let _ = stdin.write_all(stdin_json.as_bytes()).await;
                    let _ = stdin.shutdown().await;
                }
            };
            let read_out = async {
                match stdout_pipe {
                    Some(s) => crate::upstream_runner::read_bounded_and_drain(
                        s,
                        MAX_WORKER_STDOUT_BYTES,
                    )
                    .await
                    .unwrap_or_else(|_| (Vec::new(), false)),
                    None => (Vec::new(), false),
                }
            };
            let read_err = async {
                match stderr_pipe {
                    Some(s) => crate::upstream_runner::read_bounded_and_drain(s, 64 * 1024)
                        .await
                        .map(|(b, _)| b)
                        .unwrap_or_default(),
                    None => Vec::new(),
                }
            };
            let (_, (out_buf, out_truncated), err_buf, status) =
                tokio::join!(write_fut, read_out, read_err, child.wait());
            (status, out_buf, out_truncated, err_buf)
        })
        .await;

        let (status, out_buf, out_truncated, err_buf) = match wait_res {
            Ok((Ok(status), out_buf, out_truncated, err_buf)) => {
                pg_guard.disarm();
                (status, out_buf, out_truncated, err_buf)
            }
            Ok((Err(e), _, _, _)) => {
                pg_guard.disarm();
                return Err((
                    StatusCode::BAD_GATEWAY,
                    format!("upstream ppxf worker wait failed: {e}"),
                ));
            }
            Err(_) => {
                pg_guard.kill_now();
                let _ = child.start_kill();
                let _ = tokio::time::timeout(Duration::from_millis(300), child.wait()).await;
                pg_guard.disarm();
                return Err((
                    StatusCode::GATEWAY_TIMEOUT,
                    "upstream ppxf worker timed out".to_string(),
                ));
            }
        };

        if out_truncated || out_buf.len() > MAX_WORKER_STDOUT_BYTES {
            return Err((
                StatusCode::BAD_GATEWAY,
                "upstream ppxf worker output exceeded 8 MiB".to_string(),
            ));
        }

        if !status.success() {
            if let Ok(err_val) = serde_json::from_slice::<serde_json::Value>(&out_buf) {
                if let Some(msg) = err_val.get("error").and_then(|v| v.as_str()) {
                    let code = if err_val
                        .get("error_code")
                        .and_then(|v| v.as_str())
                        .is_some_and(|c| c == "ValueError")
                    {
                        StatusCode::BAD_REQUEST
                    } else {
                        StatusCode::BAD_GATEWAY
                    };
                    return Err((code, format!("upstream ppxf error: {msg}")));
                }
            }
            let stderr_tail = String::from_utf8_lossy(&err_buf);
            let snippet: String = stderr_tail.chars().take(400).collect();
            return Err((
                StatusCode::BAD_GATEWAY,
                format!("upstream ppxf worker failed: {snippet}"),
            ));
        }

        let parsed: UpstreamPpxfWorkerOutput = serde_json::from_slice(&out_buf).map_err(|e| {
            (
                StatusCode::BAD_GATEWAY,
                format!("invalid JSON from upstream ppxf worker: {e}"),
            )
        })?;

        let run_ppxf_py = generate_run_ppxf_script(
            prepared.preset.label(),
            parsed.velscale_kms,
            parsed.degree,
            parsed.mdegree,
            parsed.fit_gas,
            &parsed.stellar,
            &parsed.gas,
        );

        Ok(PpxfFitResult {
            engine_mode: parsed.engine_mode,
            engine_label: parsed.engine_label,
            upstream_version: parsed.upstream_version,
            env_group: env_group.map(str::to_string),
            fallback_reason: None,
            warnings: Vec::new(),
            preset_id: prepared.preset.id().to_string(),
            preset_label: prepared.preset.label().to_string(),
            velscale_kms: parsed.velscale_kms,
            n_pixels: parsed.n_pixels,
            degree: parsed.degree,
            mdegree: parsed.mdegree,
            fit_gas: parsed.fit_gas,
            stellar: parsed.stellar,
            gas: parsed.gas,
            chi2: parsed.chi2,
            dof: parsed.dof,
            reduced_chi2: parsed.reduced_chi2,
            rms_residual: parsed.rms_residual,
            iterations: parsed.iterations,
            converged: parsed.converged,
            wavelength_a: parsed.wavelength_a,
            data_flux: parsed.data_flux,
            flux_err: parsed.flux_err,
            best_fit: parsed.best_fit,
            stellar_component: parsed.stellar_component,
            gas_component: parsed.gas_component,
            residual: parsed.residual,
            emission_lines: parsed.emission_lines,
            template_weights: parsed.template_weights,
            losvd_profile: parsed.losvd_profile,
            features: stellar_features(),
            truth: prepared.truth_opt.clone(),
            run_ppxf_py,
            bibtex: format_ppxf_bibtex(),
            elapsed_ms: parsed.elapsed_ms,
        })
    }

    /// `GET /api/toolkits/ppxf/status` — reports the built-in Rust Analytical Preview fallback and
    /// whether real upstream Python `ppxf` is installed (checking `CGS_PYTHON`, managed `ppxf` env,
    /// and `PATH`).
    pub async fn ppxf_toolkit_status_handler(State(state): State<AppState>) -> Response {
        let managed_py = state
            .envs
            .managed_python_for_toolkit("ppxf")
            .map(|(_, p)| p.to_string_lossy().into_owned());
        let isolate_managed = managed_py.is_some();
        let res = tokio::task::spawn_blocking(move || {
            detect_external_ppxf_with_python(managed_py.as_deref(), isolate_managed)
        })
        .await;
        match res {
            Ok(status) => {
                let mut headers = axum::http::HeaderMap::new();
                headers.insert(
                    axum::http::header::CACHE_CONTROL,
                    axum::http::HeaderValue::from_static("public, max-age=60"),
                );
                (StatusCode::OK, headers, Json(status)).into_response()
            }
            Err(e) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("ppxf bridge probe failed: {e}") })),
            )
                .into_response(),
        }
    }

    /// `POST /api/toolkits/ppxf/run` — Run pPXF full-spectrum stellar kinematics & gas fitting
    /// (Cappellari 2017, 2023) using real upstream `ppxf` when available/requested, or the built-in
    /// Rust Analytical Preview fallback.
    pub async fn ppxf_toolkit_run_handler(
        State(state): State<AppState>,
        Json(raw): Json<serde_json::Value>,
    ) -> Response {
        let req: PpxfFitRequest = match serde_json::from_value(raw.clone()) {
            Ok(req) => req,
            Err(err) => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({ "error": format!("Invalid pPXF request payload: {err}") })),
                )
                    .into_response();
            }
        };
        let prepared = match prepare_ppxf_input(&req) {
            Ok(p) => p,
            Err(msg) => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({ "error": msg })),
                )
                    .into_response();
            }
        };

        let backend_mode = crate::toolkit_guard::backend_mode(&state, "ppxf");
        let choice = crate::toolkit_guard::choose_engine_for("ppxf", backend_mode, &raw);
        let strict_upstream = choice == crate::toolkit_guard::EngineChoice::RequireUpstream;
        let want_upstream = if choice == crate::toolkit_guard::EngineChoice::Preview {
            false
        } else {
            let managed_py = state
                .envs
                .managed_python_for_toolkit("ppxf")
                .map(|(_, p)| p.to_string_lossy().into_owned());
            let isolate_managed = managed_py.is_some();
            let available = tokio::task::spawn_blocking(move || {
                detect_external_ppxf_with_python(managed_py.as_deref(), isolate_managed)
                    .external_available
            })
            .await
            .unwrap_or(false);
            if !available && strict_upstream {
                return (
                    StatusCode::SERVICE_UNAVAILABLE,
                    Json(serde_json::json!({
                        "error": "Upstream Python 'ppxf' is not installed in HaloSight's managed 'ppxf' environment. Install the managed 'ppxf' env or switch to Analytical Preview."
                    })),
                )
                    .into_response();
            }
            available
        };

        let mut fallback_reason: Option<String> = None;
        if want_upstream {
            match run_upstream_ppxf_worker(&state, &prepared).await {
                Ok(result) => {
                    // The default `engine_used` middleware would stamp "builtin_rust" on a real pPXF run.
                    let ver = result.upstream_version.clone().unwrap_or_default();
                    let mut body = serde_json::to_value(&result).unwrap_or_else(|_| serde_json::json!({}));
                    if let Some(obj) = body.as_object_mut() {
                        obj.insert("engine_used".to_string(), serde_json::json!(format!("upstream_ppxf ({ver})")));
                    }
                    return (StatusCode::OK, Json(body)).into_response();
                }
                Err((code, msg)) => {
                    if strict_upstream {
                        return (code, Json(serde_json::json!({ "error": msg }))).into_response();
                    }
                    tracing::warn!(
                        "upstream ppxf execution failed in auto mode, falling back to Analytical Preview: {msg}"
                    );
                    fallback_reason = Some(crate::toolkit_guard::fallback_reason("ppxf", code, &msg));
                }
            }
        }

        match tokio::task::spawn_blocking(move || run_ppxf_fit(&req)).await {
            Ok(Ok(mut result)) => {
                if let Some(reason) = fallback_reason {
                    result.warnings.push(format!(
                        "Upstream pPXF execution failed ({reason}); showing Analytical Preview instead."
                    ));
                    result.fallback_reason = Some(reason);
                }
                (StatusCode::OK, Json(result)).into_response()
            }
            Ok(Err(msg)) => (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response(),
            Err(join_err) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("pPXF task failed: {join_err}") })),
            )
                .into_response(),
        }
    }

    #[cfg(test)]
    mod tests {
        use crate::{build_router, AppState};
        use axum::{
            body::Body,
            http::{header, Request, StatusCode},
        };
        use http_body_util::BodyExt;
        use tower::ServiceExt;

        #[tokio::test]
        async fn api_toolkits_ppxf_rejects_invalid_params_with_400_and_reports_honest_preview() {
            let tmp = std::env::temp_dir().join(format!(
                "cgs-ppxf-api-test-{}",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_nanos()
            ));
            let _ = std::fs::create_dir_all(&tmp);
            let state = AppState::new(tmp.clone(), tmp.join("ui"));
            let app = build_router(state);

            // 1. Invalid numeric parameters must return 400 BAD_REQUEST (never silently clamped)
            for bad_body in [
                serde_json::json!({ "snr": -5.0 }),
                serde_json::json!({ "velscale_kms": 5.0 }),
                serde_json::json!({ "degree": 12 }),
                serde_json::json!({ "mdegree": 12 }),
                serde_json::json!({ "gas_scale": -2.0 }),
                serde_json::json!({ "engine_mode": "not_a_mode" }),
            ] {
                let req = Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/ppxf/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(bad_body.to_string()))
                    .unwrap();
                let resp = app.clone().oneshot(req).await.unwrap();
                assert_eq!(
                    resp.status(),
                    StatusCode::BAD_REQUEST,
                    "expected 400 for {bad_body}"
                );
            }

            // 2. Preview mode runs built-in Rust fallback with honest Analytical Preview label
            let preview_req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/ppxf/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({
                        "preset": "star_forming_spiral",
                        "engine_mode": "preview",
                        "snr": 40.0
                    })
                    .to_string(),
                ))
                .unwrap();
            let preview_resp = app.clone().oneshot(preview_req).await.unwrap();
            assert_eq!(preview_resp.status(), StatusCode::OK);
            let bytes = preview_resp.into_body().collect().await.unwrap().to_bytes();
            let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(val["engine_mode"], "analytical_preview");
            assert!(val["engine_label"]
                .as_str()
                .unwrap()
                .contains("Analytical Preview"));

            // 3. Status endpoint returns honest native Analytical Preview label
            let status_req = Request::builder()
                .method("GET")
                .uri("/api/toolkits/ppxf/status")
                .body(Body::empty())
                .unwrap();
            let status_resp = app.clone().oneshot(status_req).await.unwrap();
            assert_eq!(status_resp.status(), StatusCode::OK);
            let sbytes = status_resp.into_body().collect().await.unwrap().to_bytes();
            let sval: serde_json::Value = serde_json::from_slice(&sbytes).unwrap();
            assert!(sval["native_engine"]
                .as_str()
                .unwrap()
                .contains("Analytical Preview"));

            let _ = std::fs::remove_dir_all(&tmp);
        }

        #[tokio::test]
        async fn r13_backends_mode_override_honored_by_dual_engine_toolkits() {
            let tmp = std::env::temp_dir().join(format!(
                "cgs-r13-mode-override-{}",
                std::process::id()
            ));
            let _ = std::fs::create_dir_all(&tmp);
            let state = AppState::new(tmp.clone(), tmp.clone());
            let app = build_router(state.clone());

            for tk in ["ppxf", "rebound", "lenstronomy", "grizli"] {
                let mode_resp = app
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri("/api/backends/mode")
                            .header(header::CONTENT_TYPE, "application/json")
                            .body(Body::from(
                                serde_json::json!({ "toolkit": tk, "mode": "preview" }).to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(mode_resp.status(), StatusCode::OK);
            }

            let ppxf_resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/toolkits/ppxf/run")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(r#"{"preset":"star_forming_spiral","snr":40.0}"#))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(ppxf_resp.status(), StatusCode::OK);
            let ppxf_bytes = ppxf_resp.into_body().collect().await.unwrap().to_bytes();
            let ppxf_json: serde_json::Value = serde_json::from_slice(&ppxf_bytes).unwrap();
            assert_eq!(ppxf_json["engine_mode"], "analytical_preview");

            let reb_resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/toolkits/rebound/run")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(r#"{"preset":"kozai_lidov_triple","n_samples":32}"#))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(reb_resp.status(), StatusCode::OK);
            let reb_bytes = reb_resp.into_body().collect().await.unwrap().to_bytes();
            let reb_json: serde_json::Value = serde_json::from_slice(&reb_bytes).unwrap();
            assert_eq!(reb_json["execution_mode"], "analytical_preview");

            let lens_resp = app
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/toolkits/lenstronomy/run")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(r#"{"preset":"rxj1131_quad","grid_size":32}"#))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(lens_resp.status(), StatusCode::OK);
            let lens_bytes = lens_resp.into_body().collect().await.unwrap().to_bytes();
            let lens_json: serde_json::Value = serde_json::from_slice(&lens_bytes).unwrap();
            assert_eq!(lens_json["engine_mode"], "analytical_preview");

            let _ = std::fs::remove_dir_all(&tmp);
        }

        #[cfg(unix)]
        fn vpfit_env_lock() -> &'static tokio::sync::Mutex<()> {
            static LOCK: std::sync::OnceLock<tokio::sync::Mutex<()>> = std::sync::OnceLock::new();
            LOCK.get_or_init(|| tokio::sync::Mutex::new(()))
        }

        #[cfg(unix)]
        #[test]
        fn vpfit_exe_env_override_discovers_binary_and_rejects_missing_path() {
            use std::os::unix::fs::PermissionsExt;

            let _env_lock = vpfit_env_lock().blocking_lock();

            struct EnvReset(Option<std::ffi::OsString>);
            impl Drop for EnvReset {
                fn drop(&mut self) {
                    match self.0.as_ref() {
                        Some(v) => std::env::set_var("VPFIT_EXE", v),
                        None => std::env::remove_var("VPFIT_EXE"),
                    }
                }
            }
            let _guard = EnvReset(std::env::var_os("VPFIT_EXE"));

            let tmp = std::env::temp_dir().join(format!(
                "cgs-vpfit-exe-test-{}",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_nanos()
            ));
            std::fs::create_dir_all(&tmp).unwrap();
            let fake_vpfit = tmp.join("vpfit12");
            std::fs::write(&fake_vpfit, "#!/bin/sh\necho 'VPFIT 12.4'\n").unwrap();
            std::fs::set_permissions(&fake_vpfit, std::fs::Permissions::from_mode(0o755)).unwrap();

            std::env::set_var("VPFIT_EXE", &fake_vpfit);
            let st_ok = crate::detect_vpfit_bridge_status(Some("/nonexistent/python"));
            assert!(st_ok.vpfit.available);
            assert_eq!(st_ok.vpfit.executable_path.as_deref(), Some("vpfit12"));
            assert!(
                !st_ok
                    .vpfit
                    .executable_path
                    .as_deref()
                    .unwrap_or("")
                    .contains('/'),
                "vpfit executable_path must be path-free"
            );
            assert_eq!(st_ok.recommended_mode, "dual_engine_bridge");

            let missing = tmp.join("missing_vpfit");
            std::env::set_var("VPFIT_EXE", &missing);
            let st_missing = crate::detect_vpfit_bridge_status(Some("/nonexistent/python"));
            if cgs_core::probe_external_binary(None, &["vpfit", "vpfit12"]).is_none() {
                assert!(!st_missing.vpfit.available);
                assert!(st_missing.vpfit.executable_path.is_none());
            }

            let _ = std::fs::remove_dir_all(&tmp);
        }

        #[cfg(unix)]
        #[tokio::test]
        async fn vpfit_and_xspec_run_handlers_execute_local_mock_binaries_honestly() {
            use axum::{
                body::Body,
                http::{header, Request, StatusCode},
            };
            use http_body_util::BodyExt;
            use std::os::unix::fs::PermissionsExt;
            use tower::ServiceExt;

            let _env_lock = vpfit_env_lock().lock().await;

            struct EnvRestore(&'static str, Option<std::ffi::OsString>);
            impl Drop for EnvRestore {
                fn drop(&mut self) {
                    match self.1.take() {
                        Some(v) => std::env::set_var(self.0, v),
                        None => std::env::remove_var(self.0),
                    }
                }
            }
            let _vpfit_guard = EnvRestore("VPFIT_EXE", std::env::var_os("VPFIT_EXE"));
            let _headas_guard = EnvRestore("HEADAS", std::env::var_os("HEADAS"));

            let tmp = std::env::temp_dir().join(format!(
                "cgs-vpfit-xspec-api-test-{}",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_nanos()
            ));
            let headas_bin = tmp.join("headas").join("bin");
            std::fs::create_dir_all(&headas_bin).unwrap();

            // 1. Mock VPFIT binary
            let fake_vpfit = tmp.join("vpfit12");
            std::fs::write(
                &fake_vpfit,
                r#"#!/bin/sh
set -e
cat >/dev/null
cat > fort.26 <<'EOF'
! chi2_nu = 1.031
%%
HI     0.2249200a 0.000005 17.900A 0.200 15.1100 0.0150
%%
EOF
echo "Chisq = 121.00  reduced chisq = 1.031"
"#,
            )
            .unwrap();
            std::fs::set_permissions(&fake_vpfit, std::fs::Permissions::from_mode(0o755)).unwrap();
            std::env::set_var("VPFIT_EXE", &fake_vpfit);

            // 2. Mock HEASoft XSPEC binary under $HEADAS/bin/xspec
            let fake_xspec = headas_bin.join("xspec");
            std::fs::write(
                &fake_xspec,
                r#"#!/bin/sh
set -e
test "$PGPLOT_DEV" = "/null"
cat <<'EOF'
Test statistic : C-Statistic  129.80  using 140 PHA bins.
Reduced chi-squared = 0.954 for 136 degrees of freedom
   1    1   phabs      nH         10^22    0.17200      +/-  0.010
   2    2   powerlaw   PhoIndex            1.8800       +/-  0.030
EOF
"#,
            )
            .unwrap();
            std::fs::set_permissions(&fake_xspec, std::fs::Permissions::from_mode(0o755)).unwrap();
            std::env::set_var("HEADAS", tmp.join("headas"));

            let state = crate::AppState::new(tmp.clone(), tmp.join("ui"));
            let app = crate::build_router(state);

            // Verify POST /api/toolkits/vpfit/run with prefer_upstream=true
            let vp_resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/toolkits/vpfit/run")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            serde_json::json!({ "prefer_upstream": true }).to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(vp_resp.status(), StatusCode::OK);
            let vp_text = String::from_utf8(
                vp_resp.into_body().collect().await.unwrap().to_bytes().to_vec(),
            )
            .unwrap();
            assert!(
                !vp_text.contains(tmp.to_str().unwrap()),
                "VPFIT response must never leak raw VPFIT_EXE path"
            );
            let vp_val: serde_json::Value = serde_json::from_str(&vp_text).unwrap();
            assert_eq!(vp_val["engine_mode"], "upstream");
            assert_eq!(vp_val["engine_used"], "upstream_vpfit (vpfit12)");
            assert_eq!(vp_val["upstream_executed"], true);
            assert!((vp_val["chi2_red"].as_f64().unwrap() - 1.031).abs() < 1e-6);

            // Verify POST /api/toolkits/xspec/run with prefer_upstream=true
            let xs_resp = app
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/toolkits/xspec/run")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            serde_json::json!({ "prefer_upstream": true }).to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(xs_resp.status(), StatusCode::OK);
            let xs_text = String::from_utf8(
                xs_resp.into_body().collect().await.unwrap().to_bytes().to_vec(),
            )
            .unwrap();
            assert!(
                !xs_text.contains(tmp.to_str().unwrap()),
                "XSPEC response must never leak raw HEADAS path"
            );
            let xs_val: serde_json::Value = serde_json::from_str(&xs_text).unwrap();
            assert_eq!(xs_val["engine_mode"], "upstream");
            assert_eq!(xs_val["engine_used"], "upstream_xspec (xspec)");
            assert_eq!(xs_val["upstream_executed"], true);
            assert!((xs_val["fitted_params"]["nh_1e22"].as_f64().unwrap() - 0.172).abs() < 1e-6);
            assert!((xs_val["fit_stats"]["c_stat"].as_f64().unwrap() - 129.80).abs() < 1e-6);

            let _ = std::fs::remove_dir_all(&tmp);
        }
    }
}
