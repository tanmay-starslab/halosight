//! Cosmic Gas Studio — Axum + Tokio HTTP/WebSocket Workstation Server (`cgs-server`).

use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        Path as AxumPath, Query, State,
    },
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use cgs_core::{
    atlas::{AtlasEntry, AtlasRegistry, DiskCache},
    emissivity::{CLOUDY_PROVENANCE, EMISSION_LINES},
    ionization::ION_SPECS,
    raycast::{RayCastResult, RaySpec, SpatialIndex},
    snapshot::{GasSnapshot, SnapshotMeta},
    voigt::{synthesize_all_16_ions, IonSpectrum, SynthesisConfig},
    volume::{voxelize_cube, VolumeField, VolumeRequest},
    ENGINE_VERSION,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, RwLock};
use std::time::Duration;
use sysinfo::System;
use tower_http::compression::CompressionLayer;
use tower_http::cors::{Any, CorsLayer};
use tower_http::services::{ServeDir, ServeFile};

const GITHUB_RELEASES_API_URL: &str =
    "https://api.github.com/repos/tanmay-starslab/cosmic-gas-studio/releases/latest";
const GITHUB_RELEASES_PAGE_URL: &str =
    "https://github.com/tanmay-starslab/cosmic-gas-studio/releases";
const OBJECT_CACHE_LIMIT: usize = 16;
const OBJECT_SYNTH_CELLS: usize = 24_000;

pub struct LoadedSnapshot {
    pub snapshot: GasSnapshot,
    pub index: SpatialIndex,
    pub source: String,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct PerfCounters {
    pub last_raycast_ms: Option<f64>,
    pub last_voigt_ms: Option<f64>,
    pub last_voxelize_ms: Option<f64>,
    pub total_raycasts: u64,
    pub total_voxelizations: u64,
}

#[derive(Clone)]
pub struct AppState {
    pub loaded: Arc<RwLock<Option<Arc<LoadedSnapshot>>>>,
    pub object_cache: Arc<RwLock<HashMap<String, Arc<LoadedSnapshot>>>>,
    pub counters: Arc<RwLock<PerfCounters>>,
    pub registry: Arc<AtlasRegistry>,
    pub cache: Arc<DiskCache>,
    pub http_client: reqwest::Client,
    pub ui_dir: PathBuf,
}

impl AppState {
    pub fn new(ui_dir: impl Into<PathBuf>, cache_dir: impl Into<PathBuf>) -> Self {
        let http_client = reqwest::Client::builder()
            .user_agent(format!("cosmic-gas-studio/{ENGINE_VERSION}"))
            .timeout(Duration::from_secs(60))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());

        Self {
            loaded: Arc::new(RwLock::new(None)),
            object_cache: Arc::new(RwLock::new(HashMap::new())),
            counters: Arc::new(RwLock::new(PerfCounters::default())),
            registry: Arc::new(AtlasRegistry::new()),
            cache: Arc::new(DiskCache::new(cache_dir.into())),
            http_client,
            ui_dir: ui_dir.into(),
        }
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
        if let Ok(mut guard) = self.loaded.write() {
            *guard = Some(entry);
        }
        SnapshotOpenResponse {
            status: "ok".into(),
            source,
            kdtree_build_ms: build_ms,
            meta,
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

        if let Ok(guard) = self.object_cache.read() {
            if let Some(hit) = guard.get(&cache_key) {
                return Arc::clone(hit);
            }
        }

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

        if let Ok(mut guard) = self.object_cache.write() {
            if guard.len() >= OBJECT_CACHE_LIMIT {
                if let Some(evict_key) = guard.keys().next().cloned() {
                    guard.remove(&evict_key);
                }
            }
            guard.insert(cache_key, Arc::clone(&entry));
        }

        entry
    }
}

/// Build the complete Axum router with REST API, binary volume streaming, HF cache proxy,
/// WebSocket telemetry, updater check, and static `ui/dist` frontend serving.
pub fn build_router(state: AppState) -> Router {
    let ui_dir = state.ui_dir.clone();
    let index_html = ui_dir.join("index.html");

    let api = Router::new()
        .route("/api/health", get(health_handler))
        .route("/api/check-update", get(check_update_handler))
        .route("/api/telemetry", get(telemetry_handler))
        .route("/api/catalogs", get(catalogs_handler))
        .route("/api/ions", get(ions_handler))
        .route("/api/emission-lines", get(emission_lines_handler))
        .route("/api/snapshot/open", post(snapshot_open_handler))
        .route("/api/ray/cast", post(ray_cast_handler))
        .route(
            "/api/spectrum",
            get(spectrum_get_handler).post(spectrum_post_handler),
        )
        .route(
            "/api/volume",
            get(volume_get_handler).post(volume_post_handler),
        )
        .route("/api/volume/voxelize", post(volume_voxelize_handler))
        .route("/api/hf/{*path}", get(hf_proxy_handler))
        .route("/ws/telemetry", get(ws_telemetry_handler))
        .with_state(state);

    let router = if ui_dir.exists() {
        let static_service = ServeDir::new(&ui_dir).not_found_service(ServeFile::new(index_html));
        api.fallback_service(static_service)
    } else {
        api
    };

    router
        .layer(CompressionLayer::new())
        .layer(
            CorsLayer::new()
                .allow_origin(Any)
                .allow_methods(Any)
                .allow_headers(Any)
                .expose_headers(Any),
        )
}

#[derive(Serialize)]
struct HealthResponse {
    status: &'static str,
    engine: &'static str,
    version: &'static str,
}

async fn health_handler() -> Json<HealthResponse> {
    Json(HealthResponse {
        status: "ok",
        engine: "cgs-core-rust",
        version: ENGINE_VERSION,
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

async fn check_update_handler(State(state): State<AppState>) -> Json<CheckUpdateResponse> {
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
        Err(_) => return Json(fallback_update_response()),
    };

    if !resp.status().is_success() {
        // 401/403/404 (e.g. private repo without token) or rate limit -> graceful fallback
        return Json(fallback_update_response());
    }

    let bytes = match resp.bytes().await {
        Ok(b) => b,
        Err(_) => return Json(fallback_update_response()),
    };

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

#[derive(Serialize)]
pub struct TelemetryResponse {
    pub engine_mode: String,
    pub version: &'static str,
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
}

fn collect_telemetry(state: &AppState) -> TelemetryResponse {
    let mut sys = System::new();
    sys.refresh_memory();
    let cpu_cores = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(1);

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

    TelemetryResponse {
        engine_mode,
        version: ENGINE_VERSION,
        cpu_cores,
        ram_used_mb: sys.used_memory() / (1024 * 1024),
        ram_total_mb: sys.total_memory() / (1024 * 1024),
        active_snapshot,
        kdtree_build_ms,
        last_raycast_ms: counters.last_raycast_ms,
        last_voigt_ms: counters.last_voigt_ms,
        last_voxelize_ms: counters.last_voxelize_ms,
        total_raycasts: counters.total_raycasts,
        total_voxelizations: counters.total_voxelizations,
    }
}

async fn telemetry_handler(State(state): State<AppState>) -> Json<TelemetryResponse> {
    Json(collect_telemetry(&state))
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
    /// Local path to `.hdf5`, `.h5`, `.npz`, `.cgs-snap`, `.bin` OR a preset ID (`demo-cgm`, `demo-icm`, `demo-ism`, `demo-igm`).
    pub path_or_preset: String,
    /// Optional cell count for synthetic demo presets (default 100,000).
    pub num_cells: Option<usize>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct SnapshotOpenResponse {
    pub status: String,
    pub source: String,
    pub kdtree_build_ms: f64,
    pub meta: SnapshotMeta,
}

async fn snapshot_open_handler(
    State(state): State<AppState>,
    Json(req): Json<SnapshotOpenRequest>,
) -> Response {
    let target = req.path_or_preset.trim().to_string();
    let num_cells = req.num_cells;
    let state_clone = state.clone();

    let res = tokio::task::spawn_blocking(move || -> Result<SnapshotOpenResponse, String> {
        let snap = if let Some(preset_snap) = GasSnapshot::load_preset(&target, num_cells) {
            preset_snap
        } else {
            GasSnapshot::load_from_path(&target).map_err(|e| e.to_string())?
        };
        Ok(state_clone.load_snapshot_blocking(snap, target))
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
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Serialize)]
pub struct RayCastApiResponse {
    pub raycast_ms: f64,
    pub voigt_ms: f64,
    pub total_ms: f64,
    pub total_nh_cm2: f64,
    pub column_densities_cm2: [f64; 16],
    pub num_cells_intersected: usize,
    pub samples: Vec<cgs_core::RayCellSample>,
    pub spectra: Vec<IonSpectrum>,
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
    Json(req): Json<RayCastApiRequest>,
) -> Response {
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
        let rc: RayCastResult = loaded.index.cast_ray(&loaded.snapshot, &req.ray);
        let t_voigt = std::time::Instant::now();
        let spectra = synthesize_all_16_ions(&rc.samples, &req.synthesis);
        let voigt_ms = t_voigt.elapsed().as_secs_f64() * 1000.0;
        let total_ms = t_total.elapsed().as_secs_f64() * 1000.0;

        if let Ok(mut c) = counters.write() {
            c.last_raycast_ms = Some(rc.elapsed_ms);
            c.last_voigt_ms = Some(voigt_ms);
            c.total_raycasts += 1;
        }

        RayCastApiResponse {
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
            spectra,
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
}

#[derive(Debug, Serialize)]
pub struct SpectrumApiResponse {
    pub object_id: String,
    pub scale: String,
    pub suite: String,
    pub box_size_kpc: f64,
    pub source: String,
    pub raycast_ms: f64,
    pub voigt_ms: f64,
    pub total_ms: f64,
    pub total_nh_cm2: f64,
    pub column_densities_cm2: [f64; 16],
    pub num_cells_intersected: usize,
    pub samples: Vec<cgs_core::RayCellSample>,
    pub spectra: Vec<IonSpectrum>,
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
    if let Some(cached) = state.cache.read_cached(entry.scale, &rel) {
        return Some(cached);
    }
    let resp = state
        .http_client
        .get(&upstream_url)
        .timeout(Duration::from_secs(4))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let bytes = resp.bytes().await.ok()?;
    let _ = state.cache.write_cached(entry.scale, &rel, &bytes);
    Some(bytes.to_vec())
}

async fn execute_spectrum_request(state: AppState, req: SpectrumPostRequest) -> Response {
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
        let rc: RayCastResult = loaded.index.cast_ray(&loaded.snapshot, &ray);
        let t_voigt = std::time::Instant::now();
        let spectra = synthesize_all_16_ions(&rc.samples, &synthesis);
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
            spectra,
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
    };
    execute_spectrum_request(state, req).await
}

async fn spectrum_post_handler(
    State(state): State<AppState>,
    Json(req): Json<SpectrumPostRequest>,
) -> Response {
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

    if encoding == "json" {
        return (StatusCode::OK, Json(cube)).into_response();
    }

    let mut headers = HeaderMap::new();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/octet-stream"),
    );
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
        cube.to_u8_quantized()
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
    };
    execute_volume_request(state, req).await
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

    // 1. Check local disk cache first
    if let Some(cached) = state.cache.read_cached(entry.scale, &rel) {
        let mut headers = HeaderMap::new();
        headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
        headers.insert("x-cgs-cache", HeaderValue::from_static("HIT"));
        return (StatusCode::OK, headers, cached).into_response();
    }

    // 2. Fetch from Hugging Face and store in local disk cache
    let resp = match state.http_client.get(&upstream_url).send().await {
        Ok(r) => r,
        Err(e) => {
            return (
                StatusCode::BAD_GATEWAY,
                Json(serde_json::json!({
                    "error": format!("Upstream HF fetch failed for {upstream_url}: {e}")
                })),
            )
                .into_response()
        }
    };

    if !resp.status().is_success() {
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
            return (
                StatusCode::BAD_GATEWAY,
                Json(serde_json::json!({ "error": format!("Failed reading HF body: {e}") })),
            )
                .into_response()
        }
    };

    let _ = state.cache.write_cached(entry.scale, &rel, &bytes);

    let mut headers = HeaderMap::new();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
    headers.insert("x-cgs-cache", HeaderValue::from_static("MISS"));
    (StatusCode::OK, headers, bytes).into_response()
}

fn guess_content_type(path: &str) -> &'static str {
    let lower = path.to_ascii_lowercase();
    if lower.ends_with(".json") {
        "application/json"
    } else if lower.ends_with(".csv") {
        "text/csv"
    } else if lower.ends_with(".png") {
        "image/png"
    } else if lower.ends_with(".webp") {
        "image/webp"
    } else {
        "application/octet-stream"
    }
}

/// Start the HTTP/WS server on `bind_addr`.
pub async fn serve(bind_addr: &str, state: AppState) -> Result<(), std::io::Error> {
    let router = build_router(state);
    let listener = tokio::net::TcpListener::bind(bind_addr).await?;
    tracing::info!("Cosmic Gas Studio server listening on http://{bind_addr}");
    axum::serve(listener, router).await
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
        assert_eq!(rc["spectra"].as_array().unwrap().len(), 16);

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
        assert_eq!(upd["current_version"], "0.3.0");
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
}
