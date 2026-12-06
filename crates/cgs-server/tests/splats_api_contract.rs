//! Wave 96A & Wave 102C HTTP Contract Tests for Progressive `.cgs-splat` Prefix-Streaming
//! & Benchmark-Summary API (`GET /api/splats/status`, `GET /api/splats/prefix`,
//! `GET /api/splats/benchmark-summary`).

use axum::body::Body;
use axum::http::{Request, StatusCode};
use cgs_core::gaussian_splat::{
    encode_splat_pack_header, quat_from_axis_angle, read_splat_pack, write_splat_pack_to_bytes,
    AstroGaussianSplat, SplatPhase, SPLAT_PACK_HEADER_SIZE, SPLAT_PACK_MAGIC, SPLAT_RECORD_BYTES,
};
use cgs_server::splats_api::{
    LoadedSplatPackfilesSummary, SplatsBenchmarkSummaryResponse, SplatsStatusResponse,
    HEADER_SPLAT_FRACTION, HEADER_SPLAT_RETURNED, HEADER_SPLAT_START, HEADER_SPLAT_TOTAL,
    MAX_RANGE_RECORDS,
};
use cgs_server::{build_router, AppState};
use http_body_util::BodyExt;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use tower::ServiceExt;

struct TempDirGuard {
    path: PathBuf,
}

impl TempDirGuard {
    fn new(prefix: &str) -> Self {
        static SEQ: AtomicU64 = AtomicU64::new(0);
        let id = SEQ.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "halosight-{prefix}-{}-{id}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).expect("create temp test dir");
        Self { path }
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

fn router_with_splat_dir(base: &Path, splat_dir: Option<PathBuf>) -> axum::Router {
    let state = AppState::new(base.join("no-ui"), base.join("cache")).with_splat_dir_opt(splat_dir);
    build_router(state)
}

fn sample_splats(count: usize) -> Vec<AstroGaussianSplat> {
    (0..count)
        .map(|i| {
            let f = i as f32;
            AstroGaussianSplat {
                position_kpc: [f * 0.5 - 10.0, (f * 0.3).sin() * 5.0, (f * 0.2).cos() * 2.0],
                scale_kpc: [1.5 + (i % 4) as f32 * 0.3, 0.7, 0.4],
                quat: quat_from_axis_angle([0.2, 0.8, -0.5], 0.1 * i as f64),
                weight: 1.0e5 * (count - i) as f64,
                temperature_k: 1.0e4 + f * 500.0,
                metallicity_zsun: 0.3 + (i % 5) as f32 * 0.1,
                opacity_kappa: if i % 7 == 0 { 0.2 } else { 0.0 },
                phase: match i % 4 {
                    0 => SplatPhase::Filament,
                    1 => SplatPhase::Gas,
                    2 => SplatPhase::Star,
                    _ => SplatPhase::Dust,
                },
            }
        })
        .collect()
}

#[tokio::test]
async fn test_splats_status_unconfigured_missing_and_populated() {
    let tmp = TempDirGuard::new("splats-status");

    // 1. Unconfigured (None)
    let app_none = router_with_splat_dir(tmp.path(), None);
    let resp = app_none
        .oneshot(
            Request::builder()
                .uri("/api/splats/status")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let body = resp.into_body().collect().await.unwrap().to_bytes();
    let parsed: SplatsStatusResponse = serde_json::from_slice(&body).unwrap();
    assert!(!parsed.splat_dir_configured);
    assert!(!parsed.splat_dir_exists);
    assert!(!parsed.ready);
    assert_eq!(parsed.file_count, 0);

    // 2. Non-existent directory
    let missing = tmp.path().join("does-not-exist");
    let app_missing = router_with_splat_dir(tmp.path(), Some(missing.clone()));
    let resp = app_missing
        .oneshot(
            Request::builder()
                .uri("/api/splats/status")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let body = resp.into_body().collect().await.unwrap().to_bytes();
    let body_str = String::from_utf8_lossy(&body);
    assert!(
        !body_str.contains(missing.to_string_lossy().as_ref()),
        "raw local filesystem path must NEVER be exposed in /api/splats/status JSON: {body_str}"
    );
    let parsed: SplatsStatusResponse = serde_json::from_slice(&body).unwrap();
    assert!(parsed.splat_dir_configured);
    assert!(!parsed.splat_dir_exists);
    assert!(!parsed.ready);

    // 3. Populated directory with valid pack, corrupt pack, unrelated file, and symlink
    let splat_dir = tmp.path().join("splats");
    std::fs::create_dir_all(&splat_dir).unwrap();
    let splats = sample_splats(25);
    let bytes = write_splat_pack_to_bytes(&splats).unwrap();
    let pack_path = splat_dir.join("tng50_halo.cgs-splat");
    std::fs::write(&pack_path, &bytes).unwrap();
    std::fs::write(splat_dir.join("corrupt.cgs-splat"), b"not-a-valid-pack").unwrap();
    std::fs::write(splat_dir.join("README.txt"), b"ignore me").unwrap();

    #[cfg(unix)]
    {
        let outside = tmp.path().join("outside.cgs-splat");
        std::fs::write(&outside, &bytes).unwrap();
        std::os::unix::fs::symlink(&outside, splat_dir.join("symlink_escape.cgs-splat")).unwrap();
    }

    let app = router_with_splat_dir(tmp.path(), Some(splat_dir));
    let resp = app
        .oneshot(
            Request::builder()
                .uri("/api/splats/status")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let body = resp.into_body().collect().await.unwrap().to_bytes();
    let st: SplatsStatusResponse = serde_json::from_slice(&body).unwrap();
    assert!(st.splat_dir_exists);
    assert!(st.ready);
    // Symlink must be skipped by O_NOFOLLOW; README.txt ignored -> 2 files (corrupt + valid)
    assert_eq!(st.file_count, 2);
    assert_eq!(st.total_splats, 25);
    let valid_entry = st
        .files
        .iter()
        .find(|f| f.filename == "tng50_halo.cgs-splat")
        .expect("valid splat pack listed");
    assert!(valid_entry.valid);
    assert_eq!(valid_entry.splat_count, 25);
    assert_eq!(valid_entry.size_bytes, bytes.len() as u64);

    let corrupt_entry = st
        .files
        .iter()
        .find(|f| f.filename == "corrupt.cgs-splat")
        .expect("corrupt splat pack listed");
    assert!(!corrupt_entry.valid);
    assert!(corrupt_entry.error.is_some());
}

#[tokio::test]
async fn test_splats_prefix_streaming_10_50_100_percent() {
    let tmp = TempDirGuard::new("splats-prefix");
    let splat_dir = tmp.path().join("splats");
    std::fs::create_dir_all(&splat_dir).unwrap();

    let total_n = 50usize;
    let raw_splats = sample_splats(total_n);
    let full_bytes = write_splat_pack_to_bytes(&raw_splats).unwrap();
    let (_full_hdr, canonical_sorted) = read_splat_pack(&mut Cursor::new(&full_bytes)).unwrap();

    let pack_path = splat_dir.join("fire2_m12i.cgs-splat");
    std::fs::write(&pack_path, &full_bytes).unwrap();

    let app = router_with_splat_dir(tmp.path(), Some(splat_dir));

    for (frac_str, expected_count) in [("0.10", 5usize), ("0.50", 25usize), ("1.0", 50usize)] {
        let uri = format!("/api/splats/prefix?pack=fire2_m12i.cgs-splat&fraction={frac_str}");
        let resp = app
            .clone()
            .oneshot(Request::builder().uri(&uri).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK, "failed for fraction={frac_str}");

        let hdr_total = resp
            .headers()
            .get(HEADER_SPLAT_TOTAL)
            .and_then(|v| v.to_str().ok())
            .unwrap();
        let hdr_returned = resp
            .headers()
            .get(HEADER_SPLAT_RETURNED)
            .and_then(|v| v.to_str().ok())
            .unwrap();
        let hdr_frac = resp
            .headers()
            .get(HEADER_SPLAT_FRACTION)
            .and_then(|v| v.to_str().ok())
            .unwrap();
        assert_eq!(hdr_total, "50");
        assert_eq!(hdr_returned, expected_count.to_string());
        let parsed_frac: f64 = hdr_frac.parse().unwrap();
        let req_frac: f64 = frac_str.parse().unwrap();
        assert!((parsed_frac - req_frac).abs() < 1.0e-5);

        let body = resp.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(
            body.len(),
            SPLAT_PACK_HEADER_SIZE + expected_count * SPLAT_RECORD_BYTES as usize
        );
        assert_eq!(&body[0..8], &SPLAT_PACK_MAGIC);

        // Must decode cleanly as a CRC32-valid CGSSPLT1 pack matching exact top-k splats
        // AND recomputed summary metadata (total_weight & bounding_radius_kpc).
        let (decoded_hdr, decoded_splats) =
            read_splat_pack(&mut Cursor::new(&body)).expect("valid CGSSPLT1 prefix stream");
        assert_eq!(decoded_hdr.splat_count as usize, expected_count);
        assert_eq!(decoded_splats.len(), expected_count);
        assert_eq!(&decoded_splats[..], &canonical_sorted[..expected_count]);

        let expected_prefix_weight: f64 = canonical_sorted[..expected_count]
            .iter()
            .map(|s| s.weight)
            .sum();
        let expected_prefix_radius: f64 = canonical_sorted[..expected_count]
            .iter()
            .fold(0.0_f64, |acc, s| {
                let r = ((s.position_kpc[0] as f64).powi(2)
                    + (s.position_kpc[1] as f64).powi(2)
                    + (s.position_kpc[2] as f64).powi(2))
                .sqrt();
                let max_s = (s.scale_kpc[0] as f64)
                    .max(s.scale_kpc[1] as f64)
                    .max(s.scale_kpc[2] as f64);
                acc.max(r + 3.0 * max_s)
            });
        assert!(
            (decoded_hdr.total_weight - expected_prefix_weight).abs()
                <= 1.0e-9 * expected_prefix_weight.max(1.0),
            "fraction={frac_str}: header total_weight {} != prefix sum {}",
            decoded_hdr.total_weight,
            expected_prefix_weight
        );
        assert!(
            (decoded_hdr.bounding_radius_kpc as f64 - expected_prefix_radius).abs() <= 1.0e-4,
            "fraction={frac_str}: header bounding_radius_kpc {} != prefix radius {}",
            decoded_hdr.bounding_radius_kpc,
            expected_prefix_radius
        );
    }
}

#[tokio::test]
async fn test_splats_status_and_prefix_reject_truncated_crc_corrupt_and_header_bomb_packs() {
    let tmp = TempDirGuard::new("splats-integrity");
    let splat_dir = tmp.path().join("splats");
    std::fs::create_dir_all(&splat_dir).unwrap();

    let valid_bytes = write_splat_pack_to_bytes(&sample_splats(10)).unwrap();

    // 1. Valid 40-byte header with truncated payload
    let truncated = &valid_bytes[..SPLAT_PACK_HEADER_SIZE + SPLAT_RECORD_BYTES as usize * 3];
    std::fs::write(splat_dir.join("truncated.cgs-splat"), truncated).unwrap();

    // 2. Valid 40-byte header + exact length but flipped payload byte (CRC mismatch)
    let mut crc_bad = valid_bytes.clone();
    let last_idx = crc_bad.len() - 1;
    crc_bad[last_idx] ^= 0xFF;
    std::fs::write(splat_dir.join("crc_bad.cgs-splat"), &crc_bad).unwrap();

    // 3. Header-only bomb declaring 50,000,000 splats (would allocate ~3.2 GB without length check)
    let bomb_hdr = encode_splat_pack_header(50_000_000, 0x1234_5678, 1.0e12, 100.0).unwrap();
    std::fs::write(splat_dir.join("header_bomb.cgs-splat"), bomb_hdr).unwrap();

    let app = router_with_splat_dir(tmp.path(), Some(splat_dir));

    // /api/splats/status must mark all three invalid and report ready == false
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/splats/status")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let body = resp.into_body().collect().await.unwrap().to_bytes();
    let st: SplatsStatusResponse = serde_json::from_slice(&body).unwrap();
    assert!(!st.ready, "corrupt/truncated packs must not mark status ready");
    assert_eq!(st.file_count, 3);
    assert_eq!(st.total_splats, 0);
    for entry in &st.files {
        assert!(!entry.valid, "{} must be marked invalid", entry.filename);
        assert!(entry.error.is_some());
    }

    // /api/splats/prefix must reject all three cleanly without OOM
    for pack in ["truncated.cgs-splat", "crc_bad.cgs-splat", "header_bomb.cgs-splat"] {
        let uri = format!("/api/splats/prefix?pack={pack}&fraction=1.0");
        let resp = app
            .clone()
            .oneshot(Request::builder().uri(&uri).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(
            resp.status(),
            StatusCode::INTERNAL_SERVER_ERROR,
            "expected 500 for corrupt/truncated pack {pack}"
        );
    }
}

#[tokio::test]
async fn test_splats_prefix_rejects_path_traversal_symlinks_and_bad_fraction() {
    let tmp = TempDirGuard::new("splats-security");
    let splat_dir = tmp.path().join("splats");
    std::fs::create_dir_all(&splat_dir).unwrap();

    let outside_pack = tmp.path().join("secret.cgs-splat");
    let bytes = write_splat_pack_to_bytes(&sample_splats(10)).unwrap();
    std::fs::write(&outside_pack, &bytes).unwrap();
    std::fs::write(splat_dir.join("valid.cgs-splat"), &bytes).unwrap();

    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(&outside_pack, splat_dir.join("escape.cgs-splat")).unwrap();
    }

    let app = router_with_splat_dir(tmp.path(), Some(splat_dir));

    // Path traversal & invalid extension attempts -> HTTP 400
    for bad_uri in [
        "/api/splats/prefix?pack=../secret.cgs-splat&fraction=0.5",
        "/api/splats/prefix?pack=..%2Fsecret.cgs-splat&fraction=0.5",
        "/api/splats/prefix?pack=sub/valid.cgs-splat&fraction=0.5",
        "/api/splats/prefix?pack=valid.txt&fraction=0.5",
        "/api/splats/prefix?pack=.cgs-splat&fraction=0.5",
        "/api/splats/prefix?pack=valid.cgs-splat&fraction=0.01",
        "/api/splats/prefix?pack=valid.cgs-splat&fraction=1.25",
        "/api/splats/prefix?pack=valid.cgs-splat&fraction=-0.1",
    ] {
        let resp = app
            .clone()
            .oneshot(Request::builder().uri(bad_uri).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(
            resp.status(),
            StatusCode::BAD_REQUEST,
            "expected 400 for {bad_uri}"
        );
    }

    // Symlink inside CGS_SPLAT_DIR -> HTTP 400 (O_NOFOLLOW)
    #[cfg(unix)]
    {
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/splats/prefix?pack=escape.cgs-splat&fraction=0.5")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    }

    // Non-existent valid filename -> HTTP 404
    let resp = app
        .oneshot(
            Request::builder()
                .uri("/api/splats/prefix?pack=missing.cgs-splat&fraction=0.5")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn test_splats_prefix_bounded_concurrency_semaphore() {
    let tmp = TempDirGuard::new("splats-sem");
    let splat_dir = tmp.path().join("splats");
    std::fs::create_dir_all(&splat_dir).unwrap();
    let bytes = write_splat_pack_to_bytes(&sample_splats(12)).unwrap();
    std::fs::write(splat_dir.join("sem.cgs-splat"), &bytes).unwrap();

    let state = AppState::new(tmp.path().join("no-ui"), tmp.path().join("cache"))
        .with_splat_dir(splat_dir)
        .with_splats_stream_concurrency(1);
    let sem = state.splats_stream_sem.clone();
    let app = build_router(state);

    // Hold the only permit: request must wait until permit is released.
    let permit = sem.clone().acquire_owned().await.unwrap();
    let handle = tokio::spawn(async move {
        app.oneshot(
            Request::builder()
                .uri("/api/splats/prefix?pack=sem.cgs-splat&fraction=0.25")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap()
    });

    tokio::time::sleep(std::time::Duration::from_millis(30)).await;
    assert!(!handle.is_finished(), "request should wait on bounded semaphore");
    drop(permit);

    let resp = handle.await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(
        resp.headers()
            .get(HEADER_SPLAT_RETURNED)
            .and_then(|v| v.to_str().ok()),
        Some("3")
    );
}

#[tokio::test]
async fn test_f03_splats_status_semaphore_cache_and_no_path_leak() {
    let tmp = TempDirGuard::new("splats-status-f03");
    let splat_dir = tmp.path().join("secret-local-splats");
    std::fs::create_dir_all(&splat_dir).unwrap();
    let bytes = write_splat_pack_to_bytes(&sample_splats(8)).unwrap();
    std::fs::write(splat_dir.join("cached.cgs-splat"), &bytes).unwrap();

    let state = AppState::new(tmp.path().join("no-ui"), tmp.path().join("cache"))
        .with_splat_dir(splat_dir.clone())
        .with_splats_stream_concurrency(1);
    let sem = state.splats_stream_sem.clone();
    let cache = state.splats_status_cache.clone();
    let app = build_router(state);

    // 1. Bounded concurrency: holding the only permit must block /api/splats/status.
    let permit = sem.clone().acquire_owned().await.unwrap();
    let app_for_task = app.clone();
    let handle = tokio::spawn(async move {
        app_for_task
            .oneshot(
                Request::builder()
                    .uri("/api/splats/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap()
    });
    tokio::time::sleep(std::time::Duration::from_millis(30)).await;
    assert!(!handle.is_finished(), "status handler should wait on bounded semaphore");
    drop(permit);

    let resp = handle.await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let body = resp.into_body().collect().await.unwrap().to_bytes();
    let body_str = String::from_utf8_lossy(&body);
    assert!(
        !body_str.contains("secret-local-splats") && !body_str.contains(splat_dir.to_string_lossy().as_ref()),
        "raw local CGS_SPLAT_DIR path leaked in /api/splats/status JSON: {body_str}"
    );
    let parsed: SplatsStatusResponse = serde_json::from_slice(&body).unwrap();
    assert!(parsed.splat_dir_configured);
    assert!(parsed.splat_dir_exists);
    assert!(parsed.ready);
    assert_eq!(parsed.file_count, 1);
    assert_eq!(cache.len(), 1, "first status scan should populate metadata cache");

    // 2. Second request hits the metadata cache without growing it.
    let resp2 = app
        .oneshot(
            Request::builder()
                .uri("/api/splats/status")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp2.status(), StatusCode::OK);
    let body2 = resp2.into_body().collect().await.unwrap().to_bytes();
    let parsed2: SplatsStatusResponse = serde_json::from_slice(&body2).unwrap();
    assert_eq!(parsed2, parsed);
    assert_eq!(cache.len(), 1);
}

#[tokio::test]
async fn test_splats_benchmark_summary_contract_and_cached_packfile_index() {
    let tmp = TempDirGuard::new("splats-bench-summary");
    let splat_dir = tmp.path().join("splats");
    std::fs::create_dir_all(&splat_dir).unwrap();

    let small_bytes = write_splat_pack_to_bytes(&sample_splats(12)).unwrap();
    let large_bytes = write_splat_pack_to_bytes(&sample_splats(40)).unwrap();
    std::fs::write(splat_dir.join("small.cgs-splat"), &small_bytes).unwrap();
    std::fs::write(splat_dir.join("large.cgs-splat"), &large_bytes).unwrap();
    std::fs::write(splat_dir.join("corrupt.cgs-splat"), b"not-a-valid-pack").unwrap();

    let app = router_with_splat_dir(tmp.path(), Some(splat_dir.clone()));

    // 1. Before any /api/splats/status scan, benchmark-summary must NOT touch disk
    //    on the request path, returning zero indexed packs with all contract metadata.
    let resp_before = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/splats/benchmark-summary")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp_before.status(), StatusCode::OK);
    let body_before = resp_before.into_body().collect().await.unwrap().to_bytes();
    let parsed_before: SplatsBenchmarkSummaryResponse =
        serde_json::from_slice(&body_before).unwrap();
    assert_eq!(parsed_before.format, "CGSSPLT1");
    assert!(parsed_before.training_free);
    assert_eq!(parsed_before.moment_conservation_orders, vec![0, 1, 2]);
    assert_eq!(parsed_before.scientific_scope, "3d_2d_rendering_only");
    assert!(parsed_before.spectroscopy_1d_native_only);
    assert_eq!(
        parsed_before.supported_backends,
        vec![
            "webgpu_compute_ewa".to_string(),
            "webgl2_instanced_fallback".to_string(),
        ]
    );
    assert_eq!(
        parsed_before.loaded_packfiles,
        LoadedSplatPackfilesSummary {
            count: 0,
            total_bytes: 0,
            max_splats: 0,
        }
    );

    // 2. Triggering /api/splats/status populates the in-memory packfile summary cache.
    let status_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/splats/status")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(status_resp.status(), StatusCode::OK);

    // 3. Subsequent /api/splats/benchmark-summary reflects valid packs only (ignores corrupt).
    let resp_after = app
        .oneshot(
            Request::builder()
                .uri("/api/splats/benchmark-summary")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp_after.status(), StatusCode::OK);
    let body_after = resp_after.into_body().collect().await.unwrap().to_bytes();
    let parsed_after: SplatsBenchmarkSummaryResponse =
        serde_json::from_slice(&body_after).unwrap();
    assert_eq!(
        parsed_after.loaded_packfiles,
        LoadedSplatPackfilesSummary {
            count: 2,
            total_bytes: (small_bytes.len() + large_bytes.len()) as u64,
            max_splats: 40,
        }
    );
}

async fn get_range(app: &axum::Router, uri: &str) -> (StatusCode, axum::http::HeaderMap, Vec<u8>) {
    let resp = app
        .clone()
        .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
        .await
        .unwrap();
    let status = resp.status();
    let headers = resp.headers().clone();
    let body = resp.into_body().collect().await.unwrap().to_bytes().to_vec();
    (status, headers, body)
}

#[tokio::test]
async fn test_splats_range_slices_rebuild_the_full_pack_byte_for_byte() {
    let tmp = TempDirGuard::new("splats-range");
    let splat_dir = tmp.path().join("splats");
    std::fs::create_dir_all(&splat_dir).unwrap();
    let total = 23usize;
    let full_bytes = write_splat_pack_to_bytes(&sample_splats(total)).unwrap();
    std::fs::write(splat_dir.join("halo.cgs-splat"), &full_bytes).unwrap();
    let app = router_with_splat_dir(tmp.path(), Some(splat_dir));
    let base = "/api/splats/range?pack=halo.cgs-splat";
    let rec = SPLAT_RECORD_BYTES as usize;

    // count=0: verbatim header only, which tells a client the pack size.
    let (status, headers, body) = get_range(&app, &format!("{base}&start=0&count=0")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, full_bytes[..SPLAT_PACK_HEADER_SIZE]);
    assert_eq!(headers.get(HEADER_SPLAT_TOTAL).unwrap(), "23");
    assert_eq!(headers.get(HEADER_SPLAT_RETURNED).unwrap(), "0");

    // Uneven slices, with the last one overshooting the tail, concatenate to the file.
    let mut rebuilt = full_bytes[..SPLAT_PACK_HEADER_SIZE].to_vec();
    for (start, count, returned) in [(0usize, 1usize, 1usize), (1, 7, 7), (8, 10, 10), (18, 100, 5)] {
        let uri = format!("{base}&start={start}&count={count}");
        let (status, headers, body) = get_range(&app, &uri).await;
        assert_eq!(status, StatusCode::OK, "{uri}");
        assert_eq!(headers.get(HEADER_SPLAT_START).unwrap(), start.to_string().as_str());
        assert_eq!(headers.get(HEADER_SPLAT_RETURNED).unwrap(), returned.to_string().as_str());
        assert_eq!(headers.get(HEADER_SPLAT_TOTAL).unwrap(), "23");
        assert_eq!(body[..SPLAT_PACK_HEADER_SIZE], full_bytes[..SPLAT_PACK_HEADER_SIZE]);
        assert_eq!(body.len(), SPLAT_PACK_HEADER_SIZE + returned * rec);
        assert_eq!(
            body[SPLAT_PACK_HEADER_SIZE..],
            full_bytes[SPLAT_PACK_HEADER_SIZE + start * rec..SPLAT_PACK_HEADER_SIZE + (start + returned) * rec]
        );
        rebuilt.extend_from_slice(&body[SPLAT_PACK_HEADER_SIZE..]);
    }
    assert_eq!(rebuilt, full_bytes);
    // The stitched buffer passes the header's payload CRC32 check.
    let (hdr, splats) = read_splat_pack(&mut Cursor::new(&rebuilt)).expect("rebuilt pack decodes");
    assert_eq!((hdr.splat_count as usize, splats.len()), (total, total));

    // start == total is an empty tail; start > total and malformed queries are rejected.
    let (status, _, body) = get_range(&app, &format!("{base}&start=23&count=4")).await;
    assert_eq!((status, body.len()), (StatusCode::OK, SPLAT_PACK_HEADER_SIZE));
    for query in ["start=24&count=1", "start=-1&count=1", "start=0", "count=1", "start=0&count=x"] {
        let (status, _, _) = get_range(&app, &format!("{base}&{query}")).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{query}");
    }
    for uri in [
        "/api/splats/range?pack=../halo.cgs-splat&start=0&count=1",
        "/api/splats/range?pack=halo.txt&start=0&count=1",
    ] {
        let (status, _, _) = get_range(&app, uri).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{uri}");
    }
    let (status, _, _) =
        get_range(&app, "/api/splats/range?pack=missing.cgs-splat&start=0&count=1").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn test_splats_range_enforces_the_response_cap_where_prefix_returns_413() {
    let tmp = TempDirGuard::new("splats-range-cap");
    let splat_dir = tmp.path().join("splats");
    std::fs::create_dir_all(&splat_dir).unwrap();
    // Sparse pack one record past the per-response cap: a valid header and declared length.
    let n = MAX_RANGE_RECORDS as u32 + 1;
    let path = splat_dir.join("big.cgs-splat");
    std::fs::write(&path, encode_splat_pack_header(n, 0, 1.0, 1.0).unwrap()).unwrap();
    std::fs::OpenOptions::new()
        .write(true)
        .open(&path)
        .unwrap()
        .set_len(SPLAT_PACK_HEADER_SIZE as u64 + u64::from(n) * u64::from(SPLAT_RECORD_BYTES))
        .unwrap();
    let app = router_with_splat_dir(tmp.path(), Some(splat_dir));

    let (status, _, _) = get_range(&app, "/api/splats/prefix?pack=big.cgs-splat&fraction=1.0").await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    let over = format!("/api/splats/range?pack=big.cgs-splat&start=0&count={n}");
    let (status, _, _) = get_range(&app, &over).await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
}

#[tokio::test]
async fn test_splats_status_discovers_pack_behind_more_than_256_non_splat_files() {
    let tmp = TempDirGuard::new("splats-status-clutter");
    let splat_dir = tmp.path().join("splats");
    std::fs::create_dir_all(&splat_dir).unwrap();

    // Populate >256 unrelated non-.cgs-splat files before writing the real pack.
    for i in 0..300usize {
        std::fs::write(splat_dir.join(format!("unrelated_{i:04}.txt")), b"noise").unwrap();
    }
    let pack_bytes = write_splat_pack_to_bytes(&sample_splats(6)).unwrap();
    std::fs::write(splat_dir.join("zzz_hidden.cgs-splat"), &pack_bytes).unwrap();

    let app = router_with_splat_dir(tmp.path(), Some(splat_dir));
    let resp = app
        .oneshot(
            Request::builder()
                .uri("/api/splats/status")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let body = resp.into_body().collect().await.unwrap().to_bytes();
    let parsed: SplatsStatusResponse = serde_json::from_slice(&body).unwrap();
    assert!(parsed.ready, "pack behind >256 non-splat files must be discovered");
    assert_eq!(parsed.file_count, 1);
    assert_eq!(parsed.total_splats, 6);
    assert_eq!(parsed.files[0].filename, "zzz_hidden.cgs-splat");
    assert!(parsed.files[0].valid);
}

#[tokio::test]
async fn test_splats_status_invalidates_cache_on_same_size_inode_replacement() {
    let tmp = TempDirGuard::new("splats-cache-inode");
    let splat_dir = tmp.path().join("splats");
    std::fs::create_dir_all(&splat_dir).unwrap();

    let pack_a = write_splat_pack_to_bytes(&[AstroGaussianSplat::isotropic(
        [1.0, 0.0, 0.0],
        0.5,
        100.0,
        1.0e4,
        0.3,
        0.0,
        SplatPhase::Gas,
    )])
    .unwrap();
    let pack_b = write_splat_pack_to_bytes(&[AstroGaussianSplat::isotropic(
        [9.0, 0.0, 0.0],
        0.5,
        9999.0,
        2.0e4,
        0.5,
        0.0,
        SplatPhase::Gas,
    )])
    .unwrap();
    assert_eq!(pack_a.len(), pack_b.len(), "test requires identical file sizes");

    let target_path = splat_dir.join("swap.cgs-splat");
    std::fs::write(&target_path, &pack_a).unwrap();

    let app = router_with_splat_dir(tmp.path(), Some(splat_dir.clone()));

    // First status call populates SplatStatusCache for pack_a.
    let resp1 = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/splats/status")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp1.status(), StatusCode::OK);
    let body1 = resp1.into_body().collect().await.unwrap().to_bytes();
    let st1: SplatsStatusResponse = serde_json::from_slice(&body1).unwrap();
    assert_eq!(st1.file_count, 1);
    assert!((st1.files[0].total_weight - 100.0).abs() < 1e-6);

    // Atomically replace with a different inode of identical size (within the same mtime tick).
    let staged_path = splat_dir.join(".swap.tmp");
    std::fs::write(&staged_path, &pack_b).unwrap();
    std::fs::rename(&staged_path, &target_path).unwrap();

    let resp2 = app
        .oneshot(
            Request::builder()
                .uri("/api/splats/status")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp2.status(), StatusCode::OK);
    let body2 = resp2.into_body().collect().await.unwrap().to_bytes();
    let st2: SplatsStatusResponse = serde_json::from_slice(&body2).unwrap();
    assert_eq!(st2.file_count, 1);
    assert!(
        (st2.files[0].total_weight - 9999.0).abs() < 1e-6,
        "cache must invalidate on same-size atomic inode replacement, got {}",
        st2.files[0].total_weight
    );
}

#[tokio::test]
async fn test_splats_zero_splat_pack_status_prefix_and_range() {
    let tmp = TempDirGuard::new("splats-zero-pack");
    let splat_dir = tmp.path().join("splats");
    std::fs::create_dir_all(&splat_dir).unwrap();

    let empty_bytes = write_splat_pack_to_bytes(&[]).unwrap();
    assert_eq!(empty_bytes.len(), SPLAT_PACK_HEADER_SIZE);
    std::fs::write(splat_dir.join("empty.cgs-splat"), &empty_bytes).unwrap();

    let app = router_with_splat_dir(tmp.path(), Some(splat_dir));

    // 1. /api/splats/status sees valid 0-splat pack (ready: false since splat_count == 0)
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/splats/status")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let body = resp.into_body().collect().await.unwrap().to_bytes();
    let st: SplatsStatusResponse = serde_json::from_slice(&body).unwrap();
    assert_eq!(st.file_count, 1);
    assert_eq!(st.total_splats, 0);
    assert!(!st.ready);
    assert!(st.files[0].valid);
    assert_eq!(st.files[0].splat_count, 0);

    // 2. /api/splats/prefix returns the 40-byte header with 0 records
    let (status, headers, body) =
        get_range(&app, "/api/splats/prefix?pack=empty.cgs-splat&fraction=1.0").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body.len(), SPLAT_PACK_HEADER_SIZE);
    assert_eq!(headers.get(HEADER_SPLAT_TOTAL).unwrap(), "0");
    assert_eq!(headers.get(HEADER_SPLAT_RETURNED).unwrap(), "0");
    let (hdr, splats) = read_splat_pack(&mut Cursor::new(&body)).unwrap();
    assert_eq!(hdr.splat_count, 0);
    assert!(splats.is_empty());

    // 3. /api/splats/range start=0&count=0 and start=0&count=10 both return 40-byte header
    for uri in [
        "/api/splats/range?pack=empty.cgs-splat&start=0&count=0",
        "/api/splats/range?pack=empty.cgs-splat&start=0&count=10",
    ] {
        let (status, headers, body) = get_range(&app, uri).await;
        assert_eq!(status, StatusCode::OK, "{uri}");
        assert_eq!(body, empty_bytes);
        assert_eq!(headers.get(HEADER_SPLAT_TOTAL).unwrap(), "0");
        assert_eq!(headers.get(HEADER_SPLAT_RETURNED).unwrap(), "0");
    }
}
