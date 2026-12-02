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
use serde_json::json;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

const SVO_CACHE_MAX_ENTRIES: usize = 8;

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
    pub non_empty_voxels: usize,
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
) -> Arc<crate::LoadedSnapshot> {
    if let Some(oid) = object_id.map(str::trim).filter(|s| !s.is_empty()) {
        state
            .get_or_build_object_snapshot_async(oid, scale, suite, box_size_kpc)
            .await
    } else if let Some(existing) = state.loaded.read().ok().and_then(|g| g.clone()) {
        existing
    } else {
        state
            .get_or_build_object_snapshot_async(
                "native-tng50-472",
                Some("CGM"),
                Some("TNG50-1"),
                Some(320.0),
            )
            .await
    }
}

fn make_svo_cache_key(
    source: &str,
    snap_ver: u64,
    cfg: &AdaptiveSvoConfig,
) -> String {
    format!(
        "{source}|v{snap_ver}|{}|{}|d{}|b{}|g{:.3}|a{:.3}",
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
    cfg: AdaptiveSvoConfig,
) -> Result<(Arc<AdaptiveSvo>, bool), String> {
    let snap_ver = state
        .snapshot_version
        .load(std::sync::atomic::Ordering::Relaxed);
    let key = make_svo_cache_key(&loaded.source, snap_ver, &cfg);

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
    let Some(field) = VolumeField::from_name(&req.field) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": format!("Unknown SVO volume field '{}'", req.field) })),
        )
            .into_response();
    };
    if matches!(field, VolumeField::StarsGri) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "SVO adaptive octree expects a scalar gas field (e.g., nH, T, Z, Pth, K, EM, Mach, OVI)" })),
        )
            .into_response();
    }

    let mode = RefinementMode::from_str_loose(&req.refinement_mode);
    let cfg = AdaptiveSvoConfig {
        field,
        refinement_mode: mode,
        max_depth: req.max_depth.clamp(1, 5),
        brick_size: if req.brick_size <= 8 { 8 } else { 16 },
        h_alpha: req.h_alpha.clamp(0.1, 4.0),
        grad_threshold: req.grad_threshold.clamp(0.05, 3.0),
        vram_budget_mb: req.vram_budget_mb.clamp(16.0, 2048.0),
        sightline_boost: req.sightline_boost.clamp(1.0, 20.0),
        ..Default::default()
    };

    let loaded = resolve_svo_snapshot(
        &state,
        req.object_id.as_deref(),
        req.scale.as_deref(),
        req.suite.as_deref(),
        req.box_size_kpc,
    )
    .await;

    let (svo, cache_hit) = match get_or_build_svo(&state, Arc::clone(&loaded), cfg.clone()).await {
        Ok(pair) => pair,
        Err(msg) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": msg })),
            )
                .into_response();
        }
    };

    // Optionally build/fetch the Origin-Pinned baseline on the same snapshot for direct comparison
    let origin_svo = if req.compare_origin_pinned {
        let mut base_cfg = cfg.clone();
        base_cfg.refinement_mode = RefinementMode::OriginPinned;
        get_or_build_svo(&state, Arc::clone(&loaded), base_cfg)
            .await
            .ok()
            .map(|(s, _)| s)
    } else {
        None
    };

    let slice_axis = req.slice_axis.clone();
    let slice_res = req.slice_res.clamp(32, 160);
    let svo_for_slice = Arc::clone(&svo);
    let origin_for_slice = origin_svo.clone();

    let computed = tokio::task::spawn_blocking(move || {
        let midplane_slice = svo_for_slice.render_midplane_slice(&slice_axis, slice_res);
        let wireframe_bricks = svo_for_slice.wireframe_bricks_3d(220);

        let origin_pinned_baseline = origin_for_slice.map(|base| {
            let base_slice = base.render_midplane_slice(&slice_axis, 32);
            // Measure off-center resolution advantage at the primary off-center hotspot
            let off_spot = svo_for_slice
                .hotspots
                .iter()
                .find(|h| h.is_off_center)
                .or_else(|| svo_for_slice.hotspots.first());

            let (r_kpc, adapt_dx, base_dx, gain) = if let Some(h) = off_spot {
                let base_leaf = base.find_leaf_at(h.center_kpc);
                let b_dx = base_leaf
                    .map(|n| n.voxel_size_kpc)
                    .unwrap_or(base.domain_half_size_kpc / 8.0);
                let a_dx = h.voxel_size_kpc.max(1e-6);
                (h.radius_kpc, a_dx, b_dx, (b_dx / a_dx).max(1.0))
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
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": format!("SVO slice generation failed: {e}") })),
            )
                .into_response();
        }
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
        vram_budget_mb: svo.config.vram_budget_mb,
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

    (StatusCode::OK, Json(resp)).into_response()
}

/// `POST /api/volume/svo-bricks` — Stream frustum-culled, priority-ordered ghost-apron bricks.
pub async fn svo_bricks_handler(
    State(state): State<AppState>,
    Json(req): Json<SvoBricksRequest>,
) -> Response {
    let t0 = Instant::now();
    let Some(field) = VolumeField::from_name(&req.field) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": format!("Unknown SVO volume field '{}'", req.field) })),
        )
            .into_response();
    };
    if matches!(field, VolumeField::StarsGri) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "SVO brick streaming requires a scalar gas field" })),
        )
            .into_response();
    }

    let mode = RefinementMode::from_str_loose(&req.refinement_mode);
    let vram_budget_mb = req.vram_budget_mb.clamp(0.05, 2048.0);
    let sightline_boost = req.sightline_boost.clamp(1.0, 20.0);
    let cfg = AdaptiveSvoConfig {
        field,
        refinement_mode: mode,
        max_depth: req.max_depth.clamp(1, 5),
        brick_size: if req.brick_size <= 8 { 8 } else { 16 },
        h_alpha: req.h_alpha.clamp(0.1, 4.0),
        grad_threshold: req.grad_threshold.clamp(0.05, 3.0),
        vram_budget_mb,
        sightline_boost,
        ..Default::default()
    };

    let loaded = resolve_svo_snapshot(
        &state,
        req.object_id.as_deref(),
        req.scale.as_deref(),
        req.suite.as_deref(),
        req.box_size_kpc,
    )
    .await;

    let (svo, _) = match get_or_build_svo(&state, Arc::clone(&loaded), cfg).await {
        Ok(pair) => pair,
        Err(msg) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": msg })),
            )
                .into_response();
        }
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
        let total_padded = padded_dim * padded_dim * padded_dim;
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
                        non_empty_voxels: packed.non_empty_voxels,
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
                    non_empty_voxels: if node.empty { 0 } else { total_padded },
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
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": format!("SVO brick streaming task failed: {e}") })),
            )
                .into_response();
        }
    };

    let resp = SvoBricksResponse {
        source_label: loaded.snapshot.meta.name.clone(),
        field: field.canonical_name(),
        refinement_mode: svo.config.refinement_mode.as_str().to_string(),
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

    (StatusCode::OK, Json(resp)).into_response()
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
    let Some(field) = VolumeField::from_name(&req.field) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": format!("Unknown SVO benchmark field '{}'", req.field) })),
        )
            .into_response();
    };
    if matches!(field, VolumeField::StarsGri) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "SVO benchmark requires a scalar gas field (e.g., nH, T, Z, OVI)" })),
        )
            .into_response();
    }

    let loaded = resolve_svo_snapshot(
        &state,
        req.object_id.as_deref(),
        req.scale.as_deref(),
        req.suite.as_deref(),
        req.box_size_kpc,
    )
    .await;

    let cfg = SvoBenchmarkConfig {
        field,
        max_depth: req.max_depth.clamp(1, 5),
        brick_size: if req.brick_size <= 8 { 8 } else { 16 },
        brick_count: req.brick_count.clamp(1, 32),
        ray_count: req.ray_count.clamp(4, 64),
        h_alpha: req.h_alpha.clamp(0.1, 4.0),
        grad_threshold: req.grad_threshold.clamp(0.05, 3.0),
    };

    let result =
        tokio::task::spawn_blocking(move || run_svo_benchmark(&loaded.snapshot, cfg)).await;
    match result {
        Ok(report) => (StatusCode::OK, Json(report)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": format!("SVO benchmark task failed: {e}") })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::{SvoBricksResponse, SvoManifestResponse};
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
                            "object_id": "native-tng50-472",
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
                            "object_id": "native-tng50-472",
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
                            "object_id": "native-tng50-472",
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
        let app = build_router(test_state());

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
}
