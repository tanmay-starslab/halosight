//! Wave 49B: High-Performance Engine Telemetry, Micro-Benchmark & Streaming HDF5 Planner API.
//!
//! Endpoints:
//! - `GET  /api/perf/telemetry` — Live process RSS (from `/proc/self/status` on Linux, graceful
//!   fallback elsewhere), Rayon thread pool count, active snapshot cells & RAM footprint,
//!   in-memory & disk cache hit/eviction statistics, memory breakdown, and rolling per-family
//!   p50/p95/max endpoint latencies.
//! - `POST /api/perf/benchmark` — Bounded pure-Rust micro-benchmark suite (`n_cells <= 100_000`)
//!   executed inside `tokio::task::spawn_blocking`.
//! - `POST /api/perf/hdf5-plan` — Pure-Rust streaming partial-chunk HDF5 plan & RAM budget
//!   estimator for local paths, active snapshots, or canonical multi-GB simulation presets.

use crate::AppState;
use axum::{
    extract::{Request, State},
    http::StatusCode,
    middleware::Next,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::perf_accel::{
    clamp_benchmark_cells, inspect_hdf5_streaming_plan, rayon_thread_count, run_engine_benchmark,
    EndpointFamilyLatency, StreamingPlanRequest,
};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::time::Instant;

/// Lightweight Axum middleware recording rolling request latencies per API family.
pub async fn latency_tracking_middleware(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> Response {
    let path = req.uri().path().to_string();
    let should_track = path.starts_with("/api/")
        && path != "/api/perf/telemetry"
        && path != "/api/telemetry";
    if !should_track {
        return next.run(req).await;
    }
    let t0 = Instant::now();
    let resp = next.run(req).await;
    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
    state.latency_tracker.record_path(&path, elapsed_ms);
    resp
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ActiveSnapshotPerf {
    pub loaded: bool,
    pub name: String,
    pub source: String,
    pub num_cells: usize,
    pub star_particles: usize,
    pub has_bfield: bool,
    pub gas_buffers_mb: f64,
    pub spatial_index_mb: f64,
    pub estimated_ram_mb: f64,
    pub kdtree_build_ms: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CacheBucketPerf {
    pub name: String,
    pub entries: u64,
    pub used_mb: f64,
    pub max_mb: Option<f64>,
    pub hits: u64,
    pub misses: u64,
    pub evictions: u64,
    pub hit_rate_pct: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MemoryBreakdownPerf {
    pub snapshot_gas_mb: f64,
    pub spatial_index_mb: f64,
    pub object_cache_mb: f64,
    pub local_viz_cache_mb: f64,
    pub runtime_other_mb: f64,
    pub total_rss_mb: f64,
    pub peak_rss_mb: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PerfTelemetryResponse {
    pub process_rss_mb: f64,
    pub process_peak_rss_mb: Option<f64>,
    pub rss_source: String,
    pub rayon_threads: usize,
    pub cpu_cores: usize,
    pub uptime_sec: u64,
    pub engine_version: String,
    pub active_snapshot: ActiveSnapshotPerf,
    pub caches: Vec<CacheBucketPerf>,
    pub memory_breakdown: MemoryBreakdownPerf,
    pub total_tracked_requests: u64,
    pub total_raycasts: u64,
    pub total_voxelizations: u64,
    pub last_raycast_ms: Option<f64>,
    pub last_voigt_ms: Option<f64>,
    pub last_voxelize_ms: Option<f64>,
    pub endpoint_latencies: Vec<EndpointFamilyLatency>,
}

/// Read `(VmRSS_mb, VmHWM_mb)` from `/proc/self/status` on Linux.
#[cfg(target_os = "linux")]
fn read_proc_self_status_rss() -> Option<(f64, Option<f64>)> {
    let text = std::fs::read_to_string("/proc/self/status").ok()?;
    let mut rss_kb: Option<u64> = None;
    let mut hwm_kb: Option<u64> = None;
    for line in text.lines() {
        if let Some(rest) = line.strip_prefix("VmRSS:") {
            if let Some(tok) = rest.split_whitespace().next() {
                rss_kb = tok.parse::<u64>().ok();
            }
        } else if let Some(rest) = line.strip_prefix("VmHWM:") {
            if let Some(tok) = rest.split_whitespace().next() {
                hwm_kb = tok.parse::<u64>().ok();
            }
        }
        if rss_kb.is_some() && hwm_kb.is_some() {
            break;
        }
    }
    let rss_mb = (rss_kb? as f64) / 1024.0;
    let hwm_mb = hwm_kb.map(|k| (k as f64) / 1024.0);
    Some((rss_mb, hwm_mb))
}

fn sample_process_rss() -> (f64, Option<f64>, &'static str) {
    #[cfg(target_os = "linux")]
    if let Some((rss_mb, hwm_mb)) = read_proc_self_status_rss() {
        return (round2(rss_mb), hwm_mb.map(round2), "/proc/self/status");
    }
    let mut sys = sysinfo::System::new();
    if let Ok(pid) = sysinfo::get_current_pid() {
        sys.refresh_processes(sysinfo::ProcessesToUpdate::Some(&[pid]), true);
        if let Some(proc_info) = sys.process(pid) {
            let rss_mb = (proc_info.memory() as f64) / (1024.0 * 1024.0);
            return (round2(rss_mb), None, "sysinfo");
        }
    }
    (0.0, None, "unavailable")
}

#[inline]
fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

#[inline]
fn hit_rate_pct(hits: u64, misses: u64) -> f64 {
    let total = hits.saturating_add(misses);
    if total == 0 {
        0.0
    } else {
        round2(((hits as f64) / (total as f64)) * 100.0)
    }
}

/// `GET /api/perf/telemetry`
pub async fn perf_telemetry_handler(State(state): State<AppState>) -> Json<PerfTelemetryResponse> {
    let derived_cache = std::sync::Arc::clone(&state.derived_cache);
    let snap_cache = state.snap_cache.clone();
    let ((process_rss_mb, process_peak_rss_mb, rss_source), derived, snap_stats) =
        tokio::task::spawn_blocking(move || {
            (
                sample_process_rss(),
                derived_cache.stats(),
                snap_cache.as_ref().map(|sc| sc.stats()),
            )
        })
        .await
        .unwrap_or_else(|_| {
            (
                (0.0, None, "unavailable"),
                cgs_core::derived_cache::DerivedCacheStats::default(),
                None,
            )
        });
    let rayon_threads = rayon_thread_count();
    let cpu_cores = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(1);

    let active_snapshot = match state.loaded.read() {
        Ok(guard) => match guard.as_ref() {
            Some(loaded) => {
                let n = loaded.snapshot.len();
                let stars = loaded.snapshot.stars.as_ref().map_or(0, |s| s.len());
                let has_bfield = loaded.snapshot.has_bfield();
                let gas_bytes_per_cell = 48usize + if has_bfield { 12 } else { 0 };
                let gas_bytes = n.saturating_mul(gas_bytes_per_cell) + stars.saturating_mul(28);
                let idx_bytes = n.saturating_mul(64);
                let gas_mb = (gas_bytes as f64) / (1024.0 * 1024.0);
                let idx_mb = (idx_bytes as f64) / (1024.0 * 1024.0);
                ActiveSnapshotPerf {
                    loaded: true,
                    name: loaded.snapshot.meta.name.clone(),
                    source: loaded.source.clone(),
                    num_cells: n,
                    star_particles: stars,
                    has_bfield,
                    gas_buffers_mb: round2(gas_mb),
                    spatial_index_mb: round2(idx_mb),
                    estimated_ram_mb: round2(gas_mb + idx_mb),
                    kdtree_build_ms: Some(round2(loaded.index.build_ms)),
                }
            }
            None => ActiveSnapshotPerf {
                loaded: false,
                name: "Atlas Proxy Standby".into(),
                source: "hosted-ssd-proxy".into(),
                num_cells: 0,
                star_particles: 0,
                has_bfield: false,
                gas_buffers_mb: 0.0,
                spatial_index_mb: 0.0,
                estimated_ram_mb: 0.0,
                kdtree_build_ms: None,
            },
        },
        Err(_) => ActiveSnapshotPerf {
            loaded: false,
            name: "Unavailable".into(),
            source: "lock-error".into(),
            num_cells: 0,
            star_particles: 0,
            has_bfield: false,
            gas_buffers_mb: 0.0,
            spatial_index_mb: 0.0,
            estimated_ram_mb: 0.0,
            kdtree_build_ms: None,
        },
    };

    let counters = &state.counters;

    let (obj_entries, obj_bytes, obj_max_bytes) = state
        .object_cache
        .read()
        .map(|g| (g.len() as u64, g.total_bytes() as u64, g.max_bytes() as u64))
        .unwrap_or((0, 0, 0));
    let (viz_entries, viz_bytes, viz_max_bytes) = state
        .local_viz_cache
        .read()
        .map(|g| (g.len() as u64, g.total_bytes() as u64, g.max_bytes() as u64))
        .unwrap_or((0, 0, 0));

    let obj_hits = counters.object_cache_hits.load(Ordering::Relaxed);
    let obj_misses = counters.object_cache_misses.load(Ordering::Relaxed);
    let obj_evict = counters.object_cache_evictions.load(Ordering::Relaxed);

    let viz_hits = counters.local_viz_hits.load(Ordering::Relaxed);
    let viz_misses = counters.local_viz_misses.load(Ordering::Relaxed);
    let viz_evict = counters.local_viz_evictions.load(Ordering::Relaxed);

    let disk_hits = counters.disk_cache_hits.load(Ordering::Relaxed);
    let disk_misses = counters.disk_cache_misses.load(Ordering::Relaxed);

    let obj_mb = (obj_bytes as f64) / (1024.0 * 1024.0);
    let viz_mb = (viz_bytes as f64) / (1024.0 * 1024.0);
    let derived_mb = (derived.total_bytes as f64) / (1024.0 * 1024.0);

    let (atlas_files, atlas_mb) = state
        .telemetry_cache
        .read()
        .ok()
        .and_then(|g| g.map(|c| (c.cache_files, c.cache_mb)))
        .unwrap_or((0, 0.0));

    let caches = vec![
        CacheBucketPerf {
            name: "Snapshot Object LRU".into(),
            entries: obj_entries,
            used_mb: round2(obj_mb),
            max_mb: Some(round2((obj_max_bytes as f64) / (1024.0 * 1024.0))),
            hits: obj_hits,
            misses: obj_misses,
            evictions: obj_evict,
            hit_rate_pct: hit_rate_pct(obj_hits, obj_misses),
        },
        CacheBucketPerf {
            name: "3D Volume & Tile Cache".into(),
            entries: viz_entries,
            used_mb: round2(viz_mb),
            max_mb: Some(round2((viz_max_bytes as f64) / (1024.0 * 1024.0))),
            hits: viz_hits,
            misses: viz_misses,
            evictions: viz_evict,
            hit_rate_pct: hit_rate_pct(viz_hits, viz_misses),
        },
        CacheBucketPerf {
            name: "Derived Disk LRU".into(),
            entries: derived.entry_count,
            used_mb: round2(derived_mb),
            max_mb: Some(round2(
                (state.derived_cache.max_bytes() as f64) / (1024.0 * 1024.0),
            )),
            hits: derived.hits,
            misses: derived.misses,
            evictions: derived.evictions,
            hit_rate_pct: hit_rate_pct(derived.hits, derived.misses),
        },
        CacheBucketPerf {
            name: "Atlas SSD Proxy Cache".into(),
            entries: atlas_files,
            used_mb: round2(atlas_mb),
            max_mb: Some(round2((state.cache.max_bytes() as f64) / (1024.0 * 1024.0))),
            hits: disk_hits,
            misses: disk_misses,
            evictions: state.cache.evictions(),
            hit_rate_pct: hit_rate_pct(disk_hits, disk_misses),
        },
        {
            let snap = snap_stats.unwrap_or_default();
            let snap_used_mb = (snap.total_bytes as f64) / (1024.0 * 1024.0);
            let snap_max_mb = state
                .snap_cache
                .as_ref()
                .map_or(0.0, |sc| (sc.max_bytes() as f64) / (1024.0 * 1024.0));
            CacheBucketPerf {
                name: "HDF5 Bridge Snapshot Cache".into(),
                entries: snap.entry_count,
                used_mb: round2(snap_used_mb),
                max_mb: Some(round2(snap_max_mb)),
                hits: snap.hits,
                misses: snap.misses,
                evictions: snap.evictions,
                hit_rate_pct: hit_rate_pct(snap.hits, snap.misses),
            }
        },
    ];

    let accounted_mb =
        active_snapshot.gas_buffers_mb + active_snapshot.spatial_index_mb + obj_mb + viz_mb;
    let runtime_other_mb = (process_rss_mb - accounted_mb).max(0.0);

    let memory_breakdown = MemoryBreakdownPerf {
        snapshot_gas_mb: active_snapshot.gas_buffers_mb,
        spatial_index_mb: active_snapshot.spatial_index_mb,
        object_cache_mb: round2(obj_mb),
        local_viz_cache_mb: round2(viz_mb),
        runtime_other_mb: round2(runtime_other_mb),
        total_rss_mb: process_rss_mb,
        peak_rss_mb: process_peak_rss_mb,
    };

    let endpoint_latencies = state.latency_tracker.snapshot();
    let total_tracked_requests = state.latency_tracker.total_requests();

    Json(PerfTelemetryResponse {
        process_rss_mb,
        process_peak_rss_mb,
        rss_source: rss_source.to_string(),
        rayon_threads,
        cpu_cores,
        uptime_sec: state.started_at.elapsed().as_secs(),
        engine_version: cgs_core::ENGINE_VERSION.to_string(),
        active_snapshot,
        caches,
        memory_breakdown,
        total_tracked_requests,
        total_raycasts: counters.total_raycasts.load(Ordering::Relaxed),
        total_voxelizations: counters.total_voxelizations.load(Ordering::Relaxed),
        last_raycast_ms: counters.last_raycast_ms(),
        last_voigt_ms: counters.last_voigt_ms(),
        last_voxelize_ms: counters.last_voxelize_ms(),
        endpoint_latencies,
    })
}

/// Optional JSON request payload for `POST /api/perf/benchmark`.
#[derive(Debug, Default, Deserialize)]
pub struct PerfBenchmarkRequest {
    #[serde(default = "default_benchmark_cells")]
    pub n_cells: usize,
}

fn default_benchmark_cells() -> usize {
    16_384
}

/// `POST /api/perf/benchmark`
pub async fn perf_benchmark_handler(
    payload: Option<Json<PerfBenchmarkRequest>>,
) -> Response {
    let requested = payload.map_or_else(default_benchmark_cells, |Json(r)| r.n_cells);
    let safe_cells = clamp_benchmark_cells(requested);

    let res = tokio::task::spawn_blocking(move || run_engine_benchmark(safe_cells)).await;
    match res {
        Ok(report) => Json(report).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Benchmark task failed: {e}") })),
        )
            .into_response(),
    }
}

fn validate_plan_path(raw: &str, allowed_roots: &[PathBuf]) -> Result<PathBuf, String> {
    crate::security::validate_confined_local_path(raw, allowed_roots, true)
}

/// `POST /api/perf/hdf5-plan`
pub async fn perf_hdf5_plan_handler(
    State(state): State<AppState>,
    payload: Option<Json<StreamingPlanRequest>>,
) -> Response {
    let mut req = payload.map_or_else(StreamingPlanRequest::default, |Json(r)| r);

    if let Some(p) = req
        .path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
    {
        let allowed_roots = crate::security::allowed_data_roots(Some(state.cache.root()), false);
        match tokio::task::spawn_blocking(move || validate_plan_path(&p, &allowed_roots)).await {
            Ok(Ok(canonical)) => {
                req.path = Some(canonical.to_string_lossy().into_owned());
            }
            Ok(Err(msg)) => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({ "error": msg })),
                )
                    .into_response();
            }
            Err(e) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(serde_json::json!({ "error": format!("Path validation worker failed: {e}") })),
                )
                    .into_response();
            }
        }
    }

    let active_info = state.loaded.read().ok().and_then(|g| {
        g.as_ref()
            .map(|l| (l.snapshot.meta.name.clone(), l.snapshot.len()))
    });

    let res =
        tokio::task::spawn_blocking(move || inspect_hdf5_streaming_plan(&req, active_info)).await;
    match res {
        Ok(plan) => Json(plan).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("HDF5 streaming plan failed: {e}") })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use crate::{build_router, AppState};
    use axum::body::Body;
    use axum::http::{header, Request, StatusCode};
    use cgs_core::perf_accel::{clamp_benchmark_cells, MAX_BENCHMARK_CELLS, MIN_BENCHMARK_CELLS};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn test_router() -> axum::Router {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w49b-perf-test"),
        );
        build_router(state)
    }

    #[test]
    fn benchmark_cells_clamp_enforces_safety_bounds() {
        assert_eq!(clamp_benchmark_cells(0), MIN_BENCHMARK_CELLS);
        assert_eq!(clamp_benchmark_cells(16_384), 16_384);
        assert_eq!(clamp_benchmark_cells(999_999), MAX_BENCHMARK_CELLS);
    }

    #[tokio::test]
    async fn test_api_perf_telemetry_tracks_live_requests() {
        let app = test_router();

        // Hit real endpoints so middleware records rolling latencies
        for uri in ["/api/health", "/api/ions", "/api/catalogs"] {
            let resp = app
                .clone()
                .oneshot(Request::builder().method("GET").uri(uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
        }

        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/perf/telemetry")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);

        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();

        assert!(json["rayon_threads"].as_u64().unwrap() >= 1);
        assert!(json["cpu_cores"].as_u64().unwrap() >= 1);
        assert!(json["process_rss_mb"].is_number());
        assert!(json["total_tracked_requests"].as_u64().unwrap() >= 3);
        assert_eq!(json["endpoint_latencies"].as_array().unwrap().len(), 6);
        assert_eq!(json["caches"].as_array().unwrap().len(), 5);
        assert!(json["memory_breakdown"]["total_rss_mb"].is_number());
    }

    #[tokio::test]
    async fn test_api_perf_benchmark_and_hdf5_plan() {
        let app = test_router();

        // 1. POST /api/perf/benchmark
        let bench_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/perf/benchmark")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"n_cells": 8192}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bench_resp.status(), StatusCode::OK);
        let bench_bytes = bench_resp.into_body().collect().await.unwrap().to_bytes();
        let bench: serde_json::Value = serde_json::from_slice(&bench_bytes).unwrap();
        assert_eq!(bench["n_cells"].as_u64().unwrap(), 8192);
        assert_eq!(bench["stages"].as_array().unwrap().len(), 5);
        assert!(bench["verification_passed"].as_bool().unwrap());
        assert_eq!(bench["missed_ray_cells"].as_u64().unwrap(), 0);
        assert!(bench["max_projection_rel_diff"].as_f64().unwrap() < 1e-5);
        assert!(bench["geometric_speedup_x"].as_f64().unwrap() > 0.0);

        // 2. POST /api/perf/hdf5-plan (preset)
        let plan_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/perf/hdf5-plan")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        r#"{"preset":"fire2-m12i","ram_budget_mb":1024,"subbox_fraction":0.15}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(plan_resp.status(), StatusCode::OK);
        let plan_bytes = plan_resp.into_body().collect().await.unwrap().to_bytes();
        let plan: serde_json::Value = serde_json::from_slice(&plan_bytes).unwrap();
        assert_eq!(plan["shard_count"].as_u64().unwrap(), 8);
        assert!(plan["ram_savings_pct"].as_f64().unwrap() > 50.0);
        assert!(plan["streaming_peak_ram_mb"].as_f64().unwrap() < plan["full_load_ram_mb"].as_f64().unwrap());

        // 3. Reject parent-dir path traversal
        let bad_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/perf/hdf5-plan")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"path":"/tmp/../etc/passwd"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);
    }

    #[test]
    fn validate_plan_path_confines_to_allowed_roots_and_blocks_dash_and_symlink() {
        let base = crate::test_temp::unique_test_dir("cgs-w72e-perf-confinement");
        let allowed = base.join("allowed");
        let outside = base.join("outside");
        std::fs::create_dir_all(&allowed).unwrap();
        std::fs::create_dir_all(&outside).unwrap();

        let inside_file = allowed.join("snap.hdf5");
        let outside_file = outside.join("secret.hdf5");
        let dash_file = allowed.join("-snap.hdf5");
        std::fs::write(&inside_file, b"test").unwrap();
        std::fs::write(&outside_file, b"secret").unwrap();
        std::fs::write(&dash_file, b"dash").unwrap();

        let roots = vec![std::fs::canonicalize(&allowed).unwrap()];
        assert!(super::validate_plan_path(inside_file.to_str().unwrap(), &roots).is_ok());

        let out_err = super::validate_plan_path(outside_file.to_str().unwrap(), &roots)
            .expect_err("outside-root file must be rejected");
        assert!(out_err.contains("outside allowed data roots"), "got: {out_err}");
        assert!(!out_err.contains("outside/"), "must redact host path: {out_err}");

        let dash_err = super::validate_plan_path(dash_file.to_str().unwrap(), &roots)
            .expect_err("leading-dash filename must be rejected");
        assert!(dash_err.contains("'-'"), "got: {dash_err}");

        #[cfg(unix)]
        {
            let link = allowed.join("escape.hdf5");
            std::os::unix::fs::symlink(&outside_file, &link).unwrap();
            let link_err = super::validate_plan_path(link.to_str().unwrap(), &roots)
                .expect_err("escaping symlink must be rejected");
            assert!(link_err.contains("outside allowed data roots"), "got: {link_err}");
        }

        let _ = std::fs::remove_dir_all(&base);
    }
}
