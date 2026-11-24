//! Cosmic Gas Studio — Axum + Tokio HTTP/WebSocket Workstation Server (`cgs-server`).

use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        Path as AxumPath, State,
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
use std::path::PathBuf;
use std::sync::{Arc, RwLock};
use std::time::Duration;
use sysinfo::System;
use tower_http::compression::CompressionLayer;
use tower_http::cors::{Any, CorsLayer};
use tower_http::services::{ServeDir, ServeFile};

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
}

/// Build the complete Axum router with REST API, binary volume streaming, HF cache proxy,
/// WebSocket telemetry, and static `ui/dist` frontend serving.
pub fn build_router(state: AppState) -> Router {
    let ui_dir = state.ui_dir.clone();
    let index_html = ui_dir.join("index.html");

    let api = Router::new()
        .route("/api/health", get(health_handler))
        .route("/api/telemetry", get(telemetry_handler))
        .route("/api/catalogs", get(catalogs_handler))
        .route("/api/ions", get(ions_handler))
        .route("/api/emission-lines", get(emission_lines_handler))
        .route("/api/snapshot/open", post(snapshot_open_handler))
        .route("/api/ray/cast", post(ray_cast_handler))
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

async fn ray_cast_handler(
    State(state): State<AppState>,
    Json(req): Json<RayCastApiRequest>,
) -> Response {
    let loaded_opt = state.loaded.read().ok().and_then(|g| g.clone());
    let Some(loaded) = loaded_opt else {
        return (
            StatusCode::PRECONDITION_FAILED,
            Json(serde_json::json!({
                "error": "No snapshot loaded. Call POST /api/snapshot/open first (e.g. {\"path_or_preset\": \"demo-cgm\"})."
            })),
        )
            .into_response();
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
pub struct VolumeApiRequest {
    pub center_kpc: [f64; 3],
    pub half_width_kpc: f64,
    #[serde(default = "default_resolution")]
    pub resolution: usize,
    /// Field name: `nH`, `T`, `Z`, `vx`, `vy`, `vz`, `Pth`, `K`, `EM`, `tcool`, `Mach`, `SB_xray`, `SB_OVI`, etc.
    pub field: String,
    pub redshift: Option<f64>,
    /// Output encoding: `"f32"` (default raw binary LE f32), `"u8"` (quantized 8-bit binary), or `"json"` (metadata only).
    #[serde(default = "default_format")]
    pub encoding: String,
}

fn default_resolution() -> usize {
    128
}

fn default_format() -> String {
    "f32".into()
}

async fn volume_voxelize_handler(
    State(state): State<AppState>,
    Json(req): Json<VolumeApiRequest>,
) -> Response {
    let loaded_opt = state.loaded.read().ok().and_then(|g| g.clone());
    let Some(loaded) = loaded_opt else {
        return (
            StatusCode::PRECONDITION_FAILED,
            Json(serde_json::json!({
                "error": "No snapshot loaded. Call POST /api/snapshot/open first."
            })),
        )
            .into_response();
    };

    let Some(field) = VolumeField::from_name(&req.field) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!("Unknown volume field '{}'. Supported: nH, T, Z, vx, vy, vz, Pth, K, EM, tcool, Mach, SB_<line_id> (e.g. SB_Ha_6563, SB_OVII_21.6, SB_FeXXV_1.85)", req.field)
            })),
        )
            .into_response();
    };

    let vreq = VolumeRequest {
        center_kpc: req.center_kpc,
        half_width_kpc: req.half_width_kpc,
        resolution: req.resolution,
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
    let _ = HeaderValue::from_str(&cube.units)
        .map(|v| headers.insert("x-cgs-units", v));
    let _ = HeaderValue::from_str(&format!("{:.3}", cube.elapsed_ms))
        .map(|v| headers.insert("x-cgs-elapsed-ms", v));
    let _ = HeaderValue::from_str(&cube.active_cells_used.to_string())
        .map(|v| headers.insert("x-cgs-active-cells", v));
    if let Some(spec) = cube.field.emission_line_spec() {
        let _ = HeaderValue::from_str(spec.id)
            .map(|v| headers.insert("x-cgs-line-id", v));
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
            .oneshot(Request::builder().uri("/api/telemetry").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let tel: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(tel["total_raycasts"].as_u64().unwrap(), 1);
        assert_eq!(tel["total_voxelizations"].as_u64().unwrap(), 2);
    }
}
