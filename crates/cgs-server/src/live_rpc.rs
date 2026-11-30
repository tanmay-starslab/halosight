//! Live JSON-RPC 2.0 WebSocket Control Bridge (`/ws/live`).
//!
//! Surpasses THOR Live Display's unauthenticated `:9001` WebSocket control plane by adding:
//! - Optional `CGS_LIVE_TOKEN` bearer / query-string authentication (loopback open by default).
//! - Bidirectional `tokio::sync::broadcast` state fan-out so the open Studio UI and external
//!   Python / Jupyter / MCP clients remain synchronized in real time.
//! - Monotonic `sequence` guards returning JSON-RPC `Superseded` (`-32001`) on stale updates
//!   or stale `get_frame` requests.
//! - Live `float32` `(value, weight)` 2D projection summaries directly from `cgs-core` snapshots.

use crate::AppState;
use axum::{
    extract::{
        ws::{rejection::WebSocketUpgradeRejection, Message, WebSocket, WebSocketUpgrade},
        Query, State,
    },
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::{
    ionization::NUM_IONS,
    volume::VolumeField,
    ENGINE_VERSION,
};
use serde::{Deserialize, Serialize};
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc, RwLock,
};
use tokio::sync::broadcast;

/// Maximum concurrent `/ws/live` WebSocket clients (matches/surpasses THOR's 10-client cap).
pub const MAX_LIVE_CLIENTS: usize = 16;

/// JSON-RPC 2.0 error codes.
pub const RPC_ERR_PARSE: i32 = -32700;
pub const RPC_ERR_INVALID_REQUEST: i32 = -32600;
pub const RPC_ERR_METHOD_NOT_FOUND: i32 = -32601;
pub const RPC_ERR_INVALID_PARAMS: i32 = -32602;
pub const RPC_ERR_SUPERSEDED: i32 = -32001;
pub const RPC_ERR_INTERNAL: i32 = -32603;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LiveProjectionBounds {
    /// Normalized ray entry distance along camera slab (`[0.0, 1.0]`).
    pub start_dist: f64,
    /// Normalized ray maximum distance along camera slab (`[0.0, 1.0]`).
    pub dist_max: f64,
}

impl Default for LiveProjectionBounds {
    fn default() -> Self {
        Self {
            start_dist: 0.0,
            dist_max: 1.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LiveCameraState {
    pub preset: Option<String>,
    pub projection: String,
    pub fov: f64,
    pub azimuth: f64,
    pub elevation: f64,
    pub distance: f64,
    pub start_dist: f64,
    pub dist_max: f64,
}

impl Default for LiveCameraState {
    fn default() -> Self {
        Self {
            preset: Some("iso".to_string()),
            projection: "perspective".to_string(),
            fov: 45.0,
            azimuth: 38.0,
            elevation: 26.0,
            distance: 1.85,
            start_dist: 0.0,
            dist_max: 1.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LiveCapabilities {
    pub projection_bounds_supported: bool,
    pub roi_bundle_supported: bool,
    pub ions_supported: usize,
    pub auth_enabled: bool,
    pub protocol: String,
    pub engine: String,
    pub version: String,
}

impl LiveCapabilities {
    pub fn with_auth(auth_enabled: bool) -> Self {
        Self {
            projection_bounds_supported: true,
            roi_bundle_supported: true,
            ions_supported: NUM_IONS,
            auth_enabled,
            protocol: "jsonrpc-2.0".to_string(),
            engine: "cgs-core-rust".to_string(),
            version: ENGINE_VERSION.to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LiveSessionState {
    pub sequence: u64,
    pub scale: String,
    pub halo: String,
    pub object_id: String,
    pub field: String,
    pub projection: String,
    pub camera: LiveCameraState,
    pub depth_bounds: LiveProjectionBounds,
    pub capabilities: LiveCapabilities,
    pub connected_clients: usize,
}

impl Default for LiveSessionState {
    fn default() -> Self {
        Self {
            sequence: 0,
            scale: "CGM".to_string(),
            halo: "cgm-488530".to_string(),
            object_id: "cgm-488530".to_string(),
            field: "OVI".to_string(),
            projection: "perspective".to_string(),
            camera: LiveCameraState::default(),
            depth_bounds: LiveProjectionBounds::default(),
            capabilities: LiveCapabilities::with_auth(false),
            connected_clients: 0,
        }
    }
}

/// Shared state & broadcast fan-out hub for `/ws/live`.
#[derive(Clone)]
pub struct LiveRpcHub {
    state: Arc<RwLock<LiveSessionState>>,
    broadcast_tx: broadcast::Sender<String>,
    connected_clients: Arc<AtomicUsize>,
    /// Optional explicit token override (primarily for deterministic unit tests).
    /// When `None`, reads `CGS_LIVE_TOKEN` from the process environment.
    token_override: Option<String>,
}

impl Default for LiveRpcHub {
    fn default() -> Self {
        Self::new()
    }
}

impl LiveRpcHub {
    pub fn new() -> Self {
        let (broadcast_tx, _) = broadcast::channel(128);
        Self {
            state: Arc::new(RwLock::new(LiveSessionState::default())),
            broadcast_tx,
            connected_clients: Arc::new(AtomicUsize::new(0)),
            token_override: None,
        }
    }

    pub fn with_token(mut self, token: impl Into<String>) -> Self {
        let t = token.into();
        let trimmed = t.trim().to_string();
        self.token_override = if trimmed.is_empty() { None } else { Some(trimmed) };
        self
    }

    pub fn active_token(&self) -> Option<String> {
        if let Some(ref tok) = self.token_override {
            return Some(tok.clone());
        }
        std::env::var("CGS_LIVE_TOKEN")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    }

    pub fn subscribe(&self) -> broadcast::Receiver<String> {
        self.broadcast_tx.subscribe()
    }

    pub fn connected_count(&self) -> usize {
        self.connected_clients.load(Ordering::SeqCst)
    }

    pub fn snapshot_state(&self) -> LiveSessionState {
        let mut s = self
            .state
            .read()
            .map(|g| g.clone())
            .unwrap_or_default();
        s.connected_clients = self.connected_count();
        s.capabilities = LiveCapabilities::with_auth(self.active_token().is_some());
        s
    }

    fn broadcast_state_update(&self, change: &str, state: &LiveSessionState) {
        let notification = serde_json::json!({
            "jsonrpc": "2.0",
            "method": "state_updated",
            "params": {
                "change": change,
                "state": state,
            }
        });
        if let Ok(text) = serde_json::to_string(&notification) {
            let _ = self.broadcast_tx.send(text);
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct LiveWsQuery {
    #[serde(default)]
    pub token: Option<String>,
}

/// Constant-time string comparison for bearer/query/cookie tokens.
pub(crate) fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0_u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

/// Verify optional `CGS_LIVE_TOKEN` authentication via `?token=...` or `Authorization: Bearer ...`.
/// When `expected_token` is `None` (default local dev), access is permitted.
pub fn verify_live_token(
    expected_token: Option<&str>,
    query_token: Option<&str>,
    headers: &HeaderMap,
) -> bool {
    let Some(expected) = expected_token.map(str::trim).filter(|s| !s.is_empty()) else {
        return true;
    };

    if let Some(qt) = query_token.map(str::trim).filter(|s| !s.is_empty()) {
        if constant_time_eq(qt.as_bytes(), expected.as_bytes()) {
            return true;
        }
    }

    if let Some(auth_val) = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
    {
        let trimmed = auth_val.trim();
        let bearer = trimmed
            .strip_prefix("Bearer ")
            .or_else(|| trimmed.strip_prefix("bearer "))
            .map(str::trim);
        if let Some(tok) = bearer {
            if constant_time_eq(tok.as_bytes(), expected.as_bytes()) {
                return true;
            }
        }
    }

    false
}

/// Axum handler mounted at `GET /ws/live`.
///
/// Enforces optional `CGS_LIVE_TOKEN` authentication BEFORE WebSocket upgrade so
/// unauthorized HTTP/WS probes receive `401 Unauthorized` immediately.
pub async fn ws_live_handler(
    Query(query): Query<LiveWsQuery>,
    headers: HeaderMap,
    State(state): State<AppState>,
    ws: Result<WebSocketUpgrade, WebSocketUpgradeRejection>,
) -> Response {
    let expected = state.live_rpc.active_token();
    if !verify_live_token(expected.as_deref(), query.token.as_deref(), &headers) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({
                "error": "Unauthorized: CGS_LIVE_TOKEN is enabled. Provide ?token=... or Authorization: Bearer <token>."
            })),
        )
            .into_response();
    }

    if state.live_rpc.connected_count() >= MAX_LIVE_CLIENTS {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(serde_json::json!({
                "error": format!("Maximum live WebSocket clients ({MAX_LIVE_CLIENTS}) reached")
            })),
        )
            .into_response();
    }

    let ws = match ws {
        Ok(upgrade) => upgrade,
        Err(rej) => return rej.into_response(),
    };

    ws.on_upgrade(move |socket| handle_ws_live(socket, state))
        .into_response()
}

struct ClientGuard {
    counter: Arc<AtomicUsize>,
}

impl Drop for ClientGuard {
    fn drop(&mut self) {
        self.counter.fetch_sub(1, Ordering::SeqCst);
    }
}

async fn handle_ws_live(mut socket: WebSocket, state: AppState) {
    state.live_rpc.connected_clients.fetch_add(1, Ordering::SeqCst);
    let _guard = ClientGuard {
        counter: Arc::clone(&state.live_rpc.connected_clients),
    };

    let mut rx = state.live_rpc.subscribe();

    // Send initial hello / state snapshot notification upon connect
    let initial = state.live_rpc.snapshot_state();
    let hello = serde_json::json!({
        "jsonrpc": "2.0",
        "method": "connected",
        "params": {
            "state": initial,
        }
    });
    if let Ok(text) = serde_json::to_string(&hello) {
        if socket.send(Message::Text(text.into())).await.is_err() {
            return;
        }
    }

    loop {
        tokio::select! {
            incoming = socket.recv() => {
                match incoming {
                    Some(Ok(Message::Text(text))) => {
                        let reply = dispatch_jsonrpc_message(&state, text.as_str()).await;
                        if let Some(reply_str) = reply {
                            if socket.send(Message::Text(reply_str.into())).await.is_err() {
                                break;
                            }
                        }
                    }
                    Some(Ok(Message::Ping(payload))) => {
                        if socket.send(Message::Pong(payload)).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Ok(_)) => {}
                    Some(Err(_)) => break,
                }
            }
            broadcast_msg = rx.recv() => {
                match broadcast_msg {
                    Ok(text) => {
                        if socket.send(Message::Text(text.into())).await.is_err() {
                            break;
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => {
                        // Resync lagged client with latest state
                        let snap = state.live_rpc.snapshot_state();
                        let resync = serde_json::json!({
                            "jsonrpc": "2.0",
                            "method": "state_updated",
                            "params": {
                                "change": "resync",
                                "state": snap,
                            }
                        });
                        if let Ok(text) = serde_json::to_string(&resync) {
                            if socket.send(Message::Text(text.into())).await.is_err() {
                                break;
                            }
                        }
                    }
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
        }
    }
}

#[derive(Debug, Deserialize)]
struct JsonRpcRequest {
    #[serde(default)]
    jsonrpc: Option<String>,
    #[serde(default)]
    id: Option<serde_json::Value>,
    method: String,
    #[serde(default)]
    params: serde_json::Value,
}

fn rpc_ok(id: serde_json::Value, result: serde_json::Value) -> String {
    serde_json::json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": result,
    })
    .to_string()
}

fn rpc_err(
    id: serde_json::Value,
    code: i32,
    message: impl Into<String>,
    data: Option<serde_json::Value>,
) -> String {
    let mut err_obj = serde_json::json!({
        "code": code,
        "message": message.into(),
    });
    if let Some(d) = data {
        err_obj["data"] = d;
    }
    serde_json::json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": err_obj,
    })
    .to_string()
}

#[derive(Debug, Deserialize)]
struct SetProjectionBoundsParams {
    #[serde(default)]
    start_dist: Option<f64>,
    #[serde(default)]
    dist_max: Option<f64>,
    #[serde(default)]
    sequence: Option<u64>,
}

#[derive(Debug, Deserialize)]
struct SetCameraParams {
    #[serde(default)]
    preset: Option<String>,
    #[serde(default)]
    projection: Option<String>,
    #[serde(default)]
    fov: Option<f64>,
    #[serde(default)]
    azimuth: Option<f64>,
    #[serde(default)]
    elevation: Option<f64>,
    #[serde(default)]
    distance: Option<f64>,
    #[serde(default)]
    sequence: Option<u64>,
}

#[derive(Debug, Deserialize)]
struct SyncStateParams {
    #[serde(default)]
    scale: Option<String>,
    #[serde(default)]
    halo: Option<String>,
    #[serde(default)]
    object_id: Option<String>,
    #[serde(default)]
    field: Option<String>,
    #[serde(default)]
    projection: Option<String>,
    #[serde(default)]
    start_dist: Option<f64>,
    #[serde(default)]
    dist_max: Option<f64>,
}

#[derive(Debug, Deserialize)]
struct GetFrameParams {
    #[serde(default)]
    components: Option<Vec<String>>,
    #[serde(default)]
    nx: Option<usize>,
    #[serde(default)]
    ny: Option<usize>,
    #[serde(default)]
    field: Option<String>,
    #[serde(default)]
    sequence: Option<u64>,
    #[serde(default = "default_true")]
    include_data: bool,
}

fn default_true() -> bool {
    true
}

fn normalize_projection(raw: &str) -> Option<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "ortho" | "orthographic" | "orthogonal" => Some("ortho"),
        "persp" | "perspective" => Some("perspective"),
        _ => None,
    }
}

/// Dispatch a single JSON-RPC 2.0 text payload and return the serialized response
/// (`None` only for valid JSON-RPC notifications without an `id`).
pub async fn dispatch_jsonrpc_message(state: &AppState, raw: &str) -> Option<String> {
    let req: JsonRpcRequest = match serde_json::from_str(raw) {
        Ok(r) => r,
        Err(e) => {
            return Some(rpc_err(
                serde_json::Value::Null,
                RPC_ERR_PARSE,
                format!("Parse error: {e}"),
                None,
            ));
        }
    };

    if let Some(ref ver) = req.jsonrpc {
        if ver != "2.0" {
            return Some(rpc_err(
                req.id.unwrap_or(serde_json::Value::Null),
                RPC_ERR_INVALID_REQUEST,
                "Invalid Request: jsonrpc must be \"2.0\"",
                None,
            ));
        }
    }

    let is_notification = req.id.is_none();
    let id = req.id.unwrap_or(serde_json::Value::Null);
    let hub = &state.live_rpc;

    let response = match req.method.as_str() {
        "ping" => rpc_ok(
            id,
            serde_json::json!({
                "status": "ok",
                "engine": "cgs-core-rust",
                "version": ENGINE_VERSION,
            }),
        ),

        "get_state" => {
            let snap = hub.snapshot_state();
            rpc_ok(id, serde_json::to_value(snap).unwrap_or_default())
        }

        "set_projection_bounds" => {
            let params: SetProjectionBoundsParams = match serde_json::from_value(req.params) {
                Ok(p) => p,
                Err(e) => {
                    return if is_notification {
                        None
                    } else {
                        Some(rpc_err(
                            id,
                            RPC_ERR_INVALID_PARAMS,
                            format!("Invalid params for set_projection_bounds: {e}"),
                            None,
                        ))
                    };
                }
            };

            let mut guard = match hub.state.write() {
                Ok(g) => g,
                Err(_) => {
                    return Some(rpc_err(
                        id,
                        RPC_ERR_INTERNAL,
                        "Live session lock poisoned",
                        None,
                    ));
                }
            };

            if let Some(req_seq) = params.sequence {
                if req_seq <= guard.sequence {
                    let cur = guard.sequence;
                    return if is_notification {
                        None
                    } else {
                        Some(rpc_err(
                            id,
                            RPC_ERR_SUPERSEDED,
                            "Superseded",
                            Some(serde_json::json!({
                                "status": "Superseded",
                                "requested_sequence": req_seq,
                                "current_sequence": cur,
                            })),
                        ))
                    };
                }
            }

            let start_raw = params.start_dist.unwrap_or(guard.depth_bounds.start_dist);
            let max_raw = params.dist_max.unwrap_or(guard.depth_bounds.dist_max);
            if !start_raw.is_finite() || !max_raw.is_finite() {
                return Some(rpc_err(
                    id,
                    RPC_ERR_INVALID_PARAMS,
                    "start_dist and dist_max must be finite numbers",
                    None,
                ));
            }
            let start_dist = start_raw.clamp(0.0, 1.0);
            let dist_max = max_raw.clamp(0.0, 1.0);
            if dist_max < start_dist {
                return Some(rpc_err(
                    id,
                    RPC_ERR_INVALID_PARAMS,
                    "dist_max must be >= start_dist",
                    None,
                ));
            }

            guard.depth_bounds = LiveProjectionBounds {
                start_dist,
                dist_max,
            };
            guard.camera.start_dist = start_dist;
            guard.camera.dist_max = dist_max;
            guard.sequence = params.sequence.unwrap_or(guard.sequence + 1);
            let mut updated = guard.clone();
            drop(guard);

            updated.connected_clients = hub.connected_count();
            updated.capabilities = LiveCapabilities::with_auth(hub.active_token().is_some());
            hub.broadcast_state_update("projection_bounds", &updated);

            rpc_ok(
                id,
                serde_json::json!({
                    "status": "ok",
                    "sequence": updated.sequence,
                    "depth_bounds": updated.depth_bounds,
                    "camera": updated.camera,
                }),
            )
        }

        "set_camera" => {
            let params: SetCameraParams = match serde_json::from_value(req.params) {
                Ok(p) => p,
                Err(e) => {
                    return if is_notification {
                        None
                    } else {
                        Some(rpc_err(
                            id,
                            RPC_ERR_INVALID_PARAMS,
                            format!("Invalid params for set_camera: {e}"),
                            None,
                        ))
                    };
                }
            };

            let mut guard = match hub.state.write() {
                Ok(g) => g,
                Err(_) => {
                    return Some(rpc_err(
                        id,
                        RPC_ERR_INTERNAL,
                        "Live session lock poisoned",
                        None,
                    ));
                }
            };

            if let Some(req_seq) = params.sequence {
                if req_seq <= guard.sequence {
                    let cur = guard.sequence;
                    return if is_notification {
                        None
                    } else {
                        Some(rpc_err(
                            id,
                            RPC_ERR_SUPERSEDED,
                            "Superseded",
                            Some(serde_json::json!({
                                "status": "Superseded",
                                "requested_sequence": req_seq,
                                "current_sequence": cur,
                            })),
                        ))
                    };
                }
            }

            if let Some(proj_raw) = params.projection.as_deref() {
                let Some(norm) = normalize_projection(proj_raw) else {
                    return Some(rpc_err(
                        id,
                        RPC_ERR_INVALID_PARAMS,
                        format!("Unsupported projection '{proj_raw}'. Expected 'perspective' or 'ortho'."),
                        None,
                    ));
                };
                guard.projection = norm.to_string();
                guard.camera.projection = norm.to_string();
            }

            if let Some(preset) = params.preset {
                let p = preset.trim().to_ascii_lowercase();
                if !p.is_empty() {
                    guard.camera.preset = Some(p);
                }
            }

            if let Some(fov) = params.fov {
                if !fov.is_finite() {
                    return Some(rpc_err(id, RPC_ERR_INVALID_PARAMS, "fov must be finite", None));
                }
                guard.camera.fov = fov.clamp(15.0, 90.0);
            }
            if let Some(az) = params.azimuth {
                if !az.is_finite() {
                    return Some(rpc_err(id, RPC_ERR_INVALID_PARAMS, "azimuth must be finite", None));
                }
                guard.camera.azimuth = az.rem_euclid(360.0);
            }
            if let Some(el) = params.elevation {
                if !el.is_finite() {
                    return Some(rpc_err(id, RPC_ERR_INVALID_PARAMS, "elevation must be finite", None));
                }
                guard.camera.elevation = el.clamp(-89.9, 89.9);
            }
            if let Some(dist) = params.distance {
                if !dist.is_finite() || dist <= 0.0 {
                    return Some(rpc_err(
                        id,
                        RPC_ERR_INVALID_PARAMS,
                        "distance must be a positive finite number",
                        None,
                    ));
                }
                guard.camera.distance = dist.clamp(0.05, 50.0);
            }

            guard.sequence = params.sequence.unwrap_or(guard.sequence + 1);
            let mut updated = guard.clone();
            drop(guard);

            updated.connected_clients = hub.connected_count();
            updated.capabilities = LiveCapabilities::with_auth(hub.active_token().is_some());
            hub.broadcast_state_update("camera", &updated);

            rpc_ok(
                id,
                serde_json::json!({
                    "status": "ok",
                    "sequence": updated.sequence,
                    "projection": updated.projection,
                    "camera": updated.camera,
                }),
            )
        }

        "sync_ui_state" | "set_field" => {
            let params: SyncStateParams = match serde_json::from_value(req.params) {
                Ok(p) => p,
                Err(e) => {
                    return if is_notification {
                        None
                    } else {
                        Some(rpc_err(
                            id,
                            RPC_ERR_INVALID_PARAMS,
                            format!("Invalid params for {}: {e}", req.method),
                            None,
                        ))
                    };
                }
            };

            let mut guard = match hub.state.write() {
                Ok(g) => g,
                Err(_) => {
                    return Some(rpc_err(
                        id,
                        RPC_ERR_INTERNAL,
                        "Live session lock poisoned",
                        None,
                    ));
                }
            };

            if let Some(scale) = params.scale.map(|s| s.trim().to_ascii_uppercase()).filter(|s| !s.is_empty()) {
                guard.scale = scale;
            }
            if let Some(halo) = params.halo.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
                guard.halo = halo.clone();
                if params.object_id.is_none() {
                    guard.object_id = halo;
                }
            }
            if let Some(oid) = params.object_id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
                guard.object_id = oid.clone();
                if guard.halo.is_empty() {
                    guard.halo = oid;
                }
            }
            if let Some(field) = params.field.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
                guard.field = field;
            }
            if let Some(proj_raw) = params.projection.as_deref() {
                if let Some(norm) = normalize_projection(proj_raw) {
                    guard.projection = norm.to_string();
                    guard.camera.projection = norm.to_string();
                }
            }
            if let Some(sd) = params.start_dist.filter(|v| v.is_finite()) {
                let s = sd.clamp(0.0, 1.0);
                guard.depth_bounds.start_dist = s;
                guard.camera.start_dist = s;
            }
            if let Some(dm) = params.dist_max.filter(|v| v.is_finite()) {
                let d = dm.clamp(guard.depth_bounds.start_dist, 1.0);
                guard.depth_bounds.dist_max = d;
                guard.camera.dist_max = d;
            }
            guard.sequence += 1;
            let mut updated = guard.clone();
            drop(guard);

            updated.connected_clients = hub.connected_count();
            updated.capabilities = LiveCapabilities::with_auth(hub.active_token().is_some());
            if req.method == "set_field" {
                hub.broadcast_state_update("field", &updated);
            }

            rpc_ok(id, serde_json::to_value(updated).unwrap_or_default())
        }

        "open_lab" => {
            let lab = req
                .params
                .get("lab")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let Some(lab_name) = lab else {
                return if is_notification {
                    None
                } else {
                    Some(rpc_err(
                        id,
                        RPC_ERR_INVALID_PARAMS,
                        "open_lab requires a non-empty 'lab' string",
                        None,
                    ))
                };
            };
            let tab = req
                .params
                .get("tab")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let notification = serde_json::json!({
                "jsonrpc": "2.0",
                "method": "open_lab",
                "params": {
                    "lab": lab_name,
                    "tab": tab,
                }
            });
            if let Ok(text) = serde_json::to_string(&notification) {
                let _ = hub.broadcast_tx.send(text);
            }
            rpc_ok(
                id,
                serde_json::json!({
                    "status": "ok",
                    "lab": lab_name,
                    "tab": tab,
                }),
            )
        }

        "set_sightline" => {
            let impact_b_kpc = req
                .params
                .get("impact_b_kpc")
                .and_then(|v| v.as_f64())
                .filter(|v| v.is_finite() && *v >= 0.0);
            let azimuth_deg = req
                .params
                .get("azimuth_deg")
                .and_then(|v| v.as_f64())
                .filter(|v| v.is_finite());
            let inclination_deg = req
                .params
                .get("inclination_deg")
                .and_then(|v| v.as_f64())
                .filter(|v| v.is_finite());
            let sightline_id = req
                .params
                .get("sightline_id")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let notification = serde_json::json!({
                "jsonrpc": "2.0",
                "method": "set_sightline",
                "params": {
                    "impact_b_kpc": impact_b_kpc,
                    "azimuth_deg": azimuth_deg,
                    "inclination_deg": inclination_deg,
                    "sightline_id": sightline_id,
                }
            });
            if let Ok(text) = serde_json::to_string(&notification) {
                let _ = hub.broadcast_tx.send(text);
            }
            rpc_ok(
                id,
                serde_json::json!({
                    "status": "ok",
                    "impact_b_kpc": impact_b_kpc,
                    "azimuth_deg": azimuth_deg,
                    "inclination_deg": inclination_deg,
                    "sightline_id": sightline_id,
                }),
            )
        }

        "get_frame" => {
            let params: GetFrameParams = match serde_json::from_value(req.params) {
                Ok(p) => p,
                Err(_) => GetFrameParams {
                    components: None,
                    nx: None,
                    ny: None,
                    field: None,
                    sequence: None,
                    include_data: true,
                },
            };

            let snap_state = hub.snapshot_state();
            if let Some(req_seq) = params.sequence {
                if req_seq < snap_state.sequence {
                    return if is_notification {
                        None
                    } else {
                        Some(rpc_err(
                            id,
                            RPC_ERR_SUPERSEDED,
                            "Superseded",
                            Some(serde_json::json!({
                                "status": "Superseded",
                                "requested_sequence": req_seq,
                                "current_sequence": snap_state.sequence,
                            })),
                        ))
                    };
                }
            }

            let nx = params.nx.unwrap_or(32).clamp(4, 256);
            let ny = params.ny.unwrap_or(32).clamp(4, 256);
            let field_name = params
                .field
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(&snap_state.field)
                .to_string();
            let vol_field = VolumeField::from_name(&field_name).unwrap_or(VolumeField::NH);
            let components = params
                .components
                .unwrap_or_else(|| vec!["value".to_string(), "weight".to_string()]);
            let want_value = components.iter().any(|c| c.eq_ignore_ascii_case("value"));
            let want_weight = components.iter().any(|c| c.eq_ignore_ascii_case("weight"));
            let include_data = params.include_data;

            let state_clone = state.clone();
            let snap_for_worker = snap_state.clone();
            let frame_res = tokio::task::spawn_blocking(move || {
                render_frame_summary(
                    &state_clone,
                    &snap_for_worker,
                    vol_field,
                    nx,
                    ny,
                    want_value,
                    want_weight,
                    include_data,
                )
            })
            .await;

            match frame_res {
                Ok(payload) => {
                    // Check if a newer state mutation arrived while rendering
                    let latest_seq = hub.snapshot_state().sequence;
                    if let Some(req_seq) = params.sequence {
                        if req_seq < latest_seq {
                            return Some(rpc_err(
                                id,
                                RPC_ERR_SUPERSEDED,
                                "Superseded",
                                Some(serde_json::json!({
                                    "status": "Superseded",
                                    "requested_sequence": req_seq,
                                    "current_sequence": latest_seq,
                                })),
                            ));
                        }
                    }
                    rpc_ok(id, payload)
                }
                Err(e) => rpc_err(
                    id,
                    RPC_ERR_INTERNAL,
                    format!("Frame projection worker failed: {e}"),
                    None,
                ),
            }
        }

        other => rpc_err(
            id,
            RPC_ERR_METHOD_NOT_FOUND,
            format!("Method not found: '{other}'"),
            None,
        ),
    };

    if is_notification {
        None
    } else {
        Some(response)
    }
}

/// Render a fast physical 2D `(value, weight)` float32 projection summary respecting the
/// active depth slab `[start_dist, dist_max]` and camera azimuth/elevation.
#[allow(clippy::too_many_arguments)]
fn render_frame_summary(
    app_state: &AppState,
    live: &LiveSessionState,
    field: VolumeField,
    nx: usize,
    ny: usize,
    want_value: bool,
    want_weight: bool,
    include_data: bool,
) -> serde_json::Value {
    let loaded = app_state
        .loaded
        .read()
        .ok()
        .and_then(|g| g.clone())
        .unwrap_or_else(|| {
            app_state.get_or_build_object_snapshot(
                &live.object_id,
                Some(&live.scale),
                None,
                None,
            )
        });

    let snap = &loaded.snapshot;
    let box_kpc = snap.meta.box_size_kpc.max(1.0);
    let half_kpc = 0.5 * box_kpc;

    // Camera orthonormal basis from azimuth & elevation
    let az = live.camera.azimuth.to_radians();
    let el = live.camera.elevation.to_radians();
    let fwd = [
        -el.cos() * az.cos(),
        -el.sin(),
        -el.cos() * az.sin(),
    ];
    let world_up = if fwd[1].abs() > 0.95 {
        [1.0_f64, 0.0, 0.0]
    } else {
        [0.0_f64, 1.0, 0.0]
    };
    let rx = fwd[1] * world_up[2] - fwd[2] * world_up[1];
    let ry = fwd[2] * world_up[0] - fwd[0] * world_up[2];
    let rz = fwd[0] * world_up[1] - fwd[1] * world_up[0];
    let rlen = (rx * rx + ry * ry + rz * rz).sqrt().max(1e-9);
    let right = [rx / rlen, ry / rlen, rz / rlen];
    let up = [
        right[1] * fwd[2] - right[2] * fwd[1],
        right[2] * fwd[0] - right[0] * fwd[2],
        right[0] * fwd[1] - right[1] * fwd[0],
    ];

    let z_min = -half_kpc + live.depth_bounds.start_dist * box_kpc;
    let z_max = -half_kpc + live.depth_bounds.dist_max * box_kpc;

    let total_px = nx * ny;
    let mut sum_vw = vec![0.0_f64; total_px];
    let mut sum_w = vec![0.0_f64; total_px];
    let mut cells_in_slab = 0usize;

    for i in 0..snap.len() {
        let px = f64::from(snap.x_kpc[i]);
        let py = f64::from(snap.y_kpc[i]);
        let pz = f64::from(snap.z_kpc[i]);

        let depth = px * fwd[0] + py * fwd[1] + pz * fwd[2];
        if depth < z_min || depth > z_max {
            continue;
        }
        let u = px * right[0] + py * right[1] + pz * right[2];
        let v = px * up[0] + py * up[1] + pz * up[2];
        if u.abs() >= half_kpc || v.abs() >= half_kpc {
            continue;
        }

        let ix = (((u / box_kpc) + 0.5) * (nx as f64)).floor() as isize;
        let iy = (((v / box_kpc) + 0.5) * (ny as f64)).floor() as isize;
        if ix < 0 || ix >= nx as isize || iy < 0 || iy >= ny as isize {
            continue;
        }
        let idx = (iy as usize) * nx + (ix as usize);

        let nh = f64::from(snap.nh_cm3[i]).max(1e-30);
        let temp = f64::from(snap.temp_k[i]).max(1.0);
        let metal = f64::from(snap.metallicity_zsun[i]).max(1e-10);
        let mass = f64::from(snap.mass_msun[i]).max(1e-10);

        let val = match field {
            VolumeField::T => temp.log10(),
            VolumeField::Z => metal.log10(),
            VolumeField::Vx => f64::from(snap.vx_kms[i]),
            VolumeField::Vy => f64::from(snap.vy_kms[i]),
            VolumeField::Vz => f64::from(snap.vz_kms[i]),
            VolumeField::Pth => (nh * temp).max(1e-30).log10(),
            VolumeField::EM => (nh * nh * temp.sqrt()).max(1e-30).log10(),
            VolumeField::Bmag => snap.b_mag_ug(i).max(1e-6).log10(),
            VolumeField::PlasmaBeta => {
                let ne = snap.electron_density(i);
                let p_th = (1.0789 * nh + ne) * 1.380649e-16 * temp;
                let b_g = snap.b_mag_ug(i).max(1e-6) * 1.0e-6;
                let p_b = (b_g * b_g) / (8.0 * std::f64::consts::PI);
                (p_th / p_b.max(1e-36)).clamp(1e-6, 1e10).log10()
            }
            VolumeField::ComptonY => {
                let ne = snap.electron_density(i);
                let dy = ne * 1.380649e-16 * temp * (6.6524587321e-25 / 8.1871057769e-7)
                    * 3.085677581491367e21;
                dy.max(1e-30).log10()
            }
            VolumeField::Ksz => snap.electron_density(i) * f64::from(snap.vz_kms[i]),
            VolumeField::H2 => cgs_core::hih2::cell_n_h2_cm3_br06(
                nh,
                temp,
                snap.neutral_fraction(i),
                metal,
                snap.meta.redshift,
            )
            .max(1e-30)
            .log10(),
            VolumeField::Sfr => cgs_core::hih2::cell_sfr_density_msun_yr_kpc3(snap, i)
                .max(1e-30)
                .log10(),
            VolumeField::Ion(ion) => {
                cgs_core::ionization::ion_number_density(ion, nh, temp, metal, snap.meta.redshift)
                    .max(1e-30)
                    .log10()
            }
            _ => nh.log10(),
        };

        sum_vw[idx] += val * mass;
        sum_w[idx] += mass;
        cells_in_slab += 1;
    }

    let mut value_f32 = Vec::with_capacity(total_px);
    let mut weight_f32 = Vec::with_capacity(total_px);
    let mut vmin = f64::INFINITY;
    let mut vmax = f64::NEG_INFINITY;
    let mut vsum = 0.0_f64;
    let mut non_empty_px = 0usize;
    let mut total_weight = 0.0_f64;

    for idx in 0..total_px {
        let w = sum_w[idx];
        let v = if w > 0.0 {
            let avg = sum_vw[idx] / w;
            if avg < vmin {
                vmin = avg;
            }
            if avg > vmax {
                vmax = avg;
            }
            vsum += avg;
            non_empty_px += 1;
            avg
        } else {
            0.0
        };
        total_weight += w;
        value_f32.push(v as f32);
        weight_f32.push(w as f32);
    }

    if non_empty_px == 0 {
        vmin = 0.0;
        vmax = 0.0;
    }
    let vmean = if non_empty_px > 0 {
        vsum / (non_empty_px as f64)
    } else {
        0.0
    };

    let mut out = serde_json::json!({
        "status": "ok",
        "sequence": live.sequence,
        "nx": nx,
        "ny": ny,
        "dtype": "float32",
        "endianness": "little",
        "field": field.canonical_name(),
        "units": field.units(),
        "weight_units": "Msun",
        "scale": live.scale,
        "halo": live.halo,
        "projection": live.projection,
        "camera": live.camera,
        "depth_bounds": live.depth_bounds,
        "summary": {
            "min": vmin,
            "max": vmax,
            "mean": vmean,
            "total_weight": total_weight,
            "non_empty_pixels": non_empty_px,
            "cells_in_slab": cells_in_slab,
        },
        "components": components_list(want_value, want_weight),
    });

    if include_data {
        if want_value {
            out["value_f32_b64"] = serde_json::Value::String(encode_f32_le_base64(&value_f32));
        }
        if want_weight {
            out["weight_f32_b64"] = serde_json::Value::String(encode_f32_le_base64(&weight_f32));
        }
    }

    out
}

fn components_list(want_value: bool, want_weight: bool) -> Vec<&'static str> {
    let mut out = Vec::new();
    if want_value {
        out.push("value");
    }
    if want_weight {
        out.push("weight");
    }
    out
}

/// Zero-dependency RFC 4648 base64 encoder for little-endian `f32` plane payloads.
pub fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    let (chunks, rem) = input.as_chunks::<3>();
    for c in chunks {
        let n = ((c[0] as u32) << 16) | ((c[1] as u32) << 8) | (c[2] as u32);
        out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 6) & 0x3f) as usize] as char);
        out.push(TABLE[(n & 0x3f) as usize] as char);
    }
    match rem.len() {
        1 => {
            let n = (rem[0] as u32) << 16;
            out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
            out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
            out.push('=');
            out.push('=');
        }
        2 => {
            let n = ((rem[0] as u32) << 16) | ((rem[1] as u32) << 8);
            out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
            out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
            out.push(TABLE[((n >> 6) & 0x3f) as usize] as char);
            out.push('=');
        }
        _ => {}
    }
    out
}

pub fn encode_f32_le_base64(values: &[f32]) -> String {
    let mut bytes = Vec::with_capacity(values.len() * 4);
    for &v in values {
        bytes.extend_from_slice(&v.to_le_bytes());
    }
    encode_base64(&bytes)
}
