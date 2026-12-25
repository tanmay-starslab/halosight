//! Live JSON-RPC 2.0 WebSocket Control Bridge (`/ws/live`).
//!
//! Surpasses THOR Live Display's unauthenticated `:9001` WebSocket control plane by adding:
//! - Optional `CGS_LIVE_TOKEN` bearer / query-string authentication (loopback open by default).
//! - Bidirectional `tokio::sync::broadcast` state fan-out so the open Studio UI and external
//!   Python / Jupyter / MCP clients remain synchronized in real time.
//! - Monotonic `sequence` guards returning JSON-RPC `Superseded` (`-32001`) on stale updates
//!   or stale `get_frame` requests.
//! - Live `float32` `(value, weight)` 2D projection summaries directly from `cgs-core` snapshots.

use crate::xray_maps_api::{resolve_camera, resolve_target_snapshot};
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
    maps::{
        colorize_field_map_rgba, normalize_colormap_name, render_field_map, MapField, MapMethod,
        MapRequest, MapWeight, MAX_MAP_PIX,
    },
    projections::ProjectionCamera,
    volume::VolumeField,
    ENGINE_VERSION,
};
use serde::{Deserialize, Serialize};
use std::sync::{
    atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
    Arc, Mutex, RwLock,
};
use std::time::{Duration, Instant};
use tokio::sync::{broadcast, Notify, Semaphore};

/// Maximum concurrent `/ws/live` WebSocket clients (matches/surpasses THOR's 10-client cap).
pub const MAX_LIVE_CLIENTS: usize = 16;

/// Maximum incoming WebSocket message size on `/ws/live` (256 KiB).
pub const LIVE_WS_MAX_MESSAGE_BYTES: usize = 256 * 1024;

/// Maximum incoming WebSocket frame size on `/ws/live` (64 KiB).
pub const LIVE_WS_MAX_FRAME_BYTES: usize = 64 * 1024;

/// Maximum byte length for stored/broadcast string fields in `/ws/live` RPCs.
pub const MAX_LIVE_STRING_FIELD_BYTES: usize = 128;

/// Interval between server-initiated WebSocket `Ping` heartbeats on `/ws/live`.
pub const LIVE_WS_PING_INTERVAL: Duration = Duration::from_secs(25);

/// Maximum idle/no-pong duration before closing a stalled `/ws/live` client.
pub const LIVE_WS_IDLE_TIMEOUT: Duration = Duration::from_secs(60);

/// Maximum duration allowed for any single `socket.send(...)` on `/ws/live`.
pub const LIVE_WS_SEND_TIMEOUT: Duration = Duration::from_secs(10);

/// Minimum allowed live projection side length [pixels].
pub const MIN_LIVE_PROJECTION_PIX: usize = 16;

/// Maximum allowed live projection side length [pixels] (matches `MAX_MAP_PIX` to prevent DoS).
pub const MAX_LIVE_PROJECTION_PIX: usize = MAX_MAP_PIX;

/// Default interactive (dragging) live projection side length [pixels].
pub const DEFAULT_INTERACTIVE_RES: usize = 128;

/// Default settled (refined) live projection side length [pixels].
pub const DEFAULT_SETTLED_RES: usize = 256;

/// Maximum concurrent `spawn_blocking` live projection renders across all `/ws/live` clients.
pub const MAX_CONCURRENT_LIVE_RENDERS: usize = 4;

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
    pub live_projection_stream_supported: bool,
    pub max_live_projection_resolution: usize,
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
            live_projection_stream_supported: true,
            max_live_projection_resolution: MAX_LIVE_PROJECTION_PIX,
            ions_supported: NUM_IONS,
            auth_enabled,
            protocol: "jsonrpc-2.0".to_string(),
            engine: "cgs-core-rust".to_string(),
            version: ENGINE_VERSION.to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LiveSightlineState {
    pub impact_b_kpc: Option<f64>,
    pub azimuth_deg: Option<f64>,
    pub inclination_deg: Option<f64>,
    pub sightline_id: Option<String>,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sightline: Option<LiveSightlineState>,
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
            sightline: None,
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
    /// Global concurrency limiter for `spawn_blocking` live projection renders.
    render_semaphore: Arc<Semaphore>,
    /// Optional explicit token override (primarily for deterministic unit tests).
    /// When `None`, reads `CGS_LIVE_TOKEN` from the process environment.
    token_override: Option<String>,
    /// Server shutdown cancellation token used to close active `/ws/live` sockets cleanly.
    shutdown_token: tokio_util::sync::CancellationToken,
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
            render_semaphore: Arc::new(Semaphore::new(MAX_CONCURRENT_LIVE_RENDERS)),
            token_override: None,
            shutdown_token: tokio_util::sync::CancellationToken::new(),
        }
    }

    /// Signal all active `/ws/live` WebSocket handlers to close cleanly.
    pub fn shutdown(&self) {
        self.shutdown_token.cancel();
    }

    /// Return a clone of the shutdown cancellation token.
    pub fn shutdown_token(&self) -> tokio_util::sync::CancellationToken {
        self.shutdown_token.clone()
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

    /// Atomically reserve a live WebSocket client slot up to `MAX_LIVE_CLIENTS`.
    /// Returns `None` if the cap is already reached; dropping the returned [`ClientGuard`]
    /// releases the reserved slot.
    pub(crate) fn try_acquire_client_guard(&self) -> Option<ClientGuard> {
        let mut cur = self.connected_clients.load(Ordering::Acquire);
        loop {
            if cur >= MAX_LIVE_CLIENTS {
                return None;
            }
            match self.connected_clients.compare_exchange_weak(
                cur,
                cur + 1,
                Ordering::AcqRel,
                Ordering::Acquire,
            ) {
                Ok(_) => {
                    return Some(ClientGuard {
                        counter: Arc::clone(&self.connected_clients),
                    });
                }
                Err(actual) => cur = actual,
            }
        }
    }

    pub fn snapshot_state(&self) -> LiveSessionState {
        self.snapshot_state_with_auth(false)
    }

    pub fn snapshot_state_with_auth(&self, server_auth_enabled: bool) -> LiveSessionState {
        let mut s = self
            .state
            .read()
            .map(|g| g.clone())
            .unwrap_or_default();
        s.connected_clients = self.connected_count();
        s.capabilities =
            LiveCapabilities::with_auth(server_auth_enabled || self.active_token().is_some());
        s
    }

    fn broadcast_state_update(&self, change: &str, state: &LiveSessionState) {
        self.broadcast_state_update_from(change, state, None);
    }

    /// `origin` names the client that made the change, so it can tell its own change coming back.
    fn broadcast_state_update_from(
        &self,
        change: &str,
        state: &LiveSessionState,
        origin: Option<&str>,
    ) {
        let mut notification = serde_json::json!({
            "jsonrpc": "2.0",
            "method": "state_updated",
            "params": {
                "change": change,
                "state": state,
            }
        });
        if let Some(origin) = origin {
            notification["params"]["origin"] = origin.into();
        }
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

/// Constant-time byte slice comparison without early return on length mismatch.
///
/// Iterates over every byte of `b` (the expected secret) so runtime does not
/// short-circuit on length mismatch or first differing byte.
pub(crate) fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    let mut diff = a.len() ^ b.len();
    for (i, &yb) in b.iter().enumerate() {
        let xa = a.get(i).copied().unwrap_or(0);
        diff |= usize::from(xa ^ yb);
    }
    std::hint::black_box(diff) == 0
}

/// Iterate over non-empty `cgs_token` cookie values across all `Cookie` headers.
///
/// Enforces exact RFC 6265 cookie-name matching (`cgs_token`, case-sensitive, no whitespace
/// before `=`) and skips malformed/valueless pairs and non-UTF-8 headers while preserving `=`
/// inside cookie values (e.g. base64 tokens).
pub(crate) fn cgs_token_cookie_values(headers: &HeaderMap) -> impl Iterator<Item = &str> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|hdr| hdr.to_str().ok())
        .flat_map(|raw| raw.split(';'))
        .filter_map(|pair| {
            let (name, val) = pair.trim().split_once('=')?;
            if name != "cgs_token" {
                return None;
            }
            let val = val.trim();
            (!val.is_empty()).then_some(val)
        })
}

/// Check whether any `Cookie` header carries a `cgs_token=<val>` matching `expected`
/// without short-circuiting across multiple `cgs_token` cookies.
pub(crate) fn has_matching_cgs_token_cookie(headers: &HeaderMap, expected: &str) -> bool {
    let expected_bytes = expected.as_bytes();
    let mut matched = false;
    for val in cgs_token_cookie_values(headers) {
        matched |= constant_time_eq(val.as_bytes(), expected_bytes);
    }
    matched
}

/// Verify optional `CGS_LIVE_TOKEN` authentication via `?token=...`,
/// `Authorization: Bearer ...`, or `Cookie: cgs_token=...`.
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
        if let Some((scheme, rest)) = auth_val.trim().split_once(|c: char| c.is_ascii_whitespace())
        {
            if scheme.eq_ignore_ascii_case("bearer") {
                let tok = rest.trim();
                if !tok.is_empty() && constant_time_eq(tok.as_bytes(), expected.as_bytes()) {
                    return true;
                }
            }
        }
    }

    has_matching_cgs_token_cookie(headers, expected)
}

/// Axum handler mounted at `GET /ws/live`.
///
/// Enforces optional `CGS_LIVE_TOKEN` authentication BEFORE WebSocket upgrade so
/// unauthorized HTTP/WS probes receive `401 Unauthorized` immediately.
pub async fn ws_live_handler(
    query: Result<Query<LiveWsQuery>, axum::extract::rejection::QueryRejection>,
    headers: HeaderMap,
    State(state): State<AppState>,
    ws: Result<WebSocketUpgrade, WebSocketUpgradeRejection>,
) -> Response {
    let expected = state.live_rpc.active_token();
    let expected_trimmed = expected.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let Ok(Query(query)) = query else {
        let mut resp = if expected_trimmed.is_some() {
            (
                StatusCode::UNAUTHORIZED,
                Json(serde_json::json!({
                    "error": "Unauthorized: invalid authentication query parameters"
                })),
            )
                .into_response()
        } else {
            (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": "Invalid query parameters"
                })),
            )
                .into_response()
        };
        crate::set_sensitive_auth_headers(resp.headers_mut());
        return resp;
    };
    let live_matches_auth = match (
        expected_trimmed,
        state
            .auth_token
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty()),
    ) {
        (Some(live_tok), Some(auth_tok)) => {
            constant_time_eq(live_tok.as_bytes(), auth_tok.as_bytes())
        }
        _ => false,
    };
    let live_authed = verify_live_token(expected.as_deref(), query.token.as_deref(), &headers)
        || (live_matches_auth && state.verify_embed_session_cookie(&headers));
    if !live_authed {
        let mut resp = (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({
                "error": "Unauthorized: CGS_LIVE_TOKEN is enabled. Provide ?token=..., Authorization: Bearer <token>, or a cgs_token cookie."
            })),
        )
            .into_response();
        crate::set_sensitive_auth_headers(resp.headers_mut());
        return resp;
    }

    let Some(client_guard) = state.live_rpc.try_acquire_client_guard() else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(serde_json::json!({
                "error": format!("Maximum live WebSocket clients ({MAX_LIVE_CLIENTS}) reached")
            })),
        )
            .into_response();
    };

    let ws = match ws {
        Ok(upgrade) => upgrade,
        Err(rej) => {
            drop(client_guard);
            return rej.into_response();
        }
    };

    ws.max_message_size(LIVE_WS_MAX_MESSAGE_BYTES)
        .max_frame_size(LIVE_WS_MAX_FRAME_BYTES)
        .on_upgrade(move |socket| handle_ws_live(socket, state, client_guard))
        .into_response()
}

pub(crate) struct ClientGuard {
    counter: Arc<AtomicUsize>,
}

impl Drop for ClientGuard {
    fn drop(&mut self) {
        self.counter.fetch_sub(1, Ordering::AcqRel);
    }
}

/// Per-connection live projection stream synchronization state.
///
/// Separates the internal monotonic server generation (`latest_gen`) from the client-echoed
/// `seq` (`latest_client_seq`) and uses a dedicated `cancelled` flag so client `seq == u64::MAX`
/// can never collide with disconnect cancellation or overflow `fetch_add`.
struct LiveStreamControl {
    latest_gen: AtomicU64,
    latest_client_seq: AtomicU64,
    has_client_seq: AtomicBool,
    cancelled: AtomicBool,
}

impl LiveStreamControl {
    fn new() -> Self {
        Self {
            latest_gen: AtomicU64::new(0),
            latest_client_seq: AtomicU64::new(0),
            has_client_seq: AtomicBool::new(false),
            cancelled: AtomicBool::new(false),
        }
    }

    fn is_superseded(&self, my_gen: u64) -> bool {
        self.cancelled.load(Ordering::Acquire) || self.latest_gen.load(Ordering::Acquire) > my_gen
    }

    fn current_seq_for_error(&self) -> u64 {
        if self.has_client_seq.load(Ordering::Acquire) {
            self.latest_client_seq.load(Ordering::Acquire)
        } else {
            self.latest_gen.load(Ordering::Acquire)
        }
    }
}

struct ActiveLiveRender {
    generation: u64,
    id: serde_json::Value,
    seq: u64,
    is_notification: bool,
    handle: tokio::task::JoinHandle<()>,
}

struct StreamCancelGuard {
    control: Arc<LiveStreamControl>,
    active_handle: Arc<Mutex<Option<tokio::task::AbortHandle>>>,
}

impl Drop for StreamCancelGuard {
    fn drop(&mut self) {
        self.control.cancelled.store(true, Ordering::Release);
        if let Ok(mut guard) = self.active_handle.lock() {
            if let Some(handle) = guard.take() {
                handle.abort();
            }
        }
    }
}

/// Bounded 1-slot latest-wins reply buffer for background live render tasks
/// (`stream_projection` and `get_frame`), ensuring at most one multi-MB frame
/// is ever retained in memory per WebSocket connection.
struct LatestRenderSlot {
    slot: Mutex<Option<(u64, Option<String>)>>,
    notify: Notify,
}

impl LatestRenderSlot {
    fn new() -> Self {
        Self {
            slot: Mutex::new(None),
            notify: Notify::new(),
        }
    }

    fn publish(&self, generation: u64, reply: Option<String>) {
        if let Ok(mut guard) = self.slot.lock() {
            // Immediately drop any unread older multi-MB frame payload.
            *guard = Some((generation, reply));
        }
        self.notify.notify_one();
    }

    fn take(&self) -> Option<(u64, Option<String>)> {
        self.slot.lock().ok().and_then(|mut g| g.take())
    }
}

async fn send_ws_message(socket: &mut WebSocket, msg: Message, timeout: Duration) -> bool {
    matches!(tokio::time::timeout(timeout, socket.send(msg)).await, Ok(Ok(())))
}

async fn handle_ws_live(socket: WebSocket, state: AppState, guard: ClientGuard) {
    handle_ws_live_with_timeouts(
        socket,
        state,
        guard,
        LIVE_WS_PING_INTERVAL,
        LIVE_WS_IDLE_TIMEOUT,
        LIVE_WS_SEND_TIMEOUT,
    )
    .await;
}

async fn handle_ws_live_with_timeouts(
    mut socket: WebSocket,
    state: AppState,
    _guard: ClientGuard,
    ping_interval_dur: Duration,
    idle_timeout: Duration,
    send_timeout: Duration,
) {
    let mut rx = state.live_rpc.subscribe();
    let shutdown_token = state.live_rpc.shutdown_token();
    let mut shutdown_rx = state.subscribe_shutdown();
    if *shutdown_rx.borrow() || shutdown_token.is_cancelled() {
        return;
    }
    let control = Arc::new(LiveStreamControl::new());
    let active_handle_slot: Arc<Mutex<Option<tokio::task::AbortHandle>>> =
        Arc::new(Mutex::new(None));
    let _cancel_guard = StreamCancelGuard {
        control: Arc::clone(&control),
        active_handle: Arc::clone(&active_handle_slot),
    };
    let render_slot = Arc::new(LatestRenderSlot::new());
    let mut active_render: Option<ActiveLiveRender> = None;

    // Send initial hello / state snapshot notification upon connect
    let initial = state
        .live_rpc
        .snapshot_state_with_auth(state.is_auth_enabled());
    let hello = serde_json::json!({
        "jsonrpc": "2.0",
        "method": "connected",
        "params": {
            "state": initial,
        }
    });
    if let Ok(text) = serde_json::to_string(&hello) {
        if !send_ws_message(&mut socket, Message::Text(text.into()), send_timeout).await {
            return;
        }
    }

    let mut last_activity = tokio::time::Instant::now();
    let mut last_ping: Option<tokio::time::Instant> = None;
    let mut ping_interval = tokio::time::interval_at(
        tokio::time::Instant::now() + ping_interval_dur,
        ping_interval_dur,
    );
    ping_interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);

    loop {
        tokio::select! {
            _ = shutdown_token.cancelled() => {
                let _ = send_ws_message(
                    &mut socket,
                    Message::Close(None),
                    Duration::from_millis(250),
                )
                .await;
                break;
            }
            _ = AppState::wait_for_shutdown(&mut shutdown_rx) => {
                let _ = send_ws_message(
                    &mut socket,
                    Message::Close(None),
                    Duration::from_millis(250),
                )
                .await;
                break;
            }
            _ = ping_interval.tick() => {
                let now = tokio::time::Instant::now();
                // A tick delayed past the limit asks the client once more before giving up on it.
                let asked = last_ping.is_some_and(|t| t >= last_activity);
                if asked && now.saturating_duration_since(last_activity) >= idle_timeout {
                    break;
                }
                last_ping = Some(now);
                if !send_ws_message(
                    &mut socket,
                    Message::Ping(bytes::Bytes::from_static(b"cgs-hb")),
                    send_timeout,
                )
                .await
                {
                    break;
                }
            }
            incoming = socket.recv() => {
                match incoming {
                    Some(Ok(Message::Text(text))) => {
                        last_activity = tokio::time::Instant::now();
                        if let Some(rpc_req) = try_parse_live_projection_rpc(text.as_str()) {
                            match validate_live_projection_job(&state, rpc_req, &control) {
                                Ok(job) => {
                                    // Latest-wins: immediately abort any in-flight/parked render
                                    // and notify its caller with Superseded (-32001).
                                    if let Some(prev) = active_render.take() {
                                        prev.handle.abort();
                                        if let Ok(mut slot) = active_handle_slot.lock() {
                                            slot.take();
                                        }
                                        if !prev.is_notification {
                                            let msg = rpc_superseded_seq(
                                                prev.id,
                                                prev.seq,
                                                job.seq,
                                            );
                                            if !send_ws_message(
                                                &mut socket,
                                                Message::Text(msg.into()),
                                                send_timeout,
                                            )
                                            .await
                                            {
                                                break;
                                            }
                                        }
                                    }
                                    let job_gen = job.generation;
                                    let job_id = job.id.clone();
                                    let job_seq = job.seq;
                                    let job_is_notif = job.is_notification;
                                    let handle = spawn_live_projection_job(
                                        state.clone(),
                                        job,
                                        Arc::clone(&control),
                                        Arc::clone(&render_slot),
                                    );
                                    if let Ok(mut slot) = active_handle_slot.lock() {
                                        *slot = Some(handle.abort_handle());
                                    }
                                    active_render = Some(ActiveLiveRender {
                                        generation: job_gen,
                                        id: job_id,
                                        seq: job_seq,
                                        is_notification: job_is_notif,
                                        handle,
                                    });
                                }
                                Err(Some(err_reply)) => {
                                    if !send_ws_message(
                                        &mut socket,
                                        Message::Text(err_reply.into()),
                                        send_timeout,
                                    )
                                    .await
                                    {
                                        break;
                                    }
                                }
                                Err(None) => {}
                            }
                        } else if let Some(rpc_req) = try_parse_get_frame_rpc(text.as_str()) {
                            match validate_get_frame_job(&state, rpc_req, &control) {
                                Ok(job) => {
                                    if let Some(prev) = active_render.take() {
                                        prev.handle.abort();
                                        if let Ok(mut slot) = active_handle_slot.lock() {
                                            slot.take();
                                        }
                                        if !prev.is_notification {
                                            let msg = rpc_superseded_seq(
                                                prev.id,
                                                prev.seq,
                                                job.seq,
                                            );
                                            if !send_ws_message(
                                                &mut socket,
                                                Message::Text(msg.into()),
                                                send_timeout,
                                            )
                                            .await
                                            {
                                                break;
                                            }
                                        }
                                    }
                                    let job_gen = job.generation;
                                    let job_id = job.id.clone();
                                    let job_seq = job.seq;
                                    let job_is_notif = job.is_notification;
                                    let handle = spawn_get_frame_job(
                                        state.clone(),
                                        job,
                                        Arc::clone(&control),
                                        Arc::clone(&render_slot),
                                    );
                                    if let Ok(mut slot) = active_handle_slot.lock() {
                                        *slot = Some(handle.abort_handle());
                                    }
                                    active_render = Some(ActiveLiveRender {
                                        generation: job_gen,
                                        id: job_id,
                                        seq: job_seq,
                                        is_notification: job_is_notif,
                                        handle,
                                    });
                                }
                                Err(Some(err_reply)) => {
                                    if !send_ws_message(
                                        &mut socket,
                                        Message::Text(err_reply.into()),
                                        send_timeout,
                                    )
                                    .await
                                    {
                                        break;
                                    }
                                }
                                Err(None) => {}
                            }
                        } else {
                            let reply = dispatch_jsonrpc_message(&state, text.as_str()).await;
                            if let Some(reply_str) = reply {
                                if !send_ws_message(
                                    &mut socket,
                                    Message::Text(reply_str.into()),
                                    send_timeout,
                                )
                                .await
                                {
                                    break;
                                }
                            }
                        }
                    }
                    Some(Ok(Message::Ping(payload))) => {
                        last_activity = tokio::time::Instant::now();
                        if !send_ws_message(&mut socket, Message::Pong(payload), send_timeout).await {
                            break;
                        }
                    }
                    Some(Ok(Message::Pong(_))) | Some(Ok(Message::Binary(_))) => {
                        last_activity = tokio::time::Instant::now();
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Err(_)) => break,
                }
            }
            _ = render_slot.notify.notified() => {
                if let Some((done_gen, maybe_reply)) = render_slot.take() {
                    if active_render.as_ref().is_some_and(|a| a.generation == done_gen) {
                        active_render = None;
                        if let Ok(mut slot) = active_handle_slot.lock() {
                            slot.take();
                        }
                        if let Some(reply_str) = maybe_reply {
                            if !send_ws_message(
                                &mut socket,
                                Message::Text(reply_str.into()),
                                send_timeout,
                            )
                            .await
                            {
                                break;
                            }
                        }
                    }
                }
            }
            broadcast_msg = rx.recv() => {
                match broadcast_msg {
                    Ok(text) => {
                        if !send_ws_message(&mut socket, Message::Text(text.into()), send_timeout).await {
                            break;
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => {
                        // Resync lagged client with latest state
                        let snap = state
                            .live_rpc
                            .snapshot_state_with_auth(state.is_auth_enabled());
                        let resync = serde_json::json!({
                            "jsonrpc": "2.0",
                            "method": "state_updated",
                            "params": {
                                "change": "resync",
                                "state": snap,
                            }
                        });
                        if let Ok(text) = serde_json::to_string(&resync) {
                            if !send_ws_message(
                                &mut socket,
                                Message::Text(text.into()),
                                send_timeout,
                            )
                            .await
                            {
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

/// Deserialize a present JSON `"id"` field (including explicit `"id": null`) as `Some(val)`,
/// while an omitted `"id"` field uses `#[serde(default)]` and becomes `None` (notification).
fn deserialize_present_id<'de, D>(deserializer: D) -> Result<Option<serde_json::Value>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    serde_json::Value::deserialize(deserializer).map(Some)
}

#[derive(Debug, Deserialize)]
struct JsonRpcRequest {
    #[serde(default)]
    jsonrpc: Option<String>,
    #[serde(default, deserialize_with = "deserialize_present_id")]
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

/// The same words and code the HTTP routes answer with; the code is in `data`.
fn rpc_no_data(id: serde_json::Value, e: &crate::NoData) -> String {
    rpc_err(id, RPC_ERR_INVALID_PARAMS, e.to_string(), Some(serde_json::json!({ "code": e.code() })))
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
    /// Opaque id of the sending client, repeated in the `state_updated` it causes.
    #[serde(default)]
    origin: Option<String>,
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

fn validate_bounded_str<'a>(field_name: &str, raw: &'a str) -> Result<&'a str, String> {
    let trimmed = raw.trim();
    if trimmed.len() > MAX_LIVE_STRING_FIELD_BYTES {
        return Err(format!(
            "{field_name} exceeds maximum length of {MAX_LIVE_STRING_FIELD_BYTES} bytes"
        ));
    }
    Ok(trimmed)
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
    let effective_auth_enabled = state.is_auth_enabled() || hub.active_token().is_some();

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
            let snap = hub.snapshot_state_with_auth(state.is_auth_enabled());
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
                    return if is_notification {
                        None
                    } else {
                        Some(rpc_err(
                            id,
                            RPC_ERR_INTERNAL,
                            "Live session lock poisoned",
                            None,
                        ))
                    };
                }
            };

            if let Some(req_seq) = params.sequence {
                if req_seq == u64::MAX {
                    return if is_notification {
                        None
                    } else {
                        Some(rpc_err(
                            id,
                            RPC_ERR_INVALID_PARAMS,
                            "sequence must be less than u64::MAX",
                            None,
                        ))
                    };
                }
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
                return if is_notification {
                    None
                } else {
                    Some(rpc_err(
                        id,
                        RPC_ERR_INVALID_PARAMS,
                        "start_dist and dist_max must be finite numbers",
                        None,
                    ))
                };
            }
            let start_dist = start_raw.clamp(0.0, 1.0);
            let dist_max = max_raw.clamp(0.0, 1.0);
            if dist_max < start_dist {
                return if is_notification {
                    None
                } else {
                    Some(rpc_err(
                        id,
                        RPC_ERR_INVALID_PARAMS,
                        "dist_max must be >= start_dist",
                        None,
                    ))
                };
            }

            guard.depth_bounds = LiveProjectionBounds {
                start_dist,
                dist_max,
            };
            guard.camera.start_dist = start_dist;
            guard.camera.dist_max = dist_max;
            guard.sequence = params
                .sequence
                .unwrap_or_else(|| guard.sequence.saturating_add(1));
            let mut updated = guard.clone();
            drop(guard);

            updated.connected_clients = hub.connected_count();
            updated.capabilities = LiveCapabilities::with_auth(effective_auth_enabled);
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

            // Validate all supplied fields before acquiring the write guard or
            // mutating any session state so invalid requests never partially apply.
            if let Some(req_seq) = params.sequence {
                if req_seq == u64::MAX {
                    return if is_notification {
                        None
                    } else {
                        Some(rpc_err(
                            id,
                            RPC_ERR_INVALID_PARAMS,
                            "sequence must be less than u64::MAX",
                            None,
                        ))
                    };
                }
            }

            let norm_proj = match params.projection.as_deref() {
                Some(proj_raw) => match normalize_projection(proj_raw) {
                    Some(norm) => Some(norm),
                    None => {
                        return if is_notification {
                            None
                        } else {
                            Some(rpc_err(
                                id,
                                RPC_ERR_INVALID_PARAMS,
                                format!("Unsupported projection '{proj_raw}'. Expected 'perspective' or 'ortho'."),
                                None,
                            ))
                        };
                    }
                },
                None => None,
            };

            let preset_val = match params.preset.as_deref() {
                Some(preset) => match validate_bounded_str("preset", preset) {
                    Ok(v) => {
                        let p = v.to_ascii_lowercase();
                        if p.is_empty() { None } else { Some(p) }
                    }
                    Err(msg) => {
                        return if is_notification {
                            None
                        } else {
                            Some(rpc_err(id, RPC_ERR_INVALID_PARAMS, msg, None))
                        };
                    }
                },
                None => None,
            };

            let fov_val = match params.fov {
                Some(fov) => {
                    if !fov.is_finite() {
                        return if is_notification {
                            None
                        } else {
                            Some(rpc_err(id, RPC_ERR_INVALID_PARAMS, "fov must be finite", None))
                        };
                    }
                    Some(fov.clamp(15.0, 90.0))
                }
                None => None,
            };

            let az_val = match params.azimuth {
                Some(az) => {
                    if !az.is_finite() {
                        return if is_notification {
                            None
                        } else {
                            Some(rpc_err(id, RPC_ERR_INVALID_PARAMS, "azimuth must be finite", None))
                        };
                    }
                    Some(az.rem_euclid(360.0))
                }
                None => None,
            };

            let el_val = match params.elevation {
                Some(el) => {
                    if !el.is_finite() {
                        return if is_notification {
                            None
                        } else {
                            Some(rpc_err(id, RPC_ERR_INVALID_PARAMS, "elevation must be finite", None))
                        };
                    }
                    Some(el.clamp(-89.9, 89.9))
                }
                None => None,
            };

            let dist_val = match params.distance {
                Some(dist) => {
                    if !dist.is_finite() || dist <= 0.0 {
                        return if is_notification {
                            None
                        } else {
                            Some(rpc_err(
                                id,
                                RPC_ERR_INVALID_PARAMS,
                                "distance must be a positive finite number",
                                None,
                            ))
                        };
                    }
                    Some(dist.clamp(0.05, 50.0))
                }
                None => None,
            };

            let mut guard = match hub.state.write() {
                Ok(g) => g,
                Err(_) => {
                    return if is_notification {
                        None
                    } else {
                        Some(rpc_err(
                            id,
                            RPC_ERR_INTERNAL,
                            "Live session lock poisoned",
                            None,
                        ))
                    };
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

            if let Some(norm) = norm_proj {
                guard.projection = norm.to_string();
                guard.camera.projection = norm.to_string();
            }
            if let Some(p) = preset_val {
                guard.camera.preset = Some(p);
            }
            if let Some(fov) = fov_val {
                guard.camera.fov = fov;
            }
            if let Some(az) = az_val {
                guard.camera.azimuth = az;
            }
            if let Some(el) = el_val {
                guard.camera.elevation = el;
            }
            if let Some(dist) = dist_val {
                guard.camera.distance = dist;
            }

            guard.sequence = params
                .sequence
                .unwrap_or_else(|| guard.sequence.saturating_add(1));
            let mut updated = guard.clone();
            drop(guard);

            updated.connected_clients = hub.connected_count();
            updated.capabilities = LiveCapabilities::with_auth(effective_auth_enabled);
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

            // Enforce strict byte-length caps on all stored/broadcast string fields
            // before mutating session state so invalid requests never partially apply.
            let scale_val = match params.scale.as_deref() {
                Some(raw) => match validate_bounded_str("scale", raw) {
                    Ok(s) if !s.is_empty() => Some(s.to_ascii_uppercase()),
                    Ok(_) => None,
                    Err(msg) => {
                        return if is_notification {
                            None
                        } else {
                            Some(rpc_err(id, RPC_ERR_INVALID_PARAMS, msg, None))
                        };
                    }
                },
                None => None,
            };
            let halo_val = match params.halo.as_deref() {
                Some(raw) => match validate_bounded_str("halo", raw) {
                    Ok(s) if !s.is_empty() => Some(s.to_string()),
                    Ok(_) => None,
                    Err(msg) => {
                        return if is_notification {
                            None
                        } else {
                            Some(rpc_err(id, RPC_ERR_INVALID_PARAMS, msg, None))
                        };
                    }
                },
                None => None,
            };
            let object_id_val = match params.object_id.as_deref() {
                Some(raw) => match validate_bounded_str("object_id", raw) {
                    Ok(s) if !s.is_empty() => Some(s.to_string()),
                    Ok(_) => None,
                    Err(msg) => {
                        return if is_notification {
                            None
                        } else {
                            Some(rpc_err(id, RPC_ERR_INVALID_PARAMS, msg, None))
                        };
                    }
                },
                None => None,
            };
            let field_val = match params.field.as_deref() {
                Some(raw) => match validate_bounded_str("field", raw) {
                    Ok(s) if !s.is_empty() => Some(s.to_string()),
                    Ok(_) => None,
                    Err(msg) => {
                        return if is_notification {
                            None
                        } else {
                            Some(rpc_err(id, RPC_ERR_INVALID_PARAMS, msg, None))
                        };
                    }
                },
                None => None,
            };

            let origin_val = match params.origin.as_deref() {
                Some(raw) => match validate_bounded_str("origin", raw) {
                    Ok(s) if !s.is_empty() => Some(s.to_string()),
                    Ok(_) => None,
                    Err(msg) => {
                        return if is_notification {
                            None
                        } else {
                            Some(rpc_err(id, RPC_ERR_INVALID_PARAMS, msg, None))
                        };
                    }
                },
                None => None,
            };

            let mut guard = match hub.state.write() {
                Ok(g) => g,
                Err(_) => {
                    return if is_notification {
                        None
                    } else {
                        Some(rpc_err(
                            id,
                            RPC_ERR_INTERNAL,
                            "Live session lock poisoned",
                            None,
                        ))
                    };
                }
            };

            if let Some(scale) = scale_val {
                guard.scale = scale;
            }
            if let Some(halo) = halo_val {
                guard.halo = halo.clone();
                if params.object_id.is_none() {
                    guard.object_id = halo;
                }
            }
            if let Some(oid) = object_id_val {
                guard.object_id = oid.clone();
                if guard.halo.is_empty() {
                    guard.halo = oid;
                }
            }
            if let Some(field) = field_val {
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
            guard.sequence = guard.sequence.saturating_add(1);
            let mut updated = guard.clone();
            drop(guard);

            updated.connected_clients = hub.connected_count();
            updated.capabilities = LiveCapabilities::with_auth(effective_auth_enabled);
            hub.broadcast_state_update_from("field", &updated, origin_val.as_deref());

            rpc_ok(id, serde_json::to_value(updated).unwrap_or_default())
        }

        "open_lab" => {
            let lab_raw = req.params.get("lab").and_then(|v| v.as_str());
            let lab_name = match lab_raw {
                Some(raw) => match validate_bounded_str("lab", raw) {
                    Ok(s) if !s.is_empty() => s,
                    Ok(_) => {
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
                    }
                    Err(msg) => {
                        return if is_notification {
                            None
                        } else {
                            Some(rpc_err(id, RPC_ERR_INVALID_PARAMS, msg, None))
                        };
                    }
                },
                None => {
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
                }
            };
            let tab = match req.params.get("tab").and_then(|v| v.as_str()) {
                Some(raw) => match validate_bounded_str("tab", raw) {
                    Ok(s) if !s.is_empty() => Some(s),
                    Ok(_) => None,
                    Err(msg) => {
                        return if is_notification {
                            None
                        } else {
                            Some(rpc_err(id, RPC_ERR_INVALID_PARAMS, msg, None))
                        };
                    }
                },
                None => None,
            };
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
            let impact_b_kpc = match req.params.get("impact_b_kpc") {
                None | Some(serde_json::Value::Null) => None,
                Some(v) => match v.as_f64() {
                    Some(n) if n.is_finite() && n >= 0.0 => Some(n),
                    _ => {
                        return if is_notification {
                            None
                        } else {
                            Some(rpc_err(
                                id,
                                RPC_ERR_INVALID_PARAMS,
                                "impact_b_kpc must be a non-negative finite number",
                                None,
                            ))
                        };
                    }
                },
            };
            let azimuth_deg = match req.params.get("azimuth_deg") {
                None | Some(serde_json::Value::Null) => None,
                Some(v) => match v.as_f64() {
                    Some(n) if n.is_finite() => Some(n),
                    _ => {
                        return if is_notification {
                            None
                        } else {
                            Some(rpc_err(
                                id,
                                RPC_ERR_INVALID_PARAMS,
                                "azimuth_deg must be a finite number",
                                None,
                            ))
                        };
                    }
                },
            };
            let inclination_deg = match req.params.get("inclination_deg") {
                None | Some(serde_json::Value::Null) => None,
                Some(v) => match v.as_f64() {
                    Some(n) if n.is_finite() => Some(n),
                    _ => {
                        return if is_notification {
                            None
                        } else {
                            Some(rpc_err(
                                id,
                                RPC_ERR_INVALID_PARAMS,
                                "inclination_deg must be a finite number",
                                None,
                            ))
                        };
                    }
                },
            };
            let sightline_id = match req.params.get("sightline_id") {
                None | Some(serde_json::Value::Null) => None,
                Some(v) => match v.as_str() {
                    Some(raw) => match validate_bounded_str("sightline_id", raw) {
                        Ok(s) if !s.is_empty() => Some(s),
                        Ok(_) => None,
                        Err(msg) => {
                            return if is_notification {
                                None
                            } else {
                                Some(rpc_err(id, RPC_ERR_INVALID_PARAMS, msg, None))
                            };
                        }
                    },
                    None => {
                        return if is_notification {
                            None
                        } else {
                            Some(rpc_err(
                                id,
                                RPC_ERR_INVALID_PARAMS,
                                "sightline_id must be a string",
                                None,
                            ))
                        };
                    }
                },
            };

            if let Ok(mut guard) = hub.state.write() {
                guard.sightline = Some(LiveSightlineState {
                    impact_b_kpc,
                    azimuth_deg,
                    inclination_deg,
                    sightline_id: sightline_id.map(str::to_string),
                });
                guard.sequence = guard.sequence.saturating_add(1);
            }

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
            let control = Arc::new(LiveStreamControl::new());
            let rpc_req = JsonRpcRequest {
                jsonrpc: Some("2.0".to_string()),
                id: if is_notification { None } else { Some(id.clone()) },
                method: req.method,
                params: req.params,
            };
            match validate_get_frame_job(state, rpc_req, &control) {
                Ok(job) => {
                    return execute_get_frame_job(state.clone(), job, control).await;
                }
                Err(reply) => return reply,
            }
        }

        "stream_projection" | "render_live_frame" => {
            let control = Arc::new(LiveStreamControl::new());
            let rpc_req = JsonRpcRequest {
                jsonrpc: Some("2.0".to_string()),
                id: if is_notification { None } else { Some(id.clone()) },
                method: req.method,
                params: req.params,
            };
            match validate_live_projection_job(state, rpc_req, &control) {
                Ok(job) => {
                    return execute_live_projection_job(state.clone(), job, control).await;
                }
                Err(reply) => return reply,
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

#[derive(Debug, Deserialize)]
struct StreamProjectionParams {
    #[serde(default, alias = "sequence")]
    seq: Option<u64>,
    #[serde(default, alias = "azimuth")]
    az_deg: Option<f64>,
    #[serde(default, alias = "elevation")]
    el_deg: Option<f64>,
    #[serde(default, alias = "roll")]
    roll_deg: Option<f64>,
    /// Camera zoom factor (> 0, default 1.0). `half_extent_kpc = base_half / zoom`.
    #[serde(default)]
    zoom: Option<f64>,
    /// Explicit half-width [kpc]; overrides `zoom` and `width_rvir`.
    #[serde(default)]
    half_extent_kpc: Option<f64>,
    /// Full image width in units of `r_vir` (default 2.0, matching `/api/maps/render`).
    #[serde(default)]
    width_rvir: Option<f64>,
    /// Optional named view (`"face"`, `"edge"`, `"xy"`, `"xz"`, `"yz"`).
    #[serde(default)]
    view: Option<String>,
    /// Optional explicit camera basis vectors.
    #[serde(default)]
    right: Option<[f64; 3]>,
    #[serde(default)]
    up: Option<[f64; 3]>,
    #[serde(default)]
    los: Option<[f64; 3]>,
    /// Mapped physical field (e.g. `"nH"`, `"T"`, `"O VI"`, `"vel_los"`).
    #[serde(default)]
    field: Option<String>,
    /// Cell weight (`"mass"`, `"volume"`, `"none"`, or a field name).
    #[serde(default)]
    weight: Option<String>,
    /// Projection mode: `"projection"`, `"column"`, `"weighted"`, `"slice"`, `"max_ip"`, `"min_ip"`.
    #[serde(default, alias = "method")]
    mode: Option<String>,
    /// Optional LOS depth (or slice thickness) in units of image width.
    #[serde(default)]
    depth_fac: Option<f64>,
    /// Explicit square output resolution `[16..=512]`. When omitted, adaptive resolution is used.
    #[serde(default, alias = "n_pix")]
    resolution: Option<usize>,
    /// Interactive camera-drag hint: defaults resolution to `128` while dragging, `256` on settle.
    #[serde(default, alias = "dragging")]
    interactive: bool,
    /// Colormap for RGBA encoding (`"inferno"`, `"viridis"`, `"plasma"`, `"magma"`, `"cividis"`, `"coolwarm"`, `"gray"`).
    #[serde(default)]
    colormap: Option<String>,
    /// Optional explicit color-scale lower bound.
    #[serde(default)]
    vmin: Option<f64>,
    /// Optional explicit color-scale upper bound.
    #[serde(default)]
    vmax: Option<f64>,
    /// Include base64-encoded packed `u8` RGBA pixels (default `true`).
    #[serde(default = "default_true")]
    include_rgba: bool,
    /// Include base64-encoded little-endian `f32` physical values (default `false`).
    #[serde(default)]
    include_values: bool,
    /// Optional demo snapshot override (`"cgm"` or `"icm"`).
    #[serde(default)]
    demo_scale: Option<String>,
}

struct PendingLiveProjection {
    id: serde_json::Value,
    is_notification: bool,
    /// Internal monotonic server generation used for supersede/cancellation checks.
    generation: u64,
    /// Client-echoed frame sequence ID.
    seq: u64,
    field: MapField,
    weight: MapWeight,
    method: MapMethod,
    resolution: usize,
    interactive: bool,
    az_deg: f64,
    el_deg: f64,
    roll_deg: f64,
    zoom: f64,
    half_extent_kpc: Option<f64>,
    width_rvir: f64,
    depth_fac: Option<f64>,
    view: Option<String>,
    right: Option<[f64; 3]>,
    up: Option<[f64; 3]>,
    los: Option<[f64; 3]>,
    use_angles: bool,
    colormap: &'static str,
    vmin: Option<f64>,
    vmax: Option<f64>,
    include_rgba: bool,
    include_values: bool,
    demo_scale: Option<String>,
}

fn rpc_superseded_seq(id: serde_json::Value, requested_seq: u64, current_seq: u64) -> String {
    rpc_err(
        id,
        RPC_ERR_SUPERSEDED,
        "Superseded",
        Some(serde_json::json!({
            "status": "Superseded",
            "seq": requested_seq,
            "requested_sequence": requested_seq,
            "current_sequence": current_seq,
        })),
    )
}

fn try_parse_live_projection_rpc(raw: &str) -> Option<JsonRpcRequest> {
    let req: JsonRpcRequest = serde_json::from_str(raw).ok()?;
    if let Some(ref ver) = req.jsonrpc {
        if ver != "2.0" {
            return None;
        }
    }
    if matches!(req.method.as_str(), "stream_projection" | "render_live_frame") {
        Some(req)
    } else {
        None
    }
}

fn validate_live_projection_job(
    state: &AppState,
    req: JsonRpcRequest,
    control: &LiveStreamControl,
) -> Result<PendingLiveProjection, Option<String>> {
    let is_notification = req.id.is_none();
    let id = req.id.unwrap_or(serde_json::Value::Null);
    let err_out = |code: i32, msg: String, data: Option<serde_json::Value>| -> Option<String> {
        if is_notification {
            None
        } else {
            Some(rpc_err(id.clone(), code, msg, data))
        }
    };

    let params: StreamProjectionParams = serde_json::from_value(req.params).map_err(|e| {
        err_out(
            RPC_ERR_INVALID_PARAMS,
            format!("Invalid params for {}: {e}", req.method),
            None,
        )
    })?;

    // Adaptive resolution with strict DoS bounds [16, 512]
    let resolution = match params.resolution {
        Some(r) => {
            if !(MIN_LIVE_PROJECTION_PIX..=MAX_LIVE_PROJECTION_PIX).contains(&r) {
                return Err(err_out(
                    RPC_ERR_INVALID_PARAMS,
                    format!(
                        "resolution must be between {MIN_LIVE_PROJECTION_PIX} and {MAX_LIVE_PROJECTION_PIX} (got {r})"
                    ),
                    None,
                ));
            }
            r
        }
        None => {
            if params.interactive {
                DEFAULT_INTERACTIVE_RES
            } else {
                DEFAULT_SETTLED_RES
            }
        }
    };

    let snap_state = state
        .live_rpc
        .snapshot_state_with_auth(state.is_auth_enabled());
    let field_name = params
        .field
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("nH");
    let field = MapField::from_name(field_name).ok_or_else(|| {
        err_out(
            RPC_ERR_INVALID_PARAMS,
            format!("Unsupported map field '{field_name}'"),
            None,
        )
    })?;

    let weight_name = params
        .weight
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("mass");
    let weight = MapWeight::from_name(weight_name).ok_or_else(|| {
        err_out(
            RPC_ERR_INVALID_PARAMS,
            format!("Unsupported map weight '{weight_name}'"),
            None,
        )
    })?;

    let width_rvir = params.width_rvir.unwrap_or(2.0);
    if !(width_rvir.is_finite() && (0.01..=20.0).contains(&width_rvir)) {
        return Err(err_out(
            RPC_ERR_INVALID_PARAMS,
            "width_rvir must be a finite number in [0.01, 20.0]".to_string(),
            None,
        ));
    }

    let zoom = params.zoom.unwrap_or(1.0);
    if !(zoom.is_finite() && (0.05..=100.0).contains(&zoom)) {
        return Err(err_out(
            RPC_ERR_INVALID_PARAMS,
            "zoom must be a finite number in [0.05, 100.0]".to_string(),
            None,
        ));
    }

    if let Some(h) = params.half_extent_kpc {
        if !(h.is_finite() && h > 0.0) {
            return Err(err_out(
                RPC_ERR_INVALID_PARAMS,
                "half_extent_kpc must be a positive finite number".to_string(),
                None,
            ));
        }
    }

    if let Some(d) = params.depth_fac {
        if !(d.is_finite() && d > 0.0) {
            return Err(err_out(
                RPC_ERR_INVALID_PARAMS,
                "depth_fac must be a positive finite number".to_string(),
                None,
            ));
        }
    }

    if let Some(v) = params.vmin {
        if !v.is_finite() {
            return Err(err_out(
                RPC_ERR_INVALID_PARAMS,
                "vmin must be finite".to_string(),
                None,
            ));
        }
    }
    if let Some(v) = params.vmax {
        if !v.is_finite() {
            return Err(err_out(
                RPC_ERR_INVALID_PARAMS,
                "vmax must be finite".to_string(),
                None,
            ));
        }
    }
    if let (Some(lo), Some(hi)) = (params.vmin, params.vmax) {
        if hi < lo {
            return Err(err_out(
                RPC_ERR_INVALID_PARAMS,
                "vmax must be >= vmin".to_string(),
                None,
            ));
        }
    }

    let az_deg = params.az_deg.unwrap_or(snap_state.camera.azimuth);
    let el_deg = params.el_deg.unwrap_or(snap_state.camera.elevation);
    let roll_deg = params.roll_deg.unwrap_or(0.0);
    if !az_deg.is_finite() || !el_deg.is_finite() || !roll_deg.is_finite() {
        return Err(err_out(
            RPC_ERR_INVALID_PARAMS,
            "az_deg, el_deg, and roll_deg must be finite numbers".to_string(),
            None,
        ));
    }

    let mode_raw = params
        .mode
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("projection");
    let mode_key = mode_raw.to_ascii_lowercase().replace('-', "_");
    let method = if mode_key == "projection" || mode_key == "proj" {
        if field.supports_column() {
            MapMethod::Column
        } else {
            MapMethod::Weighted
        }
    } else {
        MapMethod::from_name(mode_raw, Some(0.0)).ok_or_else(|| {
            err_out(
                RPC_ERR_INVALID_PARAMS,
                format!("Unsupported projection mode '{mode_raw}'"),
                None,
            )
        })?
    };

    if matches!(method, MapMethod::Column) && !field.supports_column() {
        return Err(err_out(
            RPC_ERR_INVALID_PARAMS,
            format!(
                "column mode needs a density field (nH, an ion, H2, SFR, Compton-y or SB_<line>), not '{}'",
                field.name()
            ),
            None,
        ));
    }
    if field == MapField::VelSigmaLos && matches!(method, MapMethod::MaxIp | MapMethod::MinIp) {
        return Err(err_out(
            RPC_ERR_INVALID_PARAMS,
            "velocity dispersion needs the weighted or slice mode".to_string(),
            None,
        ));
    }

    // Sequence guard: reject out-of-order / stale client `seq` before scheduling any work.
    // Internal `generation` is strictly monotonic and separate from client `seq`, so
    // `seq == u64::MAX` never collides with cancellation or overflows `fetch_add`.
    let seq = if let Some(req_seq) = params.seq {
        if control.has_client_seq.load(Ordering::Acquire) {
            let prev = control.latest_client_seq.load(Ordering::Acquire);
            if req_seq <= prev {
                return Err(if is_notification {
                    None
                } else {
                    Some(rpc_superseded_seq(id, req_seq, prev))
                });
            }
        }
        control.latest_client_seq.store(req_seq, Ordering::Release);
        control.has_client_seq.store(true, Ordering::Release);
        req_seq
    } else {
        control.latest_gen.load(Ordering::Acquire).saturating_add(1)
    };
    let generation = control.latest_gen.fetch_add(1, Ordering::AcqRel) + 1;

    let has_explicit_basis =
        params.right.is_some() && params.up.is_some() && params.los.is_some();
    let use_angles = params.view.is_none() && !has_explicit_basis;

    Ok(PendingLiveProjection {
        id,
        is_notification,
        generation,
        seq,
        field,
        weight,
        method,
        resolution,
        interactive: params.interactive,
        az_deg,
        el_deg,
        roll_deg,
        zoom,
        half_extent_kpc: params.half_extent_kpc,
        width_rvir,
        depth_fac: params.depth_fac,
        view: params.view,
        right: params.right,
        up: params.up,
        los: params.los,
        use_angles,
        colormap: normalize_colormap_name(params.colormap.as_deref().unwrap_or("inferno")),
        vmin: params.vmin,
        vmax: params.vmax,
        include_rgba: params.include_rgba,
        include_values: params.include_values,
        demo_scale: params.demo_scale,
    })
}

struct PendingGetFrame {
    id: serde_json::Value,
    is_notification: bool,
    generation: u64,
    seq: u64,
    requested_sequence: Option<u64>,
    snap_state: LiveSessionState,
    vol_field: VolumeField,
    nx: usize,
    ny: usize,
    want_value: bool,
    want_weight: bool,
    include_data: bool,
}

fn try_parse_get_frame_rpc(raw: &str) -> Option<JsonRpcRequest> {
    let req: JsonRpcRequest = serde_json::from_str(raw).ok()?;
    if let Some(ref ver) = req.jsonrpc {
        if ver != "2.0" {
            return None;
        }
    }
    if req.method == "get_frame" {
        Some(req)
    } else {
        None
    }
}

fn validate_get_frame_job(
    state: &AppState,
    req: JsonRpcRequest,
    control: &LiveStreamControl,
) -> Result<PendingGetFrame, Option<String>> {
    let is_notification = req.id.is_none();
    let id = req.id.unwrap_or(serde_json::Value::Null);
    let err_out = |code: i32, msg: String, data: Option<serde_json::Value>| -> Option<String> {
        if is_notification {
            None
        } else {
            Some(rpc_err(id.clone(), code, msg, data))
        }
    };

    let params: GetFrameParams = if req.params.is_null() {
        GetFrameParams {
            components: None,
            nx: None,
            ny: None,
            field: None,
            sequence: None,
            include_data: true,
        }
    } else {
        serde_json::from_value(req.params).map_err(|e| {
            err_out(
                RPC_ERR_INVALID_PARAMS,
                format!("Invalid params for get_frame: {e}"),
                None,
            )
        })?
    };

    let nx = match params.nx {
        Some(n) if (4..=256).contains(&n) => n,
        Some(n) => {
            return Err(err_out(
                RPC_ERR_INVALID_PARAMS,
                format!("nx must be between 4 and 256 (got {n})"),
                None,
            ));
        }
        None => 32,
    };
    let ny = match params.ny {
        Some(n) if (4..=256).contains(&n) => n,
        Some(n) => {
            return Err(err_out(
                RPC_ERR_INVALID_PARAMS,
                format!("ny must be between 4 and 256 (got {n})"),
                None,
            ));
        }
        None => 32,
    };

    let snap_state = state
        .live_rpc
        .snapshot_state_with_auth(state.is_auth_enabled());
    let vol_field = match params
        .field
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(explicit) => VolumeField::from_name(explicit).ok_or_else(|| {
            err_out(
                RPC_ERR_INVALID_PARAMS,
                format!("Unsupported volume field '{explicit}'"),
                None,
            )
        })?,
        None => VolumeField::from_name(&snap_state.field).unwrap_or(VolumeField::NH),
    };

    if let Some(req_seq) = params.sequence {
        if req_seq == u64::MAX {
            return Err(err_out(
                RPC_ERR_INVALID_PARAMS,
                "sequence must be less than u64::MAX".to_string(),
                None,
            ));
        }
        if req_seq < snap_state.sequence {
            return Err(err_out(
                RPC_ERR_SUPERSEDED,
                "Superseded".to_string(),
                Some(serde_json::json!({
                    "status": "Superseded",
                    "requested_sequence": req_seq,
                    "current_sequence": snap_state.sequence,
                })),
            ));
        }
        if control.has_client_seq.load(Ordering::Acquire) {
            let prev = control.latest_client_seq.load(Ordering::Acquire);
            if req_seq <= prev {
                return Err(if is_notification {
                    None
                } else {
                    Some(rpc_superseded_seq(id, req_seq, prev))
                });
            }
        }
        control.latest_client_seq.store(req_seq, Ordering::Release);
        control.has_client_seq.store(true, Ordering::Release);
    }

    let components = params
        .components
        .unwrap_or_else(|| vec!["value".to_string(), "weight".to_string()]);
    let want_value = components.iter().any(|c| c.eq_ignore_ascii_case("value"));
    let want_weight = components.iter().any(|c| c.eq_ignore_ascii_case("weight"));
    let include_data = params.include_data;

    let generation = control.latest_gen.fetch_add(1, Ordering::AcqRel) + 1;
    let seq = params.sequence.unwrap_or(generation);

    Ok(PendingGetFrame {
        id,
        is_notification,
        generation,
        seq,
        requested_sequence: params.sequence,
        snap_state,
        vol_field,
        nx,
        ny,
        want_value,
        want_weight,
        include_data,
    })
}

fn spawn_get_frame_job(
    state: AppState,
    job: PendingGetFrame,
    control: Arc<LiveStreamControl>,
    reply_slot: Arc<LatestRenderSlot>,
) -> tokio::task::JoinHandle<()> {
    let generation = job.generation;
    tokio::spawn(async move {
        let reply = execute_get_frame_job(state, job, control).await;
        reply_slot.publish(generation, reply);
    })
}

async fn execute_get_frame_job(
    state: AppState,
    job: PendingGetFrame,
    control: Arc<LiveStreamControl>,
) -> Option<String> {
    let my_gen = job.generation;
    let my_seq = job.seq;
    let id = job.id;
    let is_notification = job.is_notification;

    if control.is_superseded(my_gen) {
        return if is_notification {
            None
        } else {
            Some(rpc_superseded_seq(
                id,
                my_seq,
                control.current_seq_for_error(),
            ))
        };
    }

    let permit = match state.live_rpc.render_semaphore.clone().acquire_owned().await {
        Ok(p) => p,
        Err(_) => {
            return if is_notification {
                None
            } else {
                Some(rpc_err(
                    id,
                    RPC_ERR_INTERNAL,
                    "Live frame render worker pool closed",
                    None,
                ))
            };
        }
    };

    if control.is_superseded(my_gen) {
        return if is_notification {
            None
        } else {
            Some(rpc_superseded_seq(
                id,
                my_seq,
                control.current_seq_for_error(),
            ))
        };
    }

    let state_clone = state.clone();
    let snap_for_worker = job.snap_state;
    let vol_field = job.vol_field;
    let nx = job.nx;
    let ny = job.ny;
    let want_value = job.want_value;
    let want_weight = job.want_weight;
    let include_data = job.include_data;
    let control_for_worker = Arc::clone(&control);

    let frame_res = tokio::task::spawn_blocking(move || -> Option<Result<serde_json::Value, crate::NoData>> {
        let _permit = permit;
        if control_for_worker.is_superseded(my_gen) {
            return None;
        }
        Some(render_frame_summary(
            &state_clone,
            &snap_for_worker,
            vol_field,
            nx,
            ny,
            want_value,
            want_weight,
            include_data,
        ))
    })
    .await;

    let response = match frame_res {
        Ok(None) => {
            if is_notification {
                return None;
            }
            rpc_superseded_seq(id, my_seq, control.current_seq_for_error())
        }
        Ok(Some(Err(e))) => rpc_no_data(id, &e),
        Ok(Some(Ok(payload))) => {
            if control.is_superseded(my_gen) {
                if is_notification {
                    return None;
                }
                return Some(rpc_superseded_seq(
                    id,
                    my_seq,
                    control.current_seq_for_error(),
                ));
            }
            let latest_seq = state.live_rpc.snapshot_state().sequence;
            if let Some(req_seq) = job.requested_sequence {
                if req_seq < latest_seq {
                    if is_notification {
                        return None;
                    }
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
    };

    if is_notification {
        None
    } else {
        Some(response)
    }
}

fn spawn_live_projection_job(
    state: AppState,
    job: PendingLiveProjection,
    control: Arc<LiveStreamControl>,
    reply_slot: Arc<LatestRenderSlot>,
) -> tokio::task::JoinHandle<()> {
    let generation = job.generation;
    tokio::spawn(async move {
        let reply = execute_live_projection_job(state, job, control).await;
        reply_slot.publish(generation, reply);
    })
}

async fn execute_live_projection_job(
    state: AppState,
    job: PendingLiveProjection,
    control: Arc<LiveStreamControl>,
) -> Option<String> {
    let my_gen = job.generation;
    let my_seq = job.seq;
    let id = job.id.clone();
    let is_notification = job.is_notification;

    // Fast pre-semaphore supersede/cancel check
    if control.is_superseded(my_gen) {
        return if is_notification {
            None
        } else {
            Some(rpc_superseded_seq(
                id,
                my_seq,
                control.current_seq_for_error(),
            ))
        };
    }

    let permit = match state.live_rpc.render_semaphore.clone().acquire_owned().await {
        Ok(p) => p,
        Err(_) => {
            return if is_notification {
                None
            } else {
                Some(rpc_err(
                    id,
                    RPC_ERR_INTERNAL,
                    "Live projection worker pool closed",
                    None,
                ))
            };
        }
    };

    // Re-check after waiting for a concurrency slot
    if control.is_superseded(my_gen) {
        return if is_notification {
            None
        } else {
            Some(rpc_superseded_seq(
                id,
                my_seq,
                control.current_seq_for_error(),
            ))
        };
    }

    let loaded = match resolve_target_snapshot(&state, job.demo_scale.as_deref()) {
        Ok((l, _)) => l,
        Err(e) => return (!is_notification).then(|| rpc_no_data(id, &e)),
    };

    let control_for_worker = Arc::clone(&control);
    let worker_res = tokio::task::spawn_blocking(move || -> Result<Option<serde_json::Value>, String> {
        let _permit = permit;
        let t0 = Instant::now();
        if control_for_worker.is_superseded(my_gen) {
            return Ok(None);
        }

        let snap = &loaded.snapshot;
        let snap_rvir = snap.meta.rvir_kpc.max(1.0);
        let half = job
            .half_extent_kpc
            .unwrap_or_else(|| (0.5 * job.width_rvir * snap_rvir) / job.zoom);
        let depth_kpc = job.depth_fac.map(|f| f * 2.0 * half);
        let method = match job.method {
            MapMethod::Slice { .. } => MapMethod::Slice {
                thickness_kpc: depth_kpc.unwrap_or(0.2 * half),
            },
            other => other,
        };
        let camera = if job.use_angles {
            ProjectionCamera::from_angles(job.az_deg, job.el_deg, job.roll_deg)
        } else {
            resolve_camera(snap, job.view.as_deref(), job.right, job.up, job.los)
        };
        let map_req = MapRequest {
            field: job.field,
            weight: job.weight,
            method,
            camera,
            half_extent_kpc: half,
            box_rvir: None,
            depth_kpc,
            n_pix: job.resolution,
            deposition: cgs_core::sph_deposit::Deposition::Fast,
            model: Default::default(),
        };

        let map = render_field_map(snap, &map_req)?;

        // Drop stale frame before RGBA colorization & base64 encoding
        if control_for_worker.is_superseded(my_gen) {
            return Ok(None);
        }

        let default_lo = if map.p99 > map.p5 { map.p5 } else { map.min };
        let default_hi = if map.p99 > map.p5 { map.p99 } else { map.max };
        let vmin = job.vmin.unwrap_or(default_lo);
        let vmax = job.vmax.unwrap_or(default_hi);

        let rgba_b64 = if job.include_rgba {
            let rgba = colorize_field_map_rgba(&map.values, vmin, vmax, job.colormap);
            Some(encode_base64(&rgba))
        } else {
            None
        };
        let values_b64 = if job.include_values {
            Some(encode_f32_le_base64(&map.values))
        } else {
            None
        };

        let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
        let mut payload = serde_json::json!({
            "status": "ok",
            "seq": my_seq,
            "width": map.width,
            "height": map.height,
            "interactive": job.interactive,
            "snapshot_name": map.snapshot_name,
            "field": map.field,
            "weight": map.weight,
            "mode": map.method,
            "unit": map.unit,
            "log": map.log,
            "view": map.view,
            "colormap": job.colormap,
            "vmin": vmin,
            "vmax": vmax,
            "min": map.min,
            "max": map.max,
            "p5": map.p5,
            "p99": map.p99,
            "half_extent_kpc": map.half_extent_kpc,
            "pixel_scale_kpc": map.pixel_scale_kpc,
            "cells_used": map.cells_used,
            "elapsed_ms": elapsed_ms,
            "camera": {
                "az_deg": job.az_deg,
                "el_deg": job.el_deg,
                "roll_deg": job.roll_deg,
                "zoom": job.zoom,
                "half_extent_kpc": map.half_extent_kpc,
                "right": camera.right,
                "up": camera.up,
                "los": camera.los,
            },
        });
        if let Some(rgba) = rgba_b64 {
            payload["rgba_u8_b64"] = serde_json::Value::String(rgba);
        }
        if let Some(vals) = values_b64 {
            payload["values_f32_b64"] = serde_json::Value::String(vals);
        }
        Ok(Some(payload))
    })
    .await;

    if is_notification {
        return None;
    }

    match worker_res {
        Ok(Ok(Some(payload))) => {
            if control.is_superseded(my_gen) {
                Some(rpc_superseded_seq(
                    id,
                    my_seq,
                    control.current_seq_for_error(),
                ))
            } else {
                Some(rpc_ok(id, payload))
            }
        }
        Ok(Ok(None)) => Some(rpc_superseded_seq(
            id,
            my_seq,
            control.current_seq_for_error(),
        )),
        Ok(Err(msg)) => Some(rpc_err(id, RPC_ERR_INVALID_PARAMS, msg, None)),
        Err(e) => Some(rpc_err(
            id,
            RPC_ERR_INTERNAL,
            format!("Live projection worker failed: {e}"),
            None,
        )),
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
) -> Result<serde_json::Value, crate::NoData> {
    // the demo galaxy is the one catalogue object the server can draw without a file
    let opened = app_state.loaded.read().ok().and_then(|g| g.clone());
    let loaded = match opened {
        Some(l) => l,
        None => app_state.get_or_build_object_snapshot(&live.object_id, Some(&live.scale), None, None)?,
    };

    let snap = &loaded.snapshot;
    crate::api_helpers::need_field(snap, field)?;
    let box_kpc = snap.meta.view_extent_kpc().max(1.0);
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
    if let Some(note) = field.sfr_estimate(snap) {
        out["sfr_estimate"] = note.into();
    }

    if include_data {
        if want_value {
            out["value_f32_b64"] = serde_json::Value::String(encode_f32_le_base64(&value_f32));
        }
        if want_weight {
            out["weight_f32_b64"] = serde_json::Value::String(encode_f32_le_base64(&weight_f32));
        }
    }

    Ok(out)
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{build_router, AppState};
    use axum::body::Body;
    use axum::http::{header, Request, StatusCode};
    use http_body_util::BodyExt;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpStream};
    use tower::ServiceExt;

    #[test]
    fn a_live_frame_of_an_estimated_rate_says_so() {
        let dir = crate::test_temp::unique_test_dir("cgs-live-sfr");
        let state = AppState::new(&dir, &dir);
        let mut snap = cgs_core::GasSnapshot::load_preset("demo-cgm", Some(500)).unwrap();
        for estimated in [false, true] {
            if estimated {
                snap.sfr_msun_yr.clear();
            }
            let index = cgs_core::SpatialIndex::build(&snap);
            let entry = crate::LoadedSnapshot { snapshot: snap.clone(), index, source: "a.hdf5".into(), version: 1 };
            *state.loaded.write().unwrap() = Some(std::sync::Arc::new(entry));
            let frame = |f| render_frame_summary(&state, &LiveSessionState::default(), f, 16, 16, true, false, false).unwrap();
            assert_eq!(frame(VolumeField::Sfr)["sfr_estimate"].as_str(), estimated.then_some(cgs_core::SFR_ESTIMATE));
            assert!(frame(VolumeField::NH).get("sfr_estimate").is_none());
        }
    }

    fn decode_base64(input: &str) -> Vec<u8> {
        let mut out = Vec::with_capacity(input.len() * 3 / 4);
        let mut buf = 0u32;
        let mut bits = 0u32;
        for b in input.bytes() {
            let val = match b {
                b'A'..=b'Z' => b - b'A',
                b'a'..=b'z' => b - b'a' + 26,
                b'0'..=b'9' => b - b'0' + 52,
                b'+' => 62,
                b'/' => 63,
                b'=' => break,
                _ => continue,
            };
            buf = (buf << 6) | u32::from(val);
            bits += 6;
            if bits >= 8 {
                bits -= 8;
                out.push(((buf >> bits) & 0xff) as u8);
            }
        }
        out
    }

    fn decode_f32_le_b64(input: &str) -> Vec<f32> {
        let bytes = decode_base64(input);
        assert_eq!(bytes.len() % 4, 0);
        bytes
            .as_chunks::<4>()
            .0
            .iter()
            .map(|c| f32::from_le_bytes(*c))
            .collect()
    }

    /// Minimal RFC 6455 test WebSocket client over loopback TCP (zero external deps).
    struct TestWsClient {
        stream: TcpStream,
        buf: Vec<u8>,
    }

    impl TestWsClient {
        async fn connect(addr: std::net::SocketAddr, path: &str) -> Self {
            let mut stream = TcpStream::connect(addr).await.unwrap();
            let req = format!(
                "GET {path} HTTP/1.1\r\n\
                 Host: {addr}\r\n\
                 Upgrade: websocket\r\n\
                 Connection: Upgrade\r\n\
                 Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\
                 Sec-WebSocket-Version: 13\r\n\r\n"
            );
            stream.write_all(req.as_bytes()).await.unwrap();

            let mut buf = Vec::new();
            let mut tmp = [0u8; 4096];
            let header_end = loop {
                let n = stream.read(&mut tmp).await.unwrap();
                assert!(n > 0, "unexpected EOF during WS handshake");
                buf.extend_from_slice(&tmp[..n]);
                if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    break pos + 4;
                }
            };
            let hdr = std::str::from_utf8(&buf[..header_end]).unwrap();
            assert!(
                hdr.starts_with("HTTP/1.1 101"),
                "expected 101 Switching Protocols, got: {hdr}"
            );
            let rest = buf.split_off(header_end);
            Self { stream, buf: rest }
        }

        async fn send_text(&mut self, text: &str) {
            let payload = text.as_bytes();
            let mask = [0x12u8, 0x34, 0x56, 0x78];
            let mut frame = Vec::with_capacity(payload.len() + 14);
            frame.push(0x81); // FIN + Text
            if payload.len() < 126 {
                frame.push(0x80 | (payload.len() as u8));
            } else if payload.len() <= u16::MAX as usize {
                frame.push(0x80 | 126);
                frame.extend_from_slice(&(payload.len() as u16).to_be_bytes());
            } else {
                frame.push(0x80 | 127);
                frame.extend_from_slice(&(payload.len() as u64).to_be_bytes());
            }
            frame.extend_from_slice(&mask);
            for (i, &b) in payload.iter().enumerate() {
                frame.push(b ^ mask[i & 3]);
            }
            self.stream.write_all(&frame).await.unwrap();
        }

        async fn read_exact_buffered(&mut self, n: usize) -> Vec<u8> {
            let mut tmp = [0u8; 8192];
            while self.buf.len() < n {
                let got = self.stream.read(&mut tmp).await.unwrap();
                assert!(got > 0, "unexpected EOF reading WS frame");
                self.buf.extend_from_slice(&tmp[..got]);
            }
            let rest = self.buf.split_off(n);
            std::mem::replace(&mut self.buf, rest)
        }

        async fn recv_json(&mut self) -> serde_json::Value {
            loop {
                let hdr = self.read_exact_buffered(2).await;
                let opcode = hdr[0] & 0x0f;
                let masked = (hdr[1] & 0x80) != 0;
                let mut len = (hdr[1] & 0x7f) as usize;
                if len == 126 {
                    let ext = self.read_exact_buffered(2).await;
                    len = u16::from_be_bytes([ext[0], ext[1]]) as usize;
                } else if len == 127 {
                    let ext = self.read_exact_buffered(8).await;
                    len = u64::from_be_bytes([
                        ext[0], ext[1], ext[2], ext[3], ext[4], ext[5], ext[6], ext[7],
                    ]) as usize;
                }
                let mask = if masked {
                    let m = self.read_exact_buffered(4).await;
                    Some([m[0], m[1], m[2], m[3]])
                } else {
                    None
                };
                let mut payload = self.read_exact_buffered(len).await;
                if let Some(m) = mask {
                    for (i, b) in payload.iter_mut().enumerate() {
                        *b ^= m[i & 3];
                    }
                }
                if opcode == 0x1 {
                    return serde_json::from_slice(&payload).unwrap();
                }
            }
        }
    }

    async fn spawn_test_server() -> (std::net::SocketAddr, tokio::task::JoinHandle<()>) {
        let state = AppState::new(
            "nonexistent-ui-dir",
            std::env::temp_dir().join(format!("cgs-thor-ws-test-{}", std::process::id())),
        );
        let app = build_router(state);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (addr, handle)
    }

    #[tokio::test]
    async fn ws_live_stream_projection_round_trip_and_adaptive_resolution() {
        let (addr, server) = spawn_test_server().await;
        let mut ws = TestWsClient::connect(addr, "/ws/live").await;

        let hello = ws.recv_json().await;
        assert_eq!(hello["method"], "connected");
        assert_eq!(
            hello["params"]["state"]["capabilities"]["live_projection_stream_supported"],
            true
        );
        assert_eq!(
            hello["params"]["state"]["capabilities"]["max_live_projection_resolution"],
            MAX_LIVE_PROJECTION_PIX
        );

        // 1. Interactive drag frame -> defaults to 128x128
        ws.send_text(
            &serde_json::json!({
                "jsonrpc": "2.0",
                "id": 101,
                "method": "stream_projection",
                "params": {
                    "seq": 1,
                    "az_deg": 45.0,
                    "el_deg": 25.0,
                    "roll_deg": 10.0,
                    "zoom": 1.25,
                    "field": "nH",
                    "weight": "mass",
                    "mode": "projection",
                    "interactive": true,
                    "colormap": "viridis",
                    "demo_scale": "cgm"
                }
            })
            .to_string(),
        )
        .await;
        let resp = ws.recv_json().await;
        assert_eq!(resp["id"], 101);
        assert!(resp.get("error").is_none(), "unexpected error: {resp}");
        let res = &resp["result"];
        assert_eq!(res["status"], "ok");
        assert_eq!(res["seq"], 1);
        assert_eq!(res["width"], DEFAULT_INTERACTIVE_RES);
        assert_eq!(res["height"], DEFAULT_INTERACTIVE_RES);
        assert_eq!(res["interactive"], true);
        assert_eq!(res["mode"], "column");
        assert_eq!(res["colormap"], "viridis");
        assert!(res["elapsed_ms"].as_f64().unwrap() >= 0.0);
        assert!(res["vmax"].as_f64().unwrap() >= res["vmin"].as_f64().unwrap());
        let rgba = decode_base64(res["rgba_u8_b64"].as_str().unwrap());
        assert_eq!(rgba.len(), DEFAULT_INTERACTIVE_RES * DEFAULT_INTERACTIVE_RES * 4);

        // 2. Settled refinement via `render_live_frame` alias -> defaults to 256x256
        ws.send_text(
            &serde_json::json!({
                "jsonrpc": "2.0",
                "id": 102,
                "method": "render_live_frame",
                "params": {
                    "seq": 2,
                    "az_deg": 60.0,
                    "el_deg": 15.0,
                    "roll_deg": 0.0,
                    "field": "T",
                    "weight": "mass",
                    "mode": "slice",
                    "interactive": false,
                    "demo_scale": "cgm"
                }
            })
            .to_string(),
        )
        .await;
        let resp2 = ws.recv_json().await;
        assert_eq!(resp2["id"], 102);
        assert!(resp2.get("error").is_none(), "unexpected error: {resp2}");
        assert_eq!(resp2["result"]["seq"], 2);
        assert_eq!(resp2["result"]["width"], DEFAULT_SETTLED_RES);
        assert_eq!(resp2["result"]["height"], DEFAULT_SETTLED_RES);
        assert_eq!(resp2["result"]["mode"], "slice");
        let rgba2 = decode_base64(resp2["result"]["rgba_u8_b64"].as_str().unwrap());
        assert_eq!(rgba2.len(), DEFAULT_SETTLED_RES * DEFAULT_SETTLED_RES * 4);

        server.abort();
    }

    #[tokio::test]
    async fn ws_live_latest_wins_coalescing_and_out_of_order_supersede() {
        let (addr, server) = spawn_test_server().await;
        let mut ws = TestWsClient::connect(addr, "/ws/live").await;
        let _hello = ws.recv_json().await;

        // Fire a rapid burst of 6 camera drag frames without awaiting replies
        for seq in 10u64..=15 {
            ws.send_text(
                &serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": seq,
                    "method": "stream_projection",
                    "params": {
                        "seq": seq,
                        "az_deg": (seq as f64) * 12.0,
                        "el_deg": 20.0,
                        "field": "nH",
                        "mode": "max_ip",
                        "resolution": 256,
                        "demo_scale": "cgm"
                    }
                })
                .to_string(),
            )
            .await;
        }

        let mut replies = Vec::new();
        for _ in 0..6 {
            replies.push(ws.recv_json().await);
        }

        // The newest frame (seq=15) MUST succeed; stale intermediate frames get Superseded (-32001)
        let final_reply = replies
            .iter()
            .find(|r| r["id"] == 15)
            .expect("expected reply for seq=15");
        assert!(
            final_reply.get("error").is_none(),
            "newest frame seq=15 should succeed: {final_reply}"
        );
        assert_eq!(final_reply["result"]["seq"], 15);
        assert_eq!(final_reply["result"]["mode"], "maxip");

        let superseded_count = replies
            .iter()
            .filter(|r| {
                r.get("error")
                    .and_then(|e| e.get("code"))
                    .and_then(|c| c.as_i64())
                    == Some(RPC_ERR_SUPERSEDED as i64)
            })
            .count();
        assert!(
            superseded_count >= 1,
            "expected at least one superseded frame in rapid burst, got replies: {replies:?}"
        );

        // Out-of-order stale request (seq=12 <= 15) MUST be rejected immediately with Superseded
        ws.send_text(
            &serde_json::json!({
                "jsonrpc": "2.0",
                "id": 999,
                "method": "stream_projection",
                "params": {
                    "seq": 12,
                    "az_deg": 0.0,
                    "el_deg": 0.0,
                    "field": "nH",
                    "resolution": 32,
                    "demo_scale": "cgm"
                }
            })
            .to_string(),
        )
        .await;
        let stale = ws.recv_json().await;
        assert_eq!(stale["id"], 999);
        assert_eq!(stale["error"]["code"], RPC_ERR_SUPERSEDED);
        assert_eq!(stale["error"]["message"], "Superseded");
        assert_eq!(stale["error"]["data"]["current_sequence"], 15);

        server.abort();
    }

    #[tokio::test]
    async fn stream_projection_rejects_bad_parameters_and_dos_resolutions() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-thor-bad-params-test"),
        );

        let bad_cases = [
            // Resolution above MAX_LIVE_PROJECTION_PIX (512) -> DoS guard
            serde_json::json!({ "resolution": 1024, "field": "nH", "demo_scale": "cgm" }),
            // Resolution below MIN_LIVE_PROJECTION_PIX (16)
            serde_json::json!({ "resolution": 8, "field": "nH", "demo_scale": "cgm" }),
            // Unknown field
            serde_json::json!({ "resolution": 32, "field": "unobtainium", "demo_scale": "cgm" }),
            // Unknown weight
            serde_json::json!({ "resolution": 32, "field": "T", "weight": "magic", "mode": "weighted", "demo_scale": "cgm" }),
            // Column mode on intensive field T
            serde_json::json!({ "resolution": 32, "field": "T", "mode": "column", "demo_scale": "cgm" }),
            // Unknown mode
            serde_json::json!({ "resolution": 32, "field": "nH", "mode": "raytrace_99", "demo_scale": "cgm" }),
            // Negative zoom
            serde_json::json!({ "resolution": 32, "field": "nH", "zoom": -2.0, "demo_scale": "cgm" }),
            // Inverted vmin > vmax
            serde_json::json!({ "resolution": 32, "field": "nH", "vmin": 22.0, "vmax": 18.0, "demo_scale": "cgm" }),
        ];

        for (idx, params) in bad_cases.into_iter().enumerate() {
            let msg = serde_json::json!({
                "jsonrpc": "2.0",
                "id": idx + 1,
                "method": "stream_projection",
                "params": params,
            })
            .to_string();
            let raw = dispatch_jsonrpc_message(&state, &msg).await.unwrap();
            let resp: serde_json::Value = serde_json::from_str(&raw).unwrap();
            assert_eq!(
                resp["error"]["code"], RPC_ERR_INVALID_PARAMS,
                "case {idx} should fail with INVALID_PARAMS, got: {resp}"
            );
        }
    }

    #[tokio::test]
    async fn stream_projection_matches_http_maps_render_physically() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-thor-consistency-test"),
        );

        for (field, weight, method, view) in [
            ("nH", "mass", "column", "edge"),
            ("T", "mass", "weighted", "face"),
        ] {
            // 1. HTTP POST /api/maps/render
            let http_body = serde_json::json!({
                "field": field,
                "weight": weight,
                "method": method,
                "view": view,
                "n_pix": 64,
                "demo_scale": "cgm",
            });
            let http_resp = build_router(state.clone())
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/maps/render")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(http_body.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(http_resp.status(), StatusCode::OK);
            let http_bytes = http_resp.into_body().collect().await.unwrap().to_bytes();
            let http_map: serde_json::Value = serde_json::from_slice(&http_bytes).unwrap();

            // 2. Live RPC stream_projection with include_values=true
            let rpc_req = serde_json::json!({
                "jsonrpc": "2.0",
                "id": 7,
                "method": "stream_projection",
                "params": {
                    "field": field,
                    "weight": weight,
                    "mode": method,
                    "view": view,
                    "resolution": 64,
                    "include_values": true,
                    "demo_scale": "cgm",
                }
            })
            .to_string();
            let rpc_raw = dispatch_jsonrpc_message(&state, &rpc_req).await.unwrap();
            let rpc_resp: serde_json::Value = serde_json::from_str(&rpc_raw).unwrap();
            assert!(rpc_resp.get("error").is_none(), "rpc error: {rpc_resp}");
            let live = &rpc_resp["result"];

            assert_eq!(live["width"], http_map["width"]);
            assert_eq!(live["height"], http_map["height"]);
            assert_eq!(live["unit"], http_map["unit"]);
            assert_eq!(live["log"], http_map["log"]);
            assert!((live["min"].as_f64().unwrap() - http_map["min"].as_f64().unwrap()).abs() < 1e-6);
            assert!((live["max"].as_f64().unwrap() - http_map["max"].as_f64().unwrap()).abs() < 1e-6);
            assert!((live["p5"].as_f64().unwrap() - http_map["p5"].as_f64().unwrap()).abs() < 1e-6);
            assert!((live["p99"].as_f64().unwrap() - http_map["p99"].as_f64().unwrap()).abs() < 1e-6);

            let live_vals = decode_f32_le_b64(live["values_f32_b64"].as_str().unwrap());
            let http_vals = http_map["values"].as_array().unwrap();
            assert_eq!(live_vals.len(), http_vals.len());
            for (i, (lv, hv)) in live_vals.iter().zip(http_vals.iter()).enumerate() {
                match hv.as_f64() {
                    None => assert!(lv.is_nan(), "pixel {i} expected NaN, got {lv}"),
                    Some(h) => {
                        assert!(
                            (f64::from(*lv) - h).abs() < 1e-4,
                            "pixel {i} mismatch for {field}/{method}: live={lv}, http={h}"
                        );
                    }
                }
            }
        }
    }

    #[tokio::test]
    async fn ws_live_u64_max_seq_no_overflow_and_disconnect_aborts_parked_render() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            std::env::temp_dir().join(format!("cgs-thor-maxseq-test-{}", std::process::id())),
        );
        let app = build_router(state.clone());
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let mut ws = TestWsClient::connect(addr, "/ws/live").await;
        let _hello = ws.recv_json().await;

        // 1. Client sends seq == u64::MAX -> must NOT collide with disconnect cancellation
        ws.send_text(
            &serde_json::json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "stream_projection",
                "params": {
                    "seq": u64::MAX,
                    "az_deg": 20.0,
                    "el_deg": 10.0,
                    "field": "nH",
                    "resolution": 32,
                    "demo_scale": "cgm"
                }
            })
            .to_string(),
        )
        .await;
        let resp_max = ws.recv_json().await;
        assert_eq!(resp_max["id"], 1);
        assert!(resp_max.get("error").is_none(), "u64::MAX failed: {resp_max}");
        assert_eq!(resp_max["result"]["seq"].as_u64(), Some(u64::MAX));

        // 2. Follow-up request with omitted seq -> must NOT overflow or false-supersede
        ws.send_text(
            &serde_json::json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "stream_projection",
                "params": {
                    "az_deg": 35.0,
                    "el_deg": 15.0,
                    "field": "nH",
                    "resolution": 32,
                    "demo_scale": "cgm"
                }
            })
            .to_string(),
        )
        .await;
        let resp_omitted = ws.recv_json().await;
        assert_eq!(resp_omitted["id"], 2);
        assert!(
            resp_omitted.get("error").is_none(),
            "omitted seq after u64::MAX failed: {resp_omitted}"
        );
        assert_eq!(resp_omitted["result"]["status"], "ok");
        assert_eq!(resp_omitted["result"]["seq"].as_u64(), Some(2));

        // 3. Saturate all render semaphore permits, send a request (parks on acquire_owned),
        //    then disconnect the client and verify immediate cleanup & task abort.
        let held_permits = state
            .live_rpc
            .render_semaphore
            .clone()
            .acquire_many_owned(MAX_CONCURRENT_LIVE_RENDERS as u32)
            .await
            .unwrap();
        assert_eq!(state.live_rpc.render_semaphore.available_permits(), 0);

        ws.send_text(
            &serde_json::json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "stream_projection",
                "params": {
                    "az_deg": 50.0,
                    "el_deg": 20.0,
                    "field": "nH",
                    "resolution": 64,
                    "demo_scale": "cgm"
                }
            })
            .to_string(),
        )
        .await;
        // Let the server receive the message and park the spawned task on the semaphore
        for _ in 0..8 {
            tokio::task::yield_now().await;
        }
        assert_eq!(state.live_rpc.connected_count(), 1);

        // Disconnect client while render task is parked on semaphore
        drop(ws);

        // Wait for handle_ws_live to observe EOF, drop StreamCancelGuard, and abort the parked task
        tokio::time::timeout(std::time::Duration::from_secs(30), async {
            while state.live_rpc.connected_count() != 0 {
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("expected WS handler to exit on disconnect");

        // Releasing held permits should restore all permits immediately (no leaked/running aborted task)
        drop(held_permits);
        tokio::time::timeout(std::time::Duration::from_secs(30), async {
            while state.live_rpc.render_semaphore.available_permits() != MAX_CONCURRENT_LIVE_RENDERS
            {
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("expected all render semaphore permits to be restored");
        assert_eq!(
            state.live_rpc.render_semaphore.available_permits(),
            MAX_CONCURRENT_LIVE_RENDERS
        );

        server.abort();
    }

    #[tokio::test]
    async fn rpc_rejects_u64_max_sequence_without_poisoning_lock() {
        let state = AppState::new("ui/dist", "/tmp/cgs-live-rpc-u64-max-test");

        // 1. set_camera with sequence == u64::MAX must be rejected with RPC_ERR_INVALID_PARAMS
        let cam_raw = serde_json::json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "set_camera",
            "params": {
                "azimuth": 45.0,
                "sequence": u64::MAX,
            }
        })
        .to_string();
        let cam_resp: serde_json::Value = serde_json::from_str(
            &dispatch_jsonrpc_message(&state, &cam_raw)
                .await
                .expect("expected response"),
        )
        .unwrap();
        assert_eq!(cam_resp["error"]["code"], RPC_ERR_INVALID_PARAMS);

        // 2. set_projection_bounds with sequence == u64::MAX must also be rejected
        let bounds_raw = serde_json::json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "set_projection_bounds",
            "params": {
                "start_dist": 0.1,
                "dist_max": 0.9,
                "sequence": u64::MAX,
            }
        })
        .to_string();
        let bounds_resp: serde_json::Value = serde_json::from_str(
            &dispatch_jsonrpc_message(&state, &bounds_raw)
                .await
                .expect("expected response"),
        )
        .unwrap();
        assert_eq!(bounds_resp["error"]["code"], RPC_ERR_INVALID_PARAMS);

        // 3. Subsequent calls without sequence still succeed and never poison hub.state
        //    even if sequence reaches u64::MAX - 1 and saturates.
        {
            let mut guard = state
                .live_rpc
                .state
                .write()
                .expect("lock must not be poisoned");
            guard.sequence = u64::MAX - 1;
        }
        let ok_cam_raw = serde_json::json!({
            "jsonrpc": "2.0",
            "id": 3,
            "method": "set_camera",
            "params": { "azimuth": 90.0 }
        })
        .to_string();
        let ok_cam: serde_json::Value = serde_json::from_str(
            &dispatch_jsonrpc_message(&state, &ok_cam_raw)
                .await
                .expect("expected ok response"),
        )
        .unwrap();
        assert_eq!(ok_cam["result"]["sequence"], u64::MAX);

        let sat_sync_raw = serde_json::json!({
            "jsonrpc": "2.0",
            "id": 4,
            "method": "sync_ui_state",
            "params": { "field": "T" }
        })
        .to_string();
        let sat_sync: serde_json::Value = serde_json::from_str(
            &dispatch_jsonrpc_message(&state, &sat_sync_raw)
                .await
                .expect("expected saturating response"),
        )
        .unwrap();
        assert_eq!(sat_sync["result"]["sequence"], u64::MAX);
        assert!(
            state.live_rpc.state.read().is_ok(),
            "hub.state lock must remain unpoisoned"
        );
    }

    #[test]
    fn live_rpc_try_acquire_client_guard_enforces_cap_atomically() {
        use std::sync::Barrier;

        let hub = Arc::new(LiveRpcHub::new());
        let threads = MAX_LIVE_CLIENTS * 2;
        let barrier = Arc::new(Barrier::new(threads));
        let mut handles = Vec::with_capacity(threads);

        for _ in 0..threads {
            let h = Arc::clone(&hub);
            let b = Arc::clone(&barrier);
            handles.push(std::thread::spawn(move || {
                b.wait();
                h.try_acquire_client_guard()
            }));
        }

        let mut acquired = Vec::new();
        for handle in handles {
            if let Some(guard) = handle.join().unwrap() {
                acquired.push(guard);
            }
        }

        assert_eq!(
            acquired.len(),
            MAX_LIVE_CLIENTS,
            "exactly MAX_LIVE_CLIENTS guards must be granted under contention"
        );
        assert_eq!(hub.connected_count(), MAX_LIVE_CLIENTS);
        assert!(hub.try_acquire_client_guard().is_none());

        drop(acquired);
        assert_eq!(hub.connected_count(), 0);
        assert!(hub.try_acquire_client_guard().is_some());
    }

    #[tokio::test]
    async fn live_rpc_rejects_oversized_broadcast_and_state_strings() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-live-str-cap-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let state = AppState::new(tmp.join("ui"), tmp.join("cache"));
        let mut rx = state.live_rpc.subscribe();
        let big = "x".repeat(MAX_LIVE_STRING_FIELD_BYTES + 1);

        let cases = vec![
            serde_json::json!({
                "jsonrpc": "2.0", "id": 1, "method": "open_lab",
                "params": { "lab": big }
            }),
            serde_json::json!({
                "jsonrpc": "2.0", "id": 2, "method": "open_lab",
                "params": { "lab": "cgm", "tab": big }
            }),
            serde_json::json!({
                "jsonrpc": "2.0", "id": 3, "method": "set_sightline",
                "params": { "sightline_id": big }
            }),
            serde_json::json!({
                "jsonrpc": "2.0", "id": 4, "method": "sync_ui_state",
                "params": { "scale": big }
            }),
            serde_json::json!({
                "jsonrpc": "2.0", "id": 5, "method": "set_field",
                "params": { "field": big, "halo": "h1" }
            }),
            serde_json::json!({
                "jsonrpc": "2.0", "id": 6, "method": "sync_ui_state",
                "params": { "object_id": big }
            }),
            serde_json::json!({
                "jsonrpc": "2.0", "id": 7, "method": "set_camera",
                "params": { "projection": "ortho", "preset": big }
            }),
        ];

        for req in cases {
            let reply_raw = dispatch_jsonrpc_message(&state, &req.to_string())
                .await
                .expect("expected error reply");
            let reply: serde_json::Value = serde_json::from_str(&reply_raw).unwrap();
            assert_eq!(
                reply["error"]["code"], RPC_ERR_INVALID_PARAMS,
                "oversized string must be rejected for {req}"
            );
        }

        // No broadcast message should have been pushed into the ring buffer
        assert!(
            rx.try_recv().is_err(),
            "rejected oversized requests must not broadcast"
        );
        // State must remain at initial defaults (no partial mutation)
        let snap = state.live_rpc.snapshot_state();
        assert_eq!(snap.sequence, 0);
        assert_eq!(snap.field, "OVI");
        assert_eq!(snap.halo, "cgm-488530");
        assert_eq!(snap.projection, "perspective");
        assert_eq!(snap.camera.projection, "perspective");
    }

    #[test]
    fn latest_render_slot_overwrites_stale_frames_without_queuing() {
        let slot = LatestRenderSlot::new();
        for gen in 1..=5_u64 {
            slot.publish(gen, Some(format!("frame-{gen}")));
        }
        assert_eq!(slot.take(), Some((5, Some("frame-5".to_string()))));
        assert_eq!(slot.take(), None);
    }

    #[tokio::test]
    async fn live_rpc_get_frame_acquires_render_semaphore() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-live-get-frame-sem-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let state = AppState::new(tmp.join("ui"), tmp.join("cache")).with_demo();

        // Hold all global live render permits
        let mut permits = Vec::new();
        for _ in 0..MAX_CONCURRENT_LIVE_RENDERS {
            permits.push(
                state
                    .live_rpc
                    .render_semaphore
                    .clone()
                    .acquire_owned()
                    .await
                    .unwrap(),
            );
        }

        let req = serde_json::json!({
            "jsonrpc": "2.0",
            "id": 99,
            "method": "get_frame",
            "params": { "nx": 8, "ny": 8, "include_data": false }
        })
        .to_string();

        let state_bg = state.clone();
        let mut handle = tokio::spawn(async move {
            dispatch_jsonrpc_message(&state_bg, &req).await
        });

        // Must remain parked while all render_semaphore permits are held
        tokio::select! {
            _ = &mut handle => panic!("get_frame bypassed render_semaphore"),
            _ = tokio::time::sleep(Duration::from_millis(60)) => {}
        }

        // Release one permit -> get_frame proceeds and returns a valid frame reply
        permits.pop();
        let reply_raw = tokio::time::timeout(Duration::from_secs(10), handle)
            .await
            .expect("get_frame timed out after permit release")
            .unwrap()
            .expect("expected JSON-RPC reply");
        let reply: serde_json::Value = serde_json::from_str(&reply_raw).unwrap();
        assert_eq!(reply["id"], 99);
        assert!(
            reply.get("result").is_some(),
            "expected ok result from get_frame, got: {reply}"
        );
    }

    #[tokio::test]
    async fn ws_live_idle_client_receives_ping_and_releases_client_guard() {
        // Every tick is past a zero limit, as on a stalled host: still ping, then close.
        close_idle_live_client(Duration::ZERO).await;
        let limit = Duration::from_millis(600);
        assert!(close_idle_live_client(limit).await >= limit, "closed before the idle limit");
    }

    /// Connect a client that never answers, check it is pinged and closed, and return how long that took.
    async fn close_idle_live_client(idle_timeout: Duration) -> Duration {
        use axum::{routing::get, Router};
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let tmp = std::env::temp_dir().join(format!(
            "cgs-live-idle-ping-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let state = AppState::new(tmp.join("ui"), tmp.join("cache"));
        let state_for_route = state.clone();

        let handler_done = Arc::new(tokio::sync::Notify::new());
        let handler_done_for_route = Arc::clone(&handler_done);
        let app = Router::new().route(
            "/ws/live-test",
            get(move |ws: WebSocketUpgrade| {
                let st = state_for_route.clone();
                let done = Arc::clone(&handler_done_for_route);
                async move {
                    let guard = st.live_rpc.try_acquire_client_guard().unwrap();
                    ws.max_message_size(LIVE_WS_MAX_MESSAGE_BYTES)
                        .max_frame_size(LIVE_WS_MAX_FRAME_BYTES)
                        .on_upgrade(move |socket| async move {
                            handle_ws_live_with_timeouts(
                                socket,
                                st,
                                guard,
                                Duration::from_millis(40),
                                idle_timeout,
                                Duration::from_millis(500),
                            )
                            .await;
                            done.notify_one();
                        })
                }
            }),
        );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let started = std::time::Instant::now();
        let mut stream = tokio::net::TcpStream::connect(addr).await.unwrap();
        let upgrade_req = format!(
            "GET /ws/live-test HTTP/1.1\r\n\
             Host: {addr}\r\n\
             Upgrade: websocket\r\n\
             Connection: Upgrade\r\n\
             Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\
             Sec-WebSocket-Version: 13\r\n\r\n"
        );
        stream.write_all(upgrade_req.as_bytes()).await.unwrap();

        // Read bytes until EOF (server sends 101 + hello + Ping frame, then closes on idle timeout)
        let mut received = Vec::new();
        let mut buf = [0u8; 4096];
        let read_res = tokio::time::timeout(Duration::from_secs(30), async {
            loop {
                match stream.read(&mut buf).await {
                    Ok(0) => break,
                    Ok(n) => received.extend_from_slice(&buf[..n]),
                    Err(_) => break,
                }
            }
        })
        .await;
        let took = started.elapsed();
        assert!(
            read_res.is_ok(),
            "server must close idle /ws/live client promptly"
        );

        // Verify HTTP 101 upgrade + server Ping payload ("cgs-hb") arrived
        assert!(
            received.windows(b"101 Switching Protocols".len()).any(|w| w == b"101 Switching Protocols"),
            "expected HTTP 101 Switching Protocols"
        );
        assert!(
            received.windows(b"cgs-hb".len()).any(|w| w == b"cgs-hb"),
            "expected server Ping heartbeat payload 'cgs-hb'"
        );

        // ClientGuard must have been dropped and slot released
        tokio::time::timeout(Duration::from_secs(30), handler_done.notified())
            .await
            .expect("live WS handler must complete and drop ClientGuard");
        assert_eq!(
            state.live_rpc.connected_count(),
            0,
            "stalled /ws/live client must release ClientGuard on idle timeout"
        );

        server.abort();
        took
    }

    fn test_app_state() -> AppState {
        let tmp = crate::test_temp::unique_test_dir("cgs_live_rpc_r16");
        AppState::new(tmp.join("ui"), tmp.join("cache"))
    }

    #[tokio::test]
    async fn test_get_frame_strict_validation_and_interleaved_seq_supersede() {
        let state = test_app_state();
        let control = LiveStreamControl::new();

        // Malformed params (nx as string) -> -32602
        let bad_params_req = JsonRpcRequest {
            jsonrpc: Some("2.0".to_string()),
            id: Some(serde_json::json!(1)),
            method: "get_frame".to_string(),
            params: serde_json::json!({ "nx": "not-a-number" }),
        };
        let err = validate_get_frame_job(&state, bad_params_req, &control)
            .err()
            .flatten()
            .expect("malformed get_frame params must return error");
        let parsed: serde_json::Value = serde_json::from_str(&err).unwrap();
        assert_eq!(parsed["error"]["code"], RPC_ERR_INVALID_PARAMS);

        // Out-of-range nx -> -32602
        let oob_req = JsonRpcRequest {
            jsonrpc: Some("2.0".to_string()),
            id: Some(serde_json::json!(2)),
            method: "get_frame".to_string(),
            params: serde_json::json!({ "nx": 9999 }),
        };
        let err = validate_get_frame_job(&state, oob_req, &control)
            .err()
            .flatten()
            .expect("out-of-range nx must return error");
        let parsed: serde_json::Value = serde_json::from_str(&err).unwrap();
        assert_eq!(parsed["error"]["code"], RPC_ERR_INVALID_PARAMS);

        // Unknown field -> -32602
        let bad_field_req = JsonRpcRequest {
            jsonrpc: Some("2.0".to_string()),
            id: Some(serde_json::json!(3)),
            method: "get_frame".to_string(),
            params: serde_json::json!({ "field": "nonexistent_field_xyz" }),
        };
        let err = validate_get_frame_job(&state, bad_field_req, &control)
            .err()
            .flatten()
            .expect("unknown field must return error");
        let parsed: serde_json::Value = serde_json::from_str(&err).unwrap();
        assert_eq!(parsed["error"]["code"], RPC_ERR_INVALID_PARAMS);

        // Interleaved stream_projection(seq=10) followed by get_frame(sequence=2) -> Superseded
        let sp_req = JsonRpcRequest {
            jsonrpc: Some("2.0".to_string()),
            id: Some(serde_json::json!(10)),
            method: "stream_projection".to_string(),
            params: serde_json::json!({ "seq": 10, "field": "nH", "resolution": 32 }),
        };
        let sp_job = validate_live_projection_job(&state, sp_req, &control).unwrap();
        assert_eq!(sp_job.seq, 10);

        let stale_gf_req = JsonRpcRequest {
            jsonrpc: Some("2.0".to_string()),
            id: Some(serde_json::json!(11)),
            method: "get_frame".to_string(),
            params: serde_json::json!({ "sequence": 2, "nx": 16, "ny": 16, "field": "nH" }),
        };
        let err = validate_get_frame_job(&state, stale_gf_req, &control)
            .err()
            .flatten()
            .expect("stale get_frame after stream_projection(seq=10) must be Superseded");
        let parsed: serde_json::Value = serde_json::from_str(&err).unwrap();
        assert_eq!(parsed["error"]["code"], RPC_ERR_SUPERSEDED);
        assert_eq!(parsed["error"]["data"]["requested_sequence"], 2);
        assert_eq!(parsed["error"]["data"]["current_sequence"], 10);
    }

    #[tokio::test]
    async fn test_jsonrpc_id_null_vs_notification_suppression_and_set_sightline() {
        let state = test_app_state();

        // Explicit `"id": null` is a valid JSON-RPC 2.0 request and MUST receive a reply with `"id": null`.
        let id_null_reply = dispatch_jsonrpc_message(
            &state,
            r#"{"jsonrpc":"2.0","id":null,"method":"ping","params":{}}"#,
        )
        .await
        .expect("explicit id: null must receive a reply");
        let parsed: serde_json::Value = serde_json::from_str(&id_null_reply).unwrap();
        assert!(parsed.get("id").is_some() && parsed["id"].is_null());
        assert_eq!(parsed["result"]["status"], "ok");

        // Notification (omitted `id`) MUST suppress error replies even on invalid set_projection_bounds.
        let notif_inverted = dispatch_jsonrpc_message(
            &state,
            r#"{"jsonrpc":"2.0","method":"set_projection_bounds","params":{"start_dist":0.8,"dist_max":0.2}}"#,
        )
        .await;
        assert!(
            notif_inverted.is_none(),
            "notification with inverted bounds must not emit an error reply"
        );

        // Negative impact_b_kpc in set_sightline must return -32602.
        let neg_sl = dispatch_jsonrpc_message(
            &state,
            r#"{"jsonrpc":"2.0","id":7,"method":"set_sightline","params":{"impact_b_kpc":-12.5}}"#,
        )
        .await
        .expect("set_sightline with id must reply");
        let neg_parsed: serde_json::Value = serde_json::from_str(&neg_sl).unwrap();
        assert_eq!(neg_parsed["error"]["code"], RPC_ERR_INVALID_PARAMS);

        // Valid set_sightline must persist into LiveSessionState for get_state / resync.
        let ok_sl = dispatch_jsonrpc_message(
            &state,
            r#"{"jsonrpc":"2.0","id":8,"method":"set_sightline","params":{"impact_b_kpc":42.0,"azimuth_deg":15.0,"inclination_deg":60.0,"sightline_id":"sl-1"}}"#,
        )
        .await
        .unwrap();
        let ok_parsed: serde_json::Value = serde_json::from_str(&ok_sl).unwrap();
        assert_eq!(ok_parsed["result"]["status"], "ok");

        let snap = state.live_rpc.snapshot_state();
        let sl = snap.sightline.expect("sightline must be persisted in LiveSessionState");
        assert_eq!(sl.impact_b_kpc, Some(42.0));
        assert_eq!(sl.sightline_id.as_deref(), Some("sl-1"));
    }

    #[tokio::test]
    async fn test_sync_ui_state_broadcasts_and_auth_enabled_reflects_server_auth() {
        let state = test_app_state().with_auth_token("server-only-auth-tok");
        let mut rx = state.live_rpc.subscribe();

        let reply = dispatch_jsonrpc_message(
            &state,
            r#"{"jsonrpc":"2.0","id":1,"method":"sync_ui_state","params":{"scale":"ICM","field":"T","object_id":"icm-001"}}"#,
        )
        .await
        .unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&reply).unwrap();
        assert_eq!(
            parsed["result"]["capabilities"]["auth_enabled"], true,
            "capabilities.auth_enabled must reflect server CGS_AUTH_TOKEN even when CGS_LIVE_TOKEN is unset"
        );

        let bcast = rx.try_recv().expect("sync_ui_state must broadcast state_updated");
        let bcast_json: serde_json::Value = serde_json::from_str(&bcast).unwrap();
        assert_eq!(bcast_json["method"], "state_updated");
        assert_eq!(bcast_json["params"]["change"], "field");
        assert_eq!(bcast_json["params"]["state"]["field"], "T");
        assert_eq!(bcast_json["params"]["state"]["object_id"], "icm-001");
        assert!(bcast_json["params"].get("origin").is_none());
    }

    #[tokio::test]
    async fn sync_ui_state_names_the_client_that_made_the_change() {
        let state = test_app_state();
        let mut rx = state.live_rpc.subscribe();
        dispatch_jsonrpc_message(
            &state,
            r#"{"jsonrpc":"2.0","method":"sync_ui_state","params":{"field":"T","origin":"tab-a"}}"#,
        )
        .await;
        let sent: serde_json::Value =
            serde_json::from_str(&rx.try_recv().expect("must broadcast")).unwrap();
        assert_eq!(sent["params"]["origin"], "tab-a");

        let long = "x".repeat(MAX_LIVE_STRING_FIELD_BYTES + 1);
        let refused = dispatch_jsonrpc_message(
            &state,
            &format!(
                r#"{{"jsonrpc":"2.0","id":2,"method":"sync_ui_state","params":{{"field":"Z","origin":"{long}"}}}}"#
            ),
        )
        .await
        .unwrap();
        assert!(refused.contains("error"));
        assert!(rx.try_recv().is_err(), "a refused change must not broadcast");
    }

    #[tokio::test]
    async fn test_ws_live_shutdown_cancellation_and_16_client_503_cap_and_lagged_resync() {
        use futures_util::StreamExt;
        use tokio_tungstenite::connect_async;

        let state = test_app_state();
        let app = crate::build_router(state.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        // Open MAX_LIVE_CLIENTS (16) live WebSocket connections.
        let ws_url = format!("ws://{addr}/ws/live");
        let mut sockets = Vec::with_capacity(MAX_LIVE_CLIENTS);
        for _ in 0..MAX_LIVE_CLIENTS {
            let (mut ws, resp) = connect_async(&ws_url).await.expect("WS connect within cap");
            assert_eq!(resp.status(), StatusCode::SWITCHING_PROTOCOLS);
            // Consume initial "connected" message so handler loop is active.
            let first = tokio::time::timeout(Duration::from_secs(30), ws.next())
                .await
                .unwrap()
                .unwrap()
                .unwrap();
            assert!(first.is_text());
            sockets.push(ws);
        }

        // 17th connection must be rejected with HTTP 503 Service Unavailable.
        let err = connect_async(&ws_url)
            .await
            .expect_err("17th /ws/live client must be rejected");
        match err {
            tokio_tungstenite::tungstenite::Error::Http(resp) => {
                assert_eq!(resp.status(), StatusCode::SERVICE_UNAVAILABLE);
            }
            other => panic!("expected HTTP 503 rejection, got {other:?}"),
        }

        // Trigger RecvError::Lagged on socket 0 by broadcasting > 128 state updates while not reading.
        let snap = state.live_rpc.snapshot_state();
        for _ in 0..160 {
            state.live_rpc.broadcast_state_update("field", &snap);
        }
        let mut saw_resync = false;
        let deadline = tokio::time::Instant::now() + Duration::from_secs(30);
        while tokio::time::Instant::now() < deadline {
            match tokio::time::timeout(Duration::from_secs(30), sockets[0].next()).await {
                Ok(Some(Ok(tokio_tungstenite::tungstenite::Message::Text(txt)))) => {
                    if let Ok(v) = serde_json::from_str::<serde_json::Value>(txt.as_str()) {
                        if v["params"]["change"] == "resync" {
                            saw_resync = true;
                            break;
                        }
                    }
                }
                _ => break,
            }
        }
        assert!(saw_resync, "lagged /ws/live client must receive a change='resync' frame");

        // Trigger server shutdown cancellation and verify active socket closes cleanly.
        state.live_rpc.shutdown();
        let closed_promptly = tokio::time::timeout(Duration::from_secs(30), async {
            while let Some(item) = sockets[1].next().await {
                match item {
                    Ok(tokio_tungstenite::tungstenite::Message::Close(_)) | Err(_) => return true,
                    _ => continue,
                }
            }
            true
        })
        .await;
        assert!(
            matches!(closed_promptly, Ok(true)),
            "active /ws/live socket must close promptly on LiveRpcHub::shutdown()"
        );

        drop(sockets);
        server.abort();
    }
}
