//! Axum HTTP handlers for Wave 53A — Simulation-Driven Adaptive Spatial LOD
//! (Sparse Voxel Octree Manifest & Frustum-Culled Ghost-Apron Brick Streaming API):
//!
//! - `POST /api/volume/svo-manifest`: Builds/caches the `AdaptiveSvo` page table for the active
//!   `GasSnapshot` inside `tokio::task::spawn_blocking`, returning octree level histograms,
//!   off-center refinement hotspots, empty-space skip percentage, VRAM savings vs uniform grids,
//!   2D diagnostic midplane slice + brick boxes, 3D wireframe bricks, and an optional
//!   origin-pinned baseline comparison.
//! - `POST /api/volume/svo-bricks`: Frustum-culls and priority-orders bricks (coarse ancestor
//!   fallback bricks first, then fine leaf bricks) with sightline priority boost, strict
//!   LRU VRAM budget accounting, Beer-Lambert step scales, and packed `(B + 2)^3` ghost-apron stats.

use crate::api_helpers::{bad_request, internal_error, truncate_error_value, WithSfrEstimate};
use crate::AppState;
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::adaptive_svo::{
    run_svo_benchmark, AdaptiveSvo, AdaptiveSvoConfig, CameraFrustum, RefinementHotspot,
    RefinementMode, SightlineRay, SliceBrickBox, SvoBenchmarkConfig, SvoLevelStat,
    SvoMidplaneSlice, WireframeBrick3D, BRICK_VRAM_BYTES_PER_VOXEL,
};
use cgs_core::volume::VolumeField;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

const SVO_CACHE_MAX_ENTRIES: usize = 8;
const MAX_SVO_OBJECT_ID_BYTES: usize = 128;
const MAX_SVO_TAG_BYTES: usize = 64;
const MAX_SVO_BOX_SIZE_KPC: f64 = 1.0e7;
const MAX_SVO_COORD_ABS_KPC: f64 = 1.0e8;
const MAX_SVO_CLIP_KPC: f64 = 1.0e9;
const MIN_DIRECTION_NORM_SQ: f64 = 1.0e-24;

#[inline]
fn finite_or(val: f64, fallback: f64) -> f64 {
    if val.is_finite() {
        val
    } else {
        fallback
    }
}

fn validate_optional_identifier(
    name: &str,
    raw: Option<&str>,
    max_bytes: usize,
) -> Result<(), String> {
    let Some(s) = raw else {
        return Ok(());
    };
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    if trimmed.len() > max_bytes {
        return Err(format!("{name} must be at most {max_bytes} bytes"));
    }
    if trimmed.chars().any(char::is_control)
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains("..")
        || trimmed.contains('|')
    {
        return Err(format!(
            "{name} must not contain control characters, path separators, traversal sequences, or '|'"
        ));
    }
    Ok(())
}

fn validate_box_size_kpc(box_size_kpc: Option<f64>) -> Result<(), String> {
    if let Some(b) = box_size_kpc {
        if !b.is_finite() || b <= 0.0 || b > MAX_SVO_BOX_SIZE_KPC {
            return Err(format!(
                "box_size_kpc must be a finite number in (0, {MAX_SVO_BOX_SIZE_KPC}]"
            ));
        }
    }
    Ok(())
}

fn validate_snapshot_params(
    object_id: Option<&str>,
    scale: Option<&str>,
    suite: Option<&str>,
    box_size_kpc: Option<f64>,
) -> Result<(), String> {
    validate_optional_identifier("object_id", object_id, MAX_SVO_OBJECT_ID_BYTES)?;
    validate_optional_identifier("scale", scale, MAX_SVO_TAG_BYTES)?;
    validate_optional_identifier("suite", suite, MAX_SVO_TAG_BYTES)?;
    validate_box_size_kpc(box_size_kpc)
}

fn validate_refinement_mode(raw: &str) -> Result<RefinementMode, String> {
    if raw.len() > MAX_SVO_TAG_BYTES || raw.chars().any(char::is_control) {
        return Err(format!(
            "refinement_mode must be at most {MAX_SVO_TAG_BYTES} bytes without control characters"
        ));
    }
    Ok(RefinementMode::from_str_loose(raw))
}

fn validate_finite_clamped(name: &str, value: f64, min: f64, max: f64) -> Result<f64, String> {
    if !value.is_finite() {
        return Err(format!("{name} must be a finite number"));
    }
    Ok(value.clamp(min, max))
}

fn validate_slice_axis(raw: &str) -> Result<&'static str, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "x" => Ok("x"),
        "y" => Ok("y"),
        "z" => Ok("z"),
        _ => Err(format!(
            "Unknown slice_axis '{}'; expected x, y, or z",
            truncate_error_value(raw, 32)
        )),
    }
}

fn validate_unit_vector(name: &str, v: [f64; 3]) -> Result<(), String> {
    if !v.iter().all(|c| c.is_finite()) {
        return Err(format!("{name} components must be finite"));
    }
    let norm_sq = v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
    if !norm_sq.is_finite() || norm_sq <= MIN_DIRECTION_NORM_SQ {
        return Err(format!("{name} must be a non-zero finite vector"));
    }
    Ok(())
}

fn validate_camera_frustum(cam: &CameraFrustum) -> Result<(), String> {
    if !cam
        .position_kpc
        .iter()
        .all(|c| c.is_finite() && c.abs() <= MAX_SVO_COORD_ABS_KPC)
    {
        return Err(format!(
            "camera.position_kpc must be finite with |x| <= {MAX_SVO_COORD_ABS_KPC} kpc"
        ));
    }
    validate_unit_vector("camera.forward", cam.forward)?;
    validate_unit_vector("camera.up", cam.up)?;
    if !cam.fov_y_deg.is_finite() || !(cam.fov_y_deg > 0.0 && cam.fov_y_deg < 180.0) {
        return Err("camera.fov_y_deg must be a finite number in (0, 180)".to_string());
    }
    if !cam.aspect.is_finite() || cam.aspect <= 0.0 {
        return Err("camera.aspect must be a finite positive number".to_string());
    }
    if !cam.near_kpc.is_finite() || cam.near_kpc <= 0.0 || cam.near_kpc > MAX_SVO_CLIP_KPC {
        return Err(format!(
            "camera.near_kpc must be a finite number in (0, {MAX_SVO_CLIP_KPC}]"
        ));
    }
    if !cam.far_kpc.is_finite() || cam.far_kpc <= cam.near_kpc || cam.far_kpc > MAX_SVO_CLIP_KPC {
        return Err(format!(
            "camera.far_kpc must be finite with near_kpc < far_kpc <= {MAX_SVO_CLIP_KPC}"
        ));
    }
    Ok(())
}

fn validate_sightline_ray(ray: Option<SightlineRay>) -> Result<(), String> {
    let Some(r) = ray else {
        return Ok(());
    };
    if !r
        .origin_kpc
        .iter()
        .all(|c| c.is_finite() && c.abs() <= MAX_SVO_COORD_ABS_KPC)
    {
        return Err(format!(
            "sightline.origin_kpc must be finite with |x| <= {MAX_SVO_COORD_ABS_KPC} kpc"
        ));
    }
    validate_unit_vector("sightline.direction", r.direction)
}

fn parse_svo_scalar_field(
    raw: &str,
    context: &str,
    stars_error: &str,
) -> Result<VolumeField, String> {
    let Some(field) = VolumeField::from_name(raw) else {
        return Err(format!(
            "Unknown {context} field '{}'",
            truncate_error_value(raw, 64)
        ));
    };
    if matches!(field, VolumeField::StarsGri) {
        return Err(stars_error.to_string());
    }
    Ok(field)
}

/// Single-flight map coalescing concurrent cold-cache `AdaptiveSvo::build` calls for the same key.
pub type SvoInflightMap = Arc<Mutex<HashMap<String, Arc<tokio::sync::Notify>>>>;

/// Bounded in-memory cache of recently built `AdaptiveSvo` trees keyed by snapshot + config tuple.
/// Uses atomic LRU timestamps so hot cache reads run under `RwLock::read()` without contention.
#[derive(Default)]
pub struct SvoCache {
    entries: HashMap<String, (AtomicU64, Arc<AdaptiveSvo>)>,
    clock: AtomicU64,
}

impl SvoCache {
    pub fn get(&self, key: &str) -> Option<Arc<AdaptiveSvo>> {
        if let Some((ts, svo)) = self.entries.get(key) {
            let now = self.clock.fetch_add(1, Ordering::Relaxed).wrapping_add(1);
            ts.store(now, Ordering::Relaxed);
            return Some(Arc::clone(svo));
        }
        None
    }

    pub fn insert(&mut self, key: String, svo: Arc<AdaptiveSvo>) {
        let now = self.clock.fetch_add(1, Ordering::Relaxed).wrapping_add(1);
        if self.entries.len() >= SVO_CACHE_MAX_ENTRIES && !self.entries.contains_key(&key) {
            if let Some(oldest_key) = self
                .entries
                .iter()
                .min_by_key(|(_, (ts, _))| ts.load(Ordering::Relaxed))
                .map(|(k, _)| k.clone())
            {
                self.entries.remove(&oldest_key);
            }
        }
        self.entries.insert(key, (AtomicU64::new(now), svo));
    }
}

/// Request payload for `POST /api/volume/svo-manifest`.
#[derive(Debug, Clone, Deserialize)]
pub struct SvoManifestRequest {
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub box_size_kpc: Option<f64>,
    #[serde(default = "default_field_name")]
    pub field: String,
    #[serde(default = "default_refinement_mode")]
    pub refinement_mode: String,
    #[serde(default = "default_true")]
    pub compare_origin_pinned: bool,
    #[serde(default = "default_max_depth")]
    pub max_depth: u8,
    #[serde(default = "default_brick_size")]
    pub brick_size: usize,
    #[serde(default = "default_h_alpha")]
    pub h_alpha: f64,
    #[serde(default = "default_grad_threshold")]
    pub grad_threshold: f64,
    #[serde(default = "default_vram_budget_mb")]
    pub vram_budget_mb: f64,
    #[serde(default = "default_sightline_boost")]
    pub sightline_boost: f64,
    #[serde(default = "default_slice_axis")]
    pub slice_axis: String,
    #[serde(default = "default_slice_res")]
    pub slice_res: usize,
}

fn default_field_name() -> String {
    "nH".to_string()
}
fn default_refinement_mode() -> String {
    "simulation_driven".to_string()
}
fn default_true() -> bool {
    true
}
fn default_max_depth() -> u8 {
    4
}
fn default_brick_size() -> usize {
    16
}
fn default_h_alpha() -> f64 {
    1.0
}
fn default_grad_threshold() -> f64 {
    0.35
}
fn default_vram_budget_mb() -> f64 {
    256.0
}
fn default_sightline_boost() -> f64 {
    4.0
}
fn default_slice_axis() -> String {
    "z".to_string()
}
fn default_slice_res() -> usize {
    112
}

/// Side-by-side comparison against the legacy origin-pinned concentric LOD baseline.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OriginPinnedComparison {
    pub total_nodes: usize,
    pub non_empty_leaf_nodes: usize,
    pub empty_space_skip_pct: f64,
    pub total_bricks_vram_mb: f64,
    pub level_histogram: Vec<SvoLevelStat>,
    pub slice_bricks: Vec<SliceBrickBox>,
    /// Resolution gain at the primary off-center hotspot (`origin_pinned_dx / adaptive_dx`).
    pub off_center_resolution_gain: f64,
    pub off_center_hotspot_radius_kpc: f64,
    pub adaptive_hotspot_dx_kpc: f64,
    pub origin_pinned_hotspot_dx_kpc: f64,
}

/// Response payload for `POST /api/volume/svo-manifest`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SvoManifestResponse {
    pub source_label: String,
    pub field: String,
    pub units: String,
    pub refinement_mode: String,
    pub max_depth: u8,
    pub brick_size: usize,
    pub padded_brick_size: usize,
    pub voxels_per_brick: usize,
    pub bytes_per_brick: usize,
    pub domain_center_kpc: [f64; 3],
    pub domain_half_size_kpc: f64,
    pub finest_voxel_kpc: f64,
    pub coarsest_voxel_kpc: f64,
    pub effective_uniform_dim: usize,
    pub total_nodes: usize,
    pub leaf_nodes: usize,
    pub non_empty_leaf_nodes: usize,
    pub empty_leaf_nodes: usize,
    pub empty_space_skip_pct: f64,
    pub vram_budget_mb: f64,
    pub total_bricks_vram_mb: f64,
    pub uniform_equiv_vram_mb: f64,
    pub uniform_512_vram_mb: f64,
    pub uniform_1024_vram_mb: f64,
    pub memory_savings_factor: f64,
    pub estimated_raymarch_speedup: f64,
    pub cache_hit: bool,
    pub level_histogram: Vec<SvoLevelStat>,
    pub hotspots: Vec<RefinementHotspot>,
    pub midplane_slice: SvoMidplaneSlice,
    pub wireframe_bricks: Vec<WireframeBrick3D>,
    pub origin_pinned_baseline: Option<OriginPinnedComparison>,
    pub elapsed_ms: f64,
}

/// Request payload for `POST /api/volume/svo-bricks`.
#[derive(Debug, Clone, Deserialize)]
pub struct SvoBricksRequest {
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub box_size_kpc: Option<f64>,
    #[serde(default = "default_field_name")]
    pub field: String,
    #[serde(default = "default_refinement_mode")]
    pub refinement_mode: String,
    #[serde(default = "default_max_depth")]
    pub max_depth: u8,
    #[serde(default = "default_brick_size")]
    pub brick_size: usize,
    #[serde(default = "default_h_alpha")]
    pub h_alpha: f64,
    #[serde(default = "default_grad_threshold")]
    pub grad_threshold: f64,
    #[serde(default)]
    pub camera: CameraFrustum,
    #[serde(default)]
    pub sightline: Option<SightlineRay>,
    #[serde(default = "default_vram_budget_mb")]
    pub vram_budget_mb: f64,
    #[serde(default = "default_sightline_boost")]
    pub sightline_boost: f64,
    #[serde(default = "default_max_bricks_returned")]
    pub max_bricks_returned: usize,
    #[serde(default)]
    pub include_voxels_u8: bool,
}

fn default_max_bricks_returned() -> usize {
    24
}

/// Streamed ghost-apron brick summary (plus optional quantized `u8` voxel payload).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StreamedBrickPayload {
    pub node_id: u32,
    pub depth: u8,
    pub tier: String,
    pub morton_key: u64,
    pub center_kpc: [f64; 3],
    pub half_size_kpc: f64,
    pub voxel_size_kpc: f64,
    pub logical_dim: usize,
    pub padded_dim: usize,
    pub priority_score: f64,
    pub intersects_sightline: bool,
    pub beer_lambert_step_scale: f64,
    pub min_val: f32,
    pub max_val: f32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub non_empty_voxels: Option<usize>,
    pub vram_bytes: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quantized_u8: Option<Vec<u8>>,
}

/// Response payload for `POST /api/volume/svo-bricks`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SvoBricksResponse {
    pub source_label: String,
    pub field: String,
    pub refinement_mode: String,
    pub domain_center_kpc: [f64; 3],
    pub domain_half_size_kpc: f64,
    pub total_non_empty_bricks: usize,
    pub frustum_visible_bricks: usize,
    pub frustum_culled_bricks: usize,
    pub frustum_cull_pct: f64,
    pub vram_budget_mb: f64,
    pub resident_vram_mb: f64,
    pub vram_budget_bytes: usize,
    pub resident_vram_bytes: usize,
    pub evicted_count: usize,
    pub progressive_coarse_count: usize,
    pub fine_leaf_count: usize,
    pub beer_lambert_step_ref_kpc: f64,
    pub bricks: Vec<StreamedBrickPayload>,
    pub elapsed_ms: f64,
}

async fn resolve_svo_snapshot(
    state: &AppState,
    object_id: Option<&str>,
    scale: Option<&str>,
    suite: Option<&str>,
    box_size_kpc: Option<f64>,
    field: VolumeField,
) -> Result<(Arc<crate::LoadedSnapshot>, String), crate::NoData> {
    let (loaded, snap_key) = if let Some(oid) = object_id.map(str::trim).filter(|s| !s.is_empty()) {
        let scale_clean = scale.map(str::trim).unwrap_or("");
        let suite_clean = suite.map(str::trim).unwrap_or("");
        let box_key = box_size_kpc
            .filter(|b| b.is_finite() && *b > 0.0)
            .unwrap_or(0.0);
        let snap_key = format!("obj:{oid}|{scale_clean}|{suite_clean}|{box_key:.6}");
        let loaded = state
            .get_or_build_object_snapshot_async(oid, scale, suite, box_size_kpc)
            .await?;
        (loaded, snap_key)
    } else {
        let existing = state.active_snapshot()?;
        let snap_key = format!(
            "loaded:{}|v{}|{}|{:016x}|n{}",
            existing.source,
            existing.version,
            existing.snapshot.meta.name,
            existing.snapshot.meta.box_size_kpc.to_bits(),
            existing.snapshot.len()
        );
        (existing, snap_key)
    };
    crate::api_helpers::need_field(&loaded.snapshot, field)?;
    Ok((loaded, snap_key))
}

fn make_svo_cache_key(
    snap_key: &str,
    cfg: &AdaptiveSvoConfig,
) -> String {
    format!(
        "{snap_key}|{}|{}|d{}|b{}|g{:.3}|a{:.3}",
        cfg.field.canonical_name(),
        cfg.refinement_mode.as_str(),
        cfg.max_depth.clamp(1, 6),
        cfg.normalized_brick_size(),
        cfg.grad_threshold,
        cfg.h_alpha
    )
}

async fn get_or_build_svo(
    state: &AppState,
    loaded: Arc<crate::LoadedSnapshot>,
    snap_key: &str,
    cfg: AdaptiveSvoConfig,
) -> Result<(Arc<AdaptiveSvo>, bool), String> {
    let key = make_svo_cache_key(snap_key, &cfg);

    enum SvoInflightSlot {
        Leader(SvoInflightGuard),
        Follower(std::pin::Pin<Box<tokio::sync::futures::OwnedNotified>>),
    }

    struct SvoInflightGuard {
        inflight: SvoInflightMap,
        key: String,
        notify: Arc<tokio::sync::Notify>,
    }

    impl Drop for SvoInflightGuard {
        fn drop(&mut self) {
            let mut map = self.inflight.lock().unwrap_or_else(|e| e.into_inner());
            map.remove(&self.key);
            drop(map);
            self.notify.notify_waiters();
        }
    }

    loop {
        if let Ok(guard) = state.svo_cache.read() {
            if let Some(hit) = guard.get(&key) {
                return Ok((hit, true));
            }
        }

        let slot = {
            let mut map = state
                .svo_inflight
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if let Some(notify) = map.get(&key) {
                let mut notified = Box::pin(Arc::clone(notify).notified_owned());
                notified.as_mut().enable();
                SvoInflightSlot::Follower(notified)
            } else {
                let notify = Arc::new(tokio::sync::Notify::new());
                map.insert(key.clone(), Arc::clone(&notify));
                SvoInflightSlot::Leader(SvoInflightGuard {
                    inflight: Arc::clone(&state.svo_inflight),
                    key: key.clone(),
                    notify,
                })
            }
        };

        let _inflight_guard = match slot {
            SvoInflightSlot::Follower(notified) => {
                notified.await;
                continue;
            }
            SvoInflightSlot::Leader(guard) => guard,
        };

        // Re-check under read lock in case a sibling populated the cache right before we took the slot
        if let Ok(guard) = state.svo_cache.read() {
            if let Some(hit) = guard.get(&key) {
                return Ok((hit, true));
            }
        }

        let loaded_w = Arc::clone(&loaded);
        let built = tokio::task::spawn_blocking(move || {
            Arc::new(AdaptiveSvo::build(&loaded_w.snapshot, cfg))
        })
        .await
        .map_err(|e| format!("SVO builder task failed: {e}"))?;

        if let Ok(mut guard) = state.svo_cache.write() {
            guard.insert(key, Arc::clone(&built));
        }
        return Ok((built, false));
    }
}

/// `POST /api/volume/svo-manifest` — Build/cache the Simulation-Driven Adaptive SVO page table.
pub async fn svo_manifest_handler(
    State(state): State<AppState>,
    Json(req): Json<SvoManifestRequest>,
) -> Response {
    let t0 = Instant::now();
    let field = match parse_svo_scalar_field(
        &req.field,
        "SVO volume",
        "SVO adaptive octree expects a scalar gas field (e.g., nH, T, Z, Pth, K, EM, Mach, OVI)",
    ) {
        Ok(f) => f,
        Err(msg) => return bad_request(msg),
    };
    if let Err(msg) = validate_snapshot_params(
        req.object_id.as_deref(),
        req.scale.as_deref(),
        req.suite.as_deref(),
        req.box_size_kpc,
    ) {
        return bad_request(msg);
    }
    let mode = match validate_refinement_mode(&req.refinement_mode) {
        Ok(m) => m,
        Err(msg) => return bad_request(msg),
    };
    let slice_axis = match validate_slice_axis(&req.slice_axis) {
        Ok(ax) => ax,
        Err(msg) => return bad_request(msg),
    };
    let h_alpha = match validate_finite_clamped("h_alpha", req.h_alpha, 0.1, 4.0) {
        Ok(v) => v,
        Err(msg) => return bad_request(msg),
    };
    let grad_threshold = match validate_finite_clamped("grad_threshold", req.grad_threshold, 0.05, 3.0) {
        Ok(v) => v,
        Err(msg) => return bad_request(msg),
    };
    let vram_budget_mb =
        match validate_finite_clamped("vram_budget_mb", req.vram_budget_mb, 16.0, 2048.0) {
            Ok(v) => v,
            Err(msg) => return bad_request(msg),
        };
    let sightline_boost =
        match validate_finite_clamped("sightline_boost", req.sightline_boost, 1.0, 20.0) {
            Ok(v) => v,
            Err(msg) => return bad_request(msg),
        };

    let cfg = AdaptiveSvoConfig {
        field,
        refinement_mode: mode,
        max_depth: req.max_depth.clamp(1, 5),
        brick_size: if req.brick_size <= 8 { 8 } else { 16 },
        h_alpha,
        grad_threshold,
        vram_budget_mb,
        sightline_boost,
        ..Default::default()
    };

    let (loaded, snap_key) = match resolve_svo_snapshot(
        &state,
        req.object_id.as_deref(),
        req.scale.as_deref(),
        req.suite.as_deref(),
        req.box_size_kpc,
        field,
    )
    .await
    {
        Ok(v) => v,
        Err(e) => return e.into_response(),
    };

    let (svo, cache_hit) =
        match get_or_build_svo(&state, Arc::clone(&loaded), &snap_key, cfg.clone()).await {
            Ok(pair) => pair,
            Err(msg) => return internal_error(msg),
        };

    // Optionally build/fetch the Origin-Pinned baseline on the same snapshot for direct comparison
    let origin_svo = if req.compare_origin_pinned {
        let mut base_cfg = cfg.clone();
        base_cfg.refinement_mode = RefinementMode::OriginPinned;
        get_or_build_svo(&state, Arc::clone(&loaded), &snap_key, base_cfg)
            .await
            .ok()
            .map(|(s, _)| s)
    } else {
        None
    };

    let slice_res = req.slice_res.clamp(32, 160);
    let svo_for_slice = Arc::clone(&svo);
    let origin_for_slice = origin_svo.clone();

    let computed = tokio::task::spawn_blocking(move || {
        let midplane_slice = svo_for_slice.render_midplane_slice(slice_axis, slice_res);
        let wireframe_bricks = svo_for_slice.wireframe_bricks_3d(220);

        let origin_pinned_baseline = origin_for_slice.map(|base| {
            let base_slice = base.render_midplane_slice(slice_axis, 32);
            // Measure off-center resolution advantage at the primary off-center hotspot
            let off_spot = svo_for_slice
                .hotspots
                .iter()
                .find(|h| h.is_off_center)
                .or_else(|| svo_for_slice.hotspots.first());

            let (r_kpc, adapt_dx, base_dx, gain) = if let Some(h) = off_spot {
                let fallback_dx = finite_or(base.domain_half_size_kpc / 8.0, 1.0).max(1e-6);
                let base_leaf = base.find_leaf_at(h.center_kpc);
                let b_dx = base_leaf
                    .map(|n| n.voxel_size_kpc)
                    .filter(|v| v.is_finite() && *v > 0.0)
                    .unwrap_or(fallback_dx);
                let a_dx = finite_or(h.voxel_size_kpc, 1.0).max(1e-6);
                (
                    finite_or(h.radius_kpc, 0.0),
                    a_dx,
                    b_dx,
                    finite_or(b_dx / a_dx, 1.0).max(1.0),
                )
            } else {
                (0.0, 1.0, 1.0, 1.0)
            };

            OriginPinnedComparison {
                total_nodes: base.total_nodes,
                non_empty_leaf_nodes: base.non_empty_leaf_nodes,
                empty_space_skip_pct: base.empty_space_skip_pct,
                total_bricks_vram_mb: base.total_bricks_vram_mb,
                level_histogram: base.level_histogram.clone(),
                slice_bricks: base_slice.bricks,
                off_center_resolution_gain: gain,
                off_center_hotspot_radius_kpc: r_kpc,
                adaptive_hotspot_dx_kpc: adapt_dx,
                origin_pinned_hotspot_dx_kpc: base_dx,
            }
        });

        (midplane_slice, wireframe_bricks, origin_pinned_baseline)
    })
    .await;

    let (midplane_slice, wireframe_bricks, origin_pinned_baseline) = match computed {
        Ok(tuple) => tuple,
        Err(e) => return internal_error(format!("SVO slice generation failed: {e}")),
    };

    let b = svo.config.normalized_brick_size();
    let p = svo.config.padded_brick_size();
    let bytes_per_brick = svo.config.bytes_per_brick();
    let finest_voxel_kpc = svo
        .level_histogram
        .last()
        .map(|l| l.voxel_size_kpc)
        .unwrap_or(1.0);
    let coarsest_voxel_kpc = svo
        .level_histogram
        .first()
        .map(|l| l.voxel_size_kpc)
        .unwrap_or(finest_voxel_kpc);

    let uniform_512_vram_mb =
        (512.0_f64.powi(3) * BRICK_VRAM_BYTES_PER_VOXEL as f64) / (1024.0 * 1024.0);
    let uniform_1024_vram_mb =
        (1024.0_f64.powi(3) * BRICK_VRAM_BYTES_PER_VOXEL as f64) / (1024.0 * 1024.0);

    let resp = SvoManifestResponse {
        source_label: loaded.snapshot.meta.name.clone(),
        field: field.canonical_name(),
        units: field.units().to_string(),
        refinement_mode: svo.config.refinement_mode.as_str().to_string(),
        max_depth: svo.config.max_depth,
        brick_size: b,
        padded_brick_size: p,
        voxels_per_brick: p * p * p,
        bytes_per_brick,
        domain_center_kpc: svo.domain_center_kpc,
        domain_half_size_kpc: svo.domain_half_size_kpc,
        finest_voxel_kpc,
        coarsest_voxel_kpc,
        effective_uniform_dim: svo.effective_uniform_dim,
        total_nodes: svo.total_nodes,
        leaf_nodes: svo.leaf_nodes,
        non_empty_leaf_nodes: svo.non_empty_leaf_nodes,
        empty_leaf_nodes: svo.empty_leaf_nodes,
        empty_space_skip_pct: svo.empty_space_skip_pct,
        vram_budget_mb: cfg.vram_budget_mb,
        total_bricks_vram_mb: svo.total_bricks_vram_mb,
        uniform_equiv_vram_mb: svo.uniform_equiv_vram_mb,
        uniform_512_vram_mb,
        uniform_1024_vram_mb,
        memory_savings_factor: svo.memory_savings_factor,
        estimated_raymarch_speedup: svo.estimated_raymarch_speedup,
        cache_hit,
        level_histogram: svo.level_histogram.clone(),
        hotspots: svo.hotspots.clone(),
        midplane_slice,
        wireframe_bricks,
        origin_pinned_baseline,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    };

    (StatusCode::OK, Json(WithSfrEstimate { reply: resp, sfr_estimate: field.sfr_estimate(&loaded.snapshot) })).into_response()
}

/// `POST /api/volume/svo-bricks` — Stream frustum-culled, priority-ordered ghost-apron bricks.
pub async fn svo_bricks_handler(
    State(state): State<AppState>,
    Json(req): Json<SvoBricksRequest>,
) -> Response {
    let t0 = Instant::now();
    let field = match parse_svo_scalar_field(
        &req.field,
        "SVO volume",
        "SVO brick streaming requires a scalar gas field",
    ) {
        Ok(f) => f,
        Err(msg) => return bad_request(msg),
    };
    if let Err(msg) = validate_snapshot_params(
        req.object_id.as_deref(),
        req.scale.as_deref(),
        req.suite.as_deref(),
        req.box_size_kpc,
    ) {
        return bad_request(msg);
    }
    let mode = match validate_refinement_mode(&req.refinement_mode) {
        Ok(m) => m,
        Err(msg) => return bad_request(msg),
    };
    let h_alpha = match validate_finite_clamped("h_alpha", req.h_alpha, 0.1, 4.0) {
        Ok(v) => v,
        Err(msg) => return bad_request(msg),
    };
    let grad_threshold = match validate_finite_clamped("grad_threshold", req.grad_threshold, 0.05, 3.0) {
        Ok(v) => v,
        Err(msg) => return bad_request(msg),
    };
    let vram_budget_mb =
        match validate_finite_clamped("vram_budget_mb", req.vram_budget_mb, 0.05, 2048.0) {
            Ok(v) => v,
            Err(msg) => return bad_request(msg),
        };
    let sightline_boost =
        match validate_finite_clamped("sightline_boost", req.sightline_boost, 1.0, 20.0) {
            Ok(v) => v,
            Err(msg) => return bad_request(msg),
        };
    if let Err(msg) = validate_camera_frustum(&req.camera) {
        return bad_request(msg);
    }
    if let Err(msg) = validate_sightline_ray(req.sightline) {
        return bad_request(msg);
    }

    let cfg = AdaptiveSvoConfig {
        field,
        refinement_mode: mode,
        max_depth: req.max_depth.clamp(1, 5),
        brick_size: if req.brick_size <= 8 { 8 } else { 16 },
        h_alpha,
        grad_threshold,
        vram_budget_mb,
        sightline_boost,
        ..Default::default()
    };

    let (loaded, snap_key) = match resolve_svo_snapshot(
        &state,
        req.object_id.as_deref(),
        req.scale.as_deref(),
        req.suite.as_deref(),
        req.box_size_kpc,
        field,
    )
    .await
    {
        Ok(v) => v,
        Err(e) => return e.into_response(),
    };

    let (svo, _) = match get_or_build_svo(&state, Arc::clone(&loaded), &snap_key, cfg).await {
        Ok(pair) => pair,
        Err(msg) => return internal_error(msg),
    };

    let camera = req.camera.clone();
    let sightline = req.sightline;
    let max_ret = req.max_bricks_returned.clamp(1, 64);
    let include_voxels = req.include_voxels_u8;
    let svo_worker = Arc::clone(&svo);

    let streamed = tokio::task::spawn_blocking(move || {
        let plan =
            svo_worker.plan_streaming_bricks(&camera, sightline, vram_budget_mb, sightline_boost);
        let logical_dim = svo_worker.config.normalized_brick_size();
        let padded_dim = svo_worker.config.padded_brick_size();
        let mut bricks: Vec<StreamedBrickPayload> =
            Vec::with_capacity(plan.selected.len().min(max_ret));

        for entry in plan.selected.iter().take(max_ret) {
            if include_voxels {
                if let Some(packed) = svo_worker.pack_ghost_apron_brick(entry.node_id) {
                    bricks.push(StreamedBrickPayload {
                        node_id: entry.node_id,
                        depth: entry.depth,
                        tier: entry.tier.clone(),
                        morton_key: entry.morton_key,
                        center_kpc: entry.center_kpc,
                        half_size_kpc: entry.half_size_kpc,
                        voxel_size_kpc: entry.voxel_size_kpc,
                        logical_dim: packed.logical_dim,
                        padded_dim: packed.padded_dim,
                        priority_score: entry.priority_score,
                        intersects_sightline: entry.intersects_sightline,
                        beer_lambert_step_scale: entry.beer_lambert_step_scale,
                        min_val: packed.min_val,
                        max_val: packed.max_val,
                        non_empty_voxels: Some(packed.non_empty_voxels),
                        vram_bytes: packed.vram_bytes,
                        quantized_u8: Some(packed.quantized_u8),
                    });
                }
            } else if let Some(node) = svo_worker.nodes.get(entry.node_id as usize) {
                bricks.push(StreamedBrickPayload {
                    node_id: entry.node_id,
                    depth: entry.depth,
                    tier: entry.tier.clone(),
                    morton_key: entry.morton_key,
                    center_kpc: entry.center_kpc,
                    half_size_kpc: entry.half_size_kpc,
                    voxel_size_kpc: entry.voxel_size_kpc,
                    logical_dim,
                    padded_dim,
                    priority_score: entry.priority_score,
                    intersects_sightline: entry.intersects_sightline,
                    beer_lambert_step_scale: entry.beer_lambert_step_scale,
                    min_val: node.min_val,
                    max_val: node.max_val,
                    non_empty_voxels: if node.empty { Some(0) } else { None },
                    vram_bytes: entry.vram_bytes,
                    quantized_u8: None,
                });
            }
        }
        (plan, bricks)
    })
    .await;

    let (plan, bricks) = match streamed {
        Ok(pair) => pair,
        Err(e) => return internal_error(format!("SVO brick streaming task failed: {e}")),
    };

    let resp = SvoBricksResponse {
        source_label: loaded.snapshot.meta.name.clone(),
        field: field.canonical_name(),
        refinement_mode: svo.config.refinement_mode.as_str().to_string(),
        domain_center_kpc: svo.domain_center_kpc,
        domain_half_size_kpc: svo.domain_half_size_kpc,
        total_non_empty_bricks: plan.total_non_empty_nodes,
        frustum_visible_bricks: plan.frustum_visible_nodes,
        frustum_culled_bricks: plan.frustum_culled_nodes,
        frustum_cull_pct: plan.frustum_cull_pct,
        vram_budget_mb,
        resident_vram_mb: plan.resident_vram_bytes as f64 / (1024.0 * 1024.0),
        vram_budget_bytes: plan.vram_budget_bytes,
        resident_vram_bytes: plan.resident_vram_bytes,
        evicted_count: plan.evicted_count,
        progressive_coarse_count: plan.progressive_coarse_count,
        fine_leaf_count: plan.fine_leaf_count,
        beer_lambert_step_ref_kpc: plan.beer_lambert_step_ref_kpc,
        bricks,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    };

    (StatusCode::OK, Json(WithSfrEstimate { reply: resp, sfr_estimate: field.sfr_estimate(&loaded.snapshot) })).into_response()
}

/// Request payload for `POST /api/svo/benchmark` (Wave 62C).
#[derive(Debug, Clone, Deserialize)]
pub struct SvoBenchmarkRequest {
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub box_size_kpc: Option<f64>,
    #[serde(default = "default_field_name")]
    pub field: String,
    #[serde(default = "default_max_depth")]
    pub max_depth: u8,
    #[serde(default = "default_brick_size")]
    pub brick_size: usize,
    #[serde(default = "default_benchmark_brick_count")]
    pub brick_count: usize,
    #[serde(default = "default_benchmark_ray_count")]
    pub ray_count: usize,
    #[serde(default = "default_h_alpha")]
    pub h_alpha: f64,
    #[serde(default = "default_grad_threshold")]
    pub grad_threshold: f64,
}

fn default_benchmark_brick_count() -> usize {
    16
}

fn default_benchmark_ray_count() -> usize {
    16
}

/// `POST /api/svo/benchmark` — Run a deterministic Adaptive Spatial SVO micro-benchmark
/// (octree build, Rayon-parallel brick voxelization, sparse VRAM compression, and 16-ray
/// sightline traversal vs. dense equivalence) on the active loaded `GasSnapshot`.
pub async fn svo_benchmark_handler(
    State(state): State<AppState>,
    Json(req): Json<SvoBenchmarkRequest>,
) -> Response {
    let field = match parse_svo_scalar_field(
        &req.field,
        "SVO benchmark",
        "SVO benchmark requires a scalar gas field (e.g., nH, T, Z, OVI)",
    ) {
        Ok(f) => f,
        Err(msg) => return bad_request(msg),
    };
    if let Err(msg) = validate_snapshot_params(
        req.object_id.as_deref(),
        req.scale.as_deref(),
        req.suite.as_deref(),
        req.box_size_kpc,
    ) {
        return bad_request(msg);
    }
    let h_alpha = match validate_finite_clamped("h_alpha", req.h_alpha, 0.1, 4.0) {
        Ok(v) => v,
        Err(msg) => return bad_request(msg),
    };
    let grad_threshold = match validate_finite_clamped("grad_threshold", req.grad_threshold, 0.05, 3.0) {
        Ok(v) => v,
        Err(msg) => return bad_request(msg),
    };

    let (loaded, _snap_key) = match resolve_svo_snapshot(
        &state,
        req.object_id.as_deref(),
        req.scale.as_deref(),
        req.suite.as_deref(),
        req.box_size_kpc,
        field,
    )
    .await
    {
        Ok(v) => v,
        Err(e) => return e.into_response(),
    };

    let cfg = SvoBenchmarkConfig {
        field,
        max_depth: req.max_depth.clamp(1, 5),
        brick_size: if req.brick_size <= 8 { 8 } else { 16 },
        brick_count: req.brick_count.clamp(1, 32),
        ray_count: req.ray_count.clamp(4, 64),
        h_alpha,
        grad_threshold,
    };

    let result =
        tokio::task::spawn_blocking(move || run_svo_benchmark(&loaded.snapshot, cfg)).await;
    match result {
        Ok(report) => (StatusCode::OK, Json(report)).into_response(),
        Err(e) => internal_error(format!("SVO benchmark task failed: {e}")),
    }
}

/// Hard cap on ladder steps per `POST /api/volume/svo-zoom-plan` request.
pub const MAX_ZOOM_PLAN_STEPS: usize = 16;
/// Selected bricks echoed per step (the full count is still reported in `selected_count`).
pub const MAX_ZOOM_PLAN_BRICKS_PER_STEP: usize = 32;
/// Accepted zoom half-extent range [kpc]: the planner floor up to 100 Mpc.
const ZOOM_SCALE_MIN_KPC: f64 = 0.25;
const ZOOM_SCALE_MAX_KPC: f64 = 1.0e5;
/// Accepted `|target_kpc|` component bound [kpc].
const ZOOM_TARGET_MAX_ABS_KPC: f64 = 1.0e6;
/// Default ladder end: individual-galaxy half-extent [kpc].
const ZOOM_LADDER_END_KPC: f64 = 25.0;

fn default_zoom_steps() -> usize {
    6
}

/// Request payload for `POST /api/volume/svo-zoom-plan`.
#[derive(Debug, Clone, Deserialize)]
pub struct SvoZoomPlanRequest {
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub box_size_kpc: Option<f64>,
    #[serde(default = "default_field_name")]
    pub field: String,
    #[serde(default = "default_refinement_mode")]
    pub refinement_mode: String,
    #[serde(default = "default_max_depth")]
    pub max_depth: u8,
    #[serde(default = "default_brick_size")]
    pub brick_size: usize,
    #[serde(default = "default_h_alpha")]
    pub h_alpha: f64,
    #[serde(default = "default_grad_threshold")]
    pub grad_threshold: f64,
    #[serde(default = "default_vram_budget_mb")]
    pub vram_budget_mb: f64,
    /// Zoom target in the loaded snapshot frame [kpc]; default: densest off-center hotspot,
    /// else the SVO domain center.
    #[serde(default)]
    pub target_kpc: Option<[f64; 3]>,
    /// Explicit zoom half-extents [kpc]; default: log-spaced ladder from the domain half-size
    /// down to 25 kpc with `steps` entries.
    #[serde(default)]
    pub zoom_scales_kpc: Option<Vec<f64>>,
    #[serde(default = "default_zoom_steps")]
    pub steps: usize,
}

/// Shards a `.cgs-idx` sidecar selects for one step's view sphere (multi-file HDF5 sources).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ZoomShardSelection {
    pub total_shards: usize,
    pub selected_shards: Vec<u32>,
    pub skipped_shards: usize,
    pub matching_bricks: usize,
}

/// Ready-to-send `POST /api/simulation/open` body re-loading the view sphere at higher density.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ZoomCropRequest {
    pub path: String,
    /// Crop center in the source file frame [kpc] (loaded frame mapped back through
    /// `meta.center_kpc` and the `xhat/yhat/lhat` rotation applied at load).
    pub center_kpc: [f64; 3],
    pub radius_kpc: f64,
    /// Keeps the re-load at the current cell budget, concentrated inside the view sphere.
    pub max_cells: usize,
}

/// One rung of the IGM-to-galaxy ladder: planner stats plus loaded-sample and shard hints.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SvoZoomStep {
    #[serde(flatten)]
    pub plan: cgs_core::adaptive_svo::IgmZoomLodPlan,
    /// Total bricks the planner selected (`plan.selected` is truncated to 32).
    pub selected_count: usize,
    /// Radius enclosing the visible rectangle at the target plane: `scale * sqrt(1 + aspect^2)`.
    pub view_radius_kpc: f64,
    pub loaded_cells_in_view: usize,
    /// `(V_sphere / N)^(1/3)`; `None` when no loaded cell is inside the view sphere.
    pub mean_cell_spacing_kpc: Option<f64>,
    /// True when the loaded sample is coarser than the target brick voxel at this step.
    pub sample_too_sparse: bool,
    pub shards: Option<ZoomShardSelection>,
    pub crop_request: Option<ZoomCropRequest>,
}

/// Response payload for `POST /api/volume/svo-zoom-plan`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SvoZoomPlanResponse {
    pub source_label: String,
    pub field: String,
    pub refinement_mode: String,
    pub cache_hit: bool,
    pub domain_center_kpc: [f64; 3],
    pub domain_half_size_kpc: f64,
    pub target_kpc: [f64; 3],
    /// `request`, `hotspot` or `domain_center`.
    pub target_source: String,
    pub loaded_cells: usize,
    /// Shard count of the disk source (0 when the source is not a disk path).
    pub source_shard_count: usize,
    pub steps: Vec<SvoZoomStep>,
    pub elapsed_ms: f64,
}

/// Map a loaded-frame position back to the source file frame (inverse of the bridge's
/// `R * (x - center)` recentring, with `R` rows `xhat, yhat, lhat`).
fn loaded_to_file_frame(meta: &cgs_core::snapshot::SnapshotMeta, p: [f64; 3]) -> [f64; 3] {
    std::array::from_fn(|i| {
        meta.center_kpc[i] + p[0] * meta.xhat[i] + p[1] * meta.yhat[i] + p[2] * meta.lhat[i]
    })
}

/// `POST /api/volume/svo-zoom-plan` — plan an IGM (Mpc) to galaxy (kpc) zoom ladder on the
/// cached SVO and report per-step LOD/VRAM stats, loaded-sample density and shard hints.
pub async fn svo_zoom_plan_handler(
    State(state): State<AppState>,
    Json(req): Json<SvoZoomPlanRequest>,
) -> Response {
    use cgs_core::adaptive_svo::IgmZoomRequest;
    use cgs_core::io::multifile::{
        plan_brick_index_culling, resolve_snapshot_shards, SubvolumeFilter,
    };

    let t0 = Instant::now();
    let field = match parse_svo_scalar_field(
        &req.field,
        "SVO volume",
        "SVO zoom planning requires a scalar gas field",
    ) {
        Ok(f) => f,
        Err(msg) => return bad_request(msg),
    };
    if let Err(msg) = validate_snapshot_params(
        req.object_id.as_deref(),
        req.scale.as_deref(),
        req.suite.as_deref(),
        req.box_size_kpc,
    ) {
        return bad_request(msg);
    }
    let refinement_mode = match validate_refinement_mode(&req.refinement_mode) {
        Ok(m) => m,
        Err(msg) => return bad_request(msg),
    };
    if let Some(t) = req.target_kpc {
        if !t
            .iter()
            .all(|v| v.is_finite() && v.abs() <= ZOOM_TARGET_MAX_ABS_KPC)
        {
            return bad_request(format!(
                "target_kpc must be finite with |x| <= {ZOOM_TARGET_MAX_ABS_KPC} kpc"
            ));
        }
    }
    if let Some(scales) = &req.zoom_scales_kpc {
        if scales.is_empty() || scales.len() > MAX_ZOOM_PLAN_STEPS {
            return bad_request(format!(
                "zoom_scales_kpc must have 1..={MAX_ZOOM_PLAN_STEPS} entries"
            ));
        }
        if !scales
            .iter()
            .all(|s| s.is_finite() && (ZOOM_SCALE_MIN_KPC..=ZOOM_SCALE_MAX_KPC).contains(s))
        {
            return bad_request(format!(
                "zoom_scales_kpc entries must be in [{ZOOM_SCALE_MIN_KPC}, {ZOOM_SCALE_MAX_KPC}] kpc"
            ));
        }
    } else if !(2..=MAX_ZOOM_PLAN_STEPS).contains(&req.steps) {
        return bad_request(format!("steps must be in 2..={MAX_ZOOM_PLAN_STEPS}"));
    }

    let h_alpha = match validate_finite_clamped("h_alpha", req.h_alpha, 0.1, 4.0) {
        Ok(v) => v,
        Err(msg) => return bad_request(msg),
    };
    let grad_threshold = match validate_finite_clamped("grad_threshold", req.grad_threshold, 0.05, 3.0) {
        Ok(v) => v,
        Err(msg) => return bad_request(msg),
    };
    let vram_budget_mb =
        match validate_finite_clamped("vram_budget_mb", req.vram_budget_mb, 0.05, 2048.0) {
            Ok(v) => v,
            Err(msg) => return bad_request(msg),
        };
    let cfg = AdaptiveSvoConfig {
        field,
        refinement_mode,
        max_depth: req.max_depth.clamp(1, 5),
        brick_size: if req.brick_size <= 8 { 8 } else { 16 },
        h_alpha,
        grad_threshold,
        vram_budget_mb,
        ..Default::default()
    };

    let (loaded, snap_key) = match resolve_svo_snapshot(
        &state,
        req.object_id.as_deref(),
        req.scale.as_deref(),
        req.suite.as_deref(),
        req.box_size_kpc,
        field,
    )
    .await
    {
        Ok(v) => v,
        Err(e) => return e.into_response(),
    };

    let (svo, cache_hit) = match get_or_build_svo(&state, Arc::clone(&loaded), &snap_key, cfg).await {
        Ok(pair) => pair,
        Err(msg) => return internal_error(msg),
    };

    let (target_kpc, target_source) = if let Some(t) = req.target_kpc {
        (t, "request")
    } else if let Some(h) = svo
        .hotspots
        .iter()
        .filter(|h| h.is_off_center)
        .max_by(|a, b| a.peak_val.total_cmp(&b.peak_val))
    {
        (h.center_kpc, "hotspot")
    } else {
        (svo.domain_center_kpc, "domain_center")
    };

    let scales: Vec<f64> = match req.zoom_scales_kpc {
        Some(s) => s,
        None => {
            let start = if svo.domain_half_size_kpc.is_finite() {
                svo.domain_half_size_kpc
                    .clamp(ZOOM_SCALE_MIN_KPC, ZOOM_SCALE_MAX_KPC)
            } else {
                ZOOM_SCALE_MIN_KPC
            };
            let end = ZOOM_LADDER_END_KPC.min(0.5 * start).max(ZOOM_SCALE_MIN_KPC);
            let n = req.steps;
            (0..n)
                .map(|i| start * (end / start).powf(i as f64 / (n - 1) as f64))
                .collect()
        }
    };

    let cache_root = state.cache.root().to_path_buf();
    let loaded_worker = Arc::clone(&loaded);
    let svo_worker = Arc::clone(&svo);
    let planned = tokio::task::spawn_blocking(move || {
        let snap = &loaded_worker.snapshot;
        let source = loaded_worker.source.clone();
        // Only disk-backed sources (same confinement as /api/simulation/open) get shard hints.
        let shard_set = crate::tng_api::resolve_logical_tng_cutout_path(&cache_root, &source)
            .and_then(|p| {
                let canon_cache = std::fs::canonicalize(&cache_root).ok()?;
                crate::security::validate_confined_local_path(
                    &p.to_string_lossy(),
                    &[canon_cache],
                    true,
                )
                .ok()
            })
            .or_else(|| {
                let roots = crate::security::allowed_data_roots(Some(&cache_root), true);
                crate::security::validate_confined_local_path(&source, &roots, true).ok()
            })
            .and_then(|p| resolve_snapshot_shards(&p).ok());
        let file_target = loaded_to_file_frame(&snap.meta, target_kpc);

        let steps: Vec<SvoZoomStep> = scales
            .iter()
            .map(|&scale| {
                let mut zreq = IgmZoomRequest::new(target_kpc, scale);
                zreq.vram_budget_mb = Some(vram_budget_mb);
                let mut plan = svo_worker.plan_igm_to_galaxy_zoom(&zreq);
                let selected_count = plan.selected.len();
                plan.selected.truncate(MAX_ZOOM_PLAN_BRICKS_PER_STEP);

                let radius = plan.zoom_scale_kpc * (1.0 + zreq.aspect * zreq.aspect).sqrt();
                // Euclidean, matching the planner's own AABB distances in the loaded frame.
                let r2 = radius * radius;
                let in_view = (0..snap.len())
                    .filter(|&i| {
                        let dx = snap.x_kpc[i] as f64 - target_kpc[0];
                        let dy = snap.y_kpc[i] as f64 - target_kpc[1];
                        let dz = snap.z_kpc[i] as f64 - target_kpc[2];
                        dx * dx + dy * dy + dz * dz <= r2
                    })
                    .count();
                let spacing = (in_view > 0).then(|| {
                    (4.0 / 3.0 * std::f64::consts::PI * radius.powi(3) / in_view as f64).cbrt()
                });
                let sample_too_sparse = spacing.is_none_or(|s| s > plan.target_voxel_size_kpc);

                let shards = shard_set.as_ref().and_then(|set| {
                    let filter = SubvolumeFilter {
                        center_kpc: Some(file_target),
                        radius_kpc: Some(radius),
                        max_cells: None,
                    };
                    plan_brick_index_culling(set, &filter, None).map(|c| ZoomShardSelection {
                        total_shards: c.total_shards,
                        selected_shards: c.selected_shards,
                        skipped_shards: c.skipped_shards,
                        matching_bricks: c.matching_bricks.len(),
                    })
                });
                let crop_request =
                    (sample_too_sparse && shard_set.is_some()).then(|| ZoomCropRequest {
                        path: source.clone(),
                        center_kpc: file_target,
                        radius_kpc: radius,
                        max_cells: snap.len().max(1),
                    });

                SvoZoomStep {
                    plan,
                    selected_count,
                    view_radius_kpc: radius,
                    loaded_cells_in_view: in_view,
                    mean_cell_spacing_kpc: spacing,
                    sample_too_sparse,
                    shards,
                    crop_request,
                }
            })
            .collect();
        (steps, shard_set.map_or(0, |s| s.shards.len()))
    })
    .await;

    let (steps, source_shard_count) = match planned {
        Ok(v) => v,
        Err(e) => return internal_error(format!("SVO zoom planning task failed: {e}")),
    };

    let resp = SvoZoomPlanResponse {
        source_label: loaded.snapshot.meta.name.clone(),
        field: field.canonical_name(),
        refinement_mode: svo.config.refinement_mode.as_str().to_string(),
        cache_hit,
        domain_center_kpc: svo.domain_center_kpc,
        domain_half_size_kpc: svo.domain_half_size_kpc,
        target_kpc,
        target_source: target_source.to_string(),
        loaded_cells: loaded.snapshot.len(),
        source_shard_count,
        steps,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    };
    (StatusCode::OK, Json(WithSfrEstimate { reply: resp, sfr_estimate: field.sfr_estimate(&loaded.snapshot) })).into_response()
}

#[cfg(test)]
mod tests {
    use super::{SvoBricksResponse, SvoManifestResponse, SvoZoomPlanResponse};
    use cgs_core::adaptive_svo::SvoBenchmarkReport;
    use crate::{build_router, AppState};
    use axum::{
        body::Body,
        http::{Request, StatusCode},
    };
    use http_body_util::BodyExt;
    use serde_json::{json, Value};
    use tower::ServiceExt;

    fn test_state() -> AppState {
        AppState::new(
            crate::test_temp::unique_test_dir("cgs-svo-api-test-ui"),
            crate::test_temp::unique_test_dir("cgs-svo-api-test-cache"),
        )
    }

    fn assert_no_nan_or_inf(v: &Value) {
        match v {
            Value::Number(n) => {
                if let Some(f) = n.as_f64() {
                    assert!(f.is_finite(), "Found non-finite JSON number: {f}");
                }
            }
            Value::Array(arr) => {
                for item in arr {
                    assert_no_nan_or_inf(item);
                }
            }
            Value::Object(map) => {
                for val in map.values() {
                    assert_no_nan_or_inf(val);
                }
            }
            _ => {}
        }
    }

    #[tokio::test]
    async fn svo_manifest_and_frustum_culled_bricks_return_200_and_finite_json() {
        let app = build_router(test_state());

        // 1. POST /api/volume/svo-manifest
        let manifest_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/volume/svo-manifest")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "object_id": "demo-native-tng50-472",
                            "scale": "CGM",
                            "suite": "TNG50-1",
                            "field": "nH",
                            "refinement_mode": "simulation_driven",
                            "max_depth": 4,
                            "brick_size": 16,
                            "grad_threshold": 0.35,
                            "vram_budget_mb": 256.0,
                            "slice_res": 64
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(manifest_resp.status(), StatusCode::OK);
        let manifest_bytes = manifest_resp.into_body().collect().await.unwrap().to_bytes();
        let manifest_val: Value = serde_json::from_slice(&manifest_bytes).unwrap();
        assert_no_nan_or_inf(&manifest_val);
        let manifest: SvoManifestResponse = serde_json::from_value(manifest_val).unwrap();
        assert_eq!(manifest.brick_size, 16);
        assert_eq!(manifest.padded_brick_size, 18);
        assert_eq!(manifest.voxels_per_brick, 5832);
        assert!(manifest.total_nodes > 1);
        assert!(manifest.non_empty_leaf_nodes > 0);
        assert_eq!(manifest.midplane_slice.values.len(), 64 * 64);
        assert!(manifest.origin_pinned_baseline.is_some());

        // 2. POST /api/volume/svo-bricks with wide frustum viewing entire volume
        let wide_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/volume/svo-bricks")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "object_id": "demo-native-tng50-472",
                            "scale": "CGM",
                            "suite": "TNG50-1",
                            "field": "nH",
                            "max_depth": 4,
                            "brick_size": 8,
                            "vram_budget_mb": 128.0,
                            "max_bricks_returned": 12,
                            "include_voxels_u8": true,
                            "camera": {
                                "position_kpc": [0.0, 0.0, 750.0],
                                "forward": [0.0, 0.0, -1.0],
                                "up": [0.0, 1.0, 0.0],
                                "fov_y_deg": 70.0,
                                "aspect": 1.6,
                                "near_kpc": 1.0,
                                "far_kpc": 3000.0
                            },
                            "sightline": {
                                "origin_kpc": [45.0, 20.0, -300.0],
                                "direction": [0.0, 0.0, 1.0]
                            }
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(wide_resp.status(), StatusCode::OK);
        let wide_bytes = wide_resp.into_body().collect().await.unwrap().to_bytes();
        let wide_val: Value = serde_json::from_slice(&wide_bytes).unwrap();
        assert_no_nan_or_inf(&wide_val);
        let wide: SvoBricksResponse = serde_json::from_value(wide_val).unwrap();
        assert!(wide.frustum_visible_bricks > 0);
        assert!(wide.resident_vram_bytes <= wide.vram_budget_bytes);
        assert!(!wide.bricks.is_empty());
        assert_eq!(wide.bricks[0].tier, "coarse_fallback");
        assert_eq!(
            wide.bricks[0].quantized_u8.as_ref().map(|v| v.len()),
            Some(1000)
        );

        // 3. POST /api/volume/svo-bricks with narrow off-axis frustum -> strict frustum culling reduction
        let narrow_resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/volume/svo-bricks")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "object_id": "demo-native-tng50-472",
                            "scale": "CGM",
                            "suite": "TNG50-1",
                            "field": "nH",
                            "max_depth": 4,
                            "brick_size": 8,
                            "vram_budget_mb": 128.0,
                            "max_bricks_returned": 12,
                            "camera": {
                                "position_kpc": [180.0, 180.0, 420.0],
                                "forward": [0.6, 0.5, -0.62],
                                "up": [0.0, 1.0, 0.0],
                                "fov_y_deg": 18.0,
                                "aspect": 1.0,
                                "near_kpc": 1.0,
                                "far_kpc": 800.0
                            }
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(narrow_resp.status(), StatusCode::OK);
        let narrow_bytes = narrow_resp.into_body().collect().await.unwrap().to_bytes();
        let narrow_val: Value = serde_json::from_slice(&narrow_bytes).unwrap();
        assert_no_nan_or_inf(&narrow_val);
        let narrow: SvoBricksResponse = serde_json::from_value(narrow_val).unwrap();
        assert!(
            narrow.frustum_visible_bricks < wide.frustum_visible_bricks,
            "Narrow off-axis frustum ({}) must cull bricks relative to wide frustum ({})",
            narrow.frustum_visible_bricks,
            wide.frustum_visible_bricks
        );
        assert!(narrow.frustum_culled_bricks > 0);
    }

    #[tokio::test]
    async fn svo_benchmark_endpoint_returns_200_and_finite_metrics() {
        let app = build_router(test_state().with_demo());

        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/svo/benchmark")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "max_depth": 4,
                            "brick_size": 16,
                            "brick_count": 12,
                            "ray_count": 16
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: Value = serde_json::from_slice(&bytes).unwrap();
        assert_no_nan_or_inf(&val);
        let report: SvoBenchmarkReport = serde_json::from_value(val).unwrap();
        assert!(report.octree_build_ms > 0.0);
        assert!(report.brick_build_ms > 0.0);
        assert!(report.brick_mcells_per_sec > 0.0);
        assert!(report.active_leaf_bricks > 0);
        assert!(report.sampled_bricks > 0 && report.sampled_bricks <= 12);
        assert!(
            report.empty_space_skip_fraction >= 0.0 && report.empty_space_skip_fraction <= 1.0
        );
        assert!(report.dense_equivalent_mb > 0.0);
        assert!(report.svo_sparse_mb > 0.0);
        assert!(report.memory_compression_ratio >= 1.0);
        assert_eq!(report.ray_count, 16);
        assert!(report.sightline_traversal_us > 0.0);
        assert!(report.dense_traversal_us > 0.0);
    }

    async fn post_zoom_plan(app: axum::Router, body: Value) -> (StatusCode, Value) {
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/volume/svo-zoom-plan")
                    .header("content-type", "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        let status = resp.status();
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        (status, serde_json::from_slice(&bytes).unwrap())
    }

    #[tokio::test]
    async fn svo_zoom_plan_default_ladder_and_input_caps() {
        let app = build_router(test_state());
        let base = json!({
            "object_id": "demo-native-tng50-472",
            "scale": "CGM",
            "suite": "TNG50-1",
            "max_depth": 4,
            "brick_size": 8,
            "vram_budget_mb": 64.0
        });

        let (status, val) = post_zoom_plan(app.clone(), base.clone()).await;
        assert_eq!(status, StatusCode::OK, "{val}");
        assert_no_nan_or_inf(&val);
        let plan: SvoZoomPlanResponse = serde_json::from_value(val).unwrap();
        assert_eq!(plan.steps.len(), 6);
        assert_ne!(plan.target_source, "request");
        // Not a disk source: no shard hints and no crop request.
        assert_eq!(plan.source_shard_count, 0);
        let mut prev_scale = f64::INFINITY;
        let mut prev_depth = 0u8;
        for step in &plan.steps {
            assert!(step.plan.zoom_scale_kpc < prev_scale, "ladder must zoom in");
            assert!(
                step.plan.target_lod_depth >= prev_depth,
                "LOD must not coarsen"
            );
            assert!(step.plan.resident_vram_bytes <= step.plan.vram_budget_bytes);
            assert!(step.plan.selected.len() <= super::MAX_ZOOM_PLAN_BRICKS_PER_STEP);
            assert!(step.selected_count >= step.plan.selected.len());
            assert!(step.loaded_cells_in_view <= plan.loaded_cells);
            assert!(step.shards.is_none() && step.crop_request.is_none());
            prev_scale = step.plan.zoom_scale_kpc;
            prev_depth = step.plan.target_lod_depth;
        }
        assert!((plan.steps[5].plan.zoom_scale_kpc - 25.0).abs() < 1e-9);
        assert!(plan.steps[0].loaded_cells_in_view >= plan.steps[5].loaded_cells_in_view);

        // Explicit target and scales are echoed.
        let mut req = base.clone();
        req["target_kpc"] = json!([10.0, -5.0, 2.0]);
        req["zoom_scales_kpc"] = json!([400.0, 40.0]);
        let (status, val) = post_zoom_plan(app.clone(), req).await;
        assert_eq!(status, StatusCode::OK, "{val}");
        let plan: SvoZoomPlanResponse = serde_json::from_value(val).unwrap();
        assert!(plan.cache_hit, "second call must reuse the cached SVO");
        assert_eq!(plan.target_source, "request");
        assert_eq!(plan.target_kpc, [10.0, -5.0, 2.0]);
        assert_eq!(plan.steps.len(), 2);

        // Hard caps reject out-of-range input with 400.
        for (key, bad) in [
            ("steps", json!(1)),
            ("steps", json!(17)),
            ("target_kpc", json!([1.0e9, 0.0, 0.0])),
            ("zoom_scales_kpc", json!([])),
            ("zoom_scales_kpc", json!([0.0])),
            ("zoom_scales_kpc", json!([2.0e5])),
            ("zoom_scales_kpc", json!(vec![10.0; 17])),
            ("field", json!("not-a-field")),
        ] {
            let mut req = base.clone();
            req[key] = bad.clone();
            let (status, val) = post_zoom_plan(app.clone(), req).await;
            assert_eq!(status, StatusCode::BAD_REQUEST, "{key}={bad}: {val}");
            assert!(val["error"].is_string());
        }
    }

    #[tokio::test]
    async fn svo_zoom_plan_selects_multifile_shards_via_cgs_idx_sidecar() {
        use cgs_core::io::{morton3_from_pos, BrickDirectory, SpatialBrick, HDF5_SIGNATURE};
        use cgs_core::snapshot::GasSnapshot;
        use std::io::Write;

        let state = test_state();
        let dir = state.cache.root().join("zoom_multifile");
        std::fs::create_dir_all(&dir).unwrap();
        for idx in 0..2u32 {
            let mut f = std::fs::File::create(dir.join(format!("snap_099.{idx}.hdf5"))).unwrap();
            f.write_all(HDF5_SIGNATURE).unwrap();
            f.write_all(&[0u8; 64]).unwrap();
        }

        // Loaded frame = file frame shifted by meta.center_kpc (identity rotation).
        let mut snap = GasSnapshot::load_preset("demo-igm", Some(20_000)).unwrap();
        let offset = [5000.0, 5000.0, 5000.0];
        snap.meta.center_kpc = offset;
        snap.meta.xhat = [1.0, 0.0, 0.0];
        snap.meta.yhat = [0.0, 1.0, 0.0];
        snap.meta.lhat = [0.0, 0.0, 1.0];
        let max_abs = snap
            .x_kpc
            .iter()
            .chain(&snap.y_kpc)
            .chain(&snap.z_kpc)
            .fold(0.0f64, |m, &v| m.max((v as f64).abs()))
            + 1.0;
        // Shard 0 holds x < 0, shard 1 holds x >= 0 (in the file frame: x < / >= offset).
        let lo = [
            offset[0] - max_abs,
            offset[1] - max_abs,
            offset[2] - max_abs,
        ];
        let hi = [
            offset[0] + max_abs,
            offset[1] + max_abs,
            offset[2] + max_abs,
        ];
        let f32s = |v: [f64; 3]| [v[0] as f32, v[1] as f32, v[2] as f32];
        let bricks = vec![
            SpatialBrick {
                key: morton3_from_pos(
                    f32s([offset[0] - 1.0, offset[1], offset[2]]),
                    f32s(lo),
                    f32s(hi),
                ),
                shard_idx: 0,
                cell_offset: 0,
                cell_count: 10_000,
                bbox_min: f32s(lo),
                bbox_max: f32s([offset[0], hi[1], hi[2]]),
            },
            SpatialBrick {
                key: morton3_from_pos(
                    f32s([offset[0] + 1.0, offset[1], offset[2]]),
                    f32s(lo),
                    f32s(hi),
                ),
                shard_idx: 1,
                cell_offset: 0,
                cell_count: 10_000,
                bbox_min: f32s([offset[0], lo[1], lo[2]]),
                bbox_max: f32s(hi),
            },
        ];
        BrickDirectory::new(f32s(lo), f32s(hi), 2, bricks)
            .write_to_file(&dir.join("snap_099.cgs-idx"))
            .unwrap();

        let source = dir.to_string_lossy().to_string();
        state.load_snapshot_blocking(snap, source.clone());
        let app = build_router(state);

        let target = [0.5 * max_abs, 0.0, 0.0];
        let (status, val) = post_zoom_plan(
            app,
            json!({
                "max_depth": 4,
                "brick_size": 8,
                "target_kpc": target,
                "zoom_scales_kpc": [4.0 * max_abs, 0.1 * max_abs]
            }),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{val}");
        assert_no_nan_or_inf(&val);
        let plan: SvoZoomPlanResponse = serde_json::from_value(val).unwrap();
        assert_eq!(plan.source_shard_count, 2);

        let wide = plan.steps[0]
            .shards
            .as_ref()
            .expect("sidecar must be consulted");
        assert_eq!(wide.selected_shards, vec![0, 1]);
        let deep = plan.steps[1]
            .shards
            .as_ref()
            .expect("sidecar must be consulted");
        assert_eq!(
            deep.selected_shards,
            vec![1],
            "view sphere lies in the x >= 0 shard"
        );
        assert_eq!(deep.skipped_shards, 1);

        for step in &plan.steps {
            assert_eq!(step.crop_request.is_some(), step.sample_too_sparse);
            if let Some(crop) = &step.crop_request {
                assert_eq!(crop.path, source);
                assert_eq!(crop.radius_kpc, step.view_radius_kpc);
                for i in 0..3 {
                    assert!((crop.center_kpc[i] - (target[i] + offset[i])).abs() < 1e-9);
                }
            }
        }
    }

    #[tokio::test]
    async fn svo_zoom_plan_tng50_1_igm_box_51_7_mpc_multishard_and_rotated_frame() {
        use cgs_core::io::{morton3_from_pos, BrickDirectory, SpatialBrick, HDF5_SIGNATURE};
        use cgs_core::snapshot::GasSnapshot;
        use std::io::Write;

        let state = test_state();
        let dir = state.cache.root().join("tng50_1_igm_box");
        std::fs::create_dir_all(&dir).unwrap();
        for idx in 0..8u32 {
            let mut f = std::fs::File::create(dir.join(format!("snap_099.{idx}.hdf5"))).unwrap();
            f.write_all(HDF5_SIGNATURE).unwrap();
            f.write_all(&[0u8; 64]).unwrap();
        }

        // Build a real-scale TNG50-1 51.7 Mpc IGM box (half-extent = 25,850 kpc, z = 0)
        // with a 45-deg rotated disk frame and a file-frame box center at [25850, 25850, 25850] kpc.
        let half_box_kpc: f64 = 25_850.0;
        let mut snap = GasSnapshot::load_preset("demo-igm", Some(16_384)).unwrap();
        let raw_max = snap
            .x_kpc
            .iter()
            .chain(&snap.y_kpc)
            .chain(&snap.z_kpc)
            .fold(1.0f32, |m, &v| m.max(v.abs()));
        let scale_to_tng50 = (half_box_kpc as f32) / raw_max;
        for i in 0..snap.len() {
            snap.x_kpc[i] *= scale_to_tng50;
            snap.y_kpc[i] *= scale_to_tng50;
            snap.z_kpc[i] *= scale_to_tng50;
            snap.hsml_kpc[i] *= scale_to_tng50;
        }
        snap.meta.name = "TNG50-1 IGM Cosmic Web (51.7 Mpc)".to_string();
        snap.meta.redshift = 0.0;
        let offset = [half_box_kpc, half_box_kpc, half_box_kpc];
        let c = std::f64::consts::FRAC_1_SQRT_2;
        snap.meta.center_kpc = offset;
        snap.meta.xhat = [c, c, 0.0];
        snap.meta.yhat = [-c, c, 0.0];
        snap.meta.lhat = [0.0, 0.0, 1.0];

        // 8 octant shards partitioning the [0, 51700]^3 kpc TNG50-1 file-frame box.
        let lo = [0.0f64, 0.0, 0.0];
        let hi = [2.0 * half_box_kpc, 2.0 * half_box_kpc, 2.0 * half_box_kpc];
        let f32s = |v: [f64; 3]| [v[0] as f32, v[1] as f32, v[2] as f32];
        let mut bricks = Vec::with_capacity(8);
        for oct in 0..8u32 {
            let ox = (oct & 1) as f64;
            let oy = ((oct >> 1) & 1) as f64;
            let oz = ((oct >> 2) & 1) as f64;
            let bmin = [ox * half_box_kpc, oy * half_box_kpc, oz * half_box_kpc];
            let bmax = [
                (ox + 1.0) * half_box_kpc,
                (oy + 1.0) * half_box_kpc,
                (oz + 1.0) * half_box_kpc,
            ];
            let mid = [
                0.5 * (bmin[0] + bmax[0]),
                0.5 * (bmin[1] + bmax[1]),
                0.5 * (bmin[2] + bmax[2]),
            ];
            bricks.push(SpatialBrick {
                key: morton3_from_pos(f32s(mid), f32s(lo), f32s(hi)),
                shard_idx: oct,
                cell_offset: 0,
                cell_count: 2048,
                bbox_min: f32s(bmin),
                bbox_max: f32s(bmax),
            });
        }
        BrickDirectory::new(f32s(lo), f32s(hi), 8, bricks)
            .write_to_file(&dir.join("snap_099.cgs-idx"))
            .unwrap();

        let source = dir.to_string_lossy().to_string();
        state.load_snapshot_blocking(snap, source.clone());
        let app = build_router(state);

        // Target an embedded off-center galaxy halo well inside one octant in the file frame.
        // Loaded target = [12000, 0, 10000] -> file frame = offset + [12000*c, 12000*c, 10000]
        // = [34335.3, 34335.3, 35850.0] (strictly inside octant 7: x,y,z > 25850).
        let target = [12_000.0, 0.0, 10_000.0];
        let expected_file_target = [
            offset[0] + target[0] * c,
            offset[1] + target[0] * c,
            offset[2] + target[2],
        ];

        let (status, val) = post_zoom_plan(
            app.clone(),
            json!({
                "field": "nH",
                "max_depth": 4,
                "brick_size": 8,
                "vram_budget_mb": 128.0,
                "target_kpc": target,
                "steps": 6
            }),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{val}");
        assert_no_nan_or_inf(&val);
        let plan: SvoZoomPlanResponse = serde_json::from_value(val).unwrap();

        assert!(
            plan.domain_half_size_kpc >= 25_000.0,
            "TNG50-1 IGM box must have >= 25 Mpc half-extent, got {}",
            plan.domain_half_size_kpc
        );
        assert_eq!(plan.source_shard_count, 8);
        assert_eq!(plan.steps.len(), 6);
        assert!(
            plan.steps[0].plan.zoom_scale_kpc >= 25_000.0,
            "widest rung must start at Mpc IGM scale, got {}",
            plan.steps[0].plan.zoom_scale_kpc
        );
        assert!((plan.steps[5].plan.zoom_scale_kpc - 25.0).abs() < 1e-6);

        let wide_shards = plan.steps[0]
            .shards
            .as_ref()
            .expect("TNG50-1 wide rung must report shard selection");
        assert_eq!(wide_shards.total_shards, 8);
        assert_eq!(wide_shards.selected_shards.len(), 8);

        let deep_shards = plan.steps[5]
            .shards
            .as_ref()
            .expect("TNG50-1 galaxy rung must report shard selection");
        assert_eq!(deep_shards.selected_shards, vec![7]);
        assert_eq!(deep_shards.skipped_shards, 7);

        let deep_crop = plan.steps[5]
            .crop_request
            .as_ref()
            .expect("25 kpc galaxy rung on 51.7 Mpc IGM sample must emit crop_request");
        assert_eq!(deep_crop.path, source);
        for i in 0..3 {
            assert!(
                (deep_crop.center_kpc[i] - expected_file_target[i]).abs() < 1e-6,
                "crop center[{i}] mismatch: got {}, expected {}",
                deep_crop.center_kpc[i],
                expected_file_target[i]
            );
        }

        // Verify POST /api/volume/svo-bricks works at IGM scale in the loaded frame.
        let bricks_req = Request::builder()
            .method("POST")
            .uri("/api/volume/svo-bricks")
            .header("content-type", "application/json")
            .body(Body::from(
                json!({
                    "field": "nH",
                    "max_depth": 4,
                    "brick_size": 8,
                    "vram_budget_mb": 128.0,
                    "max_bricks_returned": 16,
                    "include_voxels_u8": false,
                    "camera": {
                        "position_kpc": [target[0], target[1], target[2] + 75_000.0],
                        "forward": [0.0, 0.0, -1.0],
                        "up": [0.0, 1.0, 0.0],
                        "fov_y_deg": 38.0,
                        "aspect": 1.333,
                        "near_kpc": 10.0,
                        "far_kpc": 200_000.0
                    }
                })
                .to_string(),
            ))
            .unwrap();
        let bricks_resp = app.oneshot(bricks_req).await.unwrap();
        assert_eq!(bricks_resp.status(), StatusCode::OK);
        let bricks_body = axum::body::to_bytes(bricks_resp.into_body(), 4 * 1024 * 1024)
            .await
            .unwrap();
        let bricks_json: serde_json::Value = serde_json::from_slice(&bricks_body).unwrap();
        assert!(bricks_json["domain_half_size_kpc"].as_f64().unwrap() >= 25_000.0);
        assert!(!bricks_json["bricks"].as_array().unwrap().is_empty());
    }

    #[tokio::test]
    async fn svo_cache_key_distinguishes_object_box_size_and_scale() {
        let app = build_router(test_state());

        // 1. First manifest for native-tng50-472 at 320 kpc (CGM) -> cache miss
        let req1 = Request::builder()
            .method("POST")
            .uri("/api/volume/svo-manifest")
            .header("content-type", "application/json")
            .body(Body::from(
                json!({
                    "object_id": "demo-native-tng50-472",
                    "scale": "CGM",
                    "suite": "TNG50-1",
                    "box_size_kpc": 320.0,
                    "field": "nH",
                    "max_depth": 3,
                    "brick_size": 8,
                    "slice_res": 32,
                    "compare_origin_pinned": false
                })
                .to_string(),
            ))
            .unwrap();
        let resp1 = app.clone().oneshot(req1).await.unwrap();
        assert_eq!(resp1.status(), StatusCode::OK);
        let m1: SvoManifestResponse = serde_json::from_slice(
            &resp1.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert!(!m1.cache_hit);

        // 2. Same object_id with larger box_size_kpc = 4000.0 and scale = "IGM" -> MUST NOT collide
        let req2 = Request::builder()
            .method("POST")
            .uri("/api/volume/svo-manifest")
            .header("content-type", "application/json")
            .body(Body::from(
                json!({
                    "object_id": "demo-native-tng50-472",
                    "scale": "IGM",
                    "suite": "TNG50-1",
                    "box_size_kpc": 4000.0,
                    "field": "nH",
                    "max_depth": 3,
                    "brick_size": 8,
                    "slice_res": 32,
                    "compare_origin_pinned": false
                })
                .to_string(),
            ))
            .unwrap();
        let resp2 = app.clone().oneshot(req2).await.unwrap();
        assert_eq!(resp2.status(), StatusCode::OK);
        let m2: SvoManifestResponse = serde_json::from_slice(
            &resp2.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert!(
            !m2.cache_hit,
            "different box_size_kpc/scale must not hit cached SVO for smaller box"
        );
        assert!(
            m2.domain_half_size_kpc > m1.domain_half_size_kpc * 2.0,
            "expected larger domain_half_size_kpc ({} vs {})",
            m2.domain_half_size_kpc,
            m1.domain_half_size_kpc
        );

        // 3. Zoom plan on the 4000 kpc object hits cache and reflects the 4000 kpc domain
        let (st_z, val_z) = post_zoom_plan(
            app.clone(),
            json!({
                "object_id": "demo-native-tng50-472",
                "scale": "IGM",
                "suite": "TNG50-1",
                "box_size_kpc": 4000.0,
                "field": "nH",
                "max_depth": 3,
                "brick_size": 8,
                "steps": 3
            }),
        )
        .await;
        assert_eq!(st_z, StatusCode::OK, "{val_z}");
        let zp: SvoZoomPlanResponse = serde_json::from_value(val_z).unwrap();
        assert!(zp.cache_hit);
        assert!((zp.domain_half_size_kpc - m2.domain_half_size_kpc).abs() < 1e-6);
    }

    #[tokio::test]
    async fn svo_bricks_reports_domain_and_omits_non_empty_voxels_when_unpacked() {
        let app = build_router(test_state());

        // include_voxels_u8: false -> non_empty_voxels omitted for non-empty bricks (not inflated to padded_dim^3)
        let req_meta = Request::builder()
            .method("POST")
            .uri("/api/volume/svo-bricks")
            .header("content-type", "application/json")
            .body(Body::from(
                json!({
                    "object_id": "demo-native-tng50-472",
                    "field": "nH",
                    "max_depth": 3,
                    "brick_size": 8,
                    "max_bricks_returned": 8,
                    "include_voxels_u8": false
                })
                .to_string(),
            ))
            .unwrap();
        let resp_meta = app.clone().oneshot(req_meta).await.unwrap();
        assert_eq!(resp_meta.status(), StatusCode::OK);
        let b_meta: SvoBricksResponse = serde_json::from_slice(
            &resp_meta.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert!(b_meta.domain_half_size_kpc > 0.0);
        assert!(b_meta.domain_center_kpc.iter().all(|v| v.is_finite()));
        assert!(!b_meta.bricks.is_empty());
        for b in &b_meta.bricks {
            assert!(b.quantized_u8.is_none());
            assert!(
                b.non_empty_voxels.is_none(),
                "unpacked brick should not report inflated padded_dim^3 as non_empty_voxels"
            );
        }

        // include_voxels_u8: true -> exact non_empty_voxels populated
        let req_vox = Request::builder()
            .method("POST")
            .uri("/api/volume/svo-bricks")
            .header("content-type", "application/json")
            .body(Body::from(
                json!({
                    "object_id": "demo-native-tng50-472",
                    "field": "nH",
                    "max_depth": 3,
                    "brick_size": 8,
                    "max_bricks_returned": 4,
                    "include_voxels_u8": true
                })
                .to_string(),
            ))
            .unwrap();
        let resp_vox = app.oneshot(req_vox).await.unwrap();
        assert_eq!(resp_vox.status(), StatusCode::OK);
        let b_vox: SvoBricksResponse = serde_json::from_slice(
            &resp_vox.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert!(!b_vox.bricks.is_empty());
        for b in &b_vox.bricks {
            assert!(b.quantized_u8.is_some());
            assert!(b.non_empty_voxels.is_some());
        }
    }

    #[tokio::test]
    async fn svo_endpoints_reject_unknown_and_stars_fields_with_400() {
        let app = build_router(test_state());

        for uri in [
            "/api/volume/svo-manifest",
            "/api/volume/svo-bricks",
            "/api/svo/benchmark",
        ] {
            for bad_field in ["not_a_real_field", "StarsGri"] {
                let req = Request::builder()
                    .method("POST")
                    .uri(uri)
                    .header("content-type", "application/json")
                    .body(Body::from(json!({ "field": bad_field }).to_string()))
                    .unwrap();
                let resp = app.clone().oneshot(req).await.unwrap();
                assert_eq!(
                    resp.status(),
                    StatusCode::BAD_REQUEST,
                    "expected 400 for {uri} with field={bad_field}"
                );
            }
        }
    }

    #[test]
    fn svo_validation_helpers_reject_non_finite_overflow_traversal_and_control_chars() {
        use super::*;

        assert!(validate_optional_identifier("object_id", None, 128).is_ok());
        assert!(validate_optional_identifier("object_id", Some("   "), 128).is_ok());
        assert!(validate_optional_identifier("object_id", Some("native-tng50-472"), 128).is_ok());
        for bad in [
            "../etc/passwd",
            "a/b",
            "a\\b",
            "a..b",
            "a|CGM",
            "bad\nid",
            "bad\0id",
        ] {
            assert!(
                validate_optional_identifier("object_id", Some(bad), 128).is_err(),
                "expected rejection for {bad:?}"
            );
        }
        let too_long = "x".repeat(129);
        assert!(validate_optional_identifier("object_id", Some(&too_long), 128).is_err());

        assert!(validate_box_size_kpc(None).is_ok());
        assert!(validate_box_size_kpc(Some(320.0)).is_ok());
        for bad in [0.0, -10.0, f64::NAN, f64::INFINITY, f64::NEG_INFINITY, 1.0e8] {
            assert!(
                validate_box_size_kpc(Some(bad)).is_err(),
                "expected rejection for box_size_kpc={bad}"
            );
        }

        assert_eq!(validate_finite_clamped("h_alpha", 0.01, 0.1, 4.0).unwrap(), 0.1);
        assert_eq!(validate_finite_clamped("h_alpha", 99.0, 0.1, 4.0).unwrap(), 4.0);
        for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            assert!(validate_finite_clamped("h_alpha", bad, 0.1, 4.0).is_err());
        }

        assert_eq!(validate_slice_axis(" X ").unwrap(), "x");
        assert_eq!(validate_slice_axis("y").unwrap(), "y");
        assert_eq!(validate_slice_axis("Z").unwrap(), "z");
        assert!(validate_slice_axis("w").is_err());
        assert!(validate_slice_axis("../z").is_err());

        assert!(validate_refinement_mode("origin_pinned").is_ok());
        assert!(validate_refinement_mode("bad\nmode").is_err());
        assert!(validate_refinement_mode(&"m".repeat(65)).is_err());

        let field_err = parse_svo_scalar_field(&"f".repeat(200), "SVO volume", "no stars")
            .unwrap_err();
        assert!(field_err.len() < 120, "oversize field must be truncated in error: {field_err}");
        assert!(field_err.ends_with("...'"));

        let mut cam = cgs_core::adaptive_svo::CameraFrustum::default();
        assert!(validate_camera_frustum(&cam).is_ok());
        cam.position_kpc = [f64::NAN, 0.0, 0.0];
        assert!(validate_camera_frustum(&cam).is_err());
        cam.position_kpc = [1.0e9, 0.0, 0.0];
        assert!(validate_camera_frustum(&cam).is_err());

        let mut cam = cgs_core::adaptive_svo::CameraFrustum {
            forward: [0.0, 0.0, 0.0],
            ..Default::default()
        };
        assert!(validate_camera_frustum(&cam).is_err());
        cam.forward = [1.0e200, 0.0, 0.0];
        assert!(validate_camera_frustum(&cam).is_err());

        let cam = cgs_core::adaptive_svo::CameraFrustum {
            up: [0.0, 0.0, 0.0],
            ..Default::default()
        };
        assert!(validate_camera_frustum(&cam).is_err());

        let mut cam = cgs_core::adaptive_svo::CameraFrustum {
            fov_y_deg: 0.0,
            ..Default::default()
        };
        assert!(validate_camera_frustum(&cam).is_err());
        cam.fov_y_deg = 180.0;
        assert!(validate_camera_frustum(&cam).is_err());
        cam.fov_y_deg = f64::NAN;
        assert!(validate_camera_frustum(&cam).is_err());

        let mut cam = cgs_core::adaptive_svo::CameraFrustum {
            aspect: 0.0,
            ..Default::default()
        };
        assert!(validate_camera_frustum(&cam).is_err());
        cam.aspect = f64::INFINITY;
        assert!(validate_camera_frustum(&cam).is_err());

        let mut cam = cgs_core::adaptive_svo::CameraFrustum {
            near_kpc: 0.0,
            ..Default::default()
        };
        assert!(validate_camera_frustum(&cam).is_err());
        cam.near_kpc = 500.0;
        cam.far_kpc = 500.0;
        assert!(validate_camera_frustum(&cam).is_err());
        cam.far_kpc = 1.0e10;
        assert!(validate_camera_frustum(&cam).is_err());

        assert!(validate_sightline_ray(None).is_ok());
        assert!(validate_sightline_ray(Some(cgs_core::adaptive_svo::SightlineRay {
            origin_kpc: [1.0e9, 0.0, 0.0],
            direction: [0.0, 0.0, 1.0],
        }))
        .is_err());
        assert!(validate_sightline_ray(Some(cgs_core::adaptive_svo::SightlineRay {
            origin_kpc: [0.0, 0.0, 0.0],
            direction: [0.0, 0.0, 0.0],
        }))
        .is_err());
        assert!(validate_sightline_ray(Some(cgs_core::adaptive_svo::SightlineRay {
            origin_kpc: [0.0, 0.0, 0.0],
            direction: [f64::INFINITY, 0.0, 0.0],
        }))
        .is_err());
    }

    #[tokio::test]
    async fn svo_manifest_and_bricks_reject_malformed_inputs_and_echo_request_budget() {
        let app = build_router(test_state().with_demo());

        let bad_manifest_cases = vec![
            json!({ "object_id": "../secret" }),
            json!({ "object_id": "a|IGM" }),
            json!({ "object_id": "bad\nid" }),
            json!({ "object_id": "x".repeat(129) }),
            json!({ "scale": "CGM|TNG" }),
            json!({ "suite": "TNG/50" }),
            json!({ "box_size_kpc": 0.0 }),
            json!({ "box_size_kpc": -50.0 }),
            json!({ "box_size_kpc": 1.0e20 }),
            json!({ "slice_axis": "w" }),
            json!({ "refinement_mode": "bad\rmode" }),
            json!({ "refinement_mode": "m".repeat(65) }),
            json!({ "field": "x".repeat(300) }),
        ];
        for body in bad_manifest_cases {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/volume/svo-manifest")
                        .header("content-type", "application/json")
                        .body(Body::from(body.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            let status = resp.status();
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            let val: Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(status, StatusCode::BAD_REQUEST, "body={body} resp={val}");
            let err = val["error"].as_str().unwrap();
            assert!(err.len() < 160, "error message must be bounded: {err}");
        }

        // Finite extremes clamp cleanly and cache hits echo the caller's vram_budget_mb.
        let resp1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/volume/svo-manifest")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "object_id": "demo-native-tng50-472",
                            "max_depth": 0,
                            "brick_size": 0,
                            "slice_res": 1,
                            "h_alpha": 0.0,
                            "grad_threshold": 99.0,
                            "vram_budget_mb": 1.0,
                            "sightline_boost": 0.0,
                            "compare_origin_pinned": false
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp1.status(), StatusCode::OK);
        let v1: Value = serde_json::from_slice(
            &resp1.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_no_nan_or_inf(&v1);
        let m1: SvoManifestResponse = serde_json::from_value(v1).unwrap();
        assert!(!m1.cache_hit);
        assert_eq!(m1.max_depth, 1);
        assert_eq!(m1.brick_size, 8);
        assert_eq!(m1.midplane_slice.resolution, 32);
        assert_eq!(m1.vram_budget_mb, 16.0);

        let resp2 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/volume/svo-manifest")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "object_id": "demo-native-tng50-472",
                            "max_depth": 0,
                            "brick_size": 0,
                            "slice_res": 9999,
                            "h_alpha": 0.0,
                            "grad_threshold": 99.0,
                            "vram_budget_mb": 512.0,
                            "compare_origin_pinned": false
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp2.status(), StatusCode::OK);
        let m2: SvoManifestResponse = serde_json::from_slice(
            &resp2.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert!(m2.cache_hit);
        assert_eq!(m2.midplane_slice.resolution, 160);
        assert_eq!(m2.vram_budget_mb, 512.0);

        // Malformed camera / sightline in svo-bricks -> 400
        let bad_bricks_cases = vec![
            json!({ "camera": { "position_kpc": [1.0e20, 0.0, 0.0] } }),
            json!({ "camera": { "forward": [0.0, 0.0, 0.0] } }),
            json!({ "camera": { "up": [0.0, 0.0, 0.0] } }),
            json!({ "camera": { "fov_y_deg": 0.0 } }),
            json!({ "camera": { "fov_y_deg": 180.0 } }),
            json!({ "camera": { "aspect": -1.0 } }),
            json!({ "camera": { "near_kpc": 0.0 } }),
            json!({ "camera": { "near_kpc": 100.0, "far_kpc": 50.0 } }),
            json!({ "camera": { "far_kpc": 1.0e20 } }),
            json!({ "sightline": { "origin_kpc": [1.0e20, 0.0, 0.0], "direction": [0.0, 0.0, 1.0] } }),
            json!({ "sightline": { "origin_kpc": [0.0, 0.0, 0.0], "direction": [0.0, 0.0, 0.0] } }),
        ];
        for body in bad_bricks_cases {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/volume/svo-bricks")
                        .header("content-type", "application/json")
                        .body(Body::from(body.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::BAD_REQUEST, "body={body}");
        }

        // Extreme brick count caps cleanly to 1..=64
        let resp_ok = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/volume/svo-bricks")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "max_depth": 255,
                            "brick_size": 9999,
                            "max_bricks_returned": 0
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_ok.status(), StatusCode::OK);
        let b_val: Value = serde_json::from_slice(
            &resp_ok.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_no_nan_or_inf(&b_val);
    }

    #[tokio::test]
    async fn svo_handlers_reject_nan_and_inf_parameters_directly_with_400() {
        use super::{
            svo_benchmark_handler, svo_bricks_handler, svo_manifest_handler, svo_zoom_plan_handler,
            SvoBenchmarkRequest, SvoBricksRequest, SvoManifestRequest, SvoZoomPlanRequest,
        };
        use axum::{extract::State, Json};

        let state = test_state();
        for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            let manifest_req = SvoManifestRequest {
                object_id: None,
                scale: None,
                suite: None,
                box_size_kpc: None,
                field: "nH".to_string(),
                refinement_mode: "simulation_driven".to_string(),
                compare_origin_pinned: false,
                max_depth: 3,
                brick_size: 8,
                h_alpha: bad,
                grad_threshold: 0.35,
                vram_budget_mb: 64.0,
                sightline_boost: 4.0,
                slice_axis: "z".to_string(),
                slice_res: 32,
            };
            assert_eq!(
                svo_manifest_handler(State(state.clone()), Json(manifest_req))
                    .await
                    .status(),
                StatusCode::BAD_REQUEST
            );

            let bricks_req = SvoBricksRequest {
                object_id: None,
                scale: None,
                suite: None,
                box_size_kpc: None,
                field: "nH".to_string(),
                refinement_mode: "simulation_driven".to_string(),
                max_depth: 3,
                brick_size: 8,
                h_alpha: 1.0,
                grad_threshold: 0.35,
                camera: Default::default(),
                sightline: None,
                vram_budget_mb: bad,
                sightline_boost: 4.0,
                max_bricks_returned: 4,
                include_voxels_u8: false,
            };
            assert_eq!(
                svo_bricks_handler(State(state.clone()), Json(bricks_req))
                    .await
                    .status(),
                StatusCode::BAD_REQUEST
            );

            let bench_req = SvoBenchmarkRequest {
                object_id: None,
                scale: None,
                suite: None,
                box_size_kpc: None,
                field: "nH".to_string(),
                max_depth: 3,
                brick_size: 8,
                brick_count: 2,
                ray_count: 4,
                h_alpha: 1.0,
                grad_threshold: bad,
            };
            assert_eq!(
                svo_benchmark_handler(State(state.clone()), Json(bench_req))
                    .await
                    .status(),
                StatusCode::BAD_REQUEST
            );

            let zoom_req = SvoZoomPlanRequest {
                object_id: None,
                scale: None,
                suite: None,
                box_size_kpc: None,
                field: "nH".to_string(),
                refinement_mode: "simulation_driven".to_string(),
                max_depth: 3,
                brick_size: 8,
                h_alpha: 1.0,
                grad_threshold: 0.35,
                vram_budget_mb: bad,
                target_kpc: None,
                zoom_scales_kpc: None,
                steps: 3,
            };
            assert_eq!(
                svo_zoom_plan_handler(State(state.clone()), Json(zoom_req))
                    .await
                    .status(),
                StatusCode::BAD_REQUEST
            );
        }

        // Also confirm benchmark and zoom-plan reject traversal identifiers & invalid box_size_kpc via HTTP.
        let app = build_router(state);
        for uri in ["/api/svo/benchmark", "/api/volume/svo-zoom-plan"] {
            for bad_body in [
                json!({ "object_id": "../bad" }),
                json!({ "box_size_kpc": -1.0 }),
                json!({ "box_size_kpc": 1.0e9 }),
            ] {
                let resp = app
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri(uri)
                            .header("content-type", "application/json")
                            .body(Body::from(bad_body.to_string()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(
                    resp.status(),
                    StatusCode::BAD_REQUEST,
                    "{uri} body={bad_body}"
                );
            }
        }
    }
}
