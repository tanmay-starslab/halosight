//! Hardening integration tests for `routes_volume`:
//! 1. Overflow-safe cube-size limits and clean 4xx HTTP errors on zero/huge/malformed dimensions.
//! 2. `NaN`/`Inf` voxels and `log` stretch of zeros/negatives produce zero panics and zero
//!    `NaN`/`Inf` leaks in HTTP headers or JSON responses.
//! 3. Valid volume outputs remain bit-for-bit identical to `cgs-core`.

use axum::{
    body::Body,
    http::{header, HeaderMap, Request, StatusCode},
};
use cgs_core::{
    atlas::AtlasScale,
    ionization::IonizationModel,
    raycast::SpatialIndex,
    sph_deposit::Deposition,
    snapshot::{GasSnapshot, SimFormat, SnapshotMeta},
    stretch::{compute_stretch_limits, quantize_with_stretch, StretchMode},
    volume::{voxelize_cube_raw_with, VolumeField, VolumeRequest},
};
use cgs_server::{build_router, AppState, LoadedSnapshot};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
};
use tower::ServiceExt;

struct TempDir(PathBuf);

impl TempDir {
    fn new(prefix: &str) -> Self {
        static SEQ: AtomicU64 = AtomicU64::new(0);
        let id = SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("{prefix}-{}-{id}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("create temp dir");
        Self(dir)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn assert_no_nonfinite_headers(headers: &HeaderMap, ctx: &str) {
    for (name, val) in headers {
        let s = val.to_str().unwrap_or("");
        let lower = s.to_ascii_lowercase();
        assert!(
            lower != "nan" && lower != "-nan" && lower != "inf" && lower != "-inf" && lower != "infinity" && lower != "-infinity",
            "{ctx}: header `{name}` leaked non-finite value `{s}`"
        );
        if name.as_str().starts_with("x-cgs-") {
            for token in s.split([',', ';']) {
                let t = token.trim().to_ascii_lowercase();
                assert!(
                    t != "nan" && t != "-nan" && t != "inf" && t != "-inf" && t != "infinity" && t != "-infinity",
                    "{ctx}: header `{name}` leaked non-finite token `{token}` in `{s}`"
                );
            }
        }
    }
}

fn assert_all_json_numbers_finite(v: &Value, path: &str, ctx: &str) {
    match v {
        Value::Number(n) => {
            let f = n.as_f64().expect("json number as f64");
            assert!(f.is_finite(), "{ctx}: JSON field `{path}` is non-finite: {n}");
        }
        Value::Array(items) => {
            for (i, item) in items.iter().enumerate() {
                assert_all_json_numbers_finite(item, &format!("{path}[{i}]"), ctx);
            }
        }
        Value::Object(map) => {
            for (k, val) in map {
                // `serde_json` serializes Rust NaN/Inf floats as `null`.
                if matches!(
                    k.as_str(),
                    "min_val"
                        | "max_val"
                        | "lo"
                        | "hi"
                        | "lo_shared"
                        | "hi_shared"
                        | "lo_a"
                        | "hi_a"
                        | "lo_b"
                        | "hi_b"
                        | "delta_min"
                        | "delta_max"
                        | "delta_abs_max"
                        | "delta_median"
                        | "delta_mad"
                        | "sigma_mad"
                        | "elapsed_ms"
                        | "half_width_kpc"
                        | "voxel_kpc"
                        | "half_size_kpc"
                        | "voxel_size_kpc"
                        | "voxel_size_pc"
                        | "vmin"
                        | "vmax"
                        | "sigma_clip_vmin"
                        | "sigma_clip_vmax"
                ) {
                    assert!(
                        !val.is_null(),
                        "{ctx}: numeric JSON field `{path}.{k}` serialized as null (possible NaN/Inf)"
                    );
                }
                assert_all_json_numbers_finite(val, &format!("{path}.{k}"), ctx);
            }
        }
        _ => {}
    }
}

fn hostile_nan_inf_negative_snapshot() -> (GasSnapshot, SpatialIndex) {
    let n = 32usize;
    let mut x_kpc = Vec::with_capacity(n);
    let mut y_kpc = Vec::with_capacity(n);
    let mut z_kpc = Vec::with_capacity(n);
    let mut vx_kms = Vec::with_capacity(n);
    let mut vy_kms = Vec::with_capacity(n);
    let mut vz_kms = Vec::with_capacity(n);
    let mut nh_cm3 = Vec::with_capacity(n);
    let mut temp_k = Vec::with_capacity(n);
    let mut metallicity_zsun = Vec::with_capacity(n);
    let mut hsml_kpc = Vec::with_capacity(n);
    let mut mass_msun = Vec::with_capacity(n);
    for i in 0..n {
        let p = -15.0 + (i as f32) * 1.0;
        x_kpc.push(p);
        y_kpc.push(if i % 5 == 0 { f32::NAN } else { p * 0.5 });
        z_kpc.push(if i % 7 == 0 { f32::INFINITY } else { -p * 0.3 });
        vx_kms.push(match i % 4 {
            0 => -250.0,
            1 => 0.0,
            2 => f32::NAN,
            _ => f32::NEG_INFINITY,
        });
        vy_kms.push(if i % 3 == 0 { -100.0 } else { 100.0 });
        vz_kms.push(if i % 2 == 0 { 0.0 } else { -50.0 });
        nh_cm3.push(match i % 6 {
            0 => 0.0,
            1 => -1.5,
            2 => f32::NAN,
            3 => f32::INFINITY,
            4 => f32::NEG_INFINITY,
            _ => 1e-3 * (i as f32 + 1.0),
        });
        temp_k.push(match i % 5 {
            0 => 0.0,
            1 => -1e4,
            2 => f32::NAN,
            3 => f32::INFINITY,
            _ => 1e5,
        });
        metallicity_zsun.push(if i % 4 == 0 { -0.5 } else { 0.3 });
        hsml_kpc.push(if i % 8 == 0 { f32::NAN } else { 6.0 });
        mass_msun.push(match i % 5 {
            0 => 0.0,
            1 => -1e5,
            2 => f32::NAN,
            _ => 1e6,
        });
    }
    let snapshot = GasSnapshot {
        meta: SnapshotMeta {
            periodic: false,
            periodic_origin_kpc: None,
            crop_radius_kpc: None,
            name: "hostile-nan-inf-neg".to_string(),
            format: SimFormat::Synthetic,
            num_cells: n,
            redshift: 0.0,
            box_size_kpc: 100.0,
            center_kpc: [0.0, 0.0, 0.0],
            rvir_kpc: 50.0,
            eeos_reconstructed_cells: 0,
            eeos_cold_fraction: 0.0,
            xhat: [1.0, 0.0, 0.0],
            yhat: [0.0, 1.0, 0.0],
            lhat: [0.0, 0.0, 1.0],
            cosmology: None,
            vsys_kms: None,
            file_to_local_basis: None,
            sanitized_counts: Default::default(),
            gas_kernel: None,
            sf_gas: None,
        },
        x_kpc,
        y_kpc,
        z_kpc,
        vx_kms,
        vy_kms,
        vz_kms,
        nh_cm3,
        temp_k,
        metallicity_zsun,
        hsml_kpc,
        mass_msun,
        x_hi: vec![0.0; n],
        bx_ug: Vec::new(),
        by_ug: Vec::new(),
        bz_ug: Vec::new(),
        ne_cm3: Vec::new(),
        sfr_msun_yr: Vec::new(),
        dust_msun: Vec::new(),
        eeos_hi: None,
        stars: None,
        black_holes: None,
        element_abundances: None,
    };
    let index = SpatialIndex::build(&snapshot);
    (snapshot, index)
}

fn clean_valid_snapshot() -> (GasSnapshot, SpatialIndex) {
    let snapshot = GasSnapshot::generate_synthetic_cgm(256, 42);
    let index = SpatialIndex::build(&snapshot);
    (snapshot, index)
}

async fn post_json(app: &axum::Router, uri: &str, body: Value) -> (StatusCode, HeaderMap, bytes::Bytes) {
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(uri)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = resp.status();
    let headers = resp.headers().clone();
    let raw = resp.into_body().collect().await.unwrap().to_bytes();
    (status, headers, raw)
}

#[tokio::test]
async fn volume_routes_reject_zero_huge_overflow_and_malformed_dimensions() {
    let dir = TempDir::new("cgs-vol-hardening-dims");
    let app = build_router(AppState::new("ui/dist", &dir.0));

    // Zero resolution/dim -> 400 BAD_REQUEST
    for (uri, body) in [
        ("/api/volume", json!({"field": "nH", "resolution": 0})),
        ("/api/volume/voxelize", json!({"field": "nH", "resolution": 0})),
        ("/api/volume/compare", json!({"field_a": "nH", "resolution": 0, "object_id_a": "demo-cgm"})),
        ("/api/volume/multilevel", json!({"field": "nH", "resolution": 0})),
        ("/api/local-viz/clipmap", json!({"field": "nH", "dim": 0, "half_size_kpc": 20.0})),
        ("/api/local-viz/superres", json!({"field": "nH", "width": 0, "height": 32, "demo_voronoi": true})),
        ("/api/local-viz/superres", json!({"field": "nH", "width": 32, "height": 0, "demo_voronoi": true})),
        ("/api/local-viz/superres", json!({"field": "nH", "width": 32, "height": 32, "stride": 0, "demo_voronoi": true})),
        ("/api/local-viz/superres", json!({"field": "nH", "width": 32, "height": 32, "stride": 17, "demo_voronoi": true})),
    ] {
        let (status, _, _) = post_json(&app, uri, body.clone()).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "uri={uri} body={body}");
    }

    // Oversized / overflow-inducing nside / dim / width / height -> 413 PAYLOAD_TOO_LARGE
    for (uri, body) in [
        ("/api/volume", json!({"field": "nH", "resolution": 257})),
        ("/api/volume", json!({"field": "nH", "resolution": 100_000})),
        ("/api/volume", json!({"field": "nH", "resolution": u64::MAX})),
        ("/api/volume/voxelize", json!({"field": "nH", "resolution": 512})),
        ("/api/volume/compare", json!({"field_a": "nH", "resolution": 129, "object_id_a": "demo-cgm"})),
        ("/api/volume/compare", json!({"field_a": "nH", "resolution": u64::MAX, "object_id_a": "demo-cgm"})),
        ("/api/volume/multilevel", json!({"field": "nH", "resolution": 257})),
        ("/api/volume/multilevel", json!({"field": "stars_gri", "resolution": u64::MAX})),
        ("/api/local-viz/clipmap", json!({"field": "nH", "dim": 257, "half_size_kpc": 20.0})),
        ("/api/local-viz/clipmap", json!({"field": "nH", "dim": u64::MAX, "half_size_kpc": 20.0})),
        ("/api/local-viz/superres", json!({"field": "nH", "width": 2049, "height": 64, "demo_voronoi": true})),
        ("/api/local-viz/superres", json!({"field": "nH", "width": 64, "height": 2049, "demo_voronoi": true})),
        ("/api/local-viz/superres", json!({"field": "nH", "width": u64::MAX, "height": u64::MAX, "demo_voronoi": true})),
    ] {
        let (status, _, raw) = post_json(&app, uri, body.clone()).await;
        assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE, "uri={uri} body={body} raw={raw:?}");
        let v: Value = serde_json::from_slice(&raw).expect("json error body");
        assert!(v.get("error").and_then(Value::as_str).is_some());
    }

    // GET endpoints reject zero / huge resolution and preserve 8 -> 16 clamp
    for (uri, expected) in [
        ("/api/volume?field=nH&resolution=0", StatusCode::BAD_REQUEST),
        ("/api/volume?field=nH&resolution=257", StatusCode::PAYLOAD_TOO_LARGE),
        ("/api/volume?field=nH&resolution=18446744073709551615", StatusCode::PAYLOAD_TOO_LARGE),
        ("/api/volume/multilevel?field=nH&resolution=0", StatusCode::BAD_REQUEST),
        ("/api/volume/multilevel?field=nH&resolution=257", StatusCode::PAYLOAD_TOO_LARGE),
        ("/api/volume?object_id=demo-cgm-488530&field=nH&resolution=8&encoding=u8", StatusCode::OK),
    ] {
        let resp = app
            .clone()
            .oneshot(Request::builder().method("GET").uri(uri).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(resp.status(), expected, "uri={uri}");
        if expected == StatusCode::OK {
            assert_eq!(
                resp.headers().get("x-cgs-resolution").and_then(|v| v.to_str().ok()),
                Some("16")
            );
        }
    }

    // Extreme finite spatial values that would overflow 2*hw, hw*1000, or center ± hw -> 400
    for (uri, body) in [
        ("/api/volume", json!({"field": "nH", "resolution": 16, "half_width_kpc": 1e308})),
        ("/api/volume", json!({"field": "nH", "resolution": 16, "box_size": 1e308})),
        ("/api/volume", json!({"field": "nH", "resolution": 16, "center_kpc": [1e308, 0.0, 0.0], "half_width_kpc": 1e307})),
        ("/api/local-viz/clipmap", json!({"field": "nH", "dim": 16, "half_size_kpc": 1e308, "demo_voronoi": true})),
        ("/api/local-viz/clipmap", json!({"field": "nH", "dim": 16, "center_kpc": [1e308, 0.0, 0.0], "half_size_kpc": 1e307, "demo_voronoi": true})),
    ] {
        let (status, _, _) = post_json(&app, uri, body.clone()).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "expected 400 for overflow spatial params: {uri} {body}");
    }
}

#[tokio::test]
async fn volume_routes_handle_nan_inf_zeros_negatives_and_log_stretch_without_leaks() {
    let dir = TempDir::new("cgs-vol-hardening-nan");
    let state = AppState::new("ui/dist", &dir.0);
    let (snapshot, index) = hostile_nan_inf_negative_snapshot();
    {
        let mut guard = state.loaded.write().unwrap();
        *guard = Some(Arc::new(LoadedSnapshot {
            version: 1,
            source: "hostile-nan-inf-neg".to_string(),
            snapshot,
            index,
        }));
    }
    let app = build_router(state);

    // /api/volume across encodings, fields (including negative vx & emission SB_Ha_6563), and stretches
    for field in ["nH", "vx", "SB_Ha_6563"] {
        for stretch in ["manifest", "minmax", "log", "sqrt", "zscale", "asinh", "percentile", "hist_eq"] {
            for encoding in ["f32", "u8", "json"] {
                let ctx = format!("/api/volume field={field} stretch={stretch} encoding={encoding}");
                let (status, headers, raw) = post_json(
                    &app,
                    "/api/volume",
                    json!({
                        "center_kpc": [0.0, 0.0, 0.0],
                        "half_width_kpc": 50.0,
                        "resolution": 16,
                        "field": field,
                        "encoding": encoding,
                        "stretch": stretch,
                    }),
                )
                .await;
                assert_eq!(status, StatusCode::OK, "{ctx}");
                assert_no_nonfinite_headers(&headers, &ctx);
                match encoding {
                    "f32" => {
                        assert_eq!(raw.len(), 16 * 16 * 16 * 4, "{ctx}");
                        for &chunk in raw.as_chunks::<4>().0 {
                            let v = f32::from_le_bytes(chunk);
                            assert!(v.is_finite(), "{ctx}: non-finite f32 voxel {v}");
                        }
                    }
                    "u8" => assert_eq!(raw.len(), 16 * 16 * 16, "{ctx}"),
                    _ => {
                        let json_val: Value = serde_json::from_slice(&raw).expect("valid json");
                        assert_all_json_numbers_finite(&json_val, "$", &ctx);
                    }
                }
            }
        }
    }

    // All-empty (far outside cells) cube with log stretch -> zero panics, finite headers & body
    for encoding in ["f32", "u8", "json"] {
        let ctx = format!("all-empty /api/volume log {encoding}");
        let (status, headers, raw) = post_json(
            &app,
            "/api/volume",
            json!({
                "center_kpc": [1e6, 1e6, 1e6],
                "half_width_kpc": 10.0,
                "resolution": 16,
                "field": "nH",
                "encoding": encoding,
                "stretch": "log",
            }),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{ctx}");
        assert_no_nonfinite_headers(&headers, &ctx);
        if encoding == "f32" {
            for &chunk in raw.as_chunks::<4>().0 {
                let v = f32::from_le_bytes(chunk);
                assert!(v.is_finite(), "{ctx}: non-finite f32 voxel {v}");
            }
        } else if encoding == "json" {
            let json_val: Value = serde_json::from_slice(&raw).expect("valid json");
            assert_all_json_numbers_finite(&json_val, "$", &ctx);
        }
    }

    // /api/volume/multilevel with log stretch on hostile snapshot
    for field in ["nH", "vx", "SB_Ha_6563"] {
        for encoding in ["u8", "json"] {
            let ctx = format!("/api/volume/multilevel field={field} log {encoding}");
            let (status, headers, raw) = post_json(
                &app,
                "/api/volume/multilevel",
                json!({
                    "center_kpc": [0.0, 0.0, 0.0],
                    "half_width_kpc": 50.0,
                    "resolution": 16,
                    "field": field,
                    "encoding": encoding,
                    "stretch": "log",
                }),
            )
            .await;
            assert_eq!(status, StatusCode::OK, "{ctx}");
            assert_no_nonfinite_headers(&headers, &ctx);
            if encoding == "json" {
                let json_val: Value = serde_json::from_slice(&raw).expect("valid json");
                assert_all_json_numbers_finite(&json_val, "$", &ctx);
            } else {
                assert_eq!(raw.len(), 5 * 16 * 16 * 16, "{ctx}");
            }
        }
    }

    // /api/volume/compare across modes and encodings with log stretch & shift_2d
    for mode in ["diff", "log_ratio", "robust_significance"] {
        for encoding in ["json", "u8", "f32"] {
            let ctx = format!("/api/volume/compare mode={mode} {encoding}");
            let (status, headers, raw) = post_json(
                &app,
                "/api/volume/compare",
                json!({
                    "field_a": "nH",
                    "field_b": "vx",
                    "resolution": 16,
                    "mode": mode,
                    "stretch": "log",
                    "encoding": encoding,
                    "include_quantized": true,
                    "compute_shift_2d": true,
                }),
            )
            .await;
            assert_eq!(status, StatusCode::OK, "{ctx}");
            assert_no_nonfinite_headers(&headers, &ctx);
            if encoding == "json" {
                let json_val: Value = serde_json::from_slice(&raw).expect("valid json");
                assert_all_json_numbers_finite(&json_val, "$", &ctx);
            }
        }
    }

    // /api/local-viz/clipmap (json and binary) on hostile snapshot
    for accept in ["application/json", "application/octet-stream"] {
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/local-viz/clipmap")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header(header::ACCEPT, accept)
                    .body(Body::from(
                        json!({
                            "center_kpc": [0.0, 0.0, 0.0],
                            "half_size_kpc": 25.0,
                            "dim": 16,
                            "field": "nH",
                            "include_data": true,
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        let ctx = format!("/api/local-viz/clipmap accept={accept}");
        assert_eq!(resp.status(), StatusCode::OK, "{ctx}");
        assert_no_nonfinite_headers(resp.headers(), &ctx);
        let raw = resp.into_body().collect().await.unwrap().to_bytes();
        if accept == "application/json" {
            let json_val: Value = serde_json::from_slice(&raw).expect("valid json");
            assert_all_json_numbers_finite(&json_val, "$", &ctx);
        } else {
            assert_eq!(raw.len(), 16 * 16 * 16);
        }
    }

    // /api/local-viz/superres on hostile snapshot (json and binary)
    for accept in ["application/json", "application/octet-stream"] {
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/local-viz/superres")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header(header::ACCEPT, accept)
                    .body(Body::from(
                        json!({
                            "eye_kpc": [0.0, 0.0, 120.0],
                            "target_kpc": [0.0, 0.0, 0.0],
                            "width": 16,
                            "height": 16,
                            "stride": 2,
                            "field": "nH",
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        let ctx = format!("/api/local-viz/superres accept={accept}");
        assert_eq!(resp.status(), StatusCode::OK, "{ctx}");
        assert_no_nonfinite_headers(resp.headers(), &ctx);
        let resp_headers = resp.headers().clone();
        let raw = resp.into_body().collect().await.unwrap().to_bytes();
        if accept == "application/json" {
            let json_val: Value = serde_json::from_slice(&raw).expect("valid json");
            assert_all_json_numbers_finite(&json_val, "$", &ctx);
        } else {
            let w: usize = resp_headers
                .get("x-cgs-width")
                .unwrap()
                .to_str()
                .unwrap()
                .parse()
                .unwrap();
            let h: usize = resp_headers
                .get("x-cgs-height")
                .unwrap()
                .to_str()
                .unwrap()
                .parse()
                .unwrap();
            assert_eq!((w, h), (8, 8));
            assert_eq!(raw.len(), w * h * 4);
        }
    }
}

#[tokio::test]
async fn remote_hf_all_nan_inf_cube_emits_finite_headers() {
    let dir = TempDir::new("cgs-vol-hardening-hf");
    let state = AppState::new("ui/dist", &dir.0);
    let cache_path = state
        .cache
        .safe_path(AtlasScale::Cgm, "volumes/cgm-nan-test_nH.bin")
        .expect("safe cache path");
    std::fs::create_dir_all(cache_path.parent().unwrap()).unwrap();
    let count = 16 * 16 * 16;
    let mut raw = Vec::with_capacity(count * 4);
    for i in 0..count {
        let v = match i % 3 {
            0 => f32::NAN,
            1 => f32::INFINITY,
            _ => f32::NEG_INFINITY,
        };
        raw.extend_from_slice(&v.to_le_bytes());
    }
    std::fs::write(&cache_path, &raw).unwrap();

    let app = build_router(state);
    let (status, headers, body) = post_json(
        &app,
        "/api/volume",
        json!({
            "object_id": "cgm-nan-test",
            "scale": "CGM",
            "field": "nH",
            "resolution": 16,
            "encoding": "f32",
            "remote_hf": true,
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(headers.get("x-cgs-source").and_then(|v| v.to_str().ok()), Some("hf-remote"));
    assert_no_nonfinite_headers(&headers, "remote_hf all nan/inf");
    assert_eq!(headers.get("x-cgs-min").and_then(|v| v.to_str().ok()), Some("0"));
    assert_eq!(headers.get("x-cgs-max").and_then(|v| v.to_str().ok()), Some("1"));
    assert_eq!(body.len(), count * 4);
}

#[tokio::test]
async fn valid_volume_outputs_match_cgs_core_bit_for_bit() {
    let dir = TempDir::new("cgs-vol-hardening-parity");
    let state = AppState::new("ui/dist", &dir.0);
    let (snapshot, index) = clean_valid_snapshot();
    let vreq = VolumeRequest {
        center_kpc: [0.0, 0.0, 0.0],
        half_width_kpc: 150.0,
        resolution: 16,
        field: VolumeField::NH,
        redshift: Some(0.0),
        model: IonizationModel::default(),
    };
    let mut ref_raw = voxelize_cube_raw_with(&snapshot, &index, &vreq, Deposition::Fast);
    let ref_u8_manifest = ref_raw.to_u8_quantized();
    let (z1_log, z2_log) = compute_stretch_limits(
        &ref_raw.data,
        StretchMode::Log,
        Some((ref_raw.min_val, ref_raw.max_val)),
    );
    let ref_u8_log = quantize_with_stretch(&ref_raw.data, StretchMode::Log, z1_log, z2_log, true);
    let fill = ref_raw.min_val;
    for v in &mut ref_raw.data {
        if !v.is_finite() {
            *v = fill;
        }
    }
    let ref_f32 = ref_raw.to_f32_le_bytes();

    {
        let mut guard = state.loaded.write().unwrap();
        *guard = Some(Arc::new(LoadedSnapshot {
            version: 1,
            source: "parity-cgm".to_string(),
            snapshot,
            index,
        }));
    }
    let app = build_router(state);

    let (status_f32, _, got_f32) = post_json(
        &app,
        "/api/volume",
        json!({
            "center_kpc": [0.0, 0.0, 0.0],
            "half_width_kpc": 150.0,
            "resolution": 16,
            "field": "nH",
            "redshift": 0.0,
            "encoding": "f32",
            "stretch": "manifest",
        }),
    )
    .await;
    assert_eq!(status_f32, StatusCode::OK);
    assert_eq!(got_f32.as_ref(), ref_f32.as_slice());

    let (status_u8, _, got_u8) = post_json(
        &app,
        "/api/volume",
        json!({
            "center_kpc": [0.0, 0.0, 0.0],
            "half_width_kpc": 150.0,
            "resolution": 16,
            "field": "nH",
            "redshift": 0.0,
            "encoding": "u8",
            "stretch": "manifest",
        }),
    )
    .await;
    assert_eq!(status_u8, StatusCode::OK);
    assert_eq!(got_u8.as_ref(), ref_u8_manifest.as_slice());

    let (status_log, _, got_log) = post_json(
        &app,
        "/api/volume",
        json!({
            "center_kpc": [0.0, 0.0, 0.0],
            "half_width_kpc": 150.0,
            "resolution": 16,
            "field": "nH",
            "redshift": 0.0,
            "encoding": "u8",
            "stretch": "log",
        }),
    )
    .await;
    assert_eq!(status_log, StatusCode::OK);
    assert_eq!(got_log.as_ref(), ref_u8_log.as_slice());
}
