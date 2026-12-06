//! Wave 86B HTTP integration tests for `/api/packfile/status` and `/api/packfile/entry`.

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use cgs_core::packfile::{
    crc32_ieee, CompressionCodec, PackDtype, PackKey, PackfileHeader, PackfileWriter,
    COARSE_PREVIEW_DIM, PACKFILE_HEADER_SIZE, PACKFILE_MAGIC, PACKFILE_VERSION,
};
use cgs_server::packfile_api::{
    packfile_object_id, PackfileStatusResponse, HEADER_PACK_DIMS, HEADER_PACK_DTYPE,
    HEADER_PACK_LOOKUP_US, HTTP_PACKFILE_LIMITS,
};
use cgs_server::{build_router, AppState};
use http_body_util::BodyExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use tower::ServiceExt;

static TEST_DIR_SEQ: AtomicU64 = AtomicU64::new(0);

struct TempDirGuard {
    path: PathBuf,
}

impl TempDirGuard {
    fn new(label: &str) -> Self {
        let seq = TEST_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let pid = std::process::id();
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let path = std::env::temp_dir().join(format!("cgs-w86b-{label}-{pid}-{seq}-{nanos}"));
        std::fs::create_dir_all(&path).expect("create temp dir");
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

fn router_with_pack_dir(base: &Path, pack_dir: Option<PathBuf>) -> axum::Router {
    let state = AppState::new(base.join("no-ui"), base.join("cache")).with_pack_dir_opt(pack_dir);
    build_router(state)
}

async fn get_bytes(
    app: &axum::Router,
    uri: &str,
) -> (StatusCode, axum::http::HeaderMap, Vec<u8>) {
    let req = Request::builder()
        .method("GET")
        .uri(uri)
        .body(Body::empty())
        .unwrap();
    let resp = app.clone().oneshot(req).await.unwrap();
    let status = resp.status();
    let headers = resp.headers().clone();
    let bytes = resp.into_body().collect().await.unwrap().to_bytes().to_vec();
    (status, headers, bytes)
}

#[tokio::test]
async fn packfile_status_when_unconfigured_or_missing_dir_reports_not_ready() {
    let tmp = TempDirGuard::new("status-empty");

    // 1. Unconfigured (None)
    let app_none = router_with_pack_dir(tmp.path(), None);
    let (status, headers, body) = get_bytes(&app_none, "/api/packfile/status").await;
    assert_eq!(status, StatusCode::OK);
    assert!(headers
        .get(header::CONTENT_TYPE)
        .unwrap()
        .to_str()
        .unwrap()
        .starts_with("application/json"));
    let parsed: PackfileStatusResponse = serde_json::from_slice(&body).unwrap();
    assert!(!parsed.pack_dir_configured);
    assert!(!parsed.pack_dir_exists);
    assert!(parsed.files.is_empty());
    assert_eq!(parsed.file_count, 0);
    assert_eq!(parsed.total_entries, 0);
    assert_eq!(parsed.total_size_bytes, 0);
    assert!(!parsed.offline_ready);

    // 2. Configured to a non-existent path
    let missing = tmp.path().join("does-not-exist");
    let app_missing = router_with_pack_dir(tmp.path(), Some(missing.clone()));
    let (status, _, body) = get_bytes(&app_missing, "/api/packfile/status").await;
    assert_eq!(status, StatusCode::OK);
    let parsed: PackfileStatusResponse = serde_json::from_slice(&body).unwrap();
    assert!(parsed.pack_dir_configured);
    assert!(!parsed.pack_dir_exists);
    let raw_json = String::from_utf8_lossy(&body);
    assert!(
        !raw_json.contains(missing.to_string_lossy().as_ref()),
        "packfile status must not leak raw CGS_PACK_DIR host path: {raw_json}"
    );
    assert!(!parsed.offline_ready);
}

#[tokio::test]
async fn packfile_status_and_roundtrip_entry_fetch_64_cubed_u8_and_f32() {
    let tmp = TempDirGuard::new("roundtrip");
    let pack_dir = tmp.path().join("packs");
    std::fs::create_dir_all(&pack_dir).unwrap();

    let n_voxels = (COARSE_PREVIEW_DIM as usize).pow(3);
    assert_eq!(n_voxels, 262_144);

    // Deterministic 64^3 u8 volume (zlib compressed)
    let u8_voxels: Vec<u8> = (0..n_voxels)
        .map(|i| ((i.wrapping_mul(37) ^ (i >> 6)) & 0xFF) as u8)
        .collect();

    // Deterministic 64^3 f32 volume (uncompressed)
    let f32_voxels: Vec<f32> = (0..n_voxels)
        .map(|i| ((i % 1024) as f32) * 0.125 - 42.5)
        .collect();
    let mut expected_f32_bytes = Vec::with_capacity(n_voxels * 4);
    for &v in &f32_voxels {
        expected_f32_bytes.extend_from_slice(&v.to_le_bytes());
    }

    let pack_path = pack_dir.join("tng50-preview.cgs-pack");
    {
        let mut writer = PackfileWriter::create(&pack_path).unwrap();
        let obj_id = packfile_object_id("TNG50-1", "099");
        writer
            .write_coarse_preview_u8(&obj_id, "density", &u8_voxels, CompressionCodec::Zlib)
            .unwrap();
        writer
            .write_coarse_preview_f32(&obj_id, "temperature", &f32_voxels, CompressionCodec::None)
            .unwrap();
        writer.finish().unwrap();
    }

    // Also place a non-packfile file to verify it is ignored by /api/packfile/status
    std::fs::write(pack_dir.join("README.txt"), b"ignore me").unwrap();

    let expected_pack_size = std::fs::metadata(&pack_path).unwrap().len();
    let app = router_with_pack_dir(tmp.path(), Some(pack_dir));

    // 1. Status endpoint
    let (status, _, body) = get_bytes(&app, "/api/packfile/status").await;
    assert_eq!(status, StatusCode::OK);
    let st: PackfileStatusResponse = serde_json::from_slice(&body).unwrap();
    assert!(st.pack_dir_exists);
    assert!(st.offline_ready);
    assert_eq!(st.file_count, 1);
    assert_eq!(st.total_entries, 2);
    assert_eq!(st.total_size_bytes, expected_pack_size);
    assert_eq!(st.files[0].filename, "tng50-preview.cgs-pack");
    assert_eq!(st.files[0].entry_count, 2);
    assert_eq!(st.files[0].size_bytes, expected_pack_size);
    assert!(st.files[0].valid);
    assert!(st.files[0].error.is_none());

    // 2. Fetch 64^3 u8 entry
    let (status, headers, body) = get_bytes(
        &app,
        "/api/packfile/entry?pack=tng50-preview.cgs-pack&sim=TNG50-1&snap=099&field=density&lod=0",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        headers.get(header::CONTENT_TYPE).unwrap().to_str().unwrap(),
        "application/octet-stream"
    );
    assert_eq!(
        headers.get(HEADER_PACK_DIMS).unwrap().to_str().unwrap(),
        "64x64x64"
    );
    assert_eq!(
        headers.get(HEADER_PACK_DTYPE).unwrap().to_str().unwrap(),
        "u8"
    );
    let lookup_us: u128 = headers
        .get(HEADER_PACK_LOOKUP_US)
        .unwrap()
        .to_str()
        .unwrap()
        .parse()
        .expect("numeric lookup microseconds");
    assert!(lookup_us < 10_000_000, "unexpectedly slow lookup_us={lookup_us}");
    assert_eq!(body.len(), n_voxels);
    assert_eq!(body, u8_voxels);

    // 3. Fetch 64^3 f32 entry
    let (status, headers, body) = get_bytes(
        &app,
        "/api/packfile/entry?pack=tng50-preview.cgs-pack&sim=TNG50-1&snap=099&field=temperature&lod=0",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        headers.get(header::CONTENT_TYPE).unwrap().to_str().unwrap(),
        "application/octet-stream"
    );
    assert_eq!(
        headers.get(HEADER_PACK_DIMS).unwrap().to_str().unwrap(),
        "64x64x64"
    );
    assert_eq!(
        headers.get(HEADER_PACK_DTYPE).unwrap().to_str().unwrap(),
        "f32"
    );
    let _lookup_us: u128 = headers
        .get(HEADER_PACK_LOOKUP_US)
        .unwrap()
        .to_str()
        .unwrap()
        .parse()
        .expect("numeric lookup microseconds");
    assert_eq!(body.len(), expected_f32_bytes.len());
    assert_eq!(body, expected_f32_bytes);
}

#[tokio::test]
async fn packfile_entry_returns_clean_404_json_when_missing() {
    let tmp = TempDirGuard::new("missing");
    let pack_dir = tmp.path().join("packs");
    std::fs::create_dir_all(&pack_dir).unwrap();

    let pack_path = pack_dir.join("sample.cgs-pack");
    {
        let mut writer = PackfileWriter::create(&pack_path).unwrap();
        let voxels = vec![1u8; 8];
        writer
            .write_u8_volume(
                packfile_object_id("TNG100-1", "099"),
                0,
                "density",
                [2, 2, 2],
                &voxels,
                CompressionCodec::None,
            )
            .unwrap();
        writer.finish().unwrap();
    }

    let app = router_with_pack_dir(tmp.path(), Some(pack_dir));

    // Missing entry key inside existing packfile
    let (status, headers, body) = get_bytes(
        &app,
        "/api/packfile/entry?pack=sample.cgs-pack&sim=TNG100-1&snap=099&field=metallicity&lod=0",
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert!(headers
        .get(header::CONTENT_TYPE)
        .unwrap()
        .to_str()
        .unwrap()
        .starts_with("application/json"));
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert!(json["error"].as_str().unwrap().contains("not found"));

    // Missing packfile in configured directory
    let (status, headers, body) = get_bytes(
        &app,
        "/api/packfile/entry?pack=nonexistent.cgs-pack&sim=TNG100-1&snap=099&field=density&lod=0",
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert!(headers
        .get(header::CONTENT_TYPE)
        .unwrap()
        .to_str()
        .unwrap()
        .starts_with("application/json"));
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert!(json["error"].as_str().unwrap().contains("not found"));

    // Unconfigured CGS_PACK_DIR
    let app_none = router_with_pack_dir(tmp.path(), None);
    let (status, headers, body) = get_bytes(
        &app_none,
        "/api/packfile/entry?pack=sample.cgs-pack&sim=TNG100-1&snap=099&field=density&lod=0",
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert!(headers
        .get(header::CONTENT_TYPE)
        .unwrap()
        .to_str()
        .unwrap()
        .starts_with("application/json"));
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert!(json["error"].is_string());
}

#[tokio::test]
async fn packfile_entry_rejects_path_traversal_and_invalid_filenames() {
    let tmp = TempDirGuard::new("traversal");
    let pack_dir = tmp.path().join("packs");
    std::fs::create_dir_all(&pack_dir).unwrap();

    // Place a valid packfile OUTSIDE pack_dir to ensure traversal cannot reach it
    let secret_pack = tmp.path().join("secret.cgs-pack");
    {
        let mut writer = PackfileWriter::create(&secret_pack).unwrap();
        writer
            .write_u8_volume(
                packfile_object_id("TNG50-1", "099"),
                0,
                "density",
                [2, 2, 2],
                &[42u8; 8],
                CompressionCodec::None,
            )
            .unwrap();
        writer.finish().unwrap();
    }

    let app = router_with_pack_dir(tmp.path(), Some(pack_dir.clone()));

    let bad_packs = [
        "../secret.cgs-pack",
        "..%2Fsecret.cgs-pack",
        "..%5Csecret.cgs-pack",
        "subdir/ok.cgs-pack",
        "/etc/passwd.cgs-pack",
        "secret.txt",
        ".cgs-pack",
        "a..b.cgs-pack",
        "",
    ];

    for pack in bad_packs {
        let uri = format!(
            "/api/packfile/entry?pack={pack}&sim=TNG50-1&snap=099&field=density&lod=0"
        );
        let (status, headers, body) = get_bytes(&app, &uri).await;
        assert_eq!(
            status,
            StatusCode::BAD_REQUEST,
            "expected 400 for pack={pack:?}, got {status} body={}",
            String::from_utf8_lossy(&body)
        );
        assert!(headers
            .get(header::CONTENT_TYPE)
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("application/json"));
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert!(json["error"].is_string(), "pack={pack:?}, json={json}");
    }

    // Also verify symlink escape outside pack_dir is rejected with 400
    #[cfg(unix)]
    {
        let escape_link = pack_dir.join("escape.cgs-pack");
        std::os::unix::fs::symlink(&secret_pack, &escape_link).unwrap();
        let (status, headers, body) = get_bytes(
            &app,
            "/api/packfile/entry?pack=escape.cgs-pack&sim=TNG50-1&snap=099&field=density&lod=0",
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert!(headers
            .get(header::CONTENT_TYPE)
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("application/json"));
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert!(json["error"].is_string());
    }
}

#[tokio::test]
async fn packfile_index_cache_reuses_reader_and_invalidates_on_file_replace() {
    let tmp = TempDirGuard::new("cache-invalidation");
    let pack_dir = tmp.path().join("packs");
    std::fs::create_dir_all(&pack_dir).unwrap();

    let pack_path = pack_dir.join("cached.cgs-pack");
    {
        let mut writer = PackfileWriter::create(&pack_path).unwrap();
        writer
            .write_u8_volume(
                packfile_object_id("TNG50-1", "099"),
                0,
                "density",
                [2, 2, 2],
                &[11u8; 8],
                CompressionCodec::None,
            )
            .unwrap();
        writer.finish().unwrap();
    }

    let state = AppState::new(tmp.path().join("no-ui"), tmp.path().join("cache"))
        .with_pack_dir_opt(Some(pack_dir.clone()));
    let cache = state.packfile_cache.clone();
    let app = build_router(state);

    assert_eq!(cache.len(), 0);

    // First request populates cache
    let (status, _, body) = get_bytes(
        &app,
        "/api/packfile/entry?pack=cached.cgs-pack&sim=TNG50-1&snap=099&field=density&lod=0",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, vec![11u8; 8]);
    assert_eq!(cache.len(), 1);

    // Second request hits cached index
    let (status, _, body) = get_bytes(
        &app,
        "/api/packfile/entry?pack=cached.cgs-pack&sim=TNG50-1&snap=099&field=density&lod=0",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, vec![11u8; 8]);
    assert_eq!(cache.len(), 1);

    // Atomically replace packfile with updated payload (different inode + size)
    let tmp_pack = pack_dir.join("cached.tmp");
    {
        let mut writer = PackfileWriter::create(&tmp_pack).unwrap();
        writer
            .write_u8_volume(
                packfile_object_id("TNG50-1", "099"),
                0,
                "density",
                [2, 2, 2],
                &[99u8; 8],
                CompressionCodec::None,
            )
            .unwrap();
        writer
            .write_u8_volume(
                packfile_object_id("TNG50-1", "099"),
                0,
                "temperature",
                [2, 2, 2],
                &[77u8; 8],
                CompressionCodec::None,
            )
            .unwrap();
        writer.finish().unwrap();
    }
    std::fs::rename(&tmp_pack, &pack_path).unwrap();

    // Cache must automatically invalidate and serve the new bytes
    let (status, _, body) = get_bytes(
        &app,
        "/api/packfile/entry?pack=cached.cgs-pack&sim=TNG50-1&snap=099&field=density&lod=0",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, vec![99u8; 8]);

    let (status, _, body) = get_bytes(
        &app,
        "/api/packfile/entry?pack=cached.cgs-pack&sim=TNG50-1&snap=099&field=temperature&lod=0",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, vec![77u8; 8]);
    assert_eq!(cache.len(), 1);
}

#[tokio::test]
async fn packfile_entry_decode_respects_concurrency_semaphore() {
    let tmp = TempDirGuard::new("sem-bound");
    let pack_dir = tmp.path().join("packs");
    std::fs::create_dir_all(&pack_dir).unwrap();

    let pack_path = pack_dir.join("sem.cgs-pack");
    {
        let mut writer = PackfileWriter::create(&pack_path).unwrap();
        writer
            .write_u8_volume(
                packfile_object_id("TNG50-1", "099"),
                0,
                "density",
                [2, 2, 2],
                &[5u8; 8],
                CompressionCodec::None,
            )
            .unwrap();
        writer.finish().unwrap();
    }

    let state = AppState::new(tmp.path().join("no-ui"), tmp.path().join("cache"))
        .with_pack_dir_opt(Some(pack_dir))
        .with_packfile_decode_concurrency(1);
    let sem = state.packfile_decode_sem.clone();
    let app = build_router(state);

    // Hold the sole decode permit so the request must wait asynchronously.
    let held_permit = sem.clone().acquire_owned().await.unwrap();
    let app_clone = app.clone();
    let mut handle = tokio::spawn(async move {
        get_bytes(
            &app_clone,
            "/api/packfile/entry?pack=sem.cgs-pack&sim=TNG50-1&snap=099&field=density&lod=0",
        )
        .await
    });

    // Request must not complete while the semaphore permit is held.
    let timed_out = tokio::time::timeout(
        std::time::Duration::from_millis(60),
        &mut handle,
    )
    .await;
    assert!(
        timed_out.is_err(),
        "packfile entry decode completed despite exhausted concurrency semaphore"
    );

    // Releasing the permit allows the waiting request to proceed and succeed.
    drop(held_permit);
    let (status, _, body) = handle.await.unwrap();
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, vec![5u8; 8]);
}

#[tokio::test]
async fn packfile_status_respects_semaphore_and_avoids_lru_thrash_over_cache_cap() {
    let tmp = TempDirGuard::new("status-cap");
    let pack_dir = tmp.path().join("packs");
    std::fs::create_dir_all(&pack_dir).unwrap();

    // Create 35 packfiles (> MAX_CACHED_PACKFILES=32) to verify non-caching full status scanning
    // does not thrash the LRU cache and still rejects a packfile with a valid header + corrupt TOC.
    for i in 0..35usize {
        let pack_path = pack_dir.join(format!("pack_{i:02}.cgs-pack"));
        let mut writer = PackfileWriter::create(&pack_path).unwrap();
        writer
            .write_u8_volume(
                packfile_object_id("TNG50-1", "099"),
                0,
                "density",
                [2, 2, 2],
                &[i as u8; 8],
                CompressionCodec::Zlib,
            )
            .unwrap();
        writer.finish().unwrap();
    }
    // Corrupt the TOC CRC of pack_34 while leaving its 40-byte header intact.
    let corrupt_path = pack_dir.join("pack_34.cgs-pack");
    let mut corrupt_bytes = std::fs::read(&corrupt_path).unwrap();
    let last = corrupt_bytes.len() - 1;
    corrupt_bytes[last] ^= 0xff;
    std::fs::write(&corrupt_path, &corrupt_bytes).unwrap();

    let state = AppState::new(tmp.path().join("no-ui"), tmp.path().join("cache"))
        .with_pack_dir_opt(Some(pack_dir))
        .with_packfile_decode_concurrency(1);
    let sem = state.packfile_decode_sem.clone();
    let cache = state.packfile_cache.clone();
    let app = build_router(state);

    // Warm one entry into the LRU cache.
    let (st, _, bytes) = get_bytes(
        &app,
        "/api/packfile/entry?pack=pack_00.cgs-pack&sim=TNG50-1&snap=099&field=density&lod=0",
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(bytes, vec![0u8; 8]);
    assert_eq!(cache.len(), 1);

    // Hold sole semaphore permit: /api/packfile/status must wait until released.
    let held_permit = sem.acquire_owned().await.unwrap();
    let app_clone = app.clone();
    let mut handle =
        tokio::spawn(async move { get_bytes(&app_clone, "/api/packfile/status").await });
    assert!(
        tokio::time::timeout(std::time::Duration::from_millis(60), &mut handle)
            .await
            .is_err(),
        "packfile status completed despite exhausted concurrency semaphore"
    );

    drop(held_permit);
    let (status, _, body) = handle.await.unwrap();
    assert_eq!(status, StatusCode::OK);
    let parsed: PackfileStatusResponse = serde_json::from_slice(&body).unwrap();
    assert_eq!(parsed.file_count, 35);
    assert_eq!(parsed.total_entries, 34);
    assert!(parsed.offline_ready);
    let corrupt_info = parsed
        .files
        .iter()
        .find(|f| f.filename == "pack_34.cgs-pack")
        .expect("corrupt packfile must be listed");
    assert!(
        !corrupt_info.valid,
        "packfile with corrupted TOC must not be reported valid even when > MAX_CACHED_PACKFILES"
    );
    assert!(corrupt_info.error.is_some());
    // Cache was not thrashed by the 35-file status scan; the single warmed entry remains.
    assert_eq!(cache.len(), 1);
}

/// Audit r1: the pack builder and DREAMS bundles write `volume.cgspack`; status and entry
/// must serve it like a `.cgs-pack` file.
#[tokio::test]
async fn packfile_status_and_entry_accept_builder_cgspack_name() {
    let tmp = TempDirGuard::new("cgspack-name");
    let pack_dir = tmp.path().join("packs");
    std::fs::create_dir_all(&pack_dir).unwrap();
    {
        let mut writer = PackfileWriter::create(pack_dir.join("volume.cgspack")).unwrap();
        writer
            .write_u8_volume(
                packfile_object_id("dreams_cdm_sb5_box", "0892"),
                0,
                "density",
                [2, 2, 2],
                &[7u8; 8],
                CompressionCodec::None,
            )
            .unwrap();
        writer.finish().unwrap();
    }
    let app = router_with_pack_dir(tmp.path(), Some(pack_dir));

    let (status, _, body) = get_bytes(&app, "/api/packfile/status").await;
    assert_eq!(status, StatusCode::OK);
    let st: PackfileStatusResponse = serde_json::from_slice(&body).unwrap();
    assert_eq!(st.file_count, 1);
    assert_eq!(st.files[0].filename, "volume.cgspack");
    assert!(st.files[0].valid);

    let (status, _, body) = get_bytes(
        &app,
        "/api/packfile/entry?pack=volume.cgspack&sim=dreams_cdm_sb5_box&snap=0892&field=density&lod=0",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, vec![7u8; 8]);

    let (status, _, _) = get_bytes(
        &app,
        "/api/packfile/entry?pack=volume.pack&sim=dreams_cdm_sb5_box&snap=0892&field=density&lod=0",
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn packfile_status_reports_entries_truncated_over_128_and_supports_filter_and_pagination() {
    let tmp = TempDirGuard::new("many-entries");
    let pack_dir = tmp.path().join("packs");
    std::fs::create_dir_all(&pack_dir).unwrap();

    let pack_path = pack_dir.join("many.cgs-pack");
    {
        let mut writer = PackfileWriter::create(&pack_path).unwrap();
        for i in 0..150usize {
            writer
                .write_u8_volume(
                    format!("obj-{i:03}"),
                    0,
                    "density",
                    [2, 2, 2],
                    &[(i & 0xFF) as u8; 8],
                    CompressionCodec::None,
                )
                .unwrap();
        }
        writer.finish().unwrap();
    }

    let app = router_with_pack_dir(tmp.path(), Some(pack_dir));

    // Default /api/packfile/status truncates entries at 128 and flags entries_truncated = true
    let (status, _, body) = get_bytes(&app, "/api/packfile/status").await;
    assert_eq!(status, StatusCode::OK);
    let parsed: PackfileStatusResponse = serde_json::from_slice(&body).unwrap();
    assert_eq!(parsed.files.len(), 1);
    assert_eq!(parsed.files[0].entry_count, 150);
    assert_eq!(parsed.files[0].entries.len(), 128);
    assert!(parsed.files[0].entries_truncated);
    assert_eq!(parsed.files[0].entries[0].object_id, "obj-000");
    assert_eq!(parsed.files[0].entries[127].object_id, "obj-127");

    // Pagination via offset/limit returns remaining 22 entries with entries_truncated = false
    let (status, _, body) = get_bytes(&app, "/api/packfile/status?offset=128&limit=128").await;
    assert_eq!(status, StatusCode::OK);
    let page: PackfileStatusResponse = serde_json::from_slice(&body).unwrap();
    assert_eq!(page.files[0].entries.len(), 22);
    assert!(!page.files[0].entries_truncated);
    assert_eq!(page.files[0].entries[0].object_id, "obj-128");
    assert_eq!(page.files[0].entries[21].object_id, "obj-149");

    // Object filter discovers entry >= 128 directly
    let (status, _, body) = get_bytes(&app, "/api/packfile/status?object_id=obj-149").await;
    assert_eq!(status, StatusCode::OK);
    let filtered: PackfileStatusResponse = serde_json::from_slice(&body).unwrap();
    assert_eq!(filtered.files[0].entries.len(), 1);
    assert!(!filtered.files[0].entries_truncated);
    assert_eq!(filtered.files[0].entries[0].object_id, "obj-149");

    // Direct /api/packfile/entry lookup succeeds for entry at index >= 128
    let (status, _, body) = get_bytes(
        &app,
        "/api/packfile/entry?pack=many.cgs-pack&object_id=obj-149&field=density&lod=0",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, vec![149u8; 8]);
}

#[tokio::test]
async fn packfile_status_over_256_files_sorts_lexicographically_and_preserves_cached_readers() {
    let tmp = TempDirGuard::new("over-256-files");
    let pack_dir = tmp.path().join("packs");
    std::fs::create_dir_all(&pack_dir).unwrap();

    for i in 0..260usize {
        let pack_path = pack_dir.join(format!("p_{i:03}.cgs-pack"));
        let mut writer = PackfileWriter::create(&pack_path).unwrap();
        writer
            .write_u8_volume(
                "halo-000",
                0,
                "density",
                [2, 2, 2],
                &[(i & 0xFF) as u8; 8],
                CompressionCodec::None,
            )
            .unwrap();
        writer.finish().unwrap();
    }

    let state = AppState::new(tmp.path().join("no-ui"), tmp.path().join("cache"))
        .with_pack_dir_opt(Some(pack_dir));
    let cache = state.packfile_cache.clone();
    let app = build_router(state);

    // Warm p_259 (outside the 256-file status slice) into PackfileCache
    let (status, _, body) = get_bytes(
        &app,
        "/api/packfile/entry?pack=p_259.cgs-pack&object_id=halo-000&field=density&lod=0",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, vec![(259 & 0xFF) as u8; 8]);
    assert_eq!(cache.len(), 1);

    // /api/packfile/status returns lexicographically sorted first 256 files with scan_truncated=true
    let (status, _, body) = get_bytes(&app, "/api/packfile/status").await;
    assert_eq!(status, StatusCode::OK);
    let st: PackfileStatusResponse = serde_json::from_slice(&body).unwrap();
    assert!(st.scan_truncated);
    assert_eq!(st.file_count, 256);
    assert_eq!(st.files[0].filename, "p_000.cgs-pack");
    assert_eq!(st.files[255].filename, "p_255.cgs-pack");

    // p_259 reader must NOT be evicted from PackfileCache by truncated status scan
    assert_eq!(cache.len(), 1);
    let (status, _, body) = get_bytes(
        &app,
        "/api/packfile/entry?pack=p_259.cgs-pack&object_id=halo-000&field=density&lod=0",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, vec![(259 & 0xFF) as u8; 8]);
    assert_eq!(cache.len(), 1);
}

#[cfg(unix)]
#[tokio::test]
async fn packfile_intra_dir_symlink_policy_matches_between_status_and_entry() {
    let tmp = TempDirGuard::new("intra-symlink");
    let pack_dir = tmp.path().join("packs");
    let nested_dir = pack_dir.join("nested");
    std::fs::create_dir_all(&nested_dir).unwrap();

    let target_pack = nested_dir.join("real.cgs-pack");
    {
        let mut writer = PackfileWriter::create(&target_pack).unwrap();
        writer
            .write_u8_volume(
                "halo-000",
                0,
                "density",
                [2, 2, 2],
                &[9u8; 8],
                CompressionCodec::None,
            )
            .unwrap();
        writer.finish().unwrap();
    }
    std::os::unix::fs::symlink(&target_pack, pack_dir.join("intra_alias.cgs-pack")).unwrap();

    let app = router_with_pack_dir(tmp.path(), Some(pack_dir));

    let (status, _, body) = get_bytes(&app, "/api/packfile/status").await;
    assert_eq!(status, StatusCode::OK);
    let st: PackfileStatusResponse = serde_json::from_slice(&body).unwrap();
    assert_eq!(st.file_count, 0, "symlinks must not appear in /status");

    let (status, _, _) = get_bytes(
        &app,
        "/api/packfile/entry?pack=intra_alias.cgs-pack&object_id=halo-000&field=density&lod=0",
    )
    .await;
    assert_eq!(
        status,
        StatusCode::BAD_REQUEST,
        "intra-dir symlink rejected consistently by /entry"
    );
}

#[tokio::test]
async fn packfile_entry_serves_u16_f64_non_cubic_evicts_corrupt_crc_and_validates_queries() {
    let tmp = TempDirGuard::new("u16-f64-crc-query");
    let pack_dir = tmp.path().join("packs");
    std::fs::create_dir_all(&pack_dir).unwrap();

    let u16_voxels: Vec<u16> = (0..12u16).map(|i| i * 5000 + 3).collect();
    let f64_voxels: Vec<f64> = (0..12).map(|i| (i as f64) * 0.125 - 2.0).collect();

    let pack_path = pack_dir.join("typed.cgs-pack");
    {
        let mut writer = PackfileWriter::create(&pack_path).unwrap();
        writer
            .write_u16_volume("TNG50-1/099", 0, "u16_field", [3, 2, 2], &u16_voxels, CompressionCodec::Zlib)
            .unwrap();
        writer
            .write_f64_volume("TNG50-1/099", 0, "f64_field", [2, 3, 2], &f64_voxels, CompressionCodec::None)
            .unwrap();
        writer.finish().unwrap();
    }

    // Also create a packfile with a valid header/TOC and corrupted payload byte at offset 40.
    let corrupt_path = pack_dir.join("bad_crc.cgs-pack");
    {
        let mut writer = PackfileWriter::create(&corrupt_path).unwrap();
        writer
            .write_typed_entry(
                PackKey::new("bad-obj", 0, "density"),
                PackDtype::U8,
                [2, 2, 2],
                &[1u8; 8],
                CompressionCodec::None,
            )
            .unwrap();
        writer.finish().unwrap();
    }
    let mut bad_bytes = std::fs::read(&corrupt_path).unwrap();
    bad_bytes[40] ^= 0xFF;
    std::fs::write(&corrupt_path, &bad_bytes).unwrap();

    let state = AppState::new(tmp.path().join("no-ui"), tmp.path().join("cache"))
        .with_pack_dir_opt(Some(pack_dir));
    let cache = state.packfile_cache.clone();
    let app = build_router(state);

    // 1. U16Le non-cubic HTTP fetch
    let (status, headers, body) = get_bytes(
        &app,
        "/api/packfile/entry?pack=typed.cgs-pack&sim=TNG50-1&snap=099&field=u16_field&lod=0",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(headers.get(HEADER_PACK_DTYPE).unwrap().to_str().unwrap(), "u16");
    assert_eq!(headers.get(HEADER_PACK_DIMS).unwrap().to_str().unwrap(), "3x2x2");
    let expected_u16: Vec<u8> = u16_voxels.iter().flat_map(|v| v.to_le_bytes()).collect();
    assert_eq!(body, expected_u16);

    // 2. F64Le non-cubic HTTP fetch
    let (status, headers, body) = get_bytes(
        &app,
        "/api/packfile/entry?pack=typed.cgs-pack&sim=TNG50-1&snap=099&field=f64_field&lod=0",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(headers.get(HEADER_PACK_DTYPE).unwrap().to_str().unwrap(), "f64");
    assert_eq!(headers.get(HEADER_PACK_DIMS).unwrap().to_str().unwrap(), "2x3x2");
    let expected_f64: Vec<u8> = f64_voxels.iter().flat_map(|v| v.to_le_bytes()).collect();
    assert_eq!(body, expected_f64);

    // 3. Corrupted payload CRC32 returns HTTP 500 and evicts cached reader
    cache.len();
    let (status, _, body) = get_bytes(
        &app,
        "/api/packfile/entry?pack=bad_crc.cgs-pack&object_id=bad-obj&field=density&lod=0",
    )
    .await;
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
    let err_json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert!(err_json["error"].as_str().unwrap().contains("CRC32"));
    assert_eq!(
        cache.len(),
        1,
        "bad_crc.cgs-pack must be evicted from cache on payload CRC failure, leaving only typed.cgs-pack"
    );

    // 4. Query parameter validation 400 checks
    let bad_queries = [
        "/api/packfile/entry?pack=typed.cgs-pack&field=u16_field",
        "/api/packfile/entry?pack=typed.cgs-pack&sim=TNG50-1&field=u16_field",
        "/api/packfile/entry?pack=typed.cgs-pack&object_id=%20%20&field=u16_field",
        "/api/packfile/entry?pack=typed.cgs-pack&object_id=TNG50-1%2F099&field=%20",
        "/api/packfile/entry?pack=typed.cgs-pack&object_id=bad%00id&field=u16_field",
    ];
    for uri in bad_queries {
        let (status, _, _) = get_bytes(&app, uri).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "expected 400 for {uri}");
    }
}

#[tokio::test]
async fn packfile_http_enforces_http_packfile_limits_on_status_and_entry() {
    let tmp = TempDirGuard::new("http-limits");
    let pack_dir = tmp.path().join("packs");
    std::fs::create_dir_all(&pack_dir).unwrap();

    // Craft a synthetic CGSPACK1 file declaring raw_len exceeding HTTP_PACKFILE_LIMITS.max_entry_raw_bytes
    // (128 MiB) while staying tiny on disk (~100 bytes).
    let oversized_raw_len = HTTP_PACKFILE_LIMITS.max_entry_raw_bytes + 1;
    let obj_bytes = b"huge-obj";
    let fld_bytes = b"density";
    let mut toc = Vec::new();
    toc.extend_from_slice(&(obj_bytes.len() as u16).to_le_bytes());
    toc.extend_from_slice(obj_bytes);
    toc.extend_from_slice(&0u16.to_le_bytes()); // level = 0
    toc.extend_from_slice(&(fld_bytes.len() as u16).to_le_bytes());
    toc.extend_from_slice(fld_bytes);
    toc.push(CompressionCodec::Zlib as u8);
    toc.push(PackDtype::Bytes as u8);
    toc.extend_from_slice(&1u32.to_le_bytes());
    toc.extend_from_slice(&1u32.to_le_bytes());
    toc.extend_from_slice(&1u32.to_le_bytes());
    toc.extend_from_slice(&PACKFILE_HEADER_SIZE.to_le_bytes()); // offset
    toc.extend_from_slice(&1u64.to_le_bytes()); // compressed_len
    toc.extend_from_slice(&oversized_raw_len.to_le_bytes());
    toc.extend_from_slice(&0u32.to_le_bytes()); // crc32

    let payload = [0u8; 1];
    let toc_offset = PACKFILE_HEADER_SIZE + payload.len() as u64;
    let header = PackfileHeader {
        version: PACKFILE_VERSION,
        flags: 0,
        entry_count: 1,
        toc_offset,
        toc_len: toc.len() as u64,
        toc_crc32: crc32_ieee(&toc),
    };
    let mut bytes = Vec::new();
    bytes.extend_from_slice(&PACKFILE_MAGIC);
    bytes.extend_from_slice(&header.version.to_le_bytes());
    bytes.extend_from_slice(&header.flags.to_le_bytes());
    bytes.extend_from_slice(&header.entry_count.to_le_bytes());
    bytes.extend_from_slice(&header.toc_offset.to_le_bytes());
    bytes.extend_from_slice(&header.toc_len.to_le_bytes());
    bytes.extend_from_slice(&header.toc_crc32.to_le_bytes());
    bytes.extend_from_slice(&0u32.to_le_bytes());
    bytes.extend_from_slice(&payload);
    bytes.extend_from_slice(&toc);
    std::fs::write(pack_dir.join("oversized_raw.cgs-pack"), &bytes).unwrap();

    // Also craft a packfile whose header declares entry_count > HTTP_PACKFILE_LIMITS.max_entries
    let too_many_entries = HTTP_PACKFILE_LIMITS.max_entries + 1;
    let mut header_only = Vec::new();
    header_only.extend_from_slice(&PACKFILE_MAGIC);
    header_only.extend_from_slice(&PACKFILE_VERSION.to_le_bytes());
    header_only.extend_from_slice(&0u16.to_le_bytes());
    header_only.extend_from_slice(&too_many_entries.to_le_bytes());
    header_only.extend_from_slice(&PACKFILE_HEADER_SIZE.to_le_bytes());
    header_only.extend_from_slice(&64u64.to_le_bytes());
    header_only.extend_from_slice(&0u32.to_le_bytes());
    header_only.extend_from_slice(&0u32.to_le_bytes());
    header_only.resize(PACKFILE_HEADER_SIZE as usize + 64, 0);
    std::fs::write(pack_dir.join("too_many_entries.cgs-pack"), &header_only).unwrap();

    let app = router_with_pack_dir(tmp.path(), Some(pack_dir));

    let (status, _, body) = get_bytes(&app, "/api/packfile/status").await;
    assert_eq!(status, StatusCode::OK);
    let st: PackfileStatusResponse = serde_json::from_slice(&body).unwrap();
    assert_eq!(st.file_count, 2);
    assert!(!st.offline_ready);
    for f in &st.files {
        assert!(!f.valid, "file {} should fail HTTP_PACKFILE_LIMITS", f.filename);
        let err = f.error.as_deref().unwrap_or("");
        assert!(
            err.contains("exceeds limit"),
            "expected limit error for {}, got: {err}",
            f.filename
        );
    }

    for pack_name in ["oversized_raw.cgs-pack", "too_many_entries.cgs-pack"] {
        let (status, _, body) = get_bytes(
            &app,
            &format!("/api/packfile/entry?pack={pack_name}&object_id=huge-obj&field=density&lod=0"),
        )
        .await;
        assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
        let err_json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert!(
            err_json["error"].as_str().unwrap_or("").contains("exceeds limit"),
            "expected HTTP_PACKFILE_LIMITS rejection for {pack_name}, got {err_json}"
        );
    }
}
