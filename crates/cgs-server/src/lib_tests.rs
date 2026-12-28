//! Core `cgs-server` router, caching, telemetry, volume, spectrum, and hosted-asset tests.

use super::*;
use crate::routes_hosted::C_KMS;
use crate::routes_system::is_newer_semver;
#[cfg(target_os = "linux")]
use crate::routes_system::{linux_page_size, linux_process_rss_bytes, linux_total_memory_bytes};
use crate::routes_volume::demo_voronoi_benchmark_snapshot;
use axum::http::{header, HeaderMap, StatusCode};
use cgs_core::{
    emissivity::{CloudyEmissivitiesResponse, CLOUDY_PROVENANCE},
    io::{multifile::FileFormat, schema::SimCodeKind},
    ionization::{CloudyIonFractionsResponse, CloudyIonRatio, CloudyIonSlice},
    kinematics::CogResponse,
    roi::{RayBundleResult, RoiHistogramResult},
    voronoi_render::{render_voronoi_frame, VoronoiCamera, VoronoiField},
};
use std::io::Read;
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
        let los_arr = rc["los_profile"]
            .as_array()
            .expect("/api/ray/cast response must include los_profile array");
        assert!(!los_arr.is_empty(), "los_profile must be non-empty");
        assert!(
            los_arr.len() <= 256,
            "los_profile must be capped at <= 256 samples"
        );
        let mut prev_s = f64::NEG_INFINITY;
        for item in los_arr {
            let s = item["s_kpc"].as_f64().unwrap();
            assert!(s > prev_s, "los_profile s_kpc must be strictly increasing");
            prev_s = s;
            assert!(item["log_nh"].as_f64().is_some());
            assert!(item["log_t"].as_f64().is_some());
            assert!(item["log_z"].as_f64().is_some());
            assert!(item["v_los_kms"].as_f64().is_some());
        }
        let spectra_arr = rc["spectra"].as_array().unwrap();
        assert_eq!(spectra_arr.len(), 16);
        for spec in spectra_arr {
            let kin = &spec["kinematics"];
            assert!(kin.is_object(), "Every /api/ray/cast ion must include kinematics object");
            assert!(kin["ew_ma"].as_f64().unwrap() >= 0.0);
            assert!(kin["ew_err_ma"].as_f64().unwrap() > 0.0);
            assert!(kin["dv90_kms"].as_f64().unwrap() >= 0.0);
            assert!(kin["v05_kms"].as_f64().is_some());
            assert!(kin["v95_kms"].as_f64().is_some());
            assert!(kin["v_centroid_kms"].as_f64().is_some());
            assert!(kin["log_n_aod"].as_f64().is_some());
            assert!(kin["saturated"].as_bool().is_some());
        }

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

        // 5b. Exact (pixel-integrated) Wendland C2 deposition is selectable; unknown names are 400.
        for (dep, status) in [("exact_wendland", StatusCode::OK), ("splash", StatusCode::BAD_REQUEST)] {
            let body = serde_json::json!({
                "center_kpc": [0.0, 0.0, 0.0],
                "half_width_kpc": 150.0,
                "resolution": 16,
                "field": "nH",
                "encoding": "f32",
                "deposition": dep
            });
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/volume/voxelize")
                        .header("content-type", "application/json")
                        .body(Body::from(body.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), status, "deposition {dep}");
            if status == StatusCode::OK {
                assert_eq!(resp.headers().get("x-cgs-deposition").unwrap(), "exact_wendland");
                let bytes = resp.into_body().collect().await.unwrap().to_bytes();
                assert_eq!(bytes.len(), 16 * 16 * 16 * 4);
            }
        }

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
        assert_eq!(tel["total_voxelizations"].as_u64().unwrap(), 3);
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
        assert_eq!(upd["current_version"], "0.9.5");
        assert!(upd["latest_version"].is_string());
        assert!(upd["update_available"].is_boolean());
        assert!(upd["release_url"]
            .as_str()
            .unwrap()
            .contains("halosight/releases"));
        assert!(upd["assets"].is_array());
        assert_eq!(upd["platform"], std::env::consts::OS);
        assert_eq!(upd["arch"], std::env::consts::ARCH);
        assert!(upd["status"].is_string());

        // 2. GET /api/volume for two distinct catalog objects -> distinct & deterministic
        let uri_a = "/api/volume?object_id=demo-cgm-488530&scale=CGM&suite=TNG50-1&box_size=492.8&field=nH&resolution=16";
        let uri_b = "/api/volume?object_id=demo-cgm-342447&scale=CGM&suite=TNG50-1&box_size=807.2&field=nH&resolution=16";

        let resp_a1 = app
            .clone()
            .oneshot(Request::builder().uri(uri_a).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(resp_a1.status(), StatusCode::OK);
        assert_eq!(
            resp_a1.headers().get("x-cgs-object-id").unwrap().to_str().unwrap(),
            "demo-cgm-488530"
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
            "object_id": "demo-ism-supernova_explosion_64_t29",
            "scale": "ISM",
            "suite": "TheWell-supernova_explosion_64",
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
        let spec_a_uri = "/api/spectrum?object_id=demo-cgm-488530&scale=CGM&suite=TNG50-1&box_size=492.8&include_samples=false";
        let spec_b_uri = "/api/spectrum?object_id=demo-cgm-342447&scale=CGM&suite=TNG50-1&box_size=807.2&include_samples=false";

        let resp_sa1 = app
            .clone()
            .oneshot(Request::builder().uri(spec_a_uri).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(resp_sa1.status(), StatusCode::OK);
        let sa1: serde_json::Value =
            serde_json::from_slice(&resp_sa1.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(sa1["object_id"], "demo-cgm-488530");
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
            "object_id": "demo-icm-cluster-0",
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

    #[tokio::test]
    async fn test_spectrum_tau_attribution_block() {
        let state = AppState::new("ui/dist", "/tmp/cgs-server-test-cache-tau-attr");
        let app = build_router(state);
        let body = serde_json::json!({
            "object_id": "demo-cgm-488530",
            "scale": "CGM",
            "suite": "TNG50-1",
            "box_size": 492.8,
            "include_samples": false,
            // Above the 4096 cap, so the server must clamp it (seed is the default one).
            "synthesis": {
                "v_min_kms": -600.0, "v_max_kms": 600.0, "num_pixels": 100000,
                "b_turb_kms": 5.0, "noise_seed": 2026, "run_voigt_fit": false
            },
            // Wider than any synthesis grid (and reversed), so the window covers every pixel
            // whatever the default velocity range is.
            "attribution": { "ion": "HI", "v_lo_kms": 1.0e5, "v_hi_kms": -1.0e5 }
        });
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/spectrum")
                    .header("content-type", "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let v: serde_json::Value =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        // The UI re-convolves with this seed, so it must be the per-object one actually used.
        let seed = GasSnapshot::hash_object_seed("demo-cgm-488530", "CGM", "TNG50-1");
        assert_eq!(v["noise_seed"], seed.to_string());
        let a = &v["attribution"];
        assert_eq!(a["ion"], "HI");
        assert_eq!(a["v_lo_kms"], -1.0e5);
        let hi = v["spectra"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["ion"] == "HI")
            .unwrap();
        assert_eq!(a["velocity_kms"], hi["velocity_kms"]);
        assert_eq!(hi["velocity_kms"].as_array().unwrap().len(), 4096);
        // Full-window attribution reproduces the spectrum's tau pixel by pixel.
        let taus = |x: &serde_json::Value| -> Vec<f64> {
            x["tau"]
                .as_array()
                .unwrap()
                .iter()
                .map(|t| t.as_f64().unwrap())
                .collect()
        };
        let (spec_tau, attr_tau) = (taus(hi), taus(a));
        assert_eq!(spec_tau.len(), attr_tau.len());
        for (x, y) in attr_tau.iter().zip(&spec_tau) {
            assert!((x - y).abs() <= 1e-9 * y.abs().max(1e-30));
        }
        let total = a["tau_total"].as_f64().unwrap();
        assert!(total > 0.0, "demo sightline must absorb in H I");
        let cells = a["cells"].as_array().unwrap();
        assert!(!cells.is_empty());
        assert!(a["mean_log_t"].as_f64().unwrap().is_finite());

        // /api/ray/cast accepts the same block.
        let mut cast = body.clone();
        cast["ray"] = serde_json::json!({
            "origin_kpc": [-240.0, 10.0, 0.0],
            "direction": [1.0, 0.0, 0.0],
            "length_kpc": 480.0
        });
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/ray/cast")
                    .header("content-type", "application/json")
                    .body(Body::from(cast.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let v: serde_json::Value =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(v["attribution"]["ion"], "HI");
        assert!(v["attribution"]["cells"].is_array());
        assert_eq!(v["attribution"]["velocity_kms"].as_array().unwrap().len(), 4096);
        let default_seed = cgs_core::SynthesisConfig::default().noise_seed;
        assert_eq!(v["noise_seed"], default_seed.to_string());
        // Every spectrum says what turbulence it was made with: the request's, or none.
        let b_turb = |v: &serde_json::Value| -> Vec<f64> {
            v["spectra"].as_array().unwrap().iter().map(|s| s["b_turb_kms"].as_f64().unwrap()).collect()
        };
        assert_eq!(b_turb(&v), [5.0; 16]);
        let mut unset = cast.clone();
        unset["synthesis"].as_object_mut().unwrap().remove("b_turb_kms");
        unset["synthesis"]["num_pixels"] = serde_json::json!(64);
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/ray/cast")
                    .header("content-type", "application/json")
                    .body(Body::from(unset.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let unset: serde_json::Value =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(b_turb(&unset), [0.0; 16]);

        // /api/ray/cast must reject zero-width attribution windows just like /api/spectrum.
        let mut zero_win = cast.clone();
        zero_win["attribution"] = serde_json::json!({
            "ion": "HI",
            "v_lo_kms": 0.0,
            "v_hi_kms": 0.0
        });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/ray/cast")
                    .header("content-type", "application/json")
                    .body(Body::from(zero_win.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        let err: serde_json::Value =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert!(
            err["error"]
                .as_str()
                .unwrap_or_default()
                .contains("non-empty window"),
            "unexpected error payload: {err}"
        );
    }

    #[tokio::test]
    async fn test_spectrum_tabulated_cos_lsf() {
        let app = build_router(AppState::new("ui/dist", "/tmp/cgs-server-test-cache-coslsf"));
        let base = "/api/spectrum?object_id=demo-cgm-488530&scale=CGM&suite=TNG50-1&box_size=492.8&include_samples=false&snr=0";
        let get = |uri: String| {
            let app = app.clone();
            async move {
                let resp = app
                    .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
                    .await
                    .unwrap();
                let status = resp.status();
                let body = resp.into_body().collect().await.unwrap().to_bytes();
                (status, serde_json::from_slice::<serde_json::Value>(&body).unwrap_or_default())
            }
        };
        let (s_g, gauss) = get(base.to_string()).await;
        let (s_c, cos) = get(format!("{base}&lsf=cos_g130m_lp4")).await;
        assert_eq!((s_g, s_c), (StatusCode::OK, StatusCode::OK));
        let field = |v: &serde_json::Value, k: &str| -> Vec<serde_json::Value> {
            v["spectra"].as_array().unwrap().iter().map(|s| s[k].clone()).collect()
        };
        assert_eq!(field(&gauss, "flux_true"), field(&cos, "flux_true"));
        assert_ne!(
            field(&gauss, "flux_lsf"),
            field(&cos, "flux_lsf"),
            "tabulated LSF must change the convolved flux"
        );

        let (s_bad, _) = get(format!("{base}&lsf=gaussian_magic")).await;
        assert_eq!(s_bad, StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn test_hf_cache_proxy_validation_and_portal_serving() {
        let tmp_cache_guard = crate::test_temp::TestTempDir::new("cgs-server-test-hf-cache-v4");
        let tmp_cache = tmp_cache_guard.path().to_path_buf();
        let hf_cached_file = tmp_cache.join("hf/test-repo/resolve/main/cube.bin");
        std::fs::create_dir_all(hf_cached_file.parent().unwrap()).unwrap();
        std::fs::write(&hf_cached_file, b"CGS_CUBE_BYTES_1234").unwrap();

        let portals_root = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join("portals");
        let state = AppState::new("ui/dist", &tmp_cache).with_portals_dir(&portals_root);
        let app = build_router(state);

        // 1. Reject disallowed host
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/hf-cache?url=https://evil.example/cube.bin")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        // 2. Reject path traversal
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/hf-cache?url=https://huggingface.co/datasets/tanmay-starslab/test/../../etc/passwd")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        // 3. Local SSD cache HIT returns exact bytes
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/hf-cache?url=https://huggingface.co/datasets/tanmay-starslab/test-repo/resolve/main/cube.bin")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers().get("x-cgs-cache").unwrap().to_str().unwrap(),
            "HIT"
        );
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(&bytes[..], b"CGS_CUBE_BYTES_1234");

        // 4. Bundled portals serve index.html if portals/ exists
        if portals_root.join("cgm/index.html").exists() {
            for portal in ["ism", "cgm", "icm", "igm"] {
                let resp = app
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri(format!("/portals/{portal}/index.html"))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp.status(), StatusCode::OK, "portal {portal} should serve 200");
                assert!(
                    resp.headers()
                        .get(header::CONTENT_TYPE)
                        .unwrap()
                        .to_str()
                        .unwrap()
                        .contains("text/html")
                );
            }
        }
        let _ = std::fs::remove_dir_all(&tmp_cache);
    }

    #[tokio::test]
    async fn test_multilevel_volume_endpoints() {
        let state = AppState::new("ui/dist", "/tmp/cgs-server-test-cache-ml");
        let app = build_router(state);

        // Open synthetic CGM snapshot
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

        // 1. POST /api/volume/multilevel (gas field nH -> 3 * N^3 uint8)
        let n = 16usize;
        let ml_body = serde_json::json!({
            "center_kpc": [0.0, 0.0, 0.0],
            "half_width_kpc": 200.0,
            "resolution": n,
            "field": "nH"
        });
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/volume/multilevel")
                    .header("content-type", "application/json")
                    .body(Body::from(ml_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers().get("x-cgs-dtype").unwrap().to_str().unwrap(),
            "u8"
        );
        assert_eq!(
            resp.headers().get("x-cgs-levels").unwrap().to_str().unwrap(),
            "5"
        );
        assert_eq!(
            resp.headers().get("x-cgs-channels").unwrap().to_str().unwrap(),
            "1"
        );
        let hw_hdr = resp
            .headers()
            .get("x-cgs-half-widths-kpc")
            .unwrap()
            .to_str()
            .unwrap()
            .to_string();
        let hws: Vec<f64> = hw_hdr.split(',').map(|s| s.parse().unwrap()).collect();
        assert_eq!(hws.len(), 5);
        assert!((hws[0] - 200.0).abs() < 1e-4);
        assert!((hws[1] - 50.0).abs() < 1e-4);
        assert!((hws[2] - 12.5).abs() < 1e-4);
        assert!((hws[3] - 3.125).abs() < 1e-4);
        assert!((hws[4] - 0.75).abs() < 1e-4);
        let lo: f32 = resp.headers().get("x-cgs-lo").unwrap().to_str().unwrap().parse().unwrap();
        let hi: f32 = resp.headers().get("x-cgs-hi").unwrap().to_str().unwrap().parse().unwrap();
        assert!(hi > lo);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(bytes.len(), 5 * n * n * n);

        // 2. POST /api/volume/multilevel (stars_gri -> 5 * 4 * N^3 RGBA8)
        let stars_body = serde_json::json!({
            "center_kpc": [0.0, 0.0, 0.0],
            "half_width_kpc": 200.0,
            "resolution": n,
            "field": "stars_gri"
        });
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/volume/multilevel")
                    .header("content-type", "application/json")
                    .body(Body::from(stars_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers().get("x-cgs-dtype").unwrap().to_str().unwrap(),
            "rgba8"
        );
        assert_eq!(
            resp.headers().get("x-cgs-channels").unwrap().to_str().unwrap(),
            "4"
        );
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(bytes.len(), 5 * 4 * n * n * n);

        // 3. GET /api/volume/multilevel (ion OVI + JSON metadata mode)
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/volume/multilevel?field=OVI&resolution=16&encoding=json")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let meta: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(meta["field_name"], "OVI");
        assert_eq!(meta["levels"].as_array().unwrap().len(), 5);
        assert!(meta["levels"][2]["non_empty_voxels"].as_u64().unwrap() > 0);
    }

    #[tokio::test]
    async fn test_local_viz_manifest_and_gzipped_cubes() {
        use flate2::read::GzDecoder;
        use std::io::Read;

        let portals_root = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join("portals");
        let state = AppState::new("ui/dist", "/tmp/cgs-server-test-cache-localviz")
            .with_portals_dir(&portals_root);
        let app = build_router(state);

        // Open a fast synthetic CGM snapshot
        let open_body = serde_json::json!({
            "path_or_preset": "demo-cgm",
            "num_cells": 20000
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

        // 1. GET /api/local-viz/manifest_v2.json?n=16
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/local-viz/manifest_v2.json?n=16")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let manifest: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(manifest["schema"], "tng50-viz/2");
        assert_eq!(manifest["levels"]["L0"]["n"], 16);
        assert_eq!(manifest["levels"]["S0"]["n"], 16);
        assert!(manifest["gas"]["fields"]["nH"]["cubes"]["L0"]["webp"].is_null());
        assert!(manifest["gas"]["fields"]["nH"]["cubes"]["L0"]["gz"]["path"]
            .as_str()
            .unwrap()
            .starts_with("gas/L0/nH.u8.gz"));
        assert!(manifest["stars"]["cubes"]["S0"]["gz"]["path"]
            .as_str()
            .unwrap()
            .starts_with("stars/S0/gri.rgba.gz"));

        // 2. GET /api/local-viz/gas/L0/nH.u8.gz?n=16 -> valid gzipped n^3 bytes
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/local-viz/gas/L0/nH.u8.gz?n=16")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers()
                .get(header::CACHE_CONTROL)
                .unwrap()
                .to_str()
                .unwrap(),
            "no-store"
        );
        let gz_bytes = resp.into_body().collect().await.unwrap().to_bytes();
        assert!(gz_bytes.len() >= 2 && gz_bytes[0] == 0x1f && gz_bytes[1] == 0x8b);
        let mut raw_gas = Vec::new();
        GzDecoder::new(&gz_bytes[..])
            .read_to_end(&mut raw_gas)
            .unwrap();
        assert_eq!(raw_gas.len(), 16 * 16 * 16);
        assert!(raw_gas.iter().any(|&b| b > 0));

        // 3. GET /api/local-viz/stars/S0/gri.rgba.gz?n=16 -> valid gzipped 4*n^3 RGBA8 bytes
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/local-viz/stars/S0/gri.rgba.gz?n=16")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let gz_stars = resp.into_body().collect().await.unwrap().to_bytes();
        assert!(gz_stars.len() >= 2 && gz_stars[0] == 0x1f && gz_stars[1] == 0x8b);
        let mut raw_stars = Vec::new();
        GzDecoder::new(&gz_stars[..])
            .read_to_end(&mut raw_stars)
            .unwrap();
        assert_eq!(raw_stars.len(), 4 * 16 * 16 * 16);

        // 4. GET /api/local-viz/luts/luts.json -> 200 JSON (if portals/cgm/data/luts exists)
        if portals_root.join("cgm/data/luts/luts.json").exists() {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/local-viz/luts/luts.json")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
        }

        // 5. Rapid multi-scale switching via object_id preserves query params in cube URLs
        //    and does NOT clobber the active local HDF5 / demo snapshot.
        let resp_ism = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/local-viz/manifest_v2.json?n=16&object_id=demo-ism-supernova_explosion_64_t29&scale=ISM&suite=TheWell-supernova_explosion_64&box_size=0.06")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_ism.status(), StatusCode::OK);
        let ism_manifest: serde_json::Value =
            serde_json::from_slice(&resp_ism.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        let ism_cube_path = ism_manifest["gas"]["fields"]["nH"]["cubes"]["L0"]["gz"]["path"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(
            ism_cube_path.contains("object_id=demo-ism-supernova_explosion_64_t29") && ism_cube_path.contains("scale=ISM"),
            "cube URL must stay self-contained for rapid scale switching: {ism_cube_path}"
        );

        // Fetch ISM cube directly via the returned manifest path while switching to ICM
        let resp_icm = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/local-viz/manifest_v2.json?n=16&object_id=demo-icm-cluster-0&scale=ICM&suite=TNG-Cluster&box_size=3200")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_icm.status(), StatusCode::OK);

        let resp_ism_cube = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/local-viz/{ism_cube_path}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_ism_cube.status(), StatusCode::OK);

        // Active local snapshot (demo-cgm) must still be intact after catalog object_id queries
        let resp_local = app
            .oneshot(
                Request::builder()
                    .uri("/api/local-viz/manifest_v2.json?n=16")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_local.status(), StatusCode::OK);
        let local_manifest: serde_json::Value =
            serde_json::from_slice(&resp_local.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(
            local_manifest["galaxy"]["subhalo_id"],
            manifest["galaxy"]["subhalo_id"],
            "catalog object_id requests must not clobber the active local snapshot"
        );
    }

    type TngsV2LineSpec<'a> = (&'a [u8; 8], f64, f64, f64, &'a [u16]);

    fn build_tngs_v2_sample(v_sys: f64, lines: &[TngsV2LineSpec<'_>]) -> Vec<u8> {
        let mut buf = Vec::new();
        buf.extend_from_slice(b"TNGS");
        buf.push(2u8); // version 2
        buf.push(lines.len() as u8);
        buf.extend_from_slice(&[0u8, 0u8]);
        buf.extend_from_slice(&v_sys.to_le_bytes());
        for (key, u0, du, rest, samples) in lines {
            buf.extend_from_slice(*key);
            buf.extend_from_slice(&(samples.len() as u32).to_le_bytes());
            buf.extend_from_slice(&[0u8; 4]);
            buf.extend_from_slice(&u0.to_le_bytes());
            buf.extend_from_slice(&du.to_le_bytes());
            buf.extend_from_slice(&rest.to_le_bytes());
            for &q in *samples {
                buf.extend_from_slice(&q.to_le_bytes());
            }
        }
        buf
    }

    #[test]
    fn test_decode_tngs_v1_v2_and_gzip() {
        use flate2::write::GzEncoder;
        use flate2::Compression;
        use std::io::Write;

        let raw_v2 = build_tngs_v2_sample(
            29.5,
            &[
                (b"HI\0\0\0\0\0\0", -1500.0, 1.0, 1215.67, &[65535, 32768, 0]),
                (b"OVI\0\0\0\0\0", -1000.0, 1.0, 1031.926, &[65535, 16384]),
                (b"MgX\0\0\0\0\0", -500.0, 1.0, 609.79, &[65535, 65535]), // unknown -> skipped
            ],
        );

        // 1. Raw TNGS v2 decode
        let dec = decode_tngs_bytes(&raw_v2, None).expect("raw v2 decode");
        assert_eq!(dec.version, 2);
        assert_eq!(dec.v_sys, Some(29.5));
        assert_eq!(dec.skipped, vec!["MgX".to_string()]);
        assert_eq!(dec.lines.len(), 2);
        let hi = &dec.lines["HI"];
        assert_eq!(hi.n, 3);
        assert!((hi.flux[0] - 1.0).abs() < 1e-6);
        assert!((hi.flux[1] - 32768.0 / 65535.0).abs() < 1e-6);
        assert!((hi.flux[2] - 0.0).abs() < 1e-6);

        // 2. Gzip-wrapped TNGS v2 decode
        let mut gz = GzEncoder::new(Vec::new(), Compression::default());
        gz.write_all(&raw_v2).unwrap();
        let gz_bytes = gz.finish().unwrap();
        assert_eq!(&gz_bytes[0..2], &[0x1f, 0x8b]);
        let dec_gz = decode_tngs_bytes(&gz_bytes, None).expect("gzip v2 decode");
        assert_eq!(dec_gz.lines["OVI"].n, 2);
        assert!((dec_gz.lines["OVI"].flux[1] - 16384.0 / 65535.0).abs() < 1e-6);

        // 3. Trailing bytes rejected
        let mut trailing = raw_v2.clone();
        trailing.push(0);
        assert!(decode_tngs_bytes(&trailing, None).is_err());

        // 4. Duplicate key rejected
        let dup = build_tngs_v2_sample(
            0.0,
            &[
                (b"HI\0\0\0\0\0\0", -100.0, 1.0, 1215.67, &[65535]),
                (b"HI\0\0\0\0\0\0", -100.0, 1.0, 1215.67, &[65535]),
            ],
        );
        assert!(decode_tngs_bytes(&dup, None).is_err());

        // 5. Legacy TNGS v1 decode
        let mut v1 = Vec::new();
        v1.extend_from_slice(b"TNGS");
        v1.push(1u8);
        v1.push(3u8);
        v1.extend_from_slice(&[0u8, 0u8]);
        for (rest, samples) in [
            (1031.926_f64, &[65535u16, 32768u16][..]),
            (1025.722_f64, &[65535u16][..]), // HILyb skipped
            (977.020_f64, &[0u16, 65535u16][..]),
        ] {
            let lam0 = rest * (1.0 - 500.0 / C_KMS);
            let dlg = rest * (1.0 / C_KMS);
            v1.extend_from_slice(&(samples.len() as u32).to_le_bytes());
            v1.extend_from_slice(&lam0.to_le_bytes());
            v1.extend_from_slice(&dlg.to_le_bytes());
            v1.extend_from_slice(&rest.to_le_bytes());
            v1.extend_from_slice(&[0u8; 8]);
            for &q in samples {
                v1.extend_from_slice(&q.to_le_bytes());
            }
        }
        let dec_v1 = decode_tngs_bytes(&v1, None).expect("v1 decode");
        assert_eq!(dec_v1.version, 1);
        assert_eq!(dec_v1.v_sys, None);
        assert_eq!(dec_v1.skipped, vec!["HILyb".to_string()]);
        assert_eq!(dec_v1.lines.len(), 2);
        assert!((dec_v1.lines["OVI"].u0 + 500.0).abs() < 1e-6);
        assert!((dec_v1.lines["CIII"].du - 1.0).abs() < 1e-6);
    }

    #[test]
    fn test_components_parsing_and_annotate_limits() {
        let raw = serde_json::json!({
            "comp_keys": ["v", "dv", "logN", "dlogN", "b", "db", "region", "flag", "EW"],
            "params_tag": "vpfit/2",
            "fitter": "sbi-vpfit",
            "entries": {
                "rand_b031_a334_s175141482": {
                    "OVI": [
                        [-24.5, 1.2, 14.0, 0.05, 22.0, 1.5, 0, 0, 120.0],
                        [15.0, null, 15.2, null, 18.0, null, 0, 1, 280.0]
                    ],
                    "HI": [
                        { "v": 0.0, "dv": 0.5, "logN": 20.1, "dlogN": 0.03, "b": 30.0, "db": 1.0, "region": 0, "flag": 65, "EW": 1850.0 }
                    ],
                    "aod": {
                        "OVI": [14.7, [[0, -100.0, 100.0, 14.7]]]
                    }
                }
            }
        });
        let parsed = parse_components_for_sightline(&raw, "rand_b031_a334_s175141482")
            .expect("components parsed");
        assert_eq!(parsed.ions["OVI"].len(), 2);
        assert!(!parsed.ions["OVI"][0].is_lower_limit);
        assert!(parsed.ions["OVI"][1].is_lower_limit);
        // N_tot = 10^14.7 = 5.01187e14, M = 10^14.0 = 1e14 -> pool = 4.01187e14 -> log10 = 14.603
        assert_eq!(parsed.ions["OVI"][1].log_n_lo, Some(14.603));
        // HI has SAT|DAMPED (65) -> NOT a lower limit
        assert!(!parsed.ions["HI"][0].is_lower_limit);
        assert_eq!(parsed.ions["HI"][0].log_n_lo, None);
    }

    #[tokio::test]
    async fn test_hosted_catalog_and_spectrum_endpoints() {
        use flate2::write::GzEncoder;
        use flate2::Compression;
        use std::io::Write;

        let portals_root = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join("portals");

        // 1. Validate all 4 bundled portal catalog.json files deserialize cleanly with unknown fields tolerated
        for portal in ["cgm", "ism", "icm", "igm"] {
            let p = portals_root.join(portal).join("data/catalog.json");
            if p.exists() {
                let bytes = std::fs::read(&p).unwrap();
                let cat: HostedCatalog = serde_json::from_slice(&bytes)
                    .unwrap_or_else(|e| panic!("failed parsing {portal}/data/catalog.json: {e}"));
                assert!(
                    !cat.entries.is_empty(),
                    "{portal}/data/catalog.json should contain sightlines"
                );
            }
        }

        // 2. End-to-end SSD-cached HF hosted catalog + gzipped TNGS v2 spectrum + components.json
        let tmp_cache_guard =
            crate::test_temp::TestTempDir::new("cgs-server-test-hosted-spectra");
        let tmp_cache = tmp_cache_guard.path().to_path_buf();
        let hf_obj_dir = tmp_cache.join("hf/tng50-mwm31-web-3/resolve/main/342447");
        std::fs::create_dir_all(hf_obj_dir.join("s")).unwrap();

        let catalog_json = serde_json::json!({
            "version": 2,
            "ions": ["HI", "OVI"],
            "galaxy": { "sim": "TNG50-1", "subhalo_id": 342447, "R200c_kpc": 403.6 },
            "entries": [{
                "id": "rand_b045_a120_s99",
                "orientation": "random",
                "b_kpc": 45.2,
                "azimuth_deg": 120.0,
                "v_sys": 12.5,
                "source": "library",
                "lines": ["HI", "OVI"],
                "logN": { "HI": 17.4, "OVI": 14.55 },
                "has_components": true,
                "rank": 1,
                "n_showcase_ions": 2,
                "star": true
            }]
        });
        std::fs::write(
            hf_obj_dir.join("catalog.json"),
            serde_json::to_vec(&catalog_json).unwrap(),
        )
        .unwrap();

        let raw_bin = build_tngs_v2_sample(
            12.5,
            &[
                (b"HI\0\0\0\0\0\0", -500.0, 1.0, 1215.67, &[65535, 16384, 65535]),
                (b"OVI\0\0\0\0\0", -500.0, 1.0, 1031.926, &[65535, 32768, 65535]),
            ],
        );
        let mut gz = GzEncoder::new(Vec::new(), Compression::default());
        gz.write_all(&raw_bin).unwrap();
        std::fs::write(
            hf_obj_dir.join("s/rand_b045_a120_s99.bin"),
            gz.finish().unwrap(),
        )
        .unwrap();

        let comps_json = serde_json::json!({
            "comp_keys": ["v", "dv", "logN", "dlogN", "b", "db", "region", "flag", "EW"],
            "entries": {
                "rand_b045_a120_s99": {
                    "OVI": [[10.0, 0.8, 14.55, 0.04, 24.0, 1.2, 0, 0, 195.0]]
                }
            }
        });
        std::fs::write(
            hf_obj_dir.join("components.json"),
            serde_json::to_vec(&comps_json).unwrap(),
        )
        .unwrap();

        let state = AppState::new("ui/dist", &tmp_cache).with_portals_dir(&portals_root);
        let app = build_router(state);

        let base_url = "https://huggingface.co/datasets/tanmay-starslab/tng50-mwm31-web-3/resolve/main/342447/";
        let resp_cat = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/hosted/catalog?base_url={base_url}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_cat.status(), StatusCode::OK);
        assert_eq!(resp_cat.headers().get("x-cgs-cache").unwrap(), "HIT");

        let resp_spec = app
            .oneshot(
                Request::builder()
                    .uri(format!(
                        "/api/hosted/spectrum?base_url={base_url}&sid=rand_b045_a120_s99"
                    ))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_spec.status(), StatusCode::OK);
        let body = resp_spec.into_body().collect().await.unwrap().to_bytes();
        let spec: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(spec["provenance"], "Hosted Atlas (stored spectra)");
        assert_eq!(spec["sid"], "rand_b045_a120_s99");
        assert_eq!(spec["tngs_version"], 2);
        assert_eq!(spec["lines"]["OVI"]["n"], 3);
        assert_eq!(spec["components"]["ions"]["OVI"][0]["logN"], 14.55);

        let _ = std::fs::remove_dir_all(&tmp_cache);
    }

    #[tokio::test]
    async fn test_fs_list_endpoint() {
        let tmp_root = std::env::temp_dir().join(format!(
            "cgs-server-test-fs-list-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_root);
        std::fs::create_dir_all(tmp_root.join("z_folder")).unwrap();
        std::fs::create_dir_all(tmp_root.join("a_folder")).unwrap();
        std::fs::create_dir_all(tmp_root.join(".hidden_dir")).unwrap();
        std::fs::write(tmp_root.join("snap_099.hdf5"), vec![0u8; 2048]).unwrap();
        std::fs::write(tmp_root.join("cutout.H5"), vec![1u8; 512]).unwrap();
        std::fs::write(tmp_root.join(".secret.hdf5"), vec![2u8; 64]).unwrap();
        std::fs::write(tmp_root.join("readme.txt"), b"ignore me").unwrap();

        let canon_root = crate::security::strip_windows_verbatim_prefix(
            std::fs::canonicalize(&tmp_root).unwrap(),
        );
        let state = AppState::new("ui/dist", "/tmp/cgs-server-test-cache-fs");
        let app = build_router(state);

        // 1. Explicit directory listing: sorted dirs first, then .hdf5/.h5 files, skipping dotfiles & non-HDF5
        let uri = format!("/api/fs/list?dir={}", canon_root.to_string_lossy());
        let resp = app
            .clone()
            .oneshot(Request::builder().uri(&uri).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let parsed: FsListResponse = serde_json::from_slice(&body).unwrap();

        assert_eq!(parsed.current_dir, canon_root.to_string_lossy());
        assert_eq!(
            parsed.parent_dir.as_deref(),
            canon_root.parent().and_then(|p| p.to_str())
        );

        let names: Vec<&str> = parsed.entries.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(
            names,
            vec!["a_folder", "z_folder", "cutout.H5", "snap_099.hdf5"]
        );

        assert!(parsed.entries[0].is_dir && !parsed.entries[0].is_hdf5);
        assert!(parsed.entries[1].is_dir && !parsed.entries[1].is_hdf5);
        assert!(!parsed.entries[2].is_dir && parsed.entries[2].is_hdf5);
        assert_eq!(parsed.entries[2].size_bytes, 512);
        assert!(!parsed.entries[3].is_dir && parsed.entries[3].is_hdf5);
        assert_eq!(parsed.entries[3].size_bytes, 2048);
        assert_eq!(
            parsed.entries[3].path,
            canon_root.join("snap_099.hdf5").to_string_lossy()
        );

        // 2. Default GET /api/fs/list (no dir query) returns valid current working dir / $HOME
        let resp_default = app
            .clone()
            .oneshot(Request::builder().uri("/api/fs/list").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(resp_default.status(), StatusCode::OK);
        let default_body = resp_default.into_body().collect().await.unwrap().to_bytes();
        let default_parsed: FsListResponse = serde_json::from_slice(&default_body).unwrap();
        assert!(!default_parsed.current_dir.is_empty());

        // 3. Nonexistent directory returns 400 BAD_REQUEST
        let resp_bad = app
            .oneshot(
                Request::builder()
                    .uri("/api/fs/list?dir=/nonexistent_cgs_dir_xyz_999999")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bad.status(), StatusCode::BAD_REQUEST);

        let _ = std::fs::remove_dir_all(&tmp_root);
    }

    #[tokio::test]
    async fn test_fs_read_endpoint() {
        let tmp_root = std::env::temp_dir().join(format!(
            "cgs-server-test-fs-read-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_root);
        std::fs::create_dir_all(&tmp_root).unwrap();

        let csv_path = tmp_root.join("spec.csv");
        let reg_path = tmp_root.join("regions.reg");
        let secret_path = tmp_root.join("secret.txt");
        let csv_content = "vel_kms,flux\n-100,1.0\n0,0.4\n100,1.0\n";
        let reg_content = "# Region file format: DS9 version 4.1\nfk5\ncircle(10.0,20.0,5\")\n";
        std::fs::write(&csv_path, csv_content).unwrap();
        std::fs::write(&reg_path, reg_content).unwrap();
        std::fs::write(&secret_path, "do-not-read").unwrap();

        let state = AppState::new("ui/dist", "/tmp/cgs-server-test-cache-fs-read");
        let app = build_router(state);

        // 1. Valid .csv and .reg files inside allowed roots return 200 with content
        let uri_csv = format!("/api/fs/read?path={}", csv_path.to_string_lossy());
        let resp_csv = app
            .clone()
            .oneshot(Request::builder().uri(&uri_csv).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(resp_csv.status(), StatusCode::OK);
        let body_csv = resp_csv.into_body().collect().await.unwrap().to_bytes();
        let parsed_csv: routes_system::FsReadResponse = serde_json::from_slice(&body_csv).unwrap();
        assert_eq!(parsed_csv.filename, "spec.csv");
        assert_eq!(parsed_csv.content, csv_content);

        let uri_reg = format!("/api/fs/read?path={}", reg_path.to_string_lossy());
        let resp_reg = app
            .clone()
            .oneshot(Request::builder().uri(&uri_reg).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(resp_reg.status(), StatusCode::OK);
        let body_reg = resp_reg.into_body().collect().await.unwrap().to_bytes();
        let parsed_reg: routes_system::FsReadResponse = serde_json::from_slice(&body_reg).unwrap();
        assert_eq!(parsed_reg.filename, "regions.reg");
        assert_eq!(parsed_reg.content, reg_content);

        // 2. Unsupported extension (.txt) and path traversal are rejected with 400
        let uri_txt = format!("/api/fs/read?path={}", secret_path.to_string_lossy());
        let resp_txt = app
            .clone()
            .oneshot(Request::builder().uri(&uri_txt).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(resp_txt.status(), StatusCode::BAD_REQUEST);

        let resp_trav = app
            .oneshot(
                Request::builder()
                    .uri("/api/fs/read?path=/tmp/../etc/passwd.csv")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_trav.status(), StatusCode::BAD_REQUEST);

        let _ = std::fs::remove_dir_all(&tmp_root);
    }

    #[tokio::test]
    async fn test_shared_portal_js_fallback() {
        // 1. Synthetic portals directory: verify `/portals/icm/js/raymarch.js` falls back to
        //    `portals/shared/js/raymarch.js` while portal-local override in `cgm` takes precedence.
        let tmp_portals = std::env::temp_dir().join(format!(
            "cgs-server-test-shared-js-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_portals);
        std::fs::create_dir_all(tmp_portals.join("shared/js")).unwrap();
        std::fs::create_dir_all(tmp_portals.join("cgm/js")).unwrap();
        std::fs::create_dir_all(tmp_portals.join("icm/js")).unwrap();
        std::fs::write(
            tmp_portals.join("shared/js/raymarch.js"),
            b"export const SHARED_RAYMARCH = true;\n",
        )
        .unwrap();
        std::fs::write(
            tmp_portals.join("cgm/js/raymarch.js"),
            b"export const CGM_RAYMARCH = true;\n",
        )
        .unwrap();

        let tmp_state = AppState::new("ui/dist", "/tmp/cgs-server-test-cache-shared-js")
            .with_portals_dir(&tmp_portals);
        let tmp_app = build_router(tmp_state);

        let resp_icm = tmp_app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/portals/icm/js/raymarch.js")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_icm.status(), StatusCode::OK);
        assert!(resp_icm
            .headers()
            .get(header::CONTENT_TYPE)
            .unwrap()
            .to_str()
            .unwrap()
            .contains("application/javascript"));
        assert_eq!(
            resp_icm
                .headers()
                .get("x-cgs-portal-source")
                .unwrap()
                .to_str()
                .unwrap(),
            "bundled-shared"
        );
        let icm_body = resp_icm.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(&icm_body[..], b"export const SHARED_RAYMARCH = true;\n");

        // Portal-specific copy takes precedence over shared copy
        let resp_cgm = tmp_app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/portals/cgm/js/raymarch.js")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_cgm.status(), StatusCode::OK);
        assert_eq!(
            resp_cgm
                .headers()
                .get("x-cgs-portal-source")
                .unwrap()
                .to_str()
                .unwrap(),
            "bundled"
        );
        let cgm_body = resp_cgm.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(&cgm_body[..], b"export const CGM_RAYMARCH = true;\n");

        // Unified3D falls back to CGM first, and to shared when absent in CGM
        std::fs::write(
            tmp_portals.join("shared/js/colormaps.js"),
            b"export const SHARED_CMAP = 1;\n",
        )
        .unwrap();
        let resp_u3d = tmp_app
            .oneshot(
                Request::builder()
                    .uri("/portals/unified3d/js/colormaps.js")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_u3d.status(), StatusCode::OK);
        assert_eq!(
            resp_u3d
                .headers()
                .get("x-cgs-portal-source")
                .unwrap()
                .to_str()
                .unwrap(),
            "bundled-shared"
        );

        let _ = std::fs::remove_dir_all(&tmp_portals);

        // 2. Real workspace `portals/` tree: verify deduplicated shared JS modules serve 200 OK
        //    with `application/javascript` across all portals and preserve per-portal overrides.
        let portals_root = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join("portals");
        let shared_colormaps = portals_root.join("shared/js/colormaps.js");
        if shared_colormaps.exists() {
            let expected_bytes = std::fs::read(&shared_colormaps).unwrap();
            let real_state = AppState::new("ui/dist", "/tmp/cgs-server-test-cache-shared-real")
                .with_portals_dir(&portals_root);
            let real_app = build_router(real_state);

            for uri in [
                "/portals/icm/js/colormaps.js",
                "/portals/cgm/js/colormaps.js",
                "/portals/igm/js/colormaps.js",
                "/portals/ism/js/colormaps.js",
                "/portals/unified3d/js/colormaps.js",
            ] {
                let resp = real_app
                    .clone()
                    .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
                    .await
                    .unwrap();
                assert_eq!(resp.status(), StatusCode::OK, "{uri} should serve 200 OK");
                assert!(resp
                    .headers()
                    .get(header::CONTENT_TYPE)
                    .unwrap()
                    .to_str()
                    .unwrap()
                    .contains("application/javascript"));
                assert_eq!(
                    resp.headers()
                        .get("x-cgs-portal-source")
                        .unwrap()
                        .to_str()
                        .unwrap(),
                    "bundled-shared",
                    "{uri} should be served from portals/shared/js/"
                );
                let body = resp.into_body().collect().await.unwrap().to_bytes();
                assert_eq!(&body[..], &expected_bytes[..]);
            }

            // Portal-specific tfeditor.js in CGM must still serve CGM's local override,
            // while ICM serves the shared deduped copy.
            if portals_root.join("cgm/js/tfeditor.js").exists()
                && portals_root.join("shared/js/tfeditor.js").exists()
            {
                let resp_cgm_tf = real_app
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri("/portals/cgm/js/tfeditor.js")
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp_cgm_tf.status(), StatusCode::OK);
                assert_eq!(
                    resp_cgm_tf
                        .headers()
                        .get("x-cgs-portal-source")
                        .unwrap()
                        .to_str()
                        .unwrap(),
                    "bundled"
                );

                let resp_icm_tf = real_app
                    .oneshot(
                        Request::builder()
                            .uri("/portals/icm/js/tfeditor.js")
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp_icm_tf.status(), StatusCode::OK);
                assert_eq!(
                    resp_icm_tf
                        .headers()
                        .get("x-cgs-portal-source")
                        .unwrap()
                        .to_str()
                        .unwrap(),
                    "bundled-shared"
                );
            }
        }
    }

    #[tokio::test]
    async fn test_portals_learn_offline_story_serving() {
        let portals_root = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../..")
            .join("portals");
        let story_index = portals_root.join("learn/how-a-spectrum-is-made/index.html");
        if !story_index.exists() {
            return;
        }
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-learn-story-test-{}",
            std::process::id()
        ));
        let state = AppState::new("ui/dist", &tmp_cache).with_portals_dir(&portals_root);
        let app = build_router(state);

        // 1. Trailing-slash story root and all 5 original cases serve 200 OK text/html
        for uri in [
            "/portals/learn/how-a-spectrum-is-made/",
            "/portals/learn/how-a-spectrum-is-made/index.html",
            "/portals/learn/how-a-spectrum-is-made/clean/",
            "/portals/learn/how-a-spectrum-is-made/damped/",
            "/portals/learn/how-a-spectrum-is-made/empty/",
            "/portals/learn/how-a-spectrum-is-made/hot/",
            "/portals/learn/how-a-spectrum-is-made/multiphase/",
        ] {
            let resp = app
                .clone()
                .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK, "{uri} should return 200 OK");
            let ct = resp
                .headers()
                .get(header::CONTENT_TYPE)
                .unwrap()
                .to_str()
                .unwrap();
            assert!(ct.starts_with("text/html"), "{uri} content-type={ct}");
        }

        // 2. Bare directory routes redirect to trailing-slash preserving query string
        for (uri, expected_loc) in [
            (
                "/portals/learn/how-a-spectrum-is-made?embed=1",
                "/portals/learn/how-a-spectrum-is-made/?embed=1",
            ),
            (
                "/portals/learn/how-a-spectrum-is-made/clean?embed=1",
                "/portals/learn/how-a-spectrum-is-made/clean/?embed=1",
            ),
        ] {
            let resp = app
                .clone()
                .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(
                resp.status(),
                StatusCode::TEMPORARY_REDIRECT,
                "{uri} should redirect to trailing slash"
            );
            assert_eq!(
                resp.headers()
                    .get(header::LOCATION)
                    .unwrap()
                    .to_str()
                    .unwrap(),
                expected_loc
            );
        }

        // 3. Local Three.js bundle, ../../ shared JS, fonts, icons, and m4a audio serve 200 OK
        for (uri, expected_ct_prefix) in [
            (
                "/portals/learn/how-a-spectrum-is-made/vendor/three/three.module.min.js",
                "application/javascript",
            ),
            (
                "/portals/learn/how-a-spectrum-is-made/vendor/three/three.core.min.js",
                "application/javascript",
            ),
            ("/portals/js/fit.js", "application/javascript"),
            ("/portals/js/vizdata.js", "application/javascript"),
            ("/portals/js/colormaps.js", "application/javascript"),
            ("/portals/js/state.js", "application/javascript"),
            ("/portals/js/raymarch.js", "application/javascript"),
            ("/portals/js/volcore.js", "application/javascript"),
            ("/portals/js/tf.js", "application/javascript"),
            ("/portals/js/liquidbg.js", "application/javascript"),
            ("/portals/fonts/space-grotesk-latin.woff2", "font/woff2"),
            (
                "/portals/fonts/newsreader/newsreader-display-latin.woff2",
                "font/woff2",
            ),
            ("/portals/img/icon/icon.svg", "image/svg+xml"),
            ("/portals/favicon.ico", "image/x-icon"),
            (
                "/portals/data/s/rand_b062_a062.bin",
                "application/octet-stream",
            ),
            (
                "/portals/learn/how-a-spectrum-is-made/media/music.json",
                "application/json",
            ),
        ] {
            let resp = app
                .clone()
                .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK, "{uri} should return 200 OK");
            let ct = resp
                .headers()
                .get(header::CONTENT_TYPE)
                .unwrap()
                .to_str()
                .unwrap();
            assert!(
                ct.starts_with(expected_ct_prefix),
                "{uri} expected {expected_ct_prefix}, got {ct}"
            );
        }
    }

    #[tokio::test]
    async fn test_api_stats_missing_cache_dir() {
        let missing_dir = std::env::temp_dir().join(format!(
            "cgs-server-stats-nonexistent-{}-{}",
            std::process::id(),
            987654321
        ));
        let _ = std::fs::remove_dir_all(&missing_dir);

        let app = build_router(AppState::new("ui/dist", &missing_dir));
        let resp = app
            .oneshot(
                Request::builder()
                    .uri("/api/stats")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);

        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let stats: StatsResponse = serde_json::from_slice(&body).unwrap();
        assert_eq!(stats.cache_files, 0);
        assert_eq!(stats.cache_mb, 0.0);
        assert!(stats.scales.is_empty());
        assert_eq!(stats.core_version, env!("CARGO_PKG_VERSION"));
        if let Some(rss) = stats.process_rss_mb {
            assert!(rss >= 0.0 && rss.is_finite());
        }
    }

    #[tokio::test]
    async fn test_api_stats_populated_cache_dir() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-stats-populated-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_cache);
        std::fs::create_dir_all(tmp_cache.join("cgm/nested")).unwrap();
        std::fs::create_dir_all(tmp_cache.join("hf/icm-atlas")).unwrap();
        std::fs::create_dir_all(tmp_cache.join("ism")).unwrap();

        std::fs::write(tmp_cache.join("cgm/a.bin"), vec![1_u8; 2048]).unwrap();
        std::fs::write(tmp_cache.join("cgm/nested/b.bin"), vec![2_u8; 4096]).unwrap();
        std::fs::write(tmp_cache.join("hf/icm-atlas/c.bin"), vec![3_u8; 8192]).unwrap();
        // Persistent user/lab state outside allowlisted cache subdirs must be excluded from cache stats
        std::fs::write(tmp_cache.join("remote_profiles.json"), vec![b'x'; 1024]).unwrap();
        std::fs::create_dir_all(tmp_cache.join("labs/jobs/lab-1")).unwrap();
        std::fs::write(tmp_cache.join("labs/jobs/lab-1/state.json"), vec![b'y'; 512]).unwrap();

        let app = build_router(AppState::new("ui/dist", &tmp_cache));
        let resp = app
            .oneshot(
                Request::builder()
                    .uri("/api/stats")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);

        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let stats: StatsResponse = serde_json::from_slice(&body).unwrap();
        let expected_bytes = 2048_u64 + 4096 + 8192;
        let expected_mb = (expected_bytes as f64) / (1024.0 * 1024.0);

        assert_eq!(stats.cache_files, 3);
        assert!(
            (stats.cache_mb - expected_mb).abs() < 1e-12,
            "cache_mb mismatch: got {}, expected {}",
            stats.cache_mb,
            expected_mb
        );
        assert_eq!(stats.scales.get("cgm"), Some(&2));
        assert_eq!(stats.scales.get("hf"), Some(&1));
        assert_eq!(stats.scales.get("ism"), Some(&0));
        assert_eq!(stats.core_version, env!("CARGO_PKG_VERSION"));
        assert!(stats.process_rss_mb.unwrap_or(0.0) > 0.0);

        let _ = std::fs::remove_dir_all(&tmp_cache);
    }

    #[tokio::test]
    async fn test_api_cloudy_ion_locus_endpoint() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-cloudy-locus-{}",
            std::process::id()
        ));
        let app = build_router(AppState::new("ui/dist", &tmp_cache));

        // 1. Valid OVI query at z=0
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/ion-locus?ion=OVI&z=0")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let slice: CloudyIonSlice = serde_json::from_slice(&body).unwrap();
        assert_eq!(slice.ion, "OVI");
        assert_eq!(slice.z, 0.0);
        assert_eq!(slice.grid.len(), slice.log_t_axis.len());
        assert_eq!(slice.grid[0].len(), slice.log_nh_axis.len());
        assert!(slice.f_max > 0.1, "expected OVI f_max > 0.1, got {}", slice.f_max);
        assert!(
            (5.2..=5.7).contains(&slice.cie_peak_log_t),
            "expected OVI cie_peak_log_t in [5.2, 5.7], got {}",
            slice.cie_peak_log_t
        );

        // 2. Unknown ion returns 400 BAD_REQUEST
        let resp_bad = app
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/ion-locus?ion=NotAnIon&z=0")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bad.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn test_api_cache_clear_endpoint() {
        let pid = std::process::id();
        let tmp_cache = std::env::temp_dir().join(format!("cgs-server-cache-clear-{pid}"));
        let external_dir = std::env::temp_dir().join(format!("cgs-server-cache-external-{pid}"));
        let _ = std::fs::remove_dir_all(&tmp_cache);
        let _ = std::fs::remove_dir_all(&external_dir);

        std::fs::create_dir_all(tmp_cache.join("hf/cgm-atlas")).unwrap();
        std::fs::create_dir_all(tmp_cache.join("ism/nested")).unwrap();
        std::fs::create_dir_all(tmp_cache.join("cgm")).unwrap();
        std::fs::create_dir_all(tmp_cache.join("labs/jobs/lab-1")).unwrap();
        std::fs::create_dir_all(tmp_cache.join("slurm_jobs")).unwrap();
        std::fs::create_dir_all(&external_dir).unwrap();

        std::fs::write(tmp_cache.join("hf/cgm-atlas/cube.bin"), vec![1_u8; 4096]).unwrap();
        std::fs::write(tmp_cache.join("ism/nested/meta.json"), vec![b'a'; 2048]).unwrap();
        std::fs::write(tmp_cache.join("cgm/top.bin"), vec![9_u8; 1024]).unwrap();

        // Persistent user/lab state in shared cache_dir must NEVER be deleted by /api/cache/clear.
        let persistent_files = [
            tmp_cache.join("remote_profiles.json"),
            tmp_cache.join("backends_modes.json"),
            tmp_cache.join("orchestrator_dags.json"),
            tmp_cache.join("slurm_jobs/job-1.json"),
            tmp_cache.join("labs/jobs/lab-1/state.json"),
        ];
        for p in &persistent_files {
            std::fs::write(p, br#"{"keep":true}"#).unwrap();
        }

        let external_file = external_dir.join("do_not_delete.txt");
        std::fs::write(&external_file, b"precious").unwrap();

        #[cfg(unix)]
        {
            let _ = std::os::unix::fs::symlink(
                &external_file,
                tmp_cache.join("external_link.txt"),
            );
        }

        let app = build_router(AppState::new("ui/dist", &tmp_cache));

        // Warm /api/stats first to verify /api/cache/clear invalidates the 5s TTL stats cache.
        let resp_before = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/stats")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_before.status(), StatusCode::OK);
        let before_body = resp_before.into_body().collect().await.unwrap().to_bytes();
        let stats_before: StatsResponse = serde_json::from_slice(&before_body).unwrap();
        assert_eq!(stats_before.cache_files, 3);

        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/cache/clear")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let cleared: CacheClearResponse = serde_json::from_slice(&body).unwrap();
        let expected_bytes = 4096_u64 + 2048 + 1024;
        let expected_mb = (expected_bytes as f64) / (1024.0 * 1024.0);

        assert_eq!(cleared.cleared_files, 3);
        assert!(
            (cleared.freed_mb - expected_mb).abs() < 1e-12,
            "freed_mb mismatch: got {}, expected {}",
            cleared.freed_mb,
            expected_mb
        );

        // Verify /api/stats now reports 0 cached files and external target file is untouched
        let resp_stats = app
            .oneshot(
                Request::builder()
                    .uri("/api/stats")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_stats.status(), StatusCode::OK);
        let stats_body = resp_stats.into_body().collect().await.unwrap().to_bytes();
        let stats: StatsResponse = serde_json::from_slice(&stats_body).unwrap();
        assert_eq!(stats.cache_files, 0);
        assert_eq!(stats.cache_mb, 0.0);
        assert!(external_file.exists(), "external file outside cache_dir must never be touched");
        assert!(tmp_cache.exists(), "cache_dir root directory should remain intact");
        for p in &persistent_files {
            assert!(
                p.is_file(),
                "persistent state file must survive POST /api/cache/clear: {}",
                p.display()
            );
        }

        let _ = std::fs::remove_dir_all(&tmp_cache);
        let _ = std::fs::remove_dir_all(&external_dir);
    }

    #[tokio::test]
    async fn test_api_kinematics_cog_valid_and_normalized_ions() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-kinematics-cog-valid-{}",
            std::process::id()
        ));
        let app = build_router(AppState::new("ui/dist", &tmp_cache));

        // 1. Standard OVI query with explicit b=10,25,50
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/kinematics/cog?ion=OVI&b=10,25,50")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let cog: CogResponse = serde_json::from_slice(&body).unwrap();
        assert_eq!(cog.ion, "OVI");
        assert!((cog.lambda0_a - 1031.9261).abs() < 1e-4);
        assert!((cog.f_osc - 0.1325).abs() < 1e-4);
        assert!(cog.gamma_s > 1e8);
        assert_eq!(cog.log_n_grid.len(), 61);
        assert_eq!(cog.curves.len(), 3);
        assert_eq!(
            cog.curves.iter().map(|c| c.b_kms).collect::<Vec<_>>(),
            vec![10.0, 25.0, 50.0]
        );
        for curve in &cog.curves {
            assert_eq!(curve.ew_ma.len(), cog.log_n_grid.len());
            assert_eq!(curve.log_ew_ma.len(), cog.log_n_grid.len());
            for i in 1..curve.ew_ma.len() {
                assert!(curve.ew_ma[i] > curve.ew_ma[i - 1]);
                assert!(curve.log_ew_ma[i].is_finite());
            }
        }

        // 2. Normalized ion aliases ("HI 1216" -> "HI", "MgII 2796" -> "MgII" with default b)
        let resp_hi = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/kinematics/cog?ion=HI%201216&b=10,25,50")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_hi.status(), StatusCode::OK);
        let hi_body = resp_hi.into_body().collect().await.unwrap().to_bytes();
        let hi_cog: CogResponse = serde_json::from_slice(&hi_body).unwrap();
        assert_eq!(hi_cog.ion, "HI");
        assert_eq!(hi_cog.curves.len(), 3);
        // Verify DLA damping wing sqrt(10) scaling on grid indices 54 (20.5) vs 60 (21.5)
        let ew_205 = hi_cog.curves[1].ew_ma[54];
        let ew_215 = hi_cog.curves[1].ew_ma[60];
        assert!(((ew_215 / ew_205) - 10.0_f64.sqrt()).abs() / 10.0_f64.sqrt() < 0.03);

        let resp_mg = app
            .oneshot(
                Request::builder()
                    .uri("/api/kinematics/cog?ion=MgII%202796")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_mg.status(), StatusCode::OK);
        let mg_body = resp_mg.into_body().collect().await.unwrap().to_bytes();
        let mg_cog: CogResponse = serde_json::from_slice(&mg_body).unwrap();
        assert_eq!(mg_cog.ion, "MgII");
        assert_eq!(mg_cog.curves.len(), 3);
    }

    #[tokio::test]
    async fn test_api_kinematics_cog_rejects_unknown_ion_and_invalid_b() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-kinematics-cog-err-{}",
            std::process::id()
        ));
        let app = build_router(AppState::new("ui/dist", &tmp_cache));

        let resp_unknown = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/kinematics/cog?ion=NotAnIon&b=10,25,50")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_unknown.status(), StatusCode::BAD_REQUEST);
        let body_u = resp_unknown.into_body().collect().await.unwrap().to_bytes();
        let err_u: serde_json::Value = serde_json::from_slice(&body_u).unwrap();
        assert!(err_u["error"].as_str().unwrap_or("").contains("Unknown ion"));

        let resp_bad_b = app
            .oneshot(
                Request::builder()
                    .uri("/api/kinematics/cog?ion=OVI&b=-5,abc")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bad_b.status(), StatusCode::BAD_REQUEST);
        let body_b = resp_bad_b.into_body().collect().await.unwrap().to_bytes();
        let err_b: serde_json::Value = serde_json::from_slice(&body_b).unwrap();
        assert!(err_b["error"].as_str().unwrap_or("").contains("Invalid Doppler"));
    }

    #[tokio::test]
    async fn test_api_telemetry_fast_repeat_latency() {
        let state = AppState::new("ui/dist", "/tmp/cgs-server-test-telemetry-latency");
        let app = build_router(state);

        // Warm up OnceLock & TTL caches (page size, total RAM, CPU count, disk stats)
        let warmup = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/telemetry")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(warmup.status(), StatusCode::OK);

        let mut samples = Vec::with_capacity(20);
        for _ in 0..20 {
            let t0 = Instant::now();
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/telemetry")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let body = resp.into_body().collect().await.unwrap().to_bytes();
            let elapsed = t0.elapsed();
            samples.push(elapsed);

            let tel: serde_json::Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(tel["version"].as_str(), Some(ENGINE_VERSION));
            assert!(tel["cpu_cores"].as_u64().unwrap_or(0) > 0);
            assert!(
                tel["ram_used_mb"].as_u64().unwrap_or(0) > 0,
                "expected positive ram_used_mb, got {:?}",
                tel["ram_used_mb"]
            );
            assert!(
                tel["ram_total_mb"].as_u64().unwrap_or(0) > 0,
                "expected positive ram_total_mb, got {:?}",
                tel["ram_total_mb"]
            );
            assert!(tel.get("engine_mode").is_some());
            assert!(tel.get("total_raycasts").is_some());
            assert!(tel.get("total_voxelizations").is_some());
        }

        samples.sort();
        let median = samples[samples.len() / 2];
        eprintln!(
            "[bench] GET /api/telemetry x20: min={:.3} ms median={:.3} ms max={:.3} ms",
            samples[0].as_secs_f64() * 1000.0,
            median.as_secs_f64() * 1000.0,
            samples[samples.len() - 1].as_secs_f64() * 1000.0
        );
        cgs_core::perf_accel::budget::check("GET /api/telemetry median", median, Duration::from_secs_f64(0.002));
    }

    #[tokio::test]
    async fn test_api_stats_ttl_cache_repeat_hits_and_invalidation() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-stats-ttl-cache-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_cache);
        std::fs::create_dir_all(tmp_cache.join("cgm")).unwrap();
        std::fs::write(tmp_cache.join("cgm/first.bin"), vec![1_u8; 2048]).unwrap();

        let state = AppState::new("ui/dist", &tmp_cache);
        let app = build_router(state.clone());

        // 1. Cold call populates the 5s TTL cache
        let resp1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/stats")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp1.status(), StatusCode::OK);
        let body1 = resp1.into_body().collect().await.unwrap().to_bytes();
        let stats1: StatsResponse = serde_json::from_slice(&body1).unwrap();
        assert_eq!(stats1.cache_files, 1);
        assert!(stats1.process_rss_mb.unwrap_or(0.0) > 0.0);

        // 2. Mutate directory on disk directly; repeat calls within 5s TTL must serve cached hit
        std::fs::write(tmp_cache.join("cgm/second.bin"), vec![2_u8; 4096]).unwrap();

        let mut hit_samples = Vec::with_capacity(10);
        for _ in 0..10 {
            let t0 = Instant::now();
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/stats")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let body = resp.into_body().collect().await.unwrap().to_bytes();
            hit_samples.push(t0.elapsed());

            let cached: StatsResponse = serde_json::from_slice(&body).unwrap();
            assert_eq!(cached.cache_files, 1);
            assert_eq!(cached.scales.get("cgm"), Some(&1));
            assert_eq!(cached.process_rss_mb, stats1.process_rss_mb);
        }
        hit_samples.sort();
        let hit_median = hit_samples[hit_samples.len() / 2];
        eprintln!(
            "[bench] GET /api/stats (cached hit) x10: min={:.3} ms median={:.3} ms max={:.3} ms",
            hit_samples[0].as_secs_f64() * 1000.0,
            hit_median.as_secs_f64() * 1000.0,
            hit_samples[hit_samples.len() - 1].as_secs_f64() * 1000.0
        );
        cgs_core::perf_accel::budget::check("cached GET /api/stats median", hit_median, Duration::from_secs_f64(0.002));

        // 3. Explicit invalidation forces fresh directory scan on next call
        state.invalidate_stats_cache();
        let resp_fresh = app
            .oneshot(
                Request::builder()
                    .uri("/api/stats")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_fresh.status(), StatusCode::OK);
        let body_fresh = resp_fresh.into_body().collect().await.unwrap().to_bytes();
        let fresh: StatsResponse = serde_json::from_slice(&body_fresh).unwrap();
        assert_eq!(fresh.cache_files, 2);
        assert_eq!(fresh.scales.get("cgm"), Some(&2));

        let _ = std::fs::remove_dir_all(&tmp_cache);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn test_linux_proc_memory_readers() {
        let page_size = linux_page_size();
        assert!(page_size >= 4096 && page_size.is_power_of_two());
        let rss_bytes = linux_process_rss_bytes().expect("/proc/self/statm should be readable");
        assert!(rss_bytes > 0);
        let total_bytes =
            linux_total_memory_bytes().expect("/proc/meminfo MemTotal should be readable");
        assert!(total_bytes > 0);
    }

    #[tokio::test]
    async fn test_api_cloudy_ion_ratio_valid_and_defaults() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-cloudy-ratio-valid-{}",
            std::process::id()
        ));
        let app = build_router(AppState::new("ui/dist", &tmp_cache));

        // 1. Default z=0.0, log_z=-0.5 (0.3 Z_sun CGM) for OVI/HI
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/ion-ratio?ion_num=OVI&ion_den=HI")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let ratio: CloudyIonRatio = serde_json::from_slice(&body).unwrap();
        assert_eq!(ratio.ion_num, "OVI");
        assert_eq!(ratio.ion_den, "HI");
        assert_eq!(ratio.z, 0.0);
        assert!((ratio.log_z_sun_assumed - (-0.5)).abs() < 1e-12);
        assert!(ratio.cie_ratio_min <= ratio.cie_ratio_peak);
        assert!(ratio.cie_ratio_peak <= ratio.cie_ratio_max);
        assert_eq!(ratio.cie_log_ratio_min, ratio.cie_ratio_min);
        assert_eq!(ratio.cie_log_ratio_max, ratio.cie_ratio_max);
        assert_eq!(ratio.cie_peak_log_ratio, ratio.cie_ratio_peak);
        assert!(ratio.pie_ratio_min <= ratio.pie_ratio_peak);
        assert!(ratio.pie_ratio_peak <= ratio.pie_ratio_max);
        assert_eq!(ratio.pie_log_ratio_min, ratio.pie_ratio_min);
        assert_eq!(ratio.pie_log_ratio_max, ratio.pie_ratio_max);
        assert_eq!(ratio.pie_peak_log_ratio, ratio.pie_ratio_peak);
        assert!(
            (5.2..=5.7).contains(&ratio.cie_peak_log_t),
            "expected OVI/HI cie_peak_log_t in [5.2, 5.7], got {}",
            ratio.cie_peak_log_t
        );

        // 2. Normalized aliases ("OVI 1032" -> "OVI", "HI 1216" -> "HI") match canonical ratio
        let resp_alias = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/ion-ratio?ion_num=OVI%201032&ion_den=HI%201216&z=0.0")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_alias.status(), StatusCode::OK);
        let body_alias = resp_alias.into_body().collect().await.unwrap().to_bytes();
        let alias_ratio: CloudyIonRatio = serde_json::from_slice(&body_alias).unwrap();
        assert_eq!(alias_ratio.ion_num, "OVI");
        assert_eq!(alias_ratio.ion_den, "HI");
        assert!((alias_ratio.cie_ratio_peak - ratio.cie_ratio_peak).abs() < 1e-12);
        assert!((alias_ratio.pie_ratio_peak - ratio.pie_ratio_peak).abs() < 1e-12);

        // 3. Normalized aliases + explicit z and log_z for CIV / SiIV
        let resp_civ = app
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/ion-ratio?ion_num=C%20IV%201548&ion_den=SiIV%201394&z=0.5&log_z=0.0")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_civ.status(), StatusCode::OK);
        let body_civ = resp_civ.into_body().collect().await.unwrap().to_bytes();
        let civ_ratio: CloudyIonRatio = serde_json::from_slice(&body_civ).unwrap();
        assert_eq!(civ_ratio.ion_num, "CIV");
        assert_eq!(civ_ratio.ion_den, "SiIV");
        assert!((civ_ratio.z - 0.5).abs() < 1e-12);
        assert!((civ_ratio.log_z_sun_assumed - 0.0).abs() < 1e-12);
        assert!((-1.5..=2.5).contains(&civ_ratio.cie_ratio_peak));
    }

    #[tokio::test]
    async fn test_api_cloudy_ion_ratio_rejects_unknown_ion() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-cloudy-ratio-err-{}",
            std::process::id()
        ));
        let app = build_router(AppState::new("ui/dist", &tmp_cache));

        let resp_bad_num = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/ion-ratio?ion_num=NotAnIon&ion_den=HI&z=0.0&log_z=-0.5")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bad_num.status(), StatusCode::BAD_REQUEST);
        let body_n = resp_bad_num.into_body().collect().await.unwrap().to_bytes();
        let err_n: serde_json::Value = serde_json::from_slice(&body_n).unwrap();
        assert!(err_n["error"].as_str().unwrap_or("").contains("Unknown ion"));

        let resp_bad_den = app
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/ion-ratio?ion_num=OVI&ion_den=BogusIon&z=0.0&log_z=-0.5")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bad_den.status(), StatusCode::BAD_REQUEST);
        let body_d = resp_bad_den.into_body().collect().await.unwrap().to_bytes();
        let err_d: serde_json::Value = serde_json::from_slice(&body_d).unwrap();
        assert!(err_d["error"].as_str().unwrap_or("").contains("Unknown ion"));
    }

    #[tokio::test]
    async fn test_live_rpc_get_state_capabilities() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-live-rpc-state-{}",
            std::process::id()
        ));
        let state = AppState::new("ui/dist", &tmp_cache);

        let reply_raw = live_rpc::dispatch_jsonrpc_message(
            &state,
            r#"{"jsonrpc":"2.0","id":1,"method":"get_state","params":{}}"#,
        )
        .await
        .expect("get_state should return a JSON-RPC response");
        let reply: serde_json::Value = serde_json::from_str(&reply_raw).unwrap();
        assert_eq!(reply["jsonrpc"], "2.0");
        assert_eq!(reply["id"], 1);
        assert!(reply.get("error").is_none());
        let res = &reply["result"];
        assert_eq!(res["capabilities"]["projection_bounds_supported"], true);
        assert_eq!(res["capabilities"]["roi_bundle_supported"], true);
        assert_eq!(res["capabilities"]["ions_supported"], 16);
        assert_eq!(res["depth_bounds"]["start_dist"], 0.0);
        assert_eq!(res["depth_bounds"]["dist_max"], 1.0);
        assert_eq!(res["projection"], "perspective");
    }

    #[tokio::test]
    async fn test_live_rpc_set_projection_bounds_and_superseded_guard() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-live-rpc-bounds-{}",
            std::process::id()
        ));
        let state = AppState::new("ui/dist", &tmp_cache).with_demo();
        let mut rx = state.live_rpc.subscribe();

        // Advance sequence to 5 with valid bounds
        let ok_raw = live_rpc::dispatch_jsonrpc_message(
            &state,
            r#"{"jsonrpc":"2.0","id":2,"method":"set_projection_bounds","params":{"start_dist":0.15,"dist_max":0.85,"sequence":5}}"#,
        )
        .await
        .unwrap();
        let ok_resp: serde_json::Value = serde_json::from_str(&ok_raw).unwrap();
        assert!(ok_resp.get("error").is_none(), "unexpected error: {ok_resp}");
        assert_eq!(ok_resp["result"]["sequence"], 5);
        assert!((ok_resp["result"]["depth_bounds"]["start_dist"].as_f64().unwrap() - 0.15).abs() < 1e-9);
        assert!((ok_resp["result"]["depth_bounds"]["dist_max"].as_f64().unwrap() - 0.85).abs() < 1e-9);

        // Verify connected UI subscriber received the broadcast notification
        let bcast_str = rx.try_recv().expect("expected state_updated broadcast");
        let bcast: serde_json::Value = serde_json::from_str(&bcast_str).unwrap();
        assert_eq!(bcast["method"], "state_updated");
        assert_eq!(bcast["params"]["change"], "projection_bounds");
        assert_eq!(bcast["params"]["state"]["sequence"], 5);

        // Stale sequence (3 <= 5) MUST be rejected with Superseded (-32001)
        let stale_raw = live_rpc::dispatch_jsonrpc_message(
            &state,
            r#"{"jsonrpc":"2.0","id":3,"method":"set_projection_bounds","params":{"start_dist":0.25,"dist_max":0.75,"sequence":3}}"#,
        )
        .await
        .unwrap();
        let stale_resp: serde_json::Value = serde_json::from_str(&stale_raw).unwrap();
        assert_eq!(stale_resp["error"]["code"], live_rpc::RPC_ERR_SUPERSEDED);
        assert_eq!(stale_resp["error"]["message"], "Superseded");
        assert_eq!(stale_resp["error"]["data"]["current_sequence"], 5);

        // Bounds remain unchanged after rejected stale request
        let cur = state.live_rpc.snapshot_state();
        assert!((cur.depth_bounds.start_dist - 0.15).abs() < 1e-9);
        assert!((cur.depth_bounds.dist_max - 0.85).abs() < 1e-9);

        // Stale get_frame (sequence 4 < 5) is also Superseded; current sequence 5 succeeds with float32 payload
        let stale_frame_raw = live_rpc::dispatch_jsonrpc_message(
            &state,
            r#"{"jsonrpc":"2.0","id":4,"method":"get_frame","params":{"nx":4,"ny":4,"sequence":4}}"#,
        )
        .await
        .unwrap();
        let stale_frame: serde_json::Value = serde_json::from_str(&stale_frame_raw).unwrap();
        assert_eq!(stale_frame["error"]["code"], live_rpc::RPC_ERR_SUPERSEDED);
        assert_eq!(stale_frame["error"]["message"], "Superseded");

        let ok_frame_raw = live_rpc::dispatch_jsonrpc_message(
            &state,
            r#"{"jsonrpc":"2.0","id":5,"method":"get_frame","params":{"nx":4,"ny":4,"sequence":5,"components":["value","weight"]}}"#,
        )
        .await
        .unwrap();
        let ok_frame: serde_json::Value = serde_json::from_str(&ok_frame_raw).unwrap();
        assert!(ok_frame.get("error").is_none(), "unexpected get_frame error: {ok_frame}");
        assert_eq!(ok_frame["result"]["nx"], 4);
        assert_eq!(ok_frame["result"]["ny"], 4);
        assert!(ok_frame["result"]["value_f32_b64"].as_str().unwrap().len() > 8);
        assert!(ok_frame["result"]["weight_f32_b64"].as_str().unwrap().len() > 8);
    }

    #[tokio::test]
    async fn test_live_rpc_token_auth_enforcement() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-live-rpc-auth-{}",
            std::process::id()
        ));
        let state = AppState::new("ui/dist", &tmp_cache).with_live_token("secret-thor-token");
        let app = build_router(state);

        // 1. Direct helper check for query param & Authorization Bearer header
        let mut good_headers = HeaderMap::new();
        good_headers.insert(
            header::AUTHORIZATION,
            HeaderValue::from_static("Bearer secret-thor-token"),
        );
        assert!(live_rpc::verify_live_token(
            Some("secret-thor-token"),
            Some("secret-thor-token"),
            &HeaderMap::new()
        ));
        assert!(live_rpc::verify_live_token(
            Some("secret-thor-token"),
            None,
            &good_headers
        ));
        assert!(!live_rpc::verify_live_token(
            Some("secret-thor-token"),
            Some("wrong-token"),
            &HeaderMap::new()
        ));
        assert!(!live_rpc::verify_live_token(
            Some("secret-thor-token"),
            None,
            &HeaderMap::new()
        ));

        // 2. HTTP route /ws/live rejects unauthorized upgrade attempts with 401 UNAUTHORIZED
        let resp_unauth = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/ws/live")
                    .header(header::CONNECTION, "upgrade")
                    .header(header::UPGRADE, "websocket")
                    .header("sec-websocket-version", "13")
                    .header("sec-websocket-key", "dGhlIHNhbXBsZSBub25jZQ==")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_unauth.status(), StatusCode::UNAUTHORIZED);

        // 3. HTTP route /ws/live with wrong query token also returns 401 UNAUTHORIZED
        let resp_wrong = app
            .oneshot(
                Request::builder()
                    .uri("/ws/live?token=nope")
                    .header(header::CONNECTION, "upgrade")
                    .header(header::UPGRADE, "websocket")
                    .header("sec-websocket-version", "13")
                    .header("sec-websocket-key", "dGhlIHNhbXBsZSBub25jZQ==")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_wrong.status(), StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn test_api_roi_histogram_and_ray_bundle_http_200() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-roi-bundle-{}",
            std::process::id()
        ));
        let app = build_router(AppState::new("ui/dist", &tmp_cache));

        // 1. POST /api/roi/histogram returns HTTP 200 with log_nh/log_t/log_z distributions
        let hist_body = serde_json::json!({
            "roi": {
                "x0_kpc": -60.0,
                "y0_kpc": -60.0,
                "x1_kpc": 60.0,
                "y1_kpc": 60.0,
                "depth_start_frac": 0.0,
                "depth_end_frac": 1.0
            },
            "n_bins": 24,
            "object_id": "demo-cgm-488530",
            "scale": "CGM"
        });
        let resp_hist = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/roi/histogram")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(hist_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_hist.status(), StatusCode::OK);
        let bytes_h = resp_hist.into_body().collect().await.unwrap().to_bytes();
        let hist: RoiHistogramResult = serde_json::from_slice(&bytes_h).unwrap();
        assert!(hist.sample_count > 0, "expected non-empty ROI cells");
        assert_eq!(hist.n_bins, 24);
        assert_eq!(hist.log_nh.counts.len(), 24);
        assert_eq!(hist.log_t.counts.len(), 24);
        assert_eq!(hist.log_z.counts.len(), 24);

        // 1b. POST /api/roi/histogram rejects degenerate zero-area (x0 == x1) ROI with 400
        let bad_hist_body = serde_json::json!({
            "roi": {
                "x0_kpc": 10.0,
                "y0_kpc": -60.0,
                "x1_kpc": 10.0,
                "y1_kpc": 60.0,
                "depth_start_frac": 0.0,
                "depth_end_frac": 1.0
            },
            "n_bins": 24,
            "object_id": "demo-cgm-488530",
            "scale": "CGM"
        });
        let resp_bad_hist = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/roi/histogram")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(bad_hist_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bad_hist.status(), StatusCode::BAD_REQUEST);

        // 2. POST /api/ray/bundle returns HTTP 200 with n x n ion absorption summary
        let bundle_body = serde_json::json!({
            "roi": {
                "x0_kpc": -40.0,
                "y0_kpc": -40.0,
                "x1_kpc": 40.0,
                "y1_kpc": 40.0,
                "depth_start_frac": 0.1,
                "depth_end_frac": 0.9
            },
            "grid_n": 2,
            "ion": "OVI",
            "log_n_thresh": 13.5,
            "object_id": "demo-cgm-488530",
            "scale": "CGM"
        });
        let resp_bundle = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/ray/bundle")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(bundle_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bundle.status(), StatusCode::OK);
        let bytes_b = resp_bundle.into_body().collect().await.unwrap().to_bytes();
        let bundle: RayBundleResult = serde_json::from_slice(&bytes_b).unwrap();
        assert_eq!(bundle.grid_n, 2);
        assert_eq!(bundle.summary.n_rays, 4);
        assert_eq!(bundle.summary.ion_name, "OVI");
        assert!(!bundle.summary.v_kms.is_empty());
        assert_eq!(bundle.ray_fluxes.len(), 4);
        // A demo id is served from generated gas and must say so.
        let bundle_json: serde_json::Value = serde_json::from_slice(&bytes_b).unwrap();
        assert_eq!(bundle_json["synthetic"], true);
        assert_eq!(bundle_json["snapshot_source"], "demo-cgm-488530");
        let hist_json: serde_json::Value = serde_json::from_slice(&bytes_h).unwrap();
        assert_eq!(hist_json["synthetic"], true);
    }

    #[tokio::test]
    async fn test_ray_bundle_reports_loaded_snapshot_provenance() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-roi-provenance-{}",
            std::process::id()
        ));
        let body = serde_json::json!({
            "roi": { "x0_kpc": -30.0, "y0_kpc": -30.0, "x1_kpc": 30.0, "y1_kpc": 30.0,
                     "depth_start_frac": 0.0, "depth_end_frac": 1.0 },
            "grid_n": 2, "ion": "OVI"
        });
        // (format override, source label, expected synthetic)
        let cases = [
            (Some(cgs_core::SimFormat::NumpyNpz), "user-file.npz", false),
            (None, "demo-cgm", true),
        ];
        for (format, source, expect_synth) in cases {
            let state = AppState::new("ui/dist", &tmp_cache);
            let mut snap = cgs_core::GasSnapshot::load_preset("demo-cgm", Some(4_000)).unwrap();
            if let Some(f) = format {
                snap.meta.format = f;
            }
            state.load_snapshot_blocking(snap, source.to_string());
            let resp = build_router(state)
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/ray/bundle")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(body.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(json["snapshot_source"], source);
            assert_eq!(json["synthetic"], expect_synth, "source {source}");
            assert_eq!(json["grid_n"], 2);
        }
    }

    #[tokio::test]
    async fn test_api_telemetry_schema_and_cache_invalidation() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-telemetry-schema-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_cache);
        std::fs::create_dir_all(tmp_cache.join("hf/cgm-atlas")).unwrap();
        std::fs::write(tmp_cache.join("hf/cgm-atlas/a.bin"), vec![1_u8; 4096]).unwrap();
        std::fs::write(tmp_cache.join("hf/cgm-atlas/b.bin"), vec![2_u8; 8192]).unwrap();
        std::fs::write(tmp_cache.join("hf/cgm-atlas/meta.json"), vec![b'z'; 2048]).unwrap();

        let app = build_router(AppState::new("ui/dist", &tmp_cache));

        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/telemetry")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let tel: TelemetryResponse = serde_json::from_slice(&body).unwrap();

        assert!(tel.rss_mb >= 0.0 && tel.rss_mb.is_finite());
        assert_eq!(tel.cache_files, 3);
        let expected_mb = (((14_336.0_f64) / (1024.0 * 1024.0)) * 1000.0).round() / 1000.0;
        assert!(
            (tel.cache_mb - expected_mb).abs() < 1e-9,
            "cache_mb mismatch: got {}, expected {}",
            tel.cache_mb,
            expected_mb
        );
        assert!(tel.uptime_sec <= 60);
        assert_eq!(tel.core_version, ENGINE_VERSION);
        assert_eq!(tel.version, ENGINE_VERSION);
        assert!(tel.cpu_cores >= 1);

        // Clearing cache must invalidate the telemetry TTL cache immediately
        let resp_clear = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/cache/clear")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_clear.status(), StatusCode::OK);

        let resp_after = app
            .oneshot(
                Request::builder()
                    .uri("/api/telemetry")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_after.status(), StatusCode::OK);
        let after_body = resp_after.into_body().collect().await.unwrap().to_bytes();
        let tel_after: TelemetryResponse = serde_json::from_slice(&after_body).unwrap();
        assert_eq!(tel_after.cache_files, 0);
        assert_eq!(tel_after.cache_mb, 0.0);

        let _ = std::fs::remove_dir_all(&tmp_cache);
    }

    #[tokio::test]
    async fn test_api_telemetry_ttl_cache_hit() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-telemetry-ttl-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_cache);
        std::fs::create_dir_all(tmp_cache.join("hf")).unwrap();
        std::fs::write(tmp_cache.join("hf/one.bin"), vec![7_u8; 4096]).unwrap();

        let app = build_router(AppState::new("ui/dist", &tmp_cache));

        // 1. Cold warmup populates the 10s TTL cache
        let warm = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/telemetry")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(warm.status(), StatusCode::OK);
        let warm_body = warm.into_body().collect().await.unwrap().to_bytes();
        let warm_tel: TelemetryResponse = serde_json::from_slice(&warm_body).unwrap();
        assert_eq!(warm_tel.cache_files, 1);

        // 2. Write a new file inside the 10s TTL window: cached polls must NOT re-walk disk
        std::fs::write(tmp_cache.join("hf/two.bin"), vec![9_u8; 8192]).unwrap();

        // Hit is proven by count: two.bin exists on disk but the cached count stays 1.
        for _ in 0..25 {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/telemetry")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let body = resp.into_body().collect().await.unwrap().to_bytes();
            let tel: TelemetryResponse = serde_json::from_slice(&body).unwrap();
            assert_eq!(
                tel.cache_files, 1,
                "10s TTL cache should serve cached file count without stalling on disk I/O"
            );
            assert_eq!(tel.core_version, ENGINE_VERSION);
            assert!(tel.rss_mb >= 0.0 && tel.rss_mb.is_finite());
        }

        let _ = std::fs::remove_dir_all(&tmp_cache);
    }

    fn decode_base64_for_test(input: &str) -> Result<Vec<u8>, String> {
        let bytes = input.as_bytes();
        if !bytes.len().is_multiple_of(4) {
            return Err(format!("invalid base64 length {}", bytes.len()));
        }
        let decode_char = |c: u8| -> Result<u8, String> {
            match c {
                b'A'..=b'Z' => Ok(c - b'A'),
                b'a'..=b'z' => Ok(c - b'a' + 26),
                b'0'..=b'9' => Ok(c - b'0' + 52),
                b'+' => Ok(62),
                b'/' => Ok(63),
                _ => Err(format!("invalid base64 byte {c}")),
            }
        };
        let mut out = Vec::with_capacity((bytes.len() / 4) * 3);
        let (chunks, _) = bytes.as_chunks::<4>();
        for chunk in chunks {
            let a = decode_char(chunk[0])?;
            let b = decode_char(chunk[1])?;
            out.push((a << 2) | (b >> 4));
            if chunk[2] != b'=' {
                let c = decode_char(chunk[2])?;
                out.push(((b & 0x0f) << 4) | (c >> 2));
                if chunk[3] != b'=' {
                    let d = decode_char(chunk[3])?;
                    out.push(((c & 0x03) << 6) | d);
                }
            }
        }
        Ok(out)
    }

    #[tokio::test]
    async fn test_api_local_viz_superres_demo_voronoi_strides_4_and_1() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-superres-demo-{}",
            std::process::id()
        ));
        let state = AppState::new("ui/dist", &tmp_cache);
        let app = build_router(state.clone());

        // 1. Without a loaded snapshot and demo_voronoi=false -> 412 PRECONDITION_FAILED
        let resp_unloaded = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/local-viz/superres")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "width": 64,
                            "height": 48,
                            "stride": 4,
                            "field": "nH"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_unloaded.status(), StatusCode::PRECONDITION_FAILED);

        // 2. Coarse pass (stride = 4) with demo_voronoi = true -> HTTP 200 & valid base64 f32 plane
        let resp_coarse = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/local-viz/superres")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "eye_kpc": [0.0, 0.0, 320.0],
                            "target_kpc": [0.0, 0.0, 0.0],
                            "up": [0.0, 1.0, 0.0],
                            "fov_deg": 45.0,
                            "ortho": false,
                            "ortho_half_height_kpc": 200.0,
                            "width": 64,
                            "height": 48,
                            "stride": 4,
                            "depth_start_frac": 0.0,
                            "depth_end_frac": 1.0,
                            "field": "nH",
                            "demo_voronoi": true
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_coarse.status(), StatusCode::OK);
        let body_coarse = resp_coarse.into_body().collect().await.unwrap().to_bytes();
        let frame_coarse: LocalVizSuperresResponse =
            serde_json::from_slice(&body_coarse).unwrap();
        assert_eq!(frame_coarse.width, 16);
        assert_eq!(frame_coarse.height, 12);
        assert_eq!(frame_coarse.stride, 4);
        assert_eq!(frame_coarse.field, "column_density_nh");
        assert!(frame_coarse.vmin.is_finite() && frame_coarse.vmax.is_finite());
        assert!(frame_coarse.vmax >= frame_coarse.vmin);
        assert!(frame_coarse.sigma_clip_vmin.is_finite() && frame_coarse.sigma_clip_vmax.is_finite());
        assert!(frame_coarse.cells_visited > 0);
        assert!(frame_coarse.elapsed_ms >= 0.0);

        let raw_coarse = decode_base64_for_test(&frame_coarse.values_b64).unwrap();
        assert_eq!(raw_coarse.len(), frame_coarse.width * frame_coarse.height * 4);

        // 2b. Same pass with Accept: application/octet-stream -> the raw f32 plane, stretch in headers
        let resp_bin = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/local-viz/superres")
                    .header("content-type", "application/json")
                    .header("accept", "application/octet-stream, application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "eye_kpc": [0.0, 0.0, 320.0],
                            "target_kpc": [0.0, 0.0, 0.0],
                            "up": [0.0, 1.0, 0.0],
                            "fov_deg": 45.0,
                            "width": 64,
                            "height": 48,
                            "stride": 4,
                            "field": "nH",
                            "demo_voronoi": true
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bin.status(), StatusCode::OK);
        let hdr = |k: &str| resp_bin.headers()[k].to_str().unwrap().to_string();
        assert_eq!(hdr("content-type"), "application/octet-stream");
        assert_eq!(hdr("x-cgs-width"), "16");
        assert_eq!(hdr("x-cgs-height"), "12");
        assert_eq!(hdr("x-cgs-field"), "column_density_nh");
        assert!(hdr("x-cgs-sigma-min").parse::<f32>().unwrap().is_finite());
        assert!(hdr("x-cgs-sigma-max").parse::<f32>().unwrap().is_finite());
        let body_bin = resp_bin.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(body_bin.len(), 16 * 12 * 4);
        assert_eq!(&body_bin[..], &raw_coarse[..], "binary plane must match the base64 JSON plane byte for byte");
        let finite_coarse = raw_coarse
            .as_chunks::<4>()
            .0
            .iter()
            .map(|c| f32::from_le_bytes(*c))
            .filter(|v| v.is_finite())
            .count();
        assert!(finite_coarse > 0, "expected finite Voronoi pixels in coarse pass");

        // 3. Full pass (stride = 1) with demo_voronoi = true -> HTTP 200 & 16x more pixels
        let resp_full = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/local-viz/superres")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "eye_kpc": [0.0, 0.0, 320.0],
                            "target_kpc": [0.0, 0.0, 0.0],
                            "up": [0.0, 1.0, 0.0],
                            "fov_deg": 45.0,
                            "ortho": false,
                            "ortho_half_height_kpc": 200.0,
                            "width": 64,
                            "height": 48,
                            "stride": 1,
                            "depth_start_frac": 0.0,
                            "depth_end_frac": 1.0,
                            "field": "nH",
                            "demo_voronoi": true
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_full.status(), StatusCode::OK);
        let body_full = resp_full.into_body().collect().await.unwrap().to_bytes();
        let frame_full: LocalVizSuperresResponse = serde_json::from_slice(&body_full).unwrap();
        assert_eq!(frame_full.width, 64);
        assert_eq!(frame_full.height, 48);
        assert_eq!(frame_full.stride, 1);
        assert!(frame_full.seq > frame_coarse.seq);
        assert!(frame_full.vmin.is_finite() && frame_full.vmax.is_finite());
        assert!(frame_full.cells_visited > frame_coarse.cells_visited);

        let raw_full = decode_base64_for_test(&frame_full.values_b64).unwrap();
        assert_eq!(raw_full.len(), frame_full.width * frame_full.height * 4);

        // 4. Unknown field returns 400 BAD_REQUEST
        let resp_bad = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/local-viz/superres")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "field": "not_a_voronoi_field",
                            "demo_voronoi": true
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bad.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn test_api_local_viz_superres_sequence_cancellation_semantics() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-superres-cancel-{}",
            std::process::id()
        ));
        let state = AppState::new("ui/dist", &tmp_cache);
        let app = build_router(state.clone());

        // Warm up the cached demo snapshot so render timing measures pure Voronoi work.
        let demo = demo_voronoi_benchmark_snapshot();
        assert!(!demo.snapshot.is_empty());

        // 1. Direct atomic cancellation check via AppState::superres_seq (< 5 ms abort).
        let stale_seq = state.next_superres_seq();
        let newer_seq = state.next_superres_seq();
        assert!(newer_seq > stale_seq);

        let local_index = LocalVoronoiIndex::build(&demo.snapshot, [0.0, 0.0, 0.0], None);
        let cam = VoronoiCamera {
            eye_kpc: [0.0, 0.0, 320.0],
            target_kpc: [0.0, 0.0, 0.0],
            up: [0.0, 1.0, 0.0],
            fov_deg: 45.0,
            ortho: false,
            ortho_half_height_kpc: 200.0,
            width: 512,
            height: 512,
            depth_start_frac: 0.0,
            depth_end_frac: 1.0,
            field: VoronoiField::ColumnDensityNh,
        };
        let t_cancel = Instant::now();
        let cancelled_frame = render_voronoi_frame(
            &local_index,
            &demo.snapshot,
            &cam,
            1,
            Some(&state.superres_seq),
            stale_seq,
        );
        let cancel_elapsed = t_cancel.elapsed();
        assert!(
            cancelled_frame.is_none(),
            "stale sequence render must abort when AppState::superres_seq has advanced"
        );
        cgs_core::perf_accel::budget::check("stale-sequence render cancellation", cancel_elapsed, Duration::from_millis(5));

        // 2. Concurrent HTTP superseding: launch a heavy full-res frame and immediately
        // supersede it with a newer frame so the older request observes cancellation (409 CONFLICT).
        let heavy_app = app.clone();
        let heavy_task = tokio::spawn(async move {
            heavy_app
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/local-viz/superres")
                        .header("content-type", "application/json")
                        .body(Body::from(
                            serde_json::json!({
                                "eye_kpc": [0.0, 0.0, 320.0],
                                "target_kpc": [0.0, 0.0, 0.0],
                                "width": 512,
                                "height": 512,
                                "stride": 1,
                                "field": "nH",
                                "demo_voronoi": true
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap()
        });

        // Wait briefly until the heavy handler has incremented superres_seq, then fire a newer request.
        let seq_before = state.current_superres_seq();
        for _ in 0..50 {
            if state.current_superres_seq() > seq_before {
                break;
            }
            tokio::time::sleep(Duration::from_millis(1)).await;
        }

        let resp_newer = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/local-viz/superres")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "eye_kpc": [15.0, 0.0, 320.0],
                            "target_kpc": [0.0, 0.0, 0.0],
                            "width": 64,
                            "height": 64,
                            "stride": 4,
                            "field": "nH",
                            "demo_voronoi": true
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_newer.status(), StatusCode::OK);
        let newer_body = resp_newer.into_body().collect().await.unwrap().to_bytes();
        let newer_frame: LocalVizSuperresResponse = serde_json::from_slice(&newer_body).unwrap();
        assert!(newer_frame.seq > seq_before + 1);

        let resp_heavy = heavy_task.await.unwrap();
        assert_eq!(
            resp_heavy.status(),
            StatusCode::CONFLICT,
            "superseded in-flight 512x512 render should abort with 409 CONFLICT"
        );
        let heavy_body = resp_heavy.into_body().collect().await.unwrap().to_bytes();
        let heavy_json: serde_json::Value = serde_json::from_slice(&heavy_body).unwrap();
        assert_eq!(heavy_json["cancelled"].as_bool(), Some(true));
        assert!(heavy_json["latest_seq"].as_u64().unwrap_or(0) > heavy_json["seq"].as_u64().unwrap_or(u64::MAX));
    }

    #[tokio::test]
    async fn test_api_local_viz_clipmap_adaptive_brick_and_zoom_refinement() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-clipmap-{}",
            std::process::id()
        ));
        let state = AppState::new("ui/dist", &tmp_cache).with_demo();
        let app = build_router(state);

        // 1. Coarse halo clipmap brick (half_size = 100 kpc, dim = 32 -> 6250 pc voxels)
        let resp_wide = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/local-viz/clipmap")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "center_kpc": [0.0, 0.0, 0.0],
                            "half_size_kpc": 100.0,
                            "dim": 32
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_wide.status(), StatusCode::OK);
        let body_wide = resp_wide.into_body().collect().await.unwrap().to_bytes();
        let wide: LocalVizClipmapResponse = serde_json::from_slice(&body_wide).unwrap();
        assert_eq!(wide.dim, 32);
        assert!((wide.voxel_size_pc - 6250.0).abs() < 1e-6);
        assert!(wide.cells_in_frustum > 0);
        assert!(wide.elapsed_ms >= 0.0);
        assert_eq!(wide.vram_bytes, 32 * 32 * 32);
        assert!(wide.quantized_u8_b64.is_none());
        // No snapshot is loaded, so the brick comes from the tagged synthetic demo.
        assert_eq!(wide.source, "demo-cgm");

        // 2. 10x deeper camera-locked zoom brick around off-center focus (half_size = 10 kpc, dim = 32 -> 625 pc)
        let resp_zoom = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/local-viz/clipmap")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "center_kpc": [4.0, -2.5, 1.0],
                            "half_size_kpc": 10.0,
                            "dim": 32,
                            "field": "nH",
                            "include_data": true
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_zoom.status(), StatusCode::OK);
        let body_zoom = resp_zoom.into_body().collect().await.unwrap().to_bytes();
        let zoom: LocalVizClipmapResponse = serde_json::from_slice(&body_zoom).unwrap();
        assert_eq!(zoom.dim, 32);
        assert!((zoom.voxel_size_pc - 625.0).abs() < 1e-6);
        assert!((wide.voxel_size_pc / zoom.voxel_size_pc - 10.0).abs() < 1e-6);
        assert_eq!(zoom.vram_bytes, wide.vram_bytes);
        assert!(zoom.cells_in_frustum > 0);
        let u8_bytes = decode_base64_for_test(zoom.quantized_u8_b64.as_deref().unwrap()).unwrap();
        assert_eq!(u8_bytes.len(), 32 * 32 * 32);

        // 3. Reject invalid half_size_kpc <= 0
        let resp_bad = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/local-viz/clipmap")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "center_kpc": [0.0, 0.0, 0.0],
                            "half_size_kpc": -5.0,
                            "dim": 32
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bad.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn test_api_local_viz_superres_loaded_snapshot_and_slice_mode() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-superres-loaded-{}",
            std::process::id()
        ));
        let state = AppState::new("ui/dist", &tmp_cache);
        let snap = GasSnapshot::generate_synthetic_cgm(2048, 4242);
        let _ = state.load_snapshot_blocking(snap, "unit-test-cgm".to_string());
        let app = build_router(state);

        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/local-viz/superres")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "eye_kpc": [0.0, 0.0, 260.0],
                            "target_kpc": [0.0, 0.0, 0.0],
                            "up": [0.0, 1.0, 0.0],
                            "ortho": true,
                            "ortho_half_height_kpc": 120.0,
                            "width": 48,
                            "height": 48,
                            "stride": 2,
                            "field": "T",
                            "mode": "slice",
                            "demo_voronoi": false
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let frame: LocalVizSuperresResponse = serde_json::from_slice(&body).unwrap();
        assert_eq!(frame.width, 24);
        assert_eq!(frame.height, 24);
        assert_eq!(frame.stride, 2);
        assert_eq!(frame.field, "slice_temp");
        assert!(frame.vmin.is_finite() && frame.vmax.is_finite());
        assert!(frame.cells_visited > 0);
        let raw = decode_base64_for_test(&frame.values_b64).unwrap();
        assert_eq!(raw.len(), 24 * 24 * 4);
    }

    #[tokio::test]
    async fn test_api_local_viz_superres_client_abort_cancels_worker() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-superres-abort-{}",
            std::process::id()
        ));
        let state = AppState::new("ui/dist", &tmp_cache);
        let snap = GasSnapshot::generate_synthetic_cgm(512, 7777);
        let _ = state.load_snapshot_blocking(snap, "abort-test-cgm".to_string());

        let entered = Arc::new(tokio::sync::Notify::new());
        let done = Arc::new(tokio::sync::Notify::new());
        let render_reached = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let (tx, rx) = std::sync::mpsc::channel();
        *state.superres_test_gate.lock().unwrap() = Some(routes_volume::SuperresTestGate {
            entered_before_render: Arc::clone(&entered),
            release_rx: std::sync::Mutex::new(Some(rx)),
            worker_done: Arc::clone(&done),
            render_reached: Arc::clone(&render_reached),
        });

        let app = build_router(state.clone());
        let req_handle = tokio::spawn(async move {
            let _ = app
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/local-viz/superres")
                        .header("content-type", "application/json")
                        .body(Body::from(
                            serde_json::json!({
                                "eye_kpc": [0.0, 0.0, 260.0],
                                "target_kpc": [0.0, 0.0, 0.0],
                                "width": 64,
                                "height": 64,
                                "stride": 1,
                                "field": "nH",
                                "client_id": "tab-abort"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await;
        });

        // Wait until the blocking worker is parked right before render_voronoi_frame.
        entered.notified().await;
        // Abort the HTTP handler future (simulating client TCP disconnect / fetch abort).
        req_handle.abort();
        let _ = req_handle.await;
        // Release the worker and verify it sees the CancelSuperresOnDrop token and exits without rendering.
        let _ = tx.send(());
        tokio::time::timeout(Duration::from_secs(60), done.notified())
            .await
            .expect("aborted superres worker must exit promptly");
        assert!(
            !render_reached.load(Ordering::SeqCst),
            "client-aborted superres worker must cancel before rendering"
        );
    }

    #[tokio::test]
    async fn test_api_local_viz_superres_validation_400_412_and_cache_invalidation() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-superres-valid-{}",
            std::process::id()
        ));
        let state = AppState::new("ui/dist", &tmp_cache);
        let app = build_router(state.clone());

        let seq0 = state.current_superres_seq();
        // 1. Invalid half_extent_kpc <= 0 returns 400 and does NOT advance superres_seq.
        let resp_bad_ext = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/local-viz/superres")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "half_extent_kpc": -5.0,
                            "demo_voronoi": true
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bad_ext.status(), StatusCode::BAD_REQUEST);
        assert_eq!(state.current_superres_seq(), seq0);

        // 2. width == 0 returns 400 and does NOT advance superres_seq.
        let resp_bad_w = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/local-viz/superres")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "width": 0,
                            "demo_voronoi": true
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bad_w.status(), StatusCode::BAD_REQUEST);
        assert_eq!(state.current_superres_seq(), seq0);

        // 3. Unloaded snapshot (412) does NOT advance superres_seq.
        let resp_412 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/local-viz/superres")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "width": 32,
                            "height": 32,
                            "stride": 2,
                            "field": "nH"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_412.status(), StatusCode::PRECONDITION_FAILED);
        assert_eq!(state.current_superres_seq(), seq0);

        // 4. Load snapshot, run a superres request to populate voronoi_index_cache,
        //    verify newer seq in cache is preserved, and verify snapshot replacement clears cache.
        let snap1 = GasSnapshot::generate_synthetic_cgm(256, 1001);
        let _ = state.load_snapshot_blocking(snap1, "snap-1".to_string());
        let resp_ok = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/local-viz/superres")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "eye_kpc": [0.0, 0.0, 260.0],
                            "target_kpc": [0.0, 0.0, 0.0],
                            "width": 32,
                            "height": 32,
                            "stride": 2,
                            "field": "Bmag",
                            "client_id": "tab-a"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_ok.status(), StatusCode::OK);
        assert!(
            state.voronoi_index_cache.read().unwrap().is_some(),
            "voronoi_index_cache should be populated for local snapshot"
        );

        // Per-client stream isolation: tab-a and tab-b get independent tokens.
        let tok_a = state.superres_stream_token("tab-a:local");
        let tok_b = state.superres_stream_token("tab-b:local");
        assert!(!Arc::ptr_eq(&tok_a, &tok_b));

        // Replacing the snapshot must clear voronoi_index_cache.
        let snap2 = GasSnapshot::generate_synthetic_cgm(256, 2002);
        let _ = state.load_snapshot_blocking(snap2, "snap-2".to_string());
        assert!(
            state.voronoi_index_cache.read().unwrap().is_none(),
            "replacing snapshot must clear voronoi_index_cache"
        );
    }

    fn build_test_fits_cube_3d(
        nx: usize,
        ny: usize,
        nz: usize,
        object: &str,
        bunit: &str,
    ) -> Vec<u8> {
        let cards = [
            "SIMPLE  =                    T / Standard FITS".to_string(),
            "BITPIX  =                  -32 / IEEE float32".to_string(),
            "NAXIS   =                    3".to_string(),
            format!("NAXIS1  = {nx:>20}"),
            format!("NAXIS2  = {ny:>20}"),
            format!("NAXIS3  = {nz:>20}"),
            format!("BUNIT   = '{bunit:<18}'"),
            format!("OBJECT  = '{object:<18}'"),
            "CTYPE1  = 'RA---SIN'".to_string(),
            "CTYPE2  = 'DEC--SIN'".to_string(),
            "CTYPE3  = 'VRAD    '".to_string(),
            "CUNIT1  = 'deg     '".to_string(),
            "CUNIT2  = 'deg     '".to_string(),
            "CUNIT3  = 'km/s    '".to_string(),
            "CRVAL1  =   1.854787500000E+02".to_string(),
            "CDELT1  =  -2.777777777778E-03".to_string(),
            "CRPIX1  =   4.000000000000E+00".to_string(),
            "CRVAL3  =   0.000000000000E+00".to_string(),
            "CDELT3  =   2.500000000000E+01".to_string(),
            "CRPIX3  =   4.000000000000E+00".to_string(),
        ];

        let mut hdr = Vec::new();
        for c in &cards {
            let mut card = [b' '; 80];
            let b = c.as_bytes();
            let n = b.len().min(80);
            card[..n].copy_from_slice(&b[..n]);
            hdr.extend_from_slice(&card);
        }
        let mut end_card = [b' '; 80];
        end_card[..3].copy_from_slice(b"END");
        hdr.extend_from_slice(&end_card);
        let rem = hdr.len() % 2880;
        if rem != 0 {
            hdr.resize(hdr.len() + (2880 - rem), b' ');
        }

        let mut payload = Vec::with_capacity(nx * ny * nz * 4);
        let cx = (nx as f32 - 1.0) * 0.5;
        let cy = (ny as f32 - 1.0) * 0.5;
        let cz = (nz as f32 - 1.0) * 0.5;
        for z in 0..nz {
            for y in 0..ny {
                for x in 0..nx {
                    let dx = x as f32 - cx;
                    let dy = y as f32 - cy;
                    let dz = z as f32 - cz;
                    let r2 = dx * dx + dy * dy + dz * dz;
                    let flux = 0.05 + 10.0 * (-r2 / 6.0).exp();
                    payload.extend_from_slice(&flux.to_be_bytes());
                }
            }
        }
        let mut out = hdr;
        out.extend_from_slice(&payload);
        let drem = payload.len() % 2880;
        if drem != 0 {
            out.resize(out.len() + (2880 - drem), 0u8);
        }
        out
    }

    #[tokio::test]
    async fn test_fs_list_multifile_collapsing_and_all_formats() {
        let tmp_root = std::env::temp_dir().join(format!(
            "cgs-server-test-fs-multifile-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_root);
        let snapdir = tmp_root.join("snapdir_600");
        let flat_dir = tmp_root.join("flat_shards");
        std::fs::create_dir_all(&snapdir).unwrap();
        std::fs::create_dir_all(&flat_dir).unwrap();

        // 8 shards + sidecar inside snapdir_600
        for idx in 0..8usize {
            std::fs::write(
                snapdir.join(format!("snapshot_600.{idx}.hdf5")),
                vec![0u8; 1024],
            )
            .unwrap();
        }
        std::fs::write(snapdir.join("snapshot_600.0.hdf5.ewah"), vec![0u8; 256]).unwrap();

        // 16 shards inside flat_shards (simulating 680-shard collapse)
        for idx in 0..16usize {
            std::fs::write(flat_dir.join(format!("snap_099.{idx}.hdf5")), vec![1u8; 512]).unwrap();
        }

        // Single files of every supported format + ignored text file
        std::fs::write(tmp_root.join("alma_m61.fits"), vec![0u8; 2880]).unwrap();
        std::fs::write(tmp_root.join("muse_cube.fit"), vec![0u8; 2880]).unwrap();
        std::fs::write(tmp_root.join("halo.npz"), vec![0u8; 256]).unwrap();
        std::fs::write(tmp_root.join("density.npy"), vec![0u8; 128]).unwrap();
        std::fs::write(tmp_root.join("cutout.hdf5"), vec![0u8; 1024]).unwrap();
        std::fs::write(tmp_root.join("notes.txt"), b"skip").unwrap();

        let canon_root = crate::security::strip_windows_verbatim_prefix(
            std::fs::canonicalize(&tmp_root).unwrap(),
        );
        let app = build_router(AppState::new("ui/dist", "/tmp/cgs-server-test-cache-fs-mf"));

        // 1. Listing parent directory tags snapdir_600 & flat_shards as snapshot dirs and recognizes all formats
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/fs/list?dir={}", canon_root.to_string_lossy()))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let parsed: FsListResponse = serde_json::from_slice(&body).unwrap();

        let snapdir_entry = parsed
            .entries
            .iter()
            .find(|e| e.name == "snapdir_600")
            .expect("snapdir_600 must be listed");
        assert!(snapdir_entry.is_dir);
        assert!(snapdir_entry.is_snapshot_dir);
        assert!(snapdir_entry.is_simulation);
        assert_eq!(snapdir_entry.shard_count, 8);
        assert_eq!(snapdir_entry.size_bytes, 8 * 1024);
        assert_eq!(snapdir_entry.format.as_deref(), Some("hdf5-multifile"));

        let fmt_for = |fname: &str| {
            parsed
                .entries
                .iter()
                .find(|e| e.name == fname)
                .and_then(|e| e.format.as_deref())
        };
        assert_eq!(fmt_for("alma_m61.fits"), Some("fits"));
        assert_eq!(fmt_for("muse_cube.fit"), Some("fits"));
        assert_eq!(fmt_for("halo.npz"), Some("npz"));
        assert_eq!(fmt_for("density.npy"), Some("npy"));
        assert_eq!(fmt_for("cutout.hdf5"), Some("hdf5"));
        assert!(parsed.entries.iter().all(|e| e.name != "notes.txt"));

        // 2. Listing inside flat_shards collapses all 16 shard files into ONE single entry pointing to shard 0
        let canon_flat = crate::security::strip_windows_verbatim_prefix(
            std::fs::canonicalize(&flat_dir).unwrap(),
        );
        let resp_flat = app
            .oneshot(
                Request::builder()
                    .uri(format!("/api/fs/list?dir={}", canon_flat.to_string_lossy()))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_flat.status(), StatusCode::OK);
        let flat_body = resp_flat.into_body().collect().await.unwrap().to_bytes();
        let flat_parsed: FsListResponse = serde_json::from_slice(&flat_body).unwrap();

        assert_eq!(
            flat_parsed.entries.len(),
            1,
            "16 multi-file shards must collapse into 1 entry, got {:?}",
            flat_parsed.entries
        );
        let collapsed = &flat_parsed.entries[0];
        assert_eq!(collapsed.name, "snap_099.0.hdf5");
        assert!(collapsed.is_snapshot_dir);
        assert!(collapsed.is_hdf5);
        assert_eq!(collapsed.shard_count, 16);
        assert_eq!(collapsed.size_bytes, 16 * 512);
        assert_eq!(collapsed.format.as_deref(), Some("hdf5-multifile"));

        let _ = std::fs::remove_dir_all(&tmp_root);
    }

    #[tokio::test]
    async fn test_fs_list_recognizes_ramses_output_dirs_and_info_files() {
        let tmp_root = std::env::temp_dir().join(format!(
            "cgs-server-test-fs-ramses-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_root);
        let out_dir = tmp_root.join("output_00080");
        let plain_dir = tmp_root.join("plain_folder");
        std::fs::create_dir_all(&out_dir).unwrap();
        std::fs::create_dir_all(&plain_dir).unwrap();

        std::fs::write(out_dir.join("info_00080.txt"), b"ncpu = 1\n").unwrap();
        std::fs::write(out_dir.join("amr_00080.out00001"), vec![0u8; 256]).unwrap();
        std::fs::write(out_dir.join("hydro_00080.out00001"), vec![0u8; 512]).unwrap();
        std::fs::write(out_dir.join("info_notes.txt"), b"not a ramses header").unwrap();
        std::fs::write(plain_dir.join("info_rt_00001.txt"), b"skip").unwrap();
        std::fs::write(tmp_root.join("gas_only.cgs1"), vec![0u8; 64]).unwrap();

        let canon_root = crate::security::strip_windows_verbatim_prefix(
            std::fs::canonicalize(&tmp_root).unwrap(),
        );
        let app = build_router(AppState::new("ui/dist", "/tmp/cgs-server-test-cache-fs-ramses"));

        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/fs/list?dir={}", canon_root.to_string_lossy()))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let parsed: FsListResponse = serde_json::from_slice(&body).unwrap();

        let ramses_dir = parsed
            .entries
            .iter()
            .find(|e| e.name == "output_00080")
            .expect("output_00080 must be listed");
        assert!(ramses_dir.is_dir);
        assert!(ramses_dir.is_snapshot_dir);
        assert!(ramses_dir.is_simulation);
        assert!(!ramses_dir.is_hdf5);
        assert_eq!(ramses_dir.format.as_deref(), Some("ramses"));
        assert!(ramses_dir.size_bytes >= 768);

        let plain = parsed
            .entries
            .iter()
            .find(|e| e.name == "plain_folder")
            .expect("plain_folder must be listed");
        assert!(plain.is_dir);
        assert!(!plain.is_snapshot_dir);
        assert!(!plain.is_simulation);
        assert_eq!(plain.format, None);

        let cgs1 = parsed
            .entries
            .iter()
            .find(|e| e.name == "gas_only.cgs1")
            .expect("gas_only.cgs1 must be listed");
        assert_eq!(cgs1.format.as_deref(), Some("cgs1"));

        // Browsing inside output_00080 surfaces info_00080.txt as a RAMSES entry and ignores info_notes.txt.
        let canon_out = crate::security::strip_windows_verbatim_prefix(
            std::fs::canonicalize(&out_dir).unwrap(),
        );
        let resp_inner = app
            .oneshot(
                Request::builder()
                    .uri(format!("/api/fs/list?dir={}", canon_out.to_string_lossy()))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_inner.status(), StatusCode::OK);
        let inner_body = resp_inner.into_body().collect().await.unwrap().to_bytes();
        let inner_parsed: FsListResponse = serde_json::from_slice(&inner_body).unwrap();
        assert_eq!(inner_parsed.entries.len(), 1);
        assert_eq!(inner_parsed.entries[0].name, "info_00080.txt");
        assert!(inner_parsed.entries[0].is_simulation);
        assert!(!inner_parsed.entries[0].is_hdf5);
        assert_eq!(inner_parsed.entries[0].format.as_deref(), Some("ramses"));

        let _ = std::fs::remove_dir_all(&tmp_root);
    }

    #[tokio::test]
    async fn test_simulation_inspect_synthetic_fits_cube() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "cgs-server-test-sim-inspect-fits-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let fits_path = tmp_dir.join("alma_m61_co21.fits");
        std::fs::write(
            &fits_path,
            build_test_fits_cube_3d(8, 6, 4, "ALMA-M61-CO21", "Jy/beam"),
        )
        .unwrap();

        let app = build_router(AppState::new("ui/dist", "/tmp/cgs-server-test-cache-fits-ins"));
        let req_body = serde_json::json!({ "path": fits_path.to_string_lossy() });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/simulation/inspect")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(req_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let parsed: SimulationInspectResponse = serde_json::from_slice(&body).unwrap();

        assert_eq!(parsed.manifest.format, FileFormat::Fits);
        assert_eq!(parsed.manifest.sim_code, SimCodeKind::FitsCube);
        assert_eq!(parsed.manifest.shard_count, 1);
        assert_eq!(parsed.manifest.grid_dims, Some([8, 6, 4]));
        assert_eq!(parsed.manifest.display_name, "ALMA-M61-CO21");
        assert!(parsed.manifest.inspect_ms.is_finite());
        let hdr = parsed
            .manifest
            .fits_header
            .expect("fits_header must be populated");
        assert_eq!(hdr.bitpix, -32);
        assert_eq!(hdr.unit, "Jy/beam");
        assert_eq!(hdr.ctype, ["RA---SIN", "DEC--SIN", "VRAD"]);

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn test_simulation_inspect_reports_bridge_failure_and_missing_shards() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "cgs-server-test-sim-inspect-gappy-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).unwrap();
        // Valid HDF5 superblock magic but no real HDF5 content: Rust accepts it, the bridge cannot.
        let mut fake = b"\x89HDF\r\n\x1a\n".to_vec();
        fake.resize(1024, 0);
        for idx in [0, 1, 3] {
            std::fs::write(tmp_dir.join(format!("snap_099.{idx}.hdf5")), &fake).unwrap();
        }

        let app = build_router(AppState::new("ui/dist", "/tmp/cgs-server-test-cache-gappy-ins"));
        let req_body = serde_json::json!({ "path": tmp_dir.to_string_lossy() });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/simulation/inspect")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(req_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let parsed: SimulationInspectResponse = serde_json::from_slice(&body).unwrap();

        assert_eq!(parsed.manifest.shard_count, 3);
        assert!(
            parsed.warnings.iter().any(|w| w.contains("missing shard(s) [2]")),
            "{:?}",
            parsed.warnings
        );
        assert!(
            parsed.warnings.iter().any(|w| w.starts_with("Header inspection failed")),
            "{:?}",
            parsed.warnings
        );

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn test_simulation_inspect_athena_athdf_mesh_domain_and_units_error() {
        let python = std::env::var("CGS_PYTHON")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "python3".to_string());
        let has_h5py = std::process::Command::new(&python)
            .args(["-c", "import h5py, numpy"])
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if !has_h5py {
            return;
        }
        let has_unyt = std::process::Command::new(&python)
            .args(["-c", "import unyt"])
            .status()
            .map(|s| s.success())
            .unwrap_or(false);

        let tmp_dir = std::env::temp_dir().join(format!(
            "cgs-server-test-sim-inspect-athdf-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).unwrap();

        let athdf_path = tmp_dir.join("blast.out1.00010.athdf");
        let fixture_dir =
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../scripts/tests");
        let status = std::process::Command::new(&python)
            .args([
                "-c",
                "import sys; sys.path.insert(0, sys.argv[1]); from athdf_fixture import write_athdf; write_athdf(sys.argv[2], time=0.75)",
                fixture_dir.to_str().unwrap(),
                athdf_path.to_str().unwrap(),
            ])
            .status()
            .expect("invoke python synthetic .athdf writer");
        assert!(status.success(), "synthetic .athdf writer failed");

        let cache_dir = std::env::temp_dir().join(format!(
            "cgs-server-test-cache-athdf-ins-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&cache_dir);

        // 1. Without athena_units.json: mesh & code-unit domain arrive, units_error is surfaced
        let app = build_router(AppState::new("ui/dist", &cache_dir));
        let req_body = serde_json::json!({ "path": athdf_path.to_string_lossy() });
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/simulation/inspect")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(req_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let parsed: SimulationInspectResponse = serde_json::from_slice(&body).unwrap();

        assert_eq!(parsed.manifest.format, FileFormat::AmrYt);
        assert_eq!(parsed.manifest.sim_code, SimCodeKind::AthenaGrid);
        assert_eq!(parsed.manifest.redshift, None);
        assert_eq!(parsed.manifest.box_size_kpc, None);
        assert_eq!(parsed.manifest.grid_dims, Some([16, 8, 8]));
        assert_eq!(parsed.manifest.part_types.gas, 1024);
        assert_eq!(parsed.coordinates.as_deref(), Some("cartesian"));
        assert_eq!(parsed.time_code, Some(0.75));
        assert_eq!(parsed.cycle, Some(10));
        assert_eq!(parsed.domain_left_code, Some([-1.0, -1.0, -1.0]));
        assert_eq!(parsed.domain_right_code, Some([1.0, 1.0, 1.0]));
        assert_eq!(parsed.root_grid_size, Some([16, 8, 8]));
        assert_eq!(parsed.meshblock_size, Some([8, 8, 8]));
        assert_eq!(parsed.num_meshblocks, Some(2));
        assert_eq!(parsed.max_level, Some(0));
        assert!(parsed.gas_fields.iter().any(|f| f == "rho"));
        assert!(parsed.gas_fields.iter().any(|f| f == "press"));
        assert!(parsed.code_units.is_none());
        assert!(
            parsed
                .units_error
                .as_deref()
                .is_some_and(|e| e.contains("athena_units.json")),
            "expected units_error mentioning athena_units.json, got {:?}",
            parsed.units_error
        );
        assert!(
            parsed.warnings.iter().any(|w| w.contains("athena_units.json")),
            "expected warnings to surface units_error, got {:?}",
            parsed.warnings
        );

        // 2. With athena_units.json, re-inspecting the same .athdf file invalidates the cache
        //    and inspecting the directory itself resolves the latest .athdf dump.
        std::fs::write(
            tmp_dir.join("athena_units.json"),
            r#"{"length_unit":[1.0,"kpc"],"mass_unit":[1.0e6,"Msun"],"time_unit":[1.0,"Myr"]}"#,
        )
        .unwrap();
        let resp_re = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/simulation/inspect")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(req_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_re.status(), StatusCode::OK);
        let body_re = resp_re.into_body().collect().await.unwrap().to_bytes();
        let parsed_re: SimulationInspectResponse = serde_json::from_slice(&body_re).unwrap();
        assert_eq!(parsed_re.units_error, None);
        assert!(parsed_re.code_units.is_some());
        assert!(parsed_re.warnings.is_empty(), "{:?}", parsed_re.warnings);

        let req_dir = serde_json::json!({ "path": tmp_dir.to_string_lossy() });
        let resp_dir = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/simulation/inspect")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(req_dir.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_dir.status(), StatusCode::OK);
        let body_dir = resp_dir.into_body().collect().await.unwrap().to_bytes();
        let parsed_dir: SimulationInspectResponse = serde_json::from_slice(&body_dir).unwrap();

        assert_eq!(parsed_dir.manifest.sim_code, SimCodeKind::AthenaGrid);
        assert_eq!(parsed_dir.units_error, None);
        assert!(parsed_dir.code_units.is_some());
        assert!(parsed_dir.warnings.is_empty(), "{:?}", parsed_dir.warnings);
        if has_unyt {
            let bx = parsed_dir
                .manifest
                .box_size_kpc
                .expect("box_size_kpc should be computed when unyt is available");
            assert!((bx - 2.0).abs() < 1e-9, "expected 2.0 kpc box, got {bx}");
        }

        // 3. RAMSES output directory must stay RamsesAmr with zero warnings
        let ramses_dir = tmp_dir.join("output_00001");
        std::fs::create_dir_all(&ramses_dir).unwrap();
        std::fs::write(ramses_dir.join("info_00001.txt"), "ncpu = 1\n").unwrap();
        let app2 = build_router(AppState::new("ui/dist", &cache_dir));
        let req_ramses = serde_json::json!({ "path": ramses_dir.to_string_lossy() });
        let resp_ramses = app2
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/simulation/inspect")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(req_ramses.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_ramses.status(), StatusCode::OK);
        let body_ramses = resp_ramses.into_body().collect().await.unwrap().to_bytes();
        let parsed_ramses: SimulationInspectResponse =
            serde_json::from_slice(&body_ramses).unwrap();
        assert_eq!(parsed_ramses.manifest.sim_code, SimCodeKind::RamsesAmr);
        assert!(
            parsed_ramses.warnings.is_empty(),
            "RAMSES inspect must not emit HDF5 bridge warnings: {:?}",
            parsed_ramses.warnings
        );

        let _ = std::fs::remove_dir_all(&tmp_dir);
        let _ = std::fs::remove_dir_all(&cache_dir);
    }

    #[tokio::test]
    async fn test_simulation_inspect_all_flavors_and_slim_cutout_provenance() {
        let python = std::env::var("CGS_PYTHON")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "python3".to_string());
        let has_h5py = std::process::Command::new(&python)
            .args(["-c", "import h5py, numpy"])
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if !has_h5py {
            assert!(
                std::env::var_os("CGS_REQUIRE_H5").is_none(),
                "CGS_REQUIRE_H5 is set but h5py/numpy unavailable"
            );
            return;
        }

        let tmp_dir = std::env::temp_dir().join(format!(
            "cgs-server-test-sim-inspect-flavors-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let cache_dir = std::env::temp_dir().join(format!(
            "cgs-server-test-cache-flavors-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&cache_dir);

        let fixture_script =
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../scripts/tests/hdf5_fixture.py");
        let app = build_router(AppState::new("ui/dist", &cache_dir));

        for (flavor, want) in [
            ("tng", SimCodeKind::ArepoTng),
            ("fire", SimCodeKind::GizmoFire),
            ("simba", SimCodeKind::Simba),
            ("eagle", SimCodeKind::Eagle),
            ("swift", SimCodeKind::Swift),
            ("ramses", SimCodeKind::RamsesAmr),
            ("gadget4", SimCodeKind::Gadget4),
        ] {
            let h5_path = tmp_dir.join(format!("{flavor}.hdf5"));
            let status = std::process::Command::new(&python)
                .args([
                    fixture_script.to_str().unwrap(),
                    h5_path.to_str().unwrap(),
                    flavor,
                ])
                .status()
                .expect("invoke hdf5_fixture.py");
            assert!(status.success(), "hdf5_fixture.py failed for {flavor}");

            let req = serde_json::json!({ "path": h5_path.to_string_lossy() });
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/simulation/inspect")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(req.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK, "inspect status for {flavor}");
            let body = resp.into_body().collect().await.unwrap().to_bytes();
            let parsed: SimulationInspectResponse = serde_json::from_slice(&body).unwrap();
            assert_eq!(parsed.manifest.sim_code, want, "flavor {flavor}");
        }

        // EnzoGrid /api/simulation/inspect: cosmological, non-cosmological, and standalone Grid HDF5
        let enzo_cosmo_dir = tmp_dir.join("DD0046");
        std::fs::create_dir_all(&enzo_cosmo_dir).unwrap();
        std::fs::write(
            enzo_cosmo_dir.join("DD0046"),
            "ComovingCoordinates = 1\n\
             CosmologyCurrentRedshift = 1.0 # z=1\n\
             CosmologyHubbleConstantNow = 0.7 // little h\n\
             CosmologyComovingBoxSize = 14.0\n\
             TopGridDimensions = 64 64 64 # root grid\n\
             InitialTime = 5.5\n\
             InitialCycleNumber = 42\n",
        )
        .unwrap();
        std::fs::write(enzo_cosmo_dir.join("DD0046.hierarchy"), "Grid = 1\n").unwrap();
        let req_cosmo = serde_json::json!({ "path": enzo_cosmo_dir.to_string_lossy() });
        let resp_cosmo = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/simulation/inspect")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(req_cosmo.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_cosmo.status(), StatusCode::OK);
        let parsed_cosmo: SimulationInspectResponse = serde_json::from_slice(
            &resp_cosmo.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(parsed_cosmo.manifest.sim_code, SimCodeKind::EnzoGrid);
        assert_eq!(parsed_cosmo.manifest.redshift, Some(1.0));
        assert_eq!(parsed_cosmo.hubble, Some(0.7));
        assert_eq!(parsed_cosmo.root_grid_size, Some([64, 64, 64]));
        assert_eq!(parsed_cosmo.cycle, Some(42));
        let bx_cosmo = parsed_cosmo.manifest.box_size_kpc.expect("cosmological enzo box_size_kpc");
        assert!((bx_cosmo - 10_000.0).abs() < 1e-6, "got {bx_cosmo}");
        assert!(parsed_cosmo.warnings.is_empty(), "{:?}", parsed_cosmo.warnings);

        let enzo_noncosmo_dir = tmp_dir.join("DD0002");
        std::fs::create_dir_all(&enzo_noncosmo_dir).unwrap();
        let len_cm = 80.0 * cgs_core::universal_import::KPC_CM;
        std::fs::write(
            enzo_noncosmo_dir.join("DD0002"),
            format!(
                "ComovingCoordinates = 0 # isolated box\n\
                 CosmologyComovingBoxSize = 999.0 # stale value must be ignored\n\
                 LengthUnits = {len_cm:.12e} // 80 kpc\n\
                 DomainLeftEdge = -0.5 -0.5 -0.5\n\
                 DomainRightEdge = 0.5 0.5 0.5\n\
                 TopGridDimensions = 16 16 16\n"
            ),
        )
        .unwrap();
        std::fs::write(enzo_noncosmo_dir.join("DD0002.hierarchy"), "Grid = 1\n").unwrap();
        let req_noncosmo = serde_json::json!({ "path": enzo_noncosmo_dir.to_string_lossy() });
        let resp_noncosmo = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/simulation/inspect")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(req_noncosmo.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_noncosmo.status(), StatusCode::OK);
        let parsed_noncosmo: SimulationInspectResponse = serde_json::from_slice(
            &resp_noncosmo.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(parsed_noncosmo.manifest.sim_code, SimCodeKind::EnzoGrid);
        assert_eq!(parsed_noncosmo.manifest.redshift, None);
        assert_eq!(parsed_noncosmo.hubble, None);
        let bx_nc = parsed_noncosmo
            .manifest
            .box_size_kpc
            .expect("non-cosmological enzo box_size_kpc from LengthUnits");
        assert!((bx_nc - 80.0).abs() < 1e-6, "got {bx_nc}");
        assert!(parsed_noncosmo.warnings.is_empty(), "{:?}", parsed_noncosmo.warnings);

        let enzo_grid_h5 = tmp_dir.join("enzo_grid_only.hdf5");
        let enzo_h5_script = r#"
import sys, h5py, numpy as np
with h5py.File(sys.argv[1], "w") as f:
    g = f.create_group("Grid00000001")
    g.create_dataset("Density", data=np.ones((8, 8, 8), dtype="<f8"))
    g.create_dataset("Temperature", data=np.full((8, 8, 8), 1e5, dtype="<f8"))
"#;
        let st_eh5 = std::process::Command::new(&python)
            .args(["-c", enzo_h5_script, enzo_grid_h5.to_str().unwrap()])
            .status()
            .expect("create standalone Enzo grid hdf5");
        assert!(st_eh5.success());
        let req_eh5 = serde_json::json!({ "path": enzo_grid_h5.to_string_lossy() });
        let resp_eh5 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/simulation/inspect")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(req_eh5.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_eh5.status(), StatusCode::OK);
        let parsed_eh5: SimulationInspectResponse = serde_json::from_slice(
            &resp_eh5.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(parsed_eh5.manifest.sim_code, SimCodeKind::EnzoGrid);
        assert_eq!(parsed_eh5.manifest.part_types.gas, 512);
        assert_eq!(parsed_eh5.manifest.box_size_kpc, None);
        assert_eq!(parsed_eh5.manifest.redshift, None);
        assert_eq!(parsed_eh5.hubble, None);
        assert!(
            parsed_eh5.warnings.is_empty(),
            "standalone Enzo Grid HDF5 must not emit Gadget/PartType0 warnings: {:?}",
            parsed_eh5.warnings
        );

        // Slimmed cutouts use TNG GFM_* field names; inspect must detect FIRE-2/SIMBA from
        // CutoutInfo.Selection["source"] and Header SimulationName, without matching "campfire".
        let slim_script = r#"
import json, sys, h5py, numpy as np
path, source, sim_name = sys.argv[1], sys.argv[2], sys.argv[3]
with h5py.File(path, "w") as f:
    h = f.create_group("Header")
    h.attrs["BoxSize"] = 1000.0
    h.attrs["Redshift"] = 0.0
    h.attrs["Time"] = 1.0
    h.attrs["HubbleParam"] = 0.7
    h.attrs["Git_commit"] = b"deadbeef"
    h.attrs["NumPart_ThisFile"] = np.array([4, 0, 0, 0, 0, 0], dtype=np.int32)
    h.attrs["NumPart_Total"] = np.array([4, 0, 0, 0, 0, 0], dtype=np.uint32)
    if sim_name:
        h.attrs["SimulationName"] = sim_name
    if source:
        f.create_group("CutoutInfo").attrs["Selection"] = json.dumps({"type": "sphere", "source": source})
    g = f.create_group("PartType0")
    g.create_dataset("Coordinates", data=np.zeros((4, 3), dtype=np.float32))
    g.create_dataset("Density", data=np.ones(4, dtype=np.float32))
    g.create_dataset("InternalEnergy", data=np.ones(4, dtype=np.float32))
    g.create_dataset("Masses", data=np.ones(4, dtype=np.float32))
    g.create_dataset("ElectronAbundance", data=np.ones(4, dtype=np.float32))
    g.create_dataset("GFM_Metallicity", data=np.full(4, 0.01, dtype=np.float32))
    g.create_dataset("GFM_Metals", data=np.zeros((4, 10), dtype=np.float32))
"#;
        for (idx, source, sim_name, want) in [
            (0, "FIRE-2 m12i_res7100 snapshot 600", "", SimCodeKind::GizmoFire),
            (1, "SIMBA m100n1024 snapshot 151 (z=0)", "", SimCodeKind::Simba),
            (2, "", "FIRE-2", SimCodeKind::GizmoFire),
            (3, "campfire test run", "", SimCodeKind::ArepoTng),
        ] {
            let h5_path = tmp_dir.join(format!("slim_{idx}.hdf5"));
            let status = std::process::Command::new(&python)
                .args(["-c", slim_script, h5_path.to_str().unwrap(), source, sim_name])
                .status()
                .expect("write slim cutout");
            assert!(status.success(), "slim cutout writer failed");

            let req = serde_json::json!({ "path": h5_path.to_string_lossy() });
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/simulation/inspect")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(req.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let body = resp.into_body().collect().await.unwrap().to_bytes();
            let parsed: SimulationInspectResponse = serde_json::from_slice(&body).unwrap();
            assert_eq!(
                parsed.manifest.sim_code, want,
                "slim cutout ({source:?}, {sim_name:?})"
            );
        }

        let _ = std::fs::remove_dir_all(&tmp_dir);
        let _ = std::fs::remove_dir_all(&cache_dir);
    }

    #[tokio::test]
    async fn test_simulation_open_with_bbox_refuses_gappy_multifile_snapshot() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "cgs-server-test-sim-open-gappy-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let mut fake = b"\x89HDF\r\n\x1a\n".to_vec();
        fake.resize(1024, 0);
        for idx in [0, 1, 3] {
            std::fs::write(tmp_dir.join(format!("snap_099.{idx}.hdf5")), &fake).unwrap();
        }

        let app = build_router(AppState::new("ui/dist", "/tmp/cgs-server-test-cache-gappy-open"));
        // bbox routes to the Python bridge, which never checks for gaps itself.
        let req_body = serde_json::json!({
            "path": tmp_dir.to_string_lossy(),
            "bbox": [0.0, 0.0, 0.0, 1.0, 1.0, 1.0],
        });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/simulation/open")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(req_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let text = String::from_utf8_lossy(&body);
        assert!(text.contains("missing shard(s) [2]"), "{text}");

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn test_simulation_open_synthetic_fits_cube_into_local_viz() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "cgs-server-test-sim-open-fits-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let fits_path = tmp_dir.join("muse_lya_cube.fits");
        std::fs::write(
            &fits_path,
            build_test_fits_cube_3d(8, 8, 8, "MUSE-LyA-Halo", "erg/s/cm2"),
        )
        .unwrap();

        let app = build_router(AppState::new(
            "ui/dist",
            "/tmp/cgs-server-test-cache-fits-open",
        ));

        // 1. Open FITS 3D cube purely in Rust (zero Python)
        let req_body = serde_json::json!({ "path": fits_path.to_string_lossy() });
        let resp_open = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/simulation/open")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(req_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_open.status(), StatusCode::OK);
        let open_bytes = resp_open.into_body().collect().await.unwrap().to_bytes();
        let open_parsed: SimulationOpenResponse = serde_json::from_slice(&open_bytes).unwrap();
        assert_eq!(open_parsed.status, "ok");
        assert_eq!(open_parsed.format, "fits");
        assert_eq!(open_parsed.fits_dims, Some([8, 8, 8]));
        assert_eq!(open_parsed.meta.num_cells, 512);
        assert!(open_parsed.meta.name.contains("MUSE-LyA-Halo"));
        assert_eq!(
            open_parsed.local_viz_manifest_url,
            "/api/local-viz/manifest_v2.json"
        );

        // 2. Verify /api/local-viz/manifest_v2.json serves the live FITS cube immediately
        let resp_manifest = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/local-viz/manifest_v2.json?n=16")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_manifest.status(), StatusCode::OK);
        let m_bytes = resp_manifest.into_body().collect().await.unwrap().to_bytes();
        let m_json: serde_json::Value = serde_json::from_slice(&m_bytes).unwrap();
        assert_eq!(m_json["schema"], "tng50-viz/2");
        assert!(m_json["galaxy"]["subhalo_id"]
            .as_str()
            .unwrap_or("")
            .contains("MUSE-LyA-Halo"));

        // 3. Verify /api/local-viz/gas/L0/nH.u8.gz returns a valid non-empty 16^3 voxel cube
        let resp_cube = app
            .oneshot(
                Request::builder()
                    .uri("/api/local-viz/gas/L0/nH.u8.gz?n=16")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_cube.status(), StatusCode::OK);
        let gz_bytes = resp_cube.into_body().collect().await.unwrap().to_bytes();
        let mut decoder = flate2::read::GzDecoder::new(gz_bytes.as_ref());
        let mut raw_cube = Vec::new();
        decoder.read_to_end(&mut raw_cube).unwrap();
        assert_eq!(raw_cube.len(), 16 * 16 * 16);
        assert!(
            raw_cube.iter().any(|&v| v > 128),
            "Expected bright non-zero voxels from synthetic FITS Gaussian core"
        );

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn test_hdf5_open_backward_compat_alias() {
        let app = build_router(AppState::new(
            "ui/dist",
            "/tmp/cgs-server-test-cache-hdf5-compat",
        ));
        let req_body = serde_json::json!({ "path": "demo-cgm", "max_cells": 2048 });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/hdf5/open")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(req_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let parsed: SnapshotOpenResponse = serde_json::from_slice(&body).unwrap();
        assert_eq!(parsed.status, "ok");
        assert_eq!(parsed.meta.num_cells, 2048);
    }

    #[tokio::test]
    async fn test_cors_loopback_tauri_env_allow_and_evil_reject() {
        let state = AppState::new("ui/dist", "/tmp/cgs-server-test-cache-cors");
        let extra = parse_cors_origins_env(" https://lab.example.org , https://viz.starslab.edu/ ");
        let app = build_router_with_cors_origins(state, extra);

        let allowed_origins = [
            "http://127.0.0.1:8795",
            "http://127.0.0.1",
            "http://localhost:5173",
            "http://localhost",
            "http://[::1]:8795",
            "http://[::1]",
            "tauri://localhost",
            "https://tauri.localhost",
            "https://lab.example.org",
            "https://viz.starslab.edu",
        ];

        for origin in allowed_origins {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/health")
                        .header(header::ORIGIN, origin)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let acao = resp
                .headers()
                .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                .and_then(|v| v.to_str().ok());
            assert_eq!(
                acao,
                Some(origin),
                "Expected CORS allow for origin {origin}, got {acao:?}"
            );
        }

        let rejected_origins = [
            "https://evil.example",
            "http://localhost.evil.com",
            "http://127.0.0.1.evil.com",
            "http://localhost:99999",
            "http://127.0.0.1:8795/path",
            "https://attacker.local",
        ];

        for origin in rejected_origins {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/health")
                        .header(header::ORIGIN, origin)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::FORBIDDEN);
            let acao = resp.headers().get(header::ACCESS_CONTROL_ALLOW_ORIGIN);
            assert!(
                acao.is_none(),
                "Expected NO Access-Control-Allow-Origin for evil origin {origin}, got {acao:?}"
            );
        }
    }

    #[tokio::test]
    async fn test_local_viz_progressive_l0_first_and_background_prewarm() {
        use flate2::read::GzDecoder;

        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-test-l0-progressive-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_cache);
        let state = AppState::new("ui/dist", &tmp_cache);
        let snap = GasSnapshot::load_preset("demo-cgm", Some(16_000)).unwrap();
        let _ = state.load_snapshot_blocking(snap, "demo-cgm".to_string());
        let app = build_router(state.clone());

        // 1. Initial L0 request computes ONLY L0 and returns immediately (cache MISS)
        let resp_l0 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/local-viz/gas/L0/nH.u8.gz?n=16")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_l0.status(), StatusCode::OK);
        assert_eq!(
            resp_l0.headers().get("x-cgs-cache").and_then(|v| v.to_str().ok()),
            Some("MISS")
        );
        let l0_gz = resp_l0.into_body().collect().await.unwrap().to_bytes();
        let mut dec = GzDecoder::new(l0_gz.as_ref());
        let mut raw_l0 = Vec::new();
        dec.read_to_end(&mut raw_l0).unwrap();
        assert_eq!(raw_l0.len(), 16 * 16 * 16);

        // 2. Repeat L0 request hits the per-level LRU+TTL cache
        let resp_l0_hit = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/local-viz/gas/L0/nH.u8.gz?n=16")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_l0_hit.status(), StatusCode::OK);
        assert_eq!(
            resp_l0_hit
                .headers()
                .get("x-cgs-cache")
                .and_then(|v| v.to_str().ok()),
            Some("HIT")
        );

        // 3. Background prewarm populates L1..L4 asynchronously without blocking L0
        let ver = state.current_snapshot_version();
        let deadline = Instant::now() + Duration::from_secs(600);
        let all_warm = loop {
            let warm = {
                let cache = state.local_viz_cache.read().unwrap();
                (1..5).all(|li| cache.contains_fresh(&(ver, "nH".to_string(), 16, li)))
            };
            if warm || Instant::now() >= deadline {
                break warm;
            }
            tokio::time::sleep(Duration::from_millis(15)).await;
        };
        assert!(
            all_warm,
            "Timed out waiting 600s for background prewarm to populate L1..L4 in local_viz_cache"
        );

        for li in 1..5 {
            let uri = format!("/api/local-viz/gas/L{li}/nH.u8.gz?n=16");
            let resp = app
                .clone()
                .oneshot(Request::builder().uri(&uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            assert_eq!(
                resp.headers().get("x-cgs-cache").and_then(|v| v.to_str().ok()),
                Some("HIT"),
                "Expected background-prewarmed L{li} to be a cache HIT"
            );
            let gz = resp.into_body().collect().await.unwrap().to_bytes();
            let mut d = GzDecoder::new(gz.as_ref());
            let mut raw = Vec::new();
            d.read_to_end(&mut raw).unwrap();
            assert_eq!(raw.len(), 16 * 16 * 16);
        }

        // 4. Verify telemetry exposes live local_viz cache hit/miss counters
        let tel_resp = app
            .oneshot(
                Request::builder()
                    .uri("/api/telemetry")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let tel_body = tel_resp.into_body().collect().await.unwrap().to_bytes();
        let tel: TelemetryResponse = serde_json::from_slice(&tel_body).unwrap();
        assert_eq!(tel.local_viz_misses, 1);
        assert!(tel.local_viz_hits >= 5);
        assert_eq!(tel.local_viz_entries, 5);
        assert!(tel.local_viz_bytes > 0);

        let _ = std::fs::remove_dir_all(&tmp_cache);
    }

    #[tokio::test]
    async fn test_hf_stale_while_revalidate_circuit_breaker_and_telemetry() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-test-swr-cb-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_cache);

        // Configure DiskCache with 150ms JSON TTL so seeded catalog.json starts Fresh during
        // seeding (surviving the initial prune_if_due) and then becomes Stale when we backdate
        // its mtime deterministically, while binary cube remains Fresh (3600s TTL).
        let disk_cache = DiskCache::new(&tmp_cache)
            .with_ttls(Duration::from_millis(150), Duration::from_secs(3600));
        let catalog_payload = br#"{"galaxy":{"R200c_kpc":246.4},"ions":["HI"],"entries":[]}"#;
        let cgm_catalog_path = disk_cache
            .write_cached(cgs_core::atlas::AtlasScale::Cgm, "catalog.json", catalog_payload)
            .unwrap();
        let hf_catalog_path = tmp_cache.join("hf/cgm-atlas/resolve/main/catalog.json");
        disk_cache
            .write_path_atomic(&hf_catalog_path, catalog_payload)
            .unwrap();
        let hf_fresh_bin = tmp_cache.join("hf/cgm-atlas/resolve/main/cube.bin");
        disk_cache
            .write_path_atomic(&hf_fresh_bin, b"FRESH_BIN_PAYLOAD")
            .unwrap();

        // Trip circuit breaker for huggingface.co (3 failures -> open for a day). On a busy host this
        // test took over 60 s: a shorter cooldown ends inside it and lets a real request out.
        let cb = cache::CircuitBreakerRegistry::new(3, Duration::from_secs(86_400));
        cb.record_failure("huggingface.co");
        cb.record_failure("huggingface.co");
        cb.record_failure("huggingface.co");
        assert_eq!(cb.state("huggingface.co"), cache::CircuitState::Open);

        let state = AppState::new("ui/dist", &tmp_cache)
            .with_disk_cache(disk_cache)
            .with_circuit_breaker(cb);

        // Also exercise object_cache miss + hit
        let _o1 = state.get_or_build_object_snapshot("demo-cgm-488530", Some("CGM"), Some("TNG50-1"), Some(400.0));
        let _o2 = state.get_or_build_object_snapshot("demo-cgm-488530", Some("CGM"), Some("TNG50-1"), Some(400.0));

        let app = build_router(state);

        // 1. Fresh binary cube -> HIT (no network, disk_cache_hits += 1)
        let resp_hit = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/hf-cache?url=https://huggingface.co/datasets/tanmay-starslab/cgm-atlas/resolve/main/cube.bin")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_hit.status(), StatusCode::OK);
        assert_eq!(
            resp_hit.headers().get("x-cgs-cache").and_then(|v| v.to_str().ok()),
            Some("HIT")
        );

        // 2. Backdate both cached catalog.json mtimes past the 150ms JSON TTL so they are
        // deterministically Stale without wall-clock sleeps, then hit /api/hf/cgm/catalog.json
        // with open circuit -> STALE fallback
        let stale_mtime = std::time::SystemTime::now() - Duration::from_secs(60);
        for p in [&cgm_catalog_path, &hf_catalog_path] {
            std::fs::File::options()
                .write(true)
                .open(p)
                .unwrap()
                .set_modified(stale_mtime)
                .unwrap();
        }
        let resp_stale_proxy = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/hf/cgm/catalog.json")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_stale_proxy.status(), StatusCode::OK);
        assert_eq!(
            resp_stale_proxy
                .headers()
                .get("x-cgs-cache")
                .and_then(|v| v.to_str().ok()),
            Some("STALE")
        );
        let stale_body = resp_stale_proxy.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(stale_body.as_ref(), catalog_payload);

        // 3. Stale hosted catalog via /api/hosted/catalog with open circuit -> STALE fallback
        let resp_stale_hosted = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/hosted/catalog?base_url=https://huggingface.co/datasets/tanmay-starslab/cgm-atlas/resolve/main")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_stale_hosted.status(), StatusCode::OK);
        assert_eq!(
            resp_stale_hosted
                .headers()
                .get("x-cgs-cache")
                .and_then(|v| v.to_str().ok()),
            Some("STALE")
        );

        // 4. Uncached file with open circuit -> immediate 503 Service Unavailable without network call
        let resp_503 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/hf/cgm/missing_file.bin")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_503.status(), StatusCode::SERVICE_UNAVAILABLE);

        // 5. Verify /api/telemetry exposes all per-tier counters accurately
        let resp_tel = app
            .oneshot(
                Request::builder()
                    .uri("/api/telemetry")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_tel.status(), StatusCode::OK);
        let tel_bytes = resp_tel.into_body().collect().await.unwrap().to_bytes();
        let tel: TelemetryResponse = serde_json::from_slice(&tel_bytes).unwrap();
        assert_eq!(tel.object_cache_misses, 1);
        assert_eq!(tel.object_cache_hits, 1);
        assert_eq!(tel.object_cache_entries, 1);
        assert!(tel.object_cache_bytes > 0);
        assert_eq!(tel.disk_cache_hits, 1);
        assert_eq!(tel.stale_serves, 2);
        assert_eq!(tel.circuit_open_skips, 3);

        let _ = std::fs::remove_dir_all(&tmp_cache);
    }

    #[tokio::test]
    async fn test_api_cloudy_ion_fractions_valid_and_clamping() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-cloudy-fractions-valid-{}",
            std::process::id()
        ));
        let app = build_router(AppState::new("ui/dist", &tmp_cache));

        // 1. Standard warm-hot CGM point with explicit z=0.0
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/ion-fractions?log_nh=-3.8&log_t=5.45&z=0.0")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let data: CloudyIonFractionsResponse = serde_json::from_slice(&body).unwrap();
        assert!((data.log_nh - (-3.8)).abs() < 1e-12);
        assert!((data.log_t - 5.45).abs() < 1e-12);
        assert!((data.z - 0.0).abs() < 1e-12);
        assert_eq!(data.fractions.len(), 16);
        for item in &data.fractions {
            assert!(item.f_ion.is_finite() && (0.0..=1.0).contains(&item.f_ion));
            assert!(item.log_f_ion.is_finite() && (-12.0..=0.0).contains(&item.log_f_ion));
        }
        let ovi = data
            .fractions
            .iter()
            .find(|p| p.ion == "OVI")
            .expect("OVI present");
        assert!(ovi.f_ion > 0.1, "expected OVI > 0.1, got {}", ovi.f_ion);

        // 2. Out-of-range coordinates clamp gracefully to valid CLOUDY table bounds
        let resp_clamped = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/ion-fractions?log_nh=-99.0&log_t=15.0&z=9.0")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_clamped.status(), StatusCode::OK);
        let clamped_body = resp_clamped.into_body().collect().await.unwrap().to_bytes();
        let clamped: CloudyIonFractionsResponse = serde_json::from_slice(&clamped_body).unwrap();
        assert!((clamped.log_nh - (-7.0)).abs() < 1e-12);
        assert!((clamped.log_t - 9.0).abs() < 1e-12);
        assert!((clamped.z - 3.0).abs() < 1e-12);
        assert_eq!(clamped.fractions.len(), 16);

        // 3. Omitting optional z defaults to z=0.0
        let resp_default_z = app
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/ion-fractions?log_nh=0.0&log_t=3.8")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_default_z.status(), StatusCode::OK);
        let default_body = resp_default_z
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes();
        let default_data: CloudyIonFractionsResponse =
            serde_json::from_slice(&default_body).unwrap();
        assert!((default_data.z - 0.0).abs() < 1e-12);
        let hi = default_data
            .fractions
            .iter()
            .find(|p| p.ion == "HI")
            .expect("HI present");
        assert!(hi.f_ion > 0.5);

        let _ = std::fs::remove_dir_all(&tmp_cache);
    }

    #[tokio::test]
    async fn test_api_cloudy_ion_fractions_rejects_non_finite_params() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-cloudy-fractions-err-{}",
            std::process::id()
        ));
        let app = build_router(AppState::new("ui/dist", &tmp_cache));

        for uri in [
            "/api/cloudy/ion-fractions?log_nh=NaN&log_t=5.45&z=0.0",
            "/api/cloudy/ion-fractions?log_nh=-3.8&log_t=inf&z=0.0",
            "/api/cloudy/ion-fractions?log_nh=-3.8&log_t=5.45&z=-Infinity",
            "/api/cloudy/ion-fractions?log_nh=abc&log_t=5.45&z=0.0",
        ] {
            let resp = app
                .clone()
                .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(
                resp.status(),
                StatusCode::BAD_REQUEST,
                "expected 400 BAD_REQUEST for {uri}"
            );
            let body = resp.into_body().collect().await.unwrap().to_bytes();
            let err: serde_json::Value = serde_json::from_slice(&body).unwrap();
            assert!(
                err["error"].as_str().unwrap_or("").contains("finite"),
                "expected descriptive finite-number error for {uri}, got {err}"
            );
        }
        let _ = std::fs::remove_dir_all(&tmp_cache);
    }

    #[tokio::test]
    async fn test_api_cloudy_ion_fractions_model_and_log_z() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-cloudy-fractions-model-{}",
            std::process::id()
        ));
        let app = build_router(AppState::new("ui/dist", &tmp_cache));

        let resp_c17 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/ion-fractions?log_nh=-4.0&log_t=4.3&model=c17-fg11&log_z=0.0")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_c17.status(), StatusCode::OK);
        let d_c17: CloudyIonFractionsResponse =
            serde_json::from_slice(&resp_c17.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(d_c17.model, "c17-fg11");
        assert!((d_c17.log_z - 0.0).abs() < 1e-12);

        let resp_c23 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/ion-fractions?log_nh=-4.0&log_t=4.3&model=c23-fg20&log_z=-1.0")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_c23.status(), StatusCode::OK);
        let d_c23: CloudyIonFractionsResponse =
            serde_json::from_slice(&resp_c23.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(d_c23.model, "c23-fg20");
        assert!((d_c23.log_z - (-1.0)).abs() < 1e-12);
        assert_eq!(d_c23.fractions.len(), 16);
        assert!(
            d_c17
                .fractions
                .iter()
                .zip(d_c23.fractions.iter())
                .any(|(a, b)| (a.f_ion - b.f_ion).abs() > 1e-4),
            "expected c23-fg20 / log_z=-1.0 to differ from c17-fg11 / log_z=0.0"
        );

        // Unknown model and non-finite log_z return 400 BAD_REQUEST.
        for bad_uri in [
            "/api/cloudy/ion-fractions?log_nh=-4.0&log_t=4.3&model=bogus",
            "/api/cloudy/ion-fractions?log_nh=-4.0&log_t=4.3&log_z=NaN",
        ] {
            let resp = app
                .clone()
                .oneshot(Request::builder().uri(bad_uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::BAD_REQUEST, "expected 400 for {bad_uri}");
        }

        let _ = std::fs::remove_dir_all(&tmp_cache);
    }

    #[tokio::test]
    async fn test_api_cloudy_emissivities_honors_model() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-cloudy-emissivities-model-{}",
            std::process::id()
        ));
        let app = build_router(AppState::new("ui/dist", &tmp_cache));

        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/emissivities?log_nh=-2.0&log_t=4.5&log_z=-0.5&path_kpc=10.0&model=c23-fg20")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let data: CloudyEmissivitiesResponse =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(data.model, "c23-fg20");
        assert!(data.provenance.contains("c23.01"));
        assert_eq!(data.lines.len(), 12);

        let bad_resp = app
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/emissivities?model=nonexistent")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);

        let _ = std::fs::remove_dir_all(&tmp_cache);
    }

    #[tokio::test]
    async fn test_api_cloudy_emissivities_defaults_and_explicit_params() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-cloudy-emissivities-valid-{}",
            std::process::id()
        ));
        let app = build_router(AppState::new("ui/dist", &tmp_cache));

        // 1. Defaults: log_nh=-2.5, log_t=4.5, log_z=-0.5, path_kpc=15.0
        let resp_default = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/emissivities")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_default.status(), StatusCode::OK);
        let default_body = resp_default.into_body().collect().await.unwrap().to_bytes();
        let default_data: CloudyEmissivitiesResponse =
            serde_json::from_slice(&default_body).unwrap();
        assert!((default_data.log_nh - (-2.5)).abs() < 1e-12);
        assert!((default_data.log_t - 4.5).abs() < 1e-12);
        assert!((default_data.log_z_sun - (-0.5)).abs() < 1e-12);
        assert!((default_data.path_kpc - 15.0).abs() < 1e-12);
        assert!((default_data.redshift - 0.0).abs() < 1e-12);
        assert_eq!(default_data.provenance, CLOUDY_PROVENANCE);
        assert_eq!(default_data.lines.len(), 12);
        for line in &default_data.lines {
            assert!(line.log_emissivity.is_finite());
            assert!(line.log_sb.is_finite());
            assert!(line.wavelength_a > 0.0);
            assert!(!line.reference_facility.is_empty());
            assert_eq!(line.detectable, line.log_sb >= line.facility_limit_log_sb);
        }

        // 2. Explicit parameters and exact +log10(2) path_kpc doubling check
        let resp_10 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/emissivities?log_nh=-2.0&log_t=4.2&log_z=-0.5&path_kpc=10.0")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_10.status(), StatusCode::OK);
        let body_10 = resp_10.into_body().collect().await.unwrap().to_bytes();
        let d10: CloudyEmissivitiesResponse = serde_json::from_slice(&body_10).unwrap();
        assert!((d10.log_nh - (-2.0)).abs() < 1e-12);
        assert!((d10.log_t - 4.2).abs() < 1e-12);
        assert!((d10.log_z_sun - (-0.5)).abs() < 1e-12);
        assert!((d10.path_kpc - 10.0).abs() < 1e-12);
        assert_eq!(d10.lines.len(), 12);

        let resp_20 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/emissivities?log_nh=-2.0&log_t=4.2&log_z=-0.5&path_kpc=20.0")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_20.status(), StatusCode::OK);
        let body_20 = resp_20.into_body().collect().await.unwrap().to_bytes();
        let d20: CloudyEmissivitiesResponse = serde_json::from_slice(&body_20).unwrap();
        let log10_2 = 2.0_f64.log10();
        for (l10, l20) in d10.lines.iter().zip(d20.lines.iter()) {
            assert_eq!(l10.id, l20.id);
            assert!(((l20.log_sb - l10.log_sb) - log10_2).abs() < 1e-6);
        }

        // 3. Exact (1 + z)^-4 Tolman dimming via z and redshift alias
        let resp_z1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/emissivities?log_nh=-2.0&log_t=4.2&log_z=-0.5&path_kpc=10.0&z=1.0")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_z1.status(), StatusCode::OK);
        let body_z1 = resp_z1.into_body().collect().await.unwrap().to_bytes();
        let dz1: CloudyEmissivitiesResponse = serde_json::from_slice(&body_z1).unwrap();
        assert!((dz1.redshift - 1.0).abs() < 1e-12);

        let resp_z3 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/emissivities?log_nh=-2.0&log_t=4.2&log_z=-0.5&path_kpc=10.0&z=3.0")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_z3.status(), StatusCode::OK);
        let body_z3 = resp_z3.into_body().collect().await.unwrap().to_bytes();
        let dz3: CloudyEmissivitiesResponse = serde_json::from_slice(&body_z3).unwrap();
        assert!((dz3.redshift - 3.0).abs() < 1e-12);

        let resp_alias = app
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/emissivities?log_nh=-2.0&log_t=4.2&log_z=-0.5&path_kpc=10.0&redshift=1.0")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_alias.status(), StatusCode::OK);
        let body_alias = resp_alias.into_body().collect().await.unwrap().to_bytes();
        let dalias: CloudyEmissivitiesResponse = serde_json::from_slice(&body_alias).unwrap();
        assert!((dalias.redshift - 1.0).abs() < 1e-12);

        let dim_z1 = 4.0 * 2.0_f64.log10(); // 1.20412 dex
        let dim_z3 = 4.0 * 4.0_f64.log10(); // 2.40824 dex
        for (((l0, l1), l3), la) in d10
            .lines
            .iter()
            .zip(dz1.lines.iter())
            .zip(dz3.lines.iter())
            .zip(dalias.lines.iter())
        {
            assert!(((l0.log_sb - l1.log_sb) - dim_z1).abs() < 1e-6);
            assert!(((l0.log_sb - l3.log_sb) - dim_z3).abs() < 1e-6);
            assert!((l1.log_sb - la.log_sb).abs() < 1e-12);
            assert_eq!(l1.detectable, l1.log_sb >= l1.facility_limit_log_sb);
            assert_eq!(l3.detectable, l3.log_sb >= l3.facility_limit_log_sb);
        }

        let _ = std::fs::remove_dir_all(&tmp_cache);
    }

    #[tokio::test]
    async fn test_api_cloudy_emissivities_rejects_invalid_params() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-cloudy-emissivities-err-{}",
            std::process::id()
        ));
        let app = build_router(AppState::new("ui/dist", &tmp_cache));

        for uri in [
            "/api/cloudy/emissivities?log_nh=NaN&log_t=4.2&log_z=-0.5&path_kpc=10.0",
            "/api/cloudy/emissivities?log_nh=-2.0&log_t=inf&log_z=-0.5&path_kpc=10.0",
            "/api/cloudy/emissivities?log_nh=-2.0&log_t=4.2&log_z=-Infinity&path_kpc=10.0",
            "/api/cloudy/emissivities?log_nh=-2.0&log_t=4.2&log_z=-0.5&path_kpc=0",
            "/api/cloudy/emissivities?log_nh=-2.0&log_t=4.2&log_z=-0.5&path_kpc=-5.0",
            "/api/cloudy/emissivities?log_nh=-2.0&log_t=4.2&log_z=-0.5&path_kpc=abc",
            "/api/cloudy/emissivities?log_nh=-2.0&log_t=4.2&log_z=-0.5&path_kpc=10.0&z=-0.1",
            "/api/cloudy/emissivities?log_nh=-2.0&log_t=4.2&log_z=-0.5&path_kpc=10.0&z=NaN",
            "/api/cloudy/emissivities?log_nh=-2.0&log_t=4.2&log_z=-0.5&path_kpc=10.0&z=inf",
            "/api/cloudy/emissivities?log_nh=-2.0&log_t=4.2&log_z=-0.5&path_kpc=10.0&z=abc",
            "/api/cloudy/emissivities?log_nh=-2.0&log_t=4.2&log_z=-0.5&path_kpc=10.0&redshift=-1.0",
        ] {
            let resp = app
                .clone()
                .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(
                resp.status(),
                StatusCode::BAD_REQUEST,
                "expected 400 BAD_REQUEST for {uri}"
            );
            let body = resp.into_body().collect().await.unwrap().to_bytes();
            let err: serde_json::Value = serde_json::from_slice(&body).unwrap();
            assert!(
                err["error"].as_str().is_some_and(|s| !s.is_empty()),
                "expected descriptive JSON error for {uri}, got {err}"
            );
        }

        let _ = std::fs::remove_dir_all(&tmp_cache);
    }

    #[tokio::test]
    async fn test_wave20b_stretch_headers_on_volume_multilevel_and_local_viz() {
        let app = build_router(AppState::new(
            "ui/dist",
            "/tmp/cgs-server-test-cache-w20b-stretch",
        ));

        for stretch in ["manifest", "minmax", "zscale", "asinh", "percentile"] {
            let uri = format!(
                "/api/volume?object_id=demo-cgm-488530&scale=CGM&suite=TNG50-1&box_size=492.8&field=nH&resolution=12&encoding=u8&stretch={stretch}"
            );
            let resp = app
                .clone()
                .oneshot(Request::builder().uri(&uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK, "stretch={stretch} failed");
            assert_eq!(
                resp.headers()
                    .get("x-cgs-stretch")
                    .and_then(|v| v.to_str().ok()),
                Some(stretch)
            );
            let z1: f64 = resp
                .headers()
                .get("x-cgs-z1")
                .and_then(|v| v.to_str().ok())
                .and_then(|s| s.parse().ok())
                .expect("x-cgs-z1 header must be finite float");
            let z2: f64 = resp
                .headers()
                .get("x-cgs-z2")
                .and_then(|v| v.to_str().ok())
                .and_then(|s| s.parse().ok())
                .expect("x-cgs-z2 header must be finite float");
            assert!(z1.is_finite() && z2.is_finite() && z2 > z1);
        }

        // Multilevel volume with zscale stretch
        let resp_ml = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/volume/multilevel?object_id=demo-cgm-488530&field=OVI&resolution=16&encoding=u8&stretch=zscale")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_ml.status(), StatusCode::OK);
        assert_eq!(
            resp_ml
                .headers()
                .get("x-cgs-stretch")
                .and_then(|v| v.to_str().ok()),
            Some("zscale")
        );
        assert!(resp_ml.headers().get("x-cgs-z1").is_some());
        assert!(resp_ml.headers().get("x-cgs-z2").is_some());

        // Local-viz manifest + gas cube with asinh stretch
        let resp_m = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/local-viz/manifest_v2.json?object_id=demo-cgm-488530&n=16&stretch=asinh")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_m.status(), StatusCode::OK);
        assert_eq!(
            resp_m
                .headers()
                .get("x-cgs-stretch")
                .and_then(|v| v.to_str().ok()),
            Some("asinh")
        );
        assert!(resp_m.headers().get("x-cgs-z1").is_some());
        assert!(resp_m.headers().get("x-cgs-z2").is_some());

        let resp_g = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/local-viz/gas/L0/nH.u8.gz?object_id=demo-cgm-488530&n=16&stretch=asinh")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_g.status(), StatusCode::OK);
        assert_eq!(
            resp_g
                .headers()
                .get("x-cgs-stretch")
                .and_then(|v| v.to_str().ok()),
            Some("asinh")
        );
        assert!(resp_g.headers().get("x-cgs-z1").is_some());
        assert!(resp_g.headers().get("x-cgs-z2").is_some());

        // Cross-level local-viz z1/z2 consistency under zscale stretch (L0, L1, and manifest_v2.json must match)
        let resp_lv_m = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/local-viz/manifest_v2.json?object_id=demo-cgm-488530&n=16&stretch=zscale")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let resp_lv_l0 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/local-viz/gas/L0/nH.u8.gz?object_id=demo-cgm-488530&n=16&stretch=zscale")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let resp_lv_l1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/local-viz/gas/L1/nH.u8.gz?object_id=demo-cgm-488530&n=16&stretch=zscale")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_lv_m.status(), StatusCode::OK);
        assert_eq!(resp_lv_l0.status(), StatusCode::OK);
        assert_eq!(resp_lv_l1.status(), StatusCode::OK);
        assert_eq!(resp_lv_m.headers().get("x-cgs-z1"), resp_lv_l0.headers().get("x-cgs-z1"));
        assert_eq!(resp_lv_m.headers().get("x-cgs-z2"), resp_lv_l0.headers().get("x-cgs-z2"));
        assert_eq!(resp_lv_l0.headers().get("x-cgs-z1"), resp_lv_l1.headers().get("x-cgs-z1"));
        assert_eq!(resp_lv_l0.headers().get("x-cgs-z2"), resp_lv_l1.headers().get("x-cgs-z2"));

        // Linear velocity fields ignore non-manifest stretch and must report x-cgs-stretch: manifest
        let resp_ml_vx = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/volume/multilevel?object_id=demo-cgm-488530&field=vx&resolution=16&encoding=u8&stretch=zscale")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_ml_vx.status(), StatusCode::OK);
        assert_eq!(
            resp_ml_vx
                .headers()
                .get("x-cgs-stretch")
                .and_then(|v| v.to_str().ok()),
            Some("manifest")
        );

        let resp_lv_vx = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/local-viz/gas/L0/vx.u8.gz?object_id=demo-cgm-488530&n=16&stretch=zscale")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_lv_vx.status(), StatusCode::OK);
        assert_eq!(
            resp_lv_vx
                .headers()
                .get("x-cgs-stretch")
                .and_then(|v| v.to_str().ok()),
            Some("manifest")
        );

        // Linear SbLine emissivity cube (< 1e-6) must quantize across 1..=255 rather than collapsing to 0/1
        let resp_sb = app
            .oneshot(
                Request::builder()
                    .uri("/api/volume?object_id=demo-cgm-488530&field=SB_Ha_6563&resolution=16&encoding=u8")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_sb.status(), StatusCode::OK);
        let sb_bytes = axum::body::to_bytes(resp_sb.into_body(), usize::MAX)
            .await
            .unwrap();
        let max_u8 = sb_bytes.iter().copied().max().unwrap_or(0);
        let distinct: std::collections::HashSet<u8> = sb_bytes.iter().copied().filter(|&b| b > 0).collect();
        assert!(
            max_u8 == 255 && distinct.len() >= 10,
            "SB_Ha_6563 u8 cube must span 1..=255 (max_u8={max_u8}, distinct={})",
            distinct.len()
        );
    }

    #[tokio::test]
    async fn test_r19_volume_sb_headers_and_emissivities_overflow() {
        let app = build_router(AppState::new(
            "ui/dist",
            "/tmp/cgs-server-test-cache-r19-emission",
        ));

        // 1. POST /api/volume/voxelize for SB_Ha_6563 at z=0.5 with model=c23-fg20
        //    must report c17-fg11 honestly, include x-cgs-eps-ref=-25, and emit x-cgs-uvb-warning.
        let req_body = serde_json::json!({
            "object_id": "demo-cgm-488530",
            "field": "SB_Ha_6563",
            "resolution": 16,
            "redshift": 0.5,
            "model": "c23-fg20",
            "encoding": "f32"
        });
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/volume/voxelize")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(req_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers()
                .get("x-cgs-ionization-model")
                .and_then(|v| v.to_str().ok()),
            Some("c17-fg11")
        );
        assert_eq!(
            resp.headers()
                .get("x-cgs-eps-ref")
                .and_then(|v| v.to_str().ok()),
            Some("-25")
        );
        let warn = resp
            .headers()
            .get("x-cgs-uvb-warning")
            .and_then(|v| v.to_str().ok())
            .expect("binary SbLine volume response must include x-cgs-uvb-warning header");
        assert!(warn.contains("c23-fg20") && warn.contains("FG11"), "warn={warn}");

        // 2. GET /api/cloudy/emissivities with huge finite path_kpc=1e290 and model=c23-fg20
        //    must return 12 canonical lines with finite log_sb (never JSON null).
        let resp_em = app
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/emissivities?log_nh=-2&log_t=5&log_z=-0.5&path_kpc=1e290&z=0&model=c23-fg20")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_em.status(), StatusCode::OK);
        let body = axum::body::to_bytes(resp_em.into_body(), usize::MAX)
            .await
            .unwrap();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        let lines = json["lines"].as_array().expect("lines array");
        assert_eq!(lines.len(), 12);
        assert!(lines.iter().any(|l| l["id"] == "OVI_1032"));
        for l in lines {
            assert!(
                l["log_sb"].as_f64().is_some_and(|v| v.is_finite()),
                "log_sb must be finite JSON number for {:?}",
                l["id"]
            );
        }
    }

    #[tokio::test]
    async fn test_wave20b_volume_compare_endpoint() {
        let app = build_router(AppState::new(
            "ui/dist",
            "/tmp/cgs-server-test-cache-w20b-compare",
        ));
        let req_body = serde_json::json!({
            "field_a": "HI",
            "field_b": "OVII",
            "object_id_a": "demo-cgm-488530",
            "scale_a": "CGM",
            "suite_a": "TNG50-1",
            "box_size_a": 492.8,
            "resolution": 16,
            "mode": "robust_significance",
            "stretch": "zscale",
            "include_quantized": true,
            "compute_shift_2d": true
        });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/volume/compare")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(req_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert!(resp.headers().get("x-cgs-z1").is_some());
        assert!(resp.headers().get("x-cgs-z2").is_some());
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let parsed: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(parsed["mode"], "robust_significance");
        assert_eq!(parsed["stretch"], "zscale");
        assert_eq!(parsed["resolution"], 16);
        assert_eq!(parsed["same_units"], true);
        assert!(parsed["hi_shared"].as_f64().unwrap() > parsed["lo_shared"].as_f64().unwrap());
        assert!(
            parsed["lo_shared"].as_f64().unwrap() > -13.0,
            "sparse floor should be excluded from shared ZScale bounds: {}",
            parsed["lo_shared"]
        );
        assert!(parsed["overlap_voxels"].as_u64().unwrap() > 0);
        assert!(parsed["quantized_a_b64"].as_str().is_some());
        assert!(parsed["quantized_b_b64"].as_str().is_some());
        assert!(parsed["quantized_delta_b64"].as_str().is_some());
        assert!(parsed["shift_2d"].is_object());

        // Cross-unit comparison (nH vs T) must use independent foreground ZScale ranges
        let cross_req = serde_json::json!({
            "field_a": "nH",
            "field_b": "T",
            "object_id_a": "demo-cgm-488530",
            "scale_a": "CGM",
            "suite_a": "TNG50-1",
            "box_size_a": 492.8,
            "resolution": 16,
            "mode": "diff",
            "stretch": "zscale",
            "include_quantized": true
        });
        let cross_resp = build_router(AppState::new(
            "ui/dist",
            "/tmp/cgs-server-test-cache-w20b-compare",
        ))
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/volume/compare")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(cross_req.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
        assert_eq!(cross_resp.status(), StatusCode::OK);
        assert_eq!(
            cross_resp.headers().get("x-cgs-same-units").and_then(|v| v.to_str().ok()),
            Some("false")
        );
        let cross_body = cross_resp.into_body().collect().await.unwrap().to_bytes();
        let cross_parsed: serde_json::Value = serde_json::from_slice(&cross_body).unwrap();
        assert_eq!(cross_parsed["same_units"], false);
        assert!(cross_parsed["hi_a"].as_f64().unwrap() > cross_parsed["lo_a"].as_f64().unwrap());
        assert!(cross_parsed["hi_b"].as_f64().unwrap() > cross_parsed["lo_b"].as_f64().unwrap());
        assert!(
            cross_parsed["lo_a"].as_f64().unwrap() < 0.0 && cross_parsed["lo_b"].as_f64().unwrap() > 2.0,
            "expected independent nH (<0) and T (>2) ranges, got A=[{}, {}], B=[{}, {}]",
            cross_parsed["lo_a"],
            cross_parsed["hi_a"],
            cross_parsed["lo_b"],
            cross_parsed["hi_b"]
        );
    }

    #[tokio::test]
    async fn test_wave20b_provenance_and_anomalies_on_ray_and_spectrum() {
        let app = build_router(AppState::new(
            "ui/dist",
            "/tmp/cgs-server-test-cache-w20b-prov",
        ));

        let resp_spec = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/spectrum?object_id=demo-cgm-488530&scale=CGM&suite=TNG50-1&box_size=492.8&include_samples=false")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_spec.status(), StatusCode::OK);
        let bytes = resp_spec.into_body().collect().await.unwrap().to_bytes();
        let parsed: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        let prov = parsed
            .get("provenance")
            .expect("/api/spectrum must include provenance capsule");
        assert!(prov["cloudy_table"]
            .as_str()
            .unwrap_or("")
            .contains("CLOUDY"));
        let stars_src = prov["stars_source"].as_str().unwrap_or("");
        assert!(stars_src == "parttype4" || stars_src == "gas-proxy");
        assert!(prov["eeos_applied"].is_boolean());
        assert!(prov["lut_clamped_fraction"].is_number());

        let ray_body = serde_json::json!({
            "object_id": "demo-cgm-488530",
            "scale": "CGM",
            "suite": "TNG50-1",
            "box_size": 492.8,
            "include_samples": false,
            "ray": {
                "origin_kpc": [-200.0, 15.0, 0.0],
                "direction": [1.0, 0.0, 0.0],
                "length_kpc": 400.0,
                "num_samples": 128
            }
        });
        let resp_ray = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/ray/cast")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(ray_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_ray.status(), StatusCode::OK);
        let rbytes = resp_ray.into_body().collect().await.unwrap().to_bytes();
        let rparsed: serde_json::Value = serde_json::from_slice(&rbytes).unwrap();
        assert!(
            rparsed.get("provenance").is_some(),
            "/api/ray/cast must include provenance capsule"
        );
    }

    /// Native-load audit D2: a snapshot opened under a cell budget keeps its gas mass (each
    /// kept cell carries the stride), and maps and sightlines made from it say it was subsampled
    /// until another snapshot is opened.
    #[tokio::test]
    async fn budget_open_conserves_mass_and_labels_maps_and_rays() {
        let dir = crate::test_temp::unique_test_dir("cgs-load-sampling");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("halo.cgs-snap");
        let snap = cgs_core::GasSnapshot::generate_synthetic_cgm(4_000, 17);
        std::fs::write(&path, snap.to_cgs1_bytes().unwrap()).unwrap();
        let total = |v: &[f32]| v.iter().map(|&m| f64::from(m)).sum::<f64>();
        let state = AppState::new("nonexistent-ui-dir", &dir);
        let app = build_router(state.clone());
        let post = |uri: &'static str, body: serde_json::Value| {
            let app = app.clone();
            async move {
                let resp = app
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
                let bytes = resp.into_body().collect().await.unwrap().to_bytes();
                let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap_or_default();
                (status, json)
            }
        };
        let map_body = serde_json::json!({ "field": "nH", "method": "column", "n_pix": 16 });
        let ray_body = serde_json::json!({
            "include_samples": false,
            "ray": { "origin_kpc": [-200.0, 15.0, 0.0], "direction": [1.0, 0.0, 0.0], "length_kpc": 400.0 }
        });

        let (status, opened) = post(
            "/api/simulation/open",
            serde_json::json!({ "path": path.to_string_lossy(), "max_cells": 500 }),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{opened}");
        let stats = &opened["streaming_stats"];
        assert_eq!(stats["sampling"], "stride");
        assert_eq!(stats["extensive_rescaled"], true);
        assert_eq!(stats["stride_factor"], 8.0);
        let loaded = state.loaded.read().unwrap().clone().unwrap();
        assert_eq!(loaded.snapshot.len(), 500);
        let ratio = total(&loaded.snapshot.mass_msun) / total(&snap.mass_msun);
        assert!((ratio - 1.0).abs() < 0.1, "gas mass ratio {ratio}, was 1/8 before the rescale");

        let (status, map) = post("/api/maps/render", map_body.clone()).await;
        assert_eq!(status, StatusCode::OK, "{map}");
        let ls = &map["provenance"]["load_sampling"];
        assert_eq!(ls["sampling"], "stride");
        assert_eq!(ls["stride_factor"], 8.0);
        assert_eq!(ls["extensive_rescaled"], true);
        let (status, ray) = post("/api/ray/cast", ray_body.clone()).await;
        assert_eq!(status, StatusCode::OK, "{ray}");
        assert_eq!(ray["load_sampling"]["stride_factor"], 8.0);
        assert_eq!(ray["provenance"]["column_estimator"], "nearest_cell");

        // Exported files say so too.
        let fits_head = |uri: &'static str, body: serde_json::Value| {
            let app = app.clone();
            async move {
                let req = Request::builder()
                    .method("POST")
                    .uri(uri)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap();
                let resp = app.oneshot(req).await.unwrap();
                assert_eq!(resp.status(), StatusCode::OK, "{uri}");
                let bytes = resp.into_body().collect().await.unwrap().to_bytes();
                String::from_utf8_lossy(&bytes[..bytes.len().min(2880 * 3)]).to_string()
            }
        };
        let head = fits_head("/api/maps/fits", map_body.clone()).await;
        for card in ["SAMPLING= 'stride", "SUBSAMP = '8.0", "RESCALED= 'T"] {
            assert!(head.contains(card), "missing {card}: {head}");
        }
        let small = serde_json::json!({ "field": "nH", "nx": 16, "ny": 16, "grid_n": 16 });
        for uri in ["/api/export/fits-2d", "/api/export/fits-cube"] {
            let head = fits_head(uri, small.clone()).await;
            assert!(head.contains("Subsampled load (stride, 1 in 8.00)"), "{uri}: {head}");
        }

        // Stars are thinned on their own: a star map carries their record, not the gas one.
        let mut stats = cgs_core::io::StreamingLoadStats {
            stride_factor: Some(8.0),
            extensive_rescaled: true,
            star_stride_factor: Some(24.0),
            star_sampling: Some("blocks".into()),
            ..Default::default()
        };
        let star_map = serde_json::json!({ "particle": "star", "field": "mass", "method": "column", "n_pix": 16 });
        state.note_load_sampling(&loaded.source, loaded.snapshot.len(), Some(&stats));
        let (status, map) = post("/api/maps/render", star_map.clone()).await;
        assert_eq!(status, StatusCode::OK, "{map}");
        let want = serde_json::json!({ "sampling": "blocks", "stride_factor": 24.0, "extensive_rescaled": false });
        assert_eq!(map["provenance"]["load_sampling"], want);
        let (_, map) = post("/api/maps/render", map_body.clone()).await;
        assert_eq!(map["provenance"]["load_sampling"]["extensive_rescaled"], true);
        // Only the stars were over the budget: the gas map has no record, the star map keeps its own.
        (stats.stride_factor, stats.extensive_rescaled) = (None, false);
        state.note_load_sampling(&loaded.source, loaded.snapshot.len(), Some(&stats));
        let (_, map) = post("/api/maps/render", star_map).await;
        assert_eq!(map["provenance"]["load_sampling"], want);
        let (_, map) = post("/api/maps/render", map_body.clone()).await;
        assert!(map["provenance"].get("load_sampling").is_none(), "{}", map["provenance"]);

        // A snapshot installed by another route does not inherit the record of the last open.
        stats.stride_factor = Some(8.0);
        state.note_load_sampling(&loaded.source, loaded.snapshot.len(), Some(&stats));
        assert!(state.load_sampling_of(&loaded, false).is_some());
        state.load_snapshot_blocking(cgs_core::GasSnapshot::generate_synthetic_cgm(500, 3), "other".into());
        let (_, map) = post("/api/maps/render", map_body.clone()).await;
        assert!(map["provenance"].get("load_sampling").is_none(), "{}", map["provenance"]);

        // The same file opened in full carries no sampling record.
        let (status, full) =
            post("/api/simulation/open", serde_json::json!({ "path": path.to_string_lossy() })).await;
        assert_eq!(status, StatusCode::OK, "{full}");
        assert_eq!(full["streaming_stats"]["extensive_rescaled"], false);
        let (_, map) = post("/api/maps/render", map_body.clone()).await;
        assert!(map["provenance"].get("load_sampling").is_none(), "{}", map["provenance"]);
        assert!(!fits_head("/api/maps/fits", map_body).await.contains("SUBSAMP"));
        let (_, ray) = post("/api/ray/cast", ray_body).await;
        assert!(ray.get("load_sampling").is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn test_issue_1612_procedural_provenance_on_spectrum_and_ray_cast() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-1612-prov-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_cache);

        // 1. /api/spectrum for a demo object -> synthetic: true, rust-object-local, snapshot_format=Synthetic
        let app = build_router(AppState::new("ui/dist", &tmp_cache));
        let resp_spec = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/spectrum?object_id=demo-cgm-doesnotexist&scale=NOPE&suite=NOPE&box_size=300&remote_hf=true&include_samples=false")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_spec.status(), StatusCode::OK);
        let bytes = resp_spec.into_body().collect().await.unwrap().to_bytes();
        let spec_json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(spec_json["source"], "rust-object-local");
        assert_eq!(spec_json["snapshot_source"], "demo-cgm-doesnotexist");
        assert_eq!(spec_json["synthetic"], true);
        assert_eq!(spec_json["remote_hf_fallback"], true);
        assert_eq!(spec_json["provenance"]["snapshot_format"], "Synthetic");
        assert_eq!(spec_json["data_provenance"], "procedural_stand_in");

        // 2. /api/ray/cast with object_id -> also synthetic: true and rust-object-local
        let ray_body = serde_json::json!({
            "object_id": "demo-cgm-488530",
            "scale": "CGM",
            "suite": "TNG50-1",
            "box_size": 492.8,
            "include_samples": false,
            "ray": {
                "origin_kpc": [-200.0, 15.0, 0.0],
                "direction": [1.0, 0.0, 0.0],
                "length_kpc": 400.0,
                "num_samples": 64
            }
        });
        let resp_ray = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/ray/cast")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(ray_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_ray.status(), StatusCode::OK);
        let rbytes = resp_ray.into_body().collect().await.unwrap().to_bytes();
        let rjson: serde_json::Value = serde_json::from_slice(&rbytes).unwrap();
        assert_eq!(rjson["source"], "rust-object-local");
        assert_eq!(rjson["snapshot_source"], "demo-cgm-488530");
        assert_eq!(rjson["synthetic"], true);
        assert_eq!(rjson["provenance"]["snapshot_format"], "Synthetic");
        assert_eq!(rjson["data_provenance"], "procedural_stand_in");

        // 3. /api/ray/cast on loaded demo-cgm vs loaded real simulation format
        let local_ray_body = serde_json::json!({
            "include_samples": false,
            "ray": {
                "origin_kpc": [-150.0, 15.0, 0.0],
                "direction": [1.0, 0.0, 0.0],
                "length_kpc": 300.0,
                "num_samples": 64
            }
        });
        let cases = [
            (None, "demo-cgm", true, "Synthetic"),
            (Some(cgs_core::SimFormat::ArepoTng), "/data/cutout.hdf5", false, "ArepoTng"),
        ];
        for (fmt, source_label, expect_synth, expect_fmt) in cases {
            let state = AppState::new("ui/dist", &tmp_cache);
            let mut snap = cgs_core::GasSnapshot::load_preset("demo-cgm", Some(4_000)).unwrap();
            if let Some(f) = fmt {
                snap.meta.format = f;
            }
            state.load_snapshot_blocking(snap, source_label.to_string());
            let resp = build_router(state)
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/ray/cast")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(local_ray_body.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let b = resp.into_body().collect().await.unwrap().to_bytes();
            let j: serde_json::Value = serde_json::from_slice(&b).unwrap();
            assert_eq!(j["source"], "rust-loaded");
            assert_eq!(j["snapshot_source"], source_label);
            assert_eq!(j["synthetic"], expect_synth);
            assert_eq!(j["provenance"]["snapshot_format"], expect_fmt);
            let expect_dp = if expect_synth { "procedural_stand_in" } else { "simulation_cells" };
            assert_eq!(j["data_provenance"], expect_dp);
        }
        let _ = std::fs::remove_dir_all(&tmp_cache);
    }

    #[tokio::test]
    async fn test_ray_cast_stops_when_client_aborts() {
        let state = AppState::new("ui/dist", "/tmp/cgs-server-test-cache-raycast-abort");
        let app = build_router(state.clone());
        let body = serde_json::json!({
            "object_id": "demo-cgm-488530",
            "scale": "CGM",
            "suite": "TNG50-1",
            "box_size": 492.8,
            "ray": {
                "origin_kpc": [-200.0, 15.0, 0.0],
                "direction": [1.0, 0.0, 0.0],
                "length_kpc": 400.0,
                "num_samples": 128
            }
        })
        .to_string();
        let cast = || {
            app.clone().oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/ray/cast")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(body.clone()))
                    .unwrap(),
            )
        };
        let casts = || state.counters.total_raycasts.load(Ordering::Relaxed);

        // Warm the snapshot so the aborted request enters the blocking worker directly.
        assert_eq!(cast().await.unwrap().status(), StatusCode::OK);
        assert_eq!(casts(), 1);

        // Install a one-shot synchronization gate so the blocking worker pauses right
        // before the pre-synthesis cancellation check. This eliminates the OS-scheduler
        // race between `spawn_blocking` dispatch and `CancelOnDrop` under heavy CPU load,
        // while still exercising the real HTTP handler, `CancelOnDrop`, and blocking worker.
        let entered = Arc::new(tokio::sync::Notify::new());
        let worker_done = Arc::new(tokio::sync::Notify::new());
        let synthesis_reached = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let (release_tx, release_rx) = std::sync::mpsc::channel();
        *state.ray_cast_test_gate.lock().unwrap() = Some(routes_spectra::RayCastTestGate {
            entered_before_synthesis: Arc::clone(&entered),
            release_rx: std::sync::Mutex::new(Some(release_rx)),
            worker_done: Arc::clone(&worker_done),
            synthesis_reached: Arc::clone(&synthesis_reached),
        });

        let req_task = tokio::spawn(cast());
        // Wait until the blocking worker is genuinely in flight right before synthesis.
        entered.notified().await;

        // Abort the client request (same as an aborted browser fetch dropping the handler
        // future) and wait until the task — and its `CancelOnDrop` guard — have dropped.
        req_task.abort();
        let join_err = req_task
            .await
            .expect_err("aborted request task must not complete normally");
        assert!(
            join_err.is_cancelled(),
            "aborted request task must report cancellation"
        );

        // Release the blocking worker and wait deterministically for it to exit.
        let _ = release_tx.send(());
        worker_done.notified().await;

        assert!(
            !synthesis_reached.load(std::sync::atomic::Ordering::Acquire),
            "an aborted cast must bail out before Voigt synthesis"
        );
        assert_eq!(
            casts(),
            1,
            "an aborted cast must not run synthesis to completion"
        );

        // Subsequent normal casts must still succeed and increment the counter.
        assert_eq!(cast().await.unwrap().status(), StatusCode::OK);
        assert_eq!(casts(), 2);
    }

    #[tokio::test]
    async fn test_ray_cast_spice_absorbers() {
        let app = build_router(AppState::new("ui/dist", "/tmp/cgs-server-test-cache-spice"));
        let open_body = serde_json::json!({ "path_or_preset": "demo-cgm", "num_cells": 25000 });
        let post = |uri: &str, body: serde_json::Value| {
            Request::builder()
                .method("POST")
                .uri(uri)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.to_string()))
                .unwrap()
        };
        let resp = app.clone().oneshot(post("/api/snapshot/open", open_body)).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);

        let ray = serde_json::json!({
            "origin_kpc": [20.0, 5.0, -200.0],
            "direction": [0.0, 0.0, 1.0],
            "length_kpc": 400.0
        });
        let resp = app
            .clone()
            .oneshot(post(
                "/api/ray/cast",
                serde_json::json!({ "ray": ray, "include_samples": false, "include_absorbers": true }),
            ))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let rc: serde_json::Value = serde_json::from_slice(&body).unwrap();
        let absorbers = rc["absorbers"].as_array().expect("absorbers array when requested");
        assert!(!absorbers.is_empty(), "demo-cgm sightline through the halo has absorbers");
        let n_cells = rc["num_cells_intersected"].as_u64().unwrap();
        for a in absorbers {
            let ion = cgs_core::IonId::from_name(a["ion"].as_str().unwrap()).unwrap();
            let total = rc["column_densities_cm2"][ion.index()].as_f64().unwrap();
            let log_n = a["log_n"].as_f64().unwrap();
            assert!(10f64.powf(log_n) <= total * (1.0 + 1e-9), "absorber N exceeds total");
            assert!(log_n >= cgs_core::default_log_n_min(ion));
            assert!(a["s_start_kpc"].as_f64().unwrap() < a["s_end_kpc"].as_f64().unwrap());
            assert!(a["sample_end"].as_u64().unwrap() <= n_cells);
        }

        let resp = app
            .clone()
            .oneshot(post("/api/ray/cast", serde_json::json!({ "ray": ray, "include_samples": false })))
            .await
            .unwrap();
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let rc: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert!(rc.get("absorbers").is_none(), "absorbers only when requested");

        let resp = app
            .oneshot(post(
                "/api/ray/cast",
                serde_json::json!({ "ray": ray, "include_absorbers": true, "spice": { "frac": 2.0 } }),
            ))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    }

    /// The UI casts non-local snapshots through POST /api/spectrum, so check it too.
    #[tokio::test]
    async fn test_spectrum_spice_absorbers() {
        let app = build_router(AppState::new("ui/dist", "/tmp/cgs-server-test-cache-spice-spec"));
        let post = |extra: serde_json::Value| {
            let mut body = serde_json::json!({
                "object_id": "demo-cgm-488530",
                "scale": "CGM",
                "suite": "TNG50-1",
                "box_size": 492.8,
                "include_samples": false
            });
            body.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            Request::builder()
                .method("POST")
                .uri("/api/spectrum")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.to_string()))
                .unwrap()
        };
        let json = |b: bytes::Bytes| -> serde_json::Value { serde_json::from_slice(&b).unwrap() };

        let resp = app
            .clone()
            .oneshot(post(serde_json::json!({ "include_absorbers": true, "spice": { "frac": 0.5 } })))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let v = json(resp.into_body().collect().await.unwrap().to_bytes());
        let absorbers = v["absorbers"].as_array().expect("absorbers array when requested");
        assert!(!absorbers.is_empty(), "catalog CGM sightline has absorbers");
        for a in absorbers {
            let ion = cgs_core::IonId::from_name(a["ion"].as_str().unwrap()).unwrap();
            let total = v["column_densities_cm2"][ion.index()].as_f64().unwrap();
            let n = 10f64.powf(a["log_n"].as_f64().unwrap());
            assert!(n <= total * (1.0 + 1e-9), "absorber N exceeds total");
        }

        let resp = app.clone().oneshot(post(serde_json::json!({}))).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let v = json(resp.into_body().collect().await.unwrap().to_bytes());
        assert!(v.get("absorbers").is_none(), "absorbers only when requested");

        // A spice config alone opts in, so a bad one is rejected rather than ignored.
        let resp = app
            .clone()
            .oneshot(post(serde_json::json!({ "spice": { "frac": 0.05 } })))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        // A misspelt key is rejected (axum's JSON data error), not silently defaulted.
        let resp = app
            .clone()
            .oneshot(post(serde_json::json!({ "spice": { "velocity_rez": 20 } })))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::UNPROCESSABLE_ENTITY);

        // SALSA's own keyword names work.
        let resp = app
            .clone()
            .oneshot(post(serde_json::json!({ "spice": { "velocity_res": 20, "absorber_min": 13.5 } })))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let v = json(resp.into_body().collect().await.unwrap().to_bytes());
        let absorbers = v["absorbers"].as_array().expect("absorbers array when spice is sent");
        assert!(absorbers.iter().all(|a| a["log_n"].as_f64().unwrap() >= 13.5));

        let resp = app.clone().oneshot(post(serde_json::json!({ "include_absorbers": true }))).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let default_absorbers = json(resp.into_body().collect().await.unwrap().to_bytes())["absorbers"]
            .as_array()
            .expect("absorbers array when requested")
            .clone();

        // Per-ion map: O VI gets its own limit, every other ion keeps its default.
        let resp = app
            .clone()
            .oneshot(post(serde_json::json!({ "spice": { "log_n_min": { "O VI": 14.0 } } })))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let v = json(resp.into_body().collect().await.unwrap().to_bytes());
        let absorbers = v["absorbers"].as_array().expect("absorbers array when spice is sent");
        assert!(!absorbers.is_empty());
        for a in absorbers {
            let ion = cgs_core::IonId::from_name(a["ion"].as_str().unwrap()).unwrap();
            let min = if ion == cgs_core::IonId::OVI { 14.0 } else { cgs_core::default_log_n_min(ion) };
            assert!(a["log_n"].as_f64().unwrap() >= min, "{ion:?} below its limit");
        }
        // The map must act: the default run has O VI below 14 (gone above), other ions are unchanged.
        let is_ovi = |a: &&serde_json::Value| a["ion"].as_str().and_then(cgs_core::IonId::from_name) == Some(cgs_core::IonId::OVI);
        let weak_ovi = default_absorbers.iter().filter(is_ovi).filter(|a| a["log_n"].as_f64().unwrap() < 14.0).count();
        assert!(weak_ovi > 0, "fixture needs an O VI absorber below 14 for this check");
        let others = |v: &[serde_json::Value]| v.iter().filter(|a| !is_ovi(a)).cloned().collect::<Vec<_>>();
        assert_eq!(others(absorbers), others(&default_absorbers));

        // Opt-in `salsa_compat: true` is accepted and returns valid absorbers.
        let resp = app
            .clone()
            .oneshot(post(serde_json::json!({ "spice": { "salsa_compat": true } })))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let v = json(resp.into_body().collect().await.unwrap().to_bytes());
        let compat_absorbers = v["absorbers"]
            .as_array()
            .expect("absorbers array when spice.salsa_compat is sent");
        for a in compat_absorbers {
            let ion = cgs_core::IonId::from_name(a["ion"].as_str().unwrap()).unwrap();
            assert!(a["log_n"].as_f64().unwrap() > cgs_core::default_log_n_min(ion));
        }

        // An unknown ion name in the map is a 400, not a silently unused entry.
        let resp = app
            .oneshot(post(serde_json::json!({ "spice": { "log_n_min": { "SiIIII": 12.0 } } })))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn test_api_cloudy_models_and_c23_fg20_endpoints() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-cloudy-models-{}",
            std::process::id()
        ));
        let app = build_router(AppState::new("ui/dist", &tmp_cache));

        // 1. GET /api/cloudy/models returns metadata for both c17-fg11 and c23-fg20
        let resp_models = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/models")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_models.status(), StatusCode::OK);
        let body_models = resp_models.into_body().collect().await.unwrap().to_bytes();
        let catalog: CloudyModelsResponse = serde_json::from_slice(&body_models).unwrap();
        assert_eq!(catalog.default_model, "c23-fg20");
        assert!(!catalog.models[0].is_default && catalog.models[1].is_default);
        assert_eq!(catalog.models.len(), 2);
        assert_eq!(catalog.models[0].id, "c17-fg11");
        assert_eq!(catalog.models[0].label, "CLOUDY c17.03 / FG11");
        assert_eq!(catalog.models[1].id, "c23-fg20");
        assert_eq!(catalog.models[1].label, "CLOUDY c23.01 / FG20");

        // 2. GET /api/cloudy/ion-locus?ion=OVI&z=0&model=c23-fg20
        let resp_locus_c17 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/ion-locus?ion=OVI&z=0&model=c17-fg11")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_locus_c17.status(), StatusCode::OK);
        let locus_c17: serde_json::Value = serde_json::from_slice(
            &resp_locus_c17.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(locus_c17["model"], "c17-fg11");
        assert_eq!(locus_c17["model_label"], "CLOUDY c17.03 / FG11");

        let resp_locus_c23 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/ion-locus?ion=OVI&z=0&model=c23-fg20")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_locus_c23.status(), StatusCode::OK);
        let locus_c23: serde_json::Value = serde_json::from_slice(
            &resp_locus_c23.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(locus_c23["model"], "c23-fg20");
        assert_eq!(locus_c23["model_label"], "CLOUDY c23.01 / FG20");
        // Distinct CLOUDY c23.01 / FG20 table: the photoionized O VI peak moves with the UVB
        // (z=0: -5.9 in c17.03 / FG11, -5.7 in c23.01 / FG20), while the CIE peak does not.
        let pie_shift = locus_c23["pie_peak_log_nh"].as_f64().unwrap()
            - locus_c17["pie_peak_log_nh"].as_f64().unwrap();
        assert!(
            pie_shift.abs() > 0.1,
            "Expected the c23-fg20 OVI PIE peak to differ from c17-fg11, got {pie_shift}"
        );
        assert_eq!(locus_c23["cie_peak_log_t"], locus_c17["cie_peak_log_t"]);

        // 3. GET /api/cloudy/ion-ratio?ion_num=OVI&ion_den=HI&z=0&model=c23-fg20
        let resp_ratio_c23 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/ion-ratio?ion_num=OVI&ion_den=HI&z=0&model=c23-fg20")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_ratio_c23.status(), StatusCode::OK);
        let ratio_c23: serde_json::Value = serde_json::from_slice(
            &resp_ratio_c23.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(ratio_c23["model"], "c23-fg20");
        assert_eq!(ratio_c23["model_label"], "CLOUDY c23.01 / FG20");
        assert_eq!(ratio_c23["ion_num"], "OVI");
        assert_eq!(ratio_c23["ion_den"], "HI");

        // 4. Unknown model parameter returns 400 BAD_REQUEST
        let resp_bad_model = app
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/ion-locus?ion=OVI&z=0&model=not-a-model")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bad_model.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn api_lines_catalogue_and_raycast_lines_on_the_local_route() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-raycast-lines-{}",
            std::process::id()
        ));
        let state = AppState::new("ui/dist", &tmp_cache);
        state.load_snapshot_blocking(
            GasSnapshot::generate_synthetic_cgm(4096, 42),
            "synthetic-cgm-lines-test".to_string(),
        );
        let app = build_router(state);
        let get = |uri: &str| {
            Request::builder().uri(uri).body(Body::empty()).unwrap()
        };
        let json = |resp: axum::response::Response| async move {
            serde_json::from_slice::<serde_json::Value>(
                &resp.into_body().collect().await.unwrap().to_bytes(),
            )
            .unwrap()
        };

        // 1. GET /api/lines: the whole list with availability per model.
        let resp = app.clone().oneshot(get("/api/lines")).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert!(resp.headers().get(header::ETAG).is_some());
        let cat = json(resp).await;
        assert_eq!(cat["list"], "halosight-v1");
        assert_eq!(cat["max_lines_per_request"], 64);
        assert_eq!(cat["models"], serde_json::json!(["c17-fg11", "c23-fg20"]));
        let lines = cat["lines"].as_array().unwrap();
        assert_eq!(lines.len(), cgs_core::line_catalog().len());
        assert_eq!(cat["count"], lines.len());
        let entry = |id: &str| lines.iter().find(|l| l["id"] == id).unwrap_or_else(|| panic!("{id}"));
        let o6 = entry("OVI_1037");
        assert_eq!((o6["ion"].as_str(), o6["band"].as_str()), (Some("OVI"), Some("UV")));
        assert_eq!(o6["source"], "Morton2003");
        assert!(o6["citation"].as_str().unwrap().contains("ApJS 149"));
        for model in ["c17-fg11", "c23-fg20"] {
            assert_eq!(o6["availability"][model], serde_json::json!({ "available": true, "via": "engine_ion" }));
        }
        let s2 = entry("SII_1259");
        assert_eq!(s2["availability"]["c23-fg20"], serde_json::json!({ "available": true, "via": "stage_table" }));
        assert_eq!(s2["availability"]["c17-fg11"]["available"], false);
        assert!(s2["availability"]["c17-fg11"]["reason"].as_str().unwrap().contains("c23-fg20"));
        for model in ["c17-fg11", "c23-fg20"] {
            assert_eq!(entry("CII_1335")["availability"][model]["available"], false);
            assert_eq!(entry("NaI_5891")["availability"][model]["available"], model == "c23-fg20");
        }
        assert_eq!(entry("NeIX_13")["band"], "X-ray");
        assert_eq!(entry("CaII_3934")["notes"], serde_json::json!(["gamma_lower_limit", "no_dust_depletion", "strongly_depleted"]));
        assert_eq!(entry("CrII_2056")["notes"], serde_json::json!(["no_dust_depletion", "strongly_depleted", "below_chianti_warm_gas"]));
        assert_eq!(entry("OVI_1037")["notes"], serde_json::json!([]));
        assert!(entry("NiII_1741")["availability"]["c23-fg20"]["reason"].as_str().unwrap().contains("charge exchange"));
        let resp = app.clone().oneshot(get("/api/lines?list=halosight-v1")).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let resp = app.clone().oneshot(get("/api/lines?list=trident")).await.unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        // 2. POST /api/raycast with lines.
        let post = |uri: &str, body: serde_json::Value| {
            Request::builder()
                .method("POST")
                .uri(uri)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.to_string()))
                .unwrap()
        };
        let ray = serde_json::json!({
            "origin_kpc": [45.0, 0.0, -180.0], "direction": [0.0, 0.0, 1.0],
            "length_kpc": 360.0, "redshift": 0.0
        });
        let plain = json(
            app.clone()
                .oneshot(post("/api/raycast", serde_json::json!({ "ray": ray, "include_samples": false })))
                .await
                .unwrap(),
        )
        .await;
        assert!(plain.get("line_spectra").is_none(), "no lines asked, no new key");

        let synthesis = serde_json::json!({
            "v_min_kms": -400.0, "v_max_kms": 400.0, "num_pixels": 401, "b_turb_kms": 5.0,
            "resolving_power": 20000.0, "snr": 25.0, "noise_seed": 11, "run_voigt_fit": false
        });
        let body = serde_json::json!({
            "ray": ray, "include_samples": false, "model": "c23-fg20", "synthesis": synthesis,
            "lines": ["OVI_1037", "SII_1259", "MgX_609", "HI_1025"], "line_list": "halosight-v1"
        });
        let resp = app.clone().oneshot(post("/api/raycast", body.clone())).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let out = json(resp).await;
        assert_eq!(out["spectra"].as_array().unwrap().len(), 16);
        let ls = out["line_spectra"].as_array().unwrap();
        let ids: Vec<&str> = ls.iter().map(|l| l["line_id"].as_str().unwrap()).collect();
        assert_eq!(ids, ["OVI_1037", "SII_1259", "MgX_609", "HI_1025"]);
        for l in ls {
            assert_eq!(l["ion_model"], "c23-fg20");
            assert_eq!(l["velocity_kms"].as_array().unwrap().len(), 401);
            assert_eq!(l["flux_true"].as_array().unwrap().len(), 401);
        }
        assert_eq!(ls[1]["abundance_source"], "solar_scaled");
        assert_eq!(ls[2]["band"], "EUV");
        assert!(ls[2]["notes"].as_array().unwrap().contains(&serde_json::json!("no_dust_depletion")));
        let o6 = out["spectra"].as_array().unwrap().iter().find(|s| s["name"] == "OVI").unwrap();
        assert_eq!(ls[0]["log10_n_cm2"], o6["log10_n_cm2"]);
        // The noise seed is the request's: the same request gives the same noisy flux.
        let again = json(app.clone().oneshot(post("/api/raycast", body.clone())).await.unwrap()).await;
        assert_eq!(again["line_spectra"][1]["flux_observed"], ls[1]["flux_observed"]);
        let mut reseeded = body.clone();
        reseeded["synthesis"]["noise_seed"] = serde_json::json!(12);
        let other = json(app.clone().oneshot(post("/api/raycast", reseeded)).await.unwrap()).await;
        assert_ne!(other["line_spectra"][1]["flux_observed"], ls[1]["flux_observed"]);
        assert_eq!(other["line_spectra"][1]["flux_lsf"], ls[1]["flux_lsf"]);

        // 3. Refusals are 400 with a sentence; the model is never switched.
        for (uri, bad, needle) in [
            ("/api/raycast?model=c17-fg11", serde_json::json!({ "ray": ray, "lines": ["SII_1259"] }), "model=c23-fg20"),
            ("/api/ray/cast", serde_json::json!({ "ray": ray, "model": "c17", "lines": ["MgX_609"] }), "model=c23-fg20"),
            ("/api/raycast", serde_json::json!({ "ray": ray, "lines": ["OVI_1038"] }), "OVI_1037"),
            ("/api/raycast", serde_json::json!({ "ray": ray, "lines": ["OVI_1037", "OVI_1037"] }), "twice"),
            ("/api/raycast", serde_json::json!({ "ray": ray, "lines": [], "line_list": "temet" }), "halosight-v1"),
            ("/api/raycast", serde_json::json!({ "ray": ray, "lines": vec!["OVI_1037"; 65] }), "at most 64"),
            ("/api/raycast", serde_json::json!({ "ray": ray, "lines": ["SiII_1264"] }), "excited level"),
        ] {
            let resp = app.clone().oneshot(post(uri, bad.clone())).await.unwrap();
            assert_eq!(resp.status(), StatusCode::BAD_REQUEST, "{bad}");
            let err = json(resp).await;
            assert!(err["error"].as_str().unwrap().contains(needle), "{err}");
        }
        // An engine-ion line under c17 is served and labelled c17.
        let resp = app
            .clone()
            .oneshot(post("/api/raycast?model=c17-fg11", serde_json::json!({ "ray": ray, "lines": ["CIV_1550"] })))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let c17 = json(resp).await;
        assert_eq!(c17["model"], "c17-fg11");
        assert_eq!(c17["line_spectra"][0]["ion_model"], "c17-fg11");
        assert_eq!(c17["line_spectra"][0]["density_source"], "engine_ion");
        // An empty list is an explicit request: the key is present and empty.
        let resp = app.clone().oneshot(post("/api/raycast", serde_json::json!({ "ray": ray, "lines": [] }))).await.unwrap();
        assert_eq!(json(resp).await["line_spectra"], serde_json::json!([]));
    }

    #[tokio::test]
    async fn test_api_raycast_with_selectable_ionization_model() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-raycast-model-{}",
            std::process::id()
        ));
        let state = AppState::new("ui/dist", &tmp_cache);
        let snap = GasSnapshot::generate_synthetic_cgm(4096, 42);
        state.load_snapshot_blocking(snap, "synthetic-cgm-c23-test".to_string());
        let app = build_router(state);

        let ray_payload = serde_json::json!({
            "ray": {
                "origin_kpc": [45.0, 0.0, -180.0],
                "direction": [0.0, 0.0, 1.0],
                "length_kpc": 360.0,
                "redshift": 0.0
            },
            "include_samples": false
        });

        let resp_c17 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/raycast?model=c17-fg11")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(ray_payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_c17.status(), StatusCode::OK);
        let json_c17: serde_json::Value = serde_json::from_slice(
            &resp_c17.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(json_c17["model"], "c17-fg11");
        assert_eq!(json_c17["model_label"], "CLOUDY c17.03 / FG11");

        let resp_c23 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/raycast?model=c23-fg20")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(ray_payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_c23.status(), StatusCode::OK);
        let json_c23: serde_json::Value = serde_json::from_slice(
            &resp_c23.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(json_c23["model"], "c23-fg20");
        assert_eq!(json_c23["model_label"], "CLOUDY c23.01 / FG20");

        let cols_c17 = json_c17["column_densities_cm2"].as_array().unwrap();
        let cols_c23 = json_c23["column_densities_cm2"].as_array().unwrap();
        assert_eq!(cols_c17.len(), 16);
        assert_eq!(cols_c23.len(), 16);
        let any_shifted = cols_c17.iter().zip(cols_c23.iter()).any(|(a, b)| {
            let va = a.as_f64().unwrap_or(0.0);
            let vb = b.as_f64().unwrap_or(0.0);
            va > 0.0 && ((vb - va).abs() / va) > 1e-3
        });
        assert!(
            any_shifted,
            "Expected raycast column densities to shift measurably between c17-fg11 and c23-fg20"
        );

        // Also verify /api/ray/cast accepts ?model=c23
        let resp_alias = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/ray/cast?model=c23")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(ray_payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_alias.status(), StatusCode::OK);
        let json_alias: serde_json::Value = serde_json::from_slice(
            &resp_alias.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(json_alias["model"], "c23-fg20");
        assert_eq!(json_alias["model_label"], "CLOUDY c23.01 / FG20");
        assert_eq!(
            json_alias["provenance"]["cloudy_table"],
            cgs_core::ionization::CLOUDY_C23_FG20_PROVENANCE
        );

        // Verify /api/ray/cast?model=c23-fg20 at z=4.0 emits c23.01 in LutBoundaryClamped summary
        let mut clamped_ray = ray_payload.clone();
        clamped_ray["ray"]["redshift"] = serde_json::json!(4.0);
        let resp_clamped = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/ray/cast?model=c23-fg20")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(clamped_ray.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_clamped.status(), StatusCode::OK);
        let json_clamped: serde_json::Value = serde_json::from_slice(
            &resp_clamped.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(
            json_clamped["provenance"]["cloudy_table"],
            cgs_core::ionization::CLOUDY_C23_FG20_PROVENANCE
        );
        let lut_summary = json_clamped["anomalies"]
            .as_array()
            .unwrap()
            .iter()
            .find(|a| a["kind"] == "LutBoundaryClamped")
            .and_then(|a| a["summary"].as_str())
            .expect("expected LutBoundaryClamped anomaly at z=4.0");
        assert!(
            lut_summary.contains("c23.01"),
            "expected c23.01 in LutBoundaryClamped summary, got: {lut_summary}"
        );
        assert!(
            !lut_summary.contains("c17.03"),
            "c23-fg20 LutBoundaryClamped summary must not cite c17.03: {lut_summary}"
        );

        // Verify /api/raycast/compound?model=c23-fg20 also reports c23 provenance and c23.01 summary
        let compound_payload = serde_json::json!({
            "origin_kpc": ray_payload["ray"]["origin_kpc"],
            "direction": ray_payload["ray"]["direction"],
            "total_length_kpc": 200.0,
            "z_start": 3.5,
            "include_spectra": false,
            "include_samples": false,
        });
        let resp_comp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/raycast/compound?model=c23-fg20")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(compound_payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_comp.status(), StatusCode::OK);
        let json_comp: serde_json::Value = serde_json::from_slice(
            &resp_comp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(
            json_comp["provenance"]["cloudy_table"],
            cgs_core::ionization::CLOUDY_C23_FG20_PROVENANCE
        );
        let comp_lut = json_comp["anomalies"]
            .as_array()
            .unwrap()
            .iter()
            .find(|a| a["kind"] == "LutBoundaryClamped")
            .and_then(|a| a["summary"].as_str())
            .expect("expected LutBoundaryClamped anomaly for compound ray at z=3.5..3.6");
        assert!(
            comp_lut.contains("c23.01"),
            "expected c23.01 in compound LutBoundaryClamped summary, got: {comp_lut}"
        );

        // Compound rays and ROI bundles give the requested model's numbers, not the cast's.
        let post = |uri: &str, body: serde_json::Value| {
            let req = Request::builder()
                .method("POST")
                .uri(uri)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.to_string()))
                .unwrap();
            let app = app.clone();
            async move {
                let resp = app.oneshot(req).await.unwrap();
                assert_eq!(resp.status(), StatusCode::OK);
                serde_json::from_slice::<serde_json::Value>(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap()
            }
        };
        let ovi = cgs_core::IonId::OVI.index();
        let mut compound = Vec::new();
        let mut bundle = Vec::new();
        for model in [None, Some("c23-fg20"), Some("c17-fg11")] {
            let mut body = compound_payload.clone();
            body["z_start"] = serde_json::json!(0.2);
            let q = model.map_or(String::new(), |m| format!("?model={m}"));
            let r = post(&format!("/api/raycast/compound{q}"), body).await;
            compound.push(r["column_densities_cm2"][ovi].as_f64().unwrap());
            let r = post("/api/ray/bundle", serde_json::json!({ "grid_n": 2, "ion": "OVI", "model": model })).await;
            assert_eq!(r["model"], model.unwrap_or("c23-fg20"));
            bundle.push(r["ray_log_ns"].clone());
        }
        assert!(compound[0] > 0.0 && compound[0] == compound[1]);
        assert!((compound[2] / compound[0] - 1.0).abs() > 1e-3, "compound c17-fg11 {compound:?}");
        assert_eq!(bundle[0], bundle[1]);
        assert_ne!(bundle[0], bundle[2]);
    }

    #[tokio::test]
    async fn test_api_simulation_and_snapshot_open_subvolume_params() {
        let tmp_cache = std::env::temp_dir().join(format!(
            "cgs-server-subvolume-open-{}",
            std::process::id()
        ));
        let state = AppState::new("ui/dist", &tmp_cache);
        let app = build_router(state);

        // 1. Backwards-compatible call without subvolume fields
        let resp_compat = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/simulation/open")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "path": "demo-cgm", "max_cells": 2000 }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_compat.status(), StatusCode::OK);
        let j_compat: serde_json::Value = serde_json::from_slice(
            &resp_compat.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(j_compat["meta"]["num_cells"], 2000);
        assert_eq!(j_compat["streaming_stats"]["cells_loaded"], 2000);
        assert_eq!(j_compat["streaming_stats"]["cropped_by_radius"], false);

        // 2. Spherical radius crop + center_kpc + max_cells via /api/simulation/open
        let resp_crop = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/simulation/open")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "path": "demo-cgm",
                            "center_kpc": [0.0, 0.0, 0.0],
                            "radius_kpc": 80.0,
                            "max_cells": 4000
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_crop.status(), StatusCode::OK);
        let j_crop: serde_json::Value = serde_json::from_slice(
            &resp_crop.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        let cropped_n = j_crop["meta"]["num_cells"].as_u64().unwrap();
        assert!(cropped_n > 0 && cropped_n < 4000);
        assert_eq!(j_crop["streaming_stats"]["cropped_by_radius"], true);
        assert_eq!(j_crop["streaming_stats"]["cells_loaded"], cropped_n);

        // 3. Same optional parameters accepted on /api/snapshot/open
        let resp_snap = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/snapshot/open")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "path_or_preset": "demo-cgm",
                            "radius_kpc": 100.0,
                            "max_cells": 3000
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_snap.status(), StatusCode::OK);
        let j_snap: serde_json::Value = serde_json::from_slice(
            &resp_snap.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        let snap_n = j_snap["meta"]["num_cells"].as_u64().unwrap();
        assert!(snap_n > 0 && snap_n < 3000);
        assert_eq!(j_snap["streaming_stats"]["cropped_by_radius"], true);
    }

    #[tokio::test]
    async fn test_kinematics_xcorr_and_spectrum_export_endpoints() {
        let state = AppState::new(PathBuf::from("nonexistent_ui"), std::env::temp_dir());
        let app = build_router(state);

        let vel: Vec<f64> = (-150..=150).map(|i| (i as f64) * 2.0).collect();
        let flux_a: Vec<f64> = vel
            .iter()
            .map(|&v| (-1.2 * (-0.5 * (v / 20.0).powi(2)).exp()).exp())
            .collect();
        let flux_b: Vec<f64> = vel
            .iter()
            .map(|&v| (-1.2 * (-0.5 * ((v - 42.5) / 20.0).powi(2)).exp()).exp())
            .collect();

        // 1. POST /api/kinematics/xcorr recovers +42.5 km/s shift
        let resp_xc = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/kinematics/xcorr")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "vel_kms": vel,
                            "flux_a": flux_a,
                            "flux_b": flux_b,
                            "max_lag_kms": 150.0
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_xc.status(), StatusCode::OK);
        let j_xc: serde_json::Value = serde_json::from_slice(
            &resp_xc.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        let dv_peak = j_xc["dv_peak_kms"].as_f64().unwrap();
        let r_max = j_xc["r_max"].as_f64().unwrap();
        assert!((dv_peak - 42.5).abs() < 0.5, "got dv_peak={dv_peak}");
        assert!(r_max > 0.98, "got r_max={r_max}");
        assert_eq!(j_xc["aligned"], false);

        // 2. POST /api/spectrum/export (FITS)
        let resp_fits = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/spectrum/export")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "format": "fits",
                            "object": "cgm-488530",
                            "ion": "OVI 1032",
                            "lambda_rest_a": 1031.9261,
                            "redshift": 0.2,
                            "resolving_power": 18000.0,
                            "snr": 25.0,
                            "vel_kms": vel,
                            "flux": flux_a,
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_fits.status(), StatusCode::OK);
        assert_eq!(
            resp_fits.headers().get(header::CONTENT_TYPE).unwrap(),
            "application/fits"
        );
        assert!(resp_fits
            .headers()
            .get(header::CONTENT_DISPOSITION)
            .unwrap()
            .to_str()
            .unwrap()
            .contains(".fits"));
        let fits_bytes = resp_fits.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(fits_bytes.len() % 2880, 0);
        assert!(fits_bytes.starts_with(b"SIMPLE  =                    T"));

        // 3. POST /api/spectrum/export (ASCII)
        let resp_ascii = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/spectrum/export")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "format": "ascii",
                            "object": "cgm-488530",
                            "ion": "OVI 1032",
                            "lambda_rest_a": 1031.9261,
                            "redshift": 0.2,
                            "resolving_power": 18000.0,
                            "snr": 25.0,
                            "vel_kms": vel,
                            "flux": flux_a,
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_ascii.status(), StatusCode::OK);
        assert!(resp_ascii
            .headers()
            .get(header::CONTENT_DISPOSITION)
            .unwrap()
            .to_str()
            .unwrap()
            .contains(".dat"));
        let ascii_text =
            String::from_utf8(resp_ascii.into_body().collect().await.unwrap().to_bytes().to_vec())
                .unwrap();
        assert!(ascii_text.contains("# OBJECT: cgm-488530"));
        assert!(ascii_text.contains("v_kms\tlambda_rest_A\tlambda_obs_A\tflux\terror\ttau"));
    }

    #[tokio::test]
    async fn test_kinematics_azimuthal_endpoint() {
        let state = AppState::new(PathBuf::from("nonexistent_ui"), std::env::temp_dir());
        let app = build_router(state);

        // Bipolar outflow excess: minor-axis (60°-120°, 240°-300°) ~ 14.6 vs major-axis ~ 13.7
        let mut az_deg = Vec::new();
        let mut log_n = Vec::new();
        for i in 0..48 {
            let az = (i as f64) * 7.5 + 3.0;
            let phi = cgs_core::fold_azimuth_deg(az);
            let ln = if phi >= 60.0 {
                14.6 + ((i % 3) as f64) * 0.05
            } else if phi <= 30.0 {
                13.7 + ((i % 3) as f64) * 0.05
            } else {
                14.1
            };
            az_deg.push(az);
            log_n.push(ln);
        }

        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/kinematics/azimuthal")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "az_deg": az_deg,
                            "log_n": log_n,
                            "threshold": 14.0,
                            "n_bins": 6
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let j: serde_json::Value = serde_json::from_slice(
            &resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(j["total_rays"].as_u64().unwrap(), 48);
        assert_eq!(j["bins"].as_array().unwrap().len(), 6);
        let delta = j["delta_log_n"].as_f64().unwrap();
        let p_val = j["p_value"].as_f64().unwrap();
        let z_score = j["mann_whitney_z"].as_f64().unwrap();
        assert!(delta > 0.7, "expected delta_log_n > 0.7, got {delta}");
        assert!(z_score > 3.5, "expected z > 3.5, got {z_score}");
        assert!(p_val < 0.005, "expected p_value < 0.005, got {p_val}");

        // Mismatched lengths -> 400 BAD_REQUEST
        let resp_bad = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/kinematics/azimuthal")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "az_deg": [0.0, 90.0],
                            "log_n": [14.0],
                            "threshold": 14.0
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bad.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn test_api_kinematics_thermal_decomp_single_batch_and_validation() {
        let state = AppState::new(PathBuf::from("nonexistent_ui"), std::env::temp_dir());
        let app = build_router(state);

        let m_hi = 1.00794_f64;
        let m_civ = 12.011_f64;
        let c_t = cgs_core::kinematics::TWO_KB_OVER_MP_KMS2_PER_K;
        let b_hi = (c_t * 1.0e4 / m_hi + 64.0).sqrt();
        let b_civ = (c_t * 1.0e4 / m_civ + 64.0).sqrt();

        // 1. Single pair (ion names)
        let resp_single = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/kinematics/thermal-decomp")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "ion_light": "HI 1216",
                            "ion_heavy": "CIV 1548",
                            "b_light_kms": b_hi,
                            "err_b_light_kms": 0.9,
                            "b_heavy_kms": b_civ,
                            "err_b_heavy_kms": 0.6
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_single.status(), StatusCode::OK);
        let j_single: serde_json::Value = serde_json::from_slice(
            &resp_single.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert!((j_single["log_t_k"].as_f64().unwrap() - 4.0).abs() < 0.001);
        assert!((j_single["b_nt_kms"].as_f64().unwrap() - 8.0).abs() < 1e-6);
        assert_eq!(j_single["regime"], "thermally_dominated");
        assert_eq!(j_single["is_upper_limit_t"], false);

        // 2. Batch of velocity-matched pairs
        let resp_batch = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/kinematics/thermal-decomp")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "pairs": [
                                {
                                    "ion_light": "HI",
                                    "ion_heavy": "CIV",
                                    "v_cen_kms": -32.4,
                                    "dv_kms": 2.1,
                                    "b_light_kms": b_hi,
                                    "err_b_light_kms": 0.8,
                                    "b_heavy_kms": b_civ,
                                    "err_b_heavy_kms": 0.5
                                },
                                {
                                    "ion_light": "HI",
                                    "ion_heavy": "MgII",
                                    "v_cen_kms": 15.0,
                                    "dv_kms": -4.0,
                                    "b_light_kms": 22.0,
                                    "err_b_light_kms": 1.0,
                                    "b_heavy_kms": 3.0,
                                    "err_b_heavy_kms": 0.4
                                },
                                {
                                    "ion_light": "HI",
                                    "ion_heavy": "OVI",
                                    "v_cen_kms": 64.5,
                                    "dv_kms": 6.2,
                                    "b_light_kms": 16.0,
                                    "err_b_light_kms": 1.0,
                                    "b_heavy_kms": 21.0,
                                    "err_b_heavy_kms": 1.2
                                }
                            ]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_batch.status(), StatusCode::OK);
        let j_batch: serde_json::Value = serde_json::from_slice(
            &resp_batch.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        let results = j_batch["results"].as_array().unwrap();
        assert_eq!(results.len(), 3);
        assert_eq!(results[0]["regime"], "thermally_dominated");
        assert_eq!(results[1]["regime"], "upper_limit_thermal");
        assert_eq!(results[1]["is_upper_limit_t"], true);
        assert_eq!(results[2]["regime"], "multiphase_unresolved");
        assert!(results[2]["temperature_k"].is_null());

        // 3. Reject same-element degenerate pair
        let resp_bad = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/kinematics/thermal-decomp")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "ion_light": "CII",
                            "ion_heavy": "CIV",
                            "b_light_kms": 18.0,
                            "b_heavy_kms": 12.0
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bad.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn test_simulation_cast_survey_endpoint() {
        let state = AppState::new(PathBuf::from("nonexistent_ui"), std::env::temp_dir());
        let app = build_router(state);

        // 1. Before opening a snapshot -> 412 PRECONDITION_FAILED
        let resp_empty = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/simulation/cast-survey")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"n_rays": 36}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_empty.status(), StatusCode::PRECONDITION_FAILED);

        // 2. Open built-in CGM preset snapshot
        let resp_open = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/simulation/open")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "path": "demo-cgm", "max_cells": 20000 }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_open.status(), StatusCode::OK);

        // 3. Cast 36-ray survey with c17-fg11
        let resp_survey = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/simulation/cast-survey")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "n_rays": 36,
                            "b_min_kpc": 10.0,
                            "b_max_kpc": 180.0,
                            "model": "c17-fg11"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_survey.status(), StatusCode::OK);
        let j: serde_json::Value = serde_json::from_slice(
            &resp_survey.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(j["n_rays"].as_u64().unwrap(), 36);
        assert_eq!(j["model"].as_str().unwrap(), "c17-fg11");
        assert!(j["elapsed_ms"].as_f64().unwrap() >= 0.0);
        let entries = j["entries"].as_array().unwrap();
        assert_eq!(entries.len(), 36);
        let first = &entries[0];
        assert!(first["id"].as_str().unwrap().starts_with("local_b"));
        assert!(first["b_kpc"].as_f64().unwrap() >= 10.0);
        assert!(first["azimuth_deg"].as_f64().unwrap().is_finite());
        assert_eq!(first["p0"].as_array().unwrap().len(), 3);
        assert_eq!(first["p1"].as_array().unwrap().len(), 3);
        let log_n = first["logN"].as_object().unwrap();
        assert_eq!(log_n.len(), 16);
        assert!(log_n["HI"].as_f64().unwrap().is_finite());
        assert!(log_n["OVI"].as_f64().unwrap().is_finite());

        // 4. Cast with c23-fg20
        let resp_c23 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/simulation/cast-survey")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "n_rays": 16, "model": "c23-fg20" }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_c23.status(), StatusCode::OK);
        let j23: serde_json::Value = serde_json::from_slice(
            &resp_c23.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(j23["n_rays"].as_u64().unwrap(), 16);
        assert_eq!(j23["model"].as_str().unwrap(), "c23-fg20");

        // 5. Unknown model -> 400 BAD_REQUEST
        let resp_bad_model = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/simulation/cast-survey")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"n_rays": 16, "model": "unknown-grid"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bad_model.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn test_survey_absorber_catalog_endpoint() {
        let state = AppState::new("ui/dist", "/tmp/cgs-server-test-cache-salsa-cat");
        let app = build_router(state);

        let post = |uri: &str, body: serde_json::Value| {
            Request::builder()
                .method("POST")
                .uri(uri)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.to_string()))
                .unwrap()
        };

        // 1. Before opening a snapshot -> 412 PRECONDITION_FAILED
        let resp_empty = app
            .clone()
            .oneshot(post(
                "/api/survey/absorber-catalog",
                serde_json::json!({ "num_rays": 16 }),
            ))
            .await
            .unwrap();
        assert_eq!(resp_empty.status(), StatusCode::PRECONDITION_FAILED);

        // 2. Open built-in synthetic CGM snapshot
        let resp_open = app
            .clone()
            .oneshot(post(
                "/api/simulation/open",
                serde_json::json!({ "path": "demo-cgm", "max_cells": 24000 }),
            ))
            .await
            .unwrap();
        assert_eq!(resp_open.status(), StatusCode::OK);

        // 3. Invalid num_rays (0 and > 256) and invalid spice -> 400 BAD_REQUEST
        for bad_body in [
            serde_json::json!({ "num_rays": 0 }),
            serde_json::json!({ "num_rays": 257 }),
            serde_json::json!({ "num_rays": 16, "spice": { "frac": 0.05 } }),
            serde_json::json!({ "num_rays": 16, "spice": { "frac": 1.5 } }),
            serde_json::json!({ "num_rays": 16, "spice": { "velocity_res_kms": -5.0 } }),
            serde_json::json!({ "num_rays": 16, "spice": { "log_n_min": 30.0 } }),
            serde_json::json!({ "num_rays": 16, "spice": { "log_n_min": { "SiIII": 30.0 } } }),
            serde_json::json!({ "num_rays": 16, "spice": { "log_n_min": { "NotAnIon": 12.0 } } }),
            serde_json::json!({ "num_rays": 16, "ions": [] }),
            serde_json::json!({ "num_rays": 16, "ions": ["NotAnIon"] }),
            serde_json::json!({ "num_rays": 16, "radial_bins": 0 }),
            serde_json::json!({ "num_rays": 16, "radial_bins": 64 }),
            serde_json::json!({ "num_rays": 16, "format": "xml" }),
            serde_json::json!({ "num_rays": 16, "model": "bad-model" }),
        ] {
            let resp = app
                .clone()
                .oneshot(post("/api/survey/absorber-catalog", bad_body))
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        }

        // 4. Valid JSON multi-ray survey absorber catalog
        let req_body = serde_json::json!({
            "num_rays": 32,
            "b_min_kpc": 10.0,
            "b_max_kpc": 190.0,
            "seed": 4242,
            "ions": ["HI", "MgII", "OVI"],
            "radial_bins": 4,
            "spice": { "frac": 0.8, "velocity_res_kms": 10.0 }
        });
        let resp_json = app
            .clone()
            .oneshot(post("/api/survey/absorber-catalog", req_body.clone()))
            .await
            .unwrap();
        assert_eq!(resp_json.status(), StatusCode::OK);
        let j: serde_json::Value = serde_json::from_slice(
            &resp_json.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(j["n_rays"].as_u64().unwrap(), 32);
        assert_eq!(j["spice"]["salsa_compat"].as_bool(), Some(false));

        // 4b. Survey absorber catalog also accepts opt-in `salsa_compat: true`.
        let mut compat_req = req_body.clone();
        compat_req["spice"]["salsa_compat"] = serde_json::json!(true);
        let resp_compat = app
            .clone()
            .oneshot(post("/api/survey/absorber-catalog", compat_req))
            .await
            .unwrap();
        assert_eq!(resp_compat.status(), StatusCode::OK);
        let jc: serde_json::Value = serde_json::from_slice(
            &resp_compat.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(jc["spice"]["salsa_compat"].as_bool(), Some(true));
        assert_eq!(jc["n_rays"].as_u64().unwrap(), 32);
        let rays = j["rays"].as_array().unwrap();
        let catalog = j["catalog"].as_array().unwrap();
        let summaries = j["ion_summaries"].as_array().unwrap();
        assert_eq!(rays.len(), 32);
        assert_eq!(summaries.len(), 3);
        assert_eq!(catalog.len() as u64, j["n_absorbers"].as_u64().unwrap());
        assert!(!catalog.is_empty(), "CGM survey should yield SPICE absorbers");

        let row0 = &catalog[0];
        for key in [
            "ray_id",
            "b_kpc",
            "azimuth_deg",
            "ion",
            "log10_n_cm2",
            "v_los_kms",
            "sigma_v_kms",
            "temp_k",
            "nh_cm3",
            "metallicity_zsun",
            "n_cells",
        ] {
            assert!(row0.get(key).is_some(), "missing catalog key {key}");
        }

        // 5. Same request with ?format=csv returns valid CSV with exact header & row count
        let resp_csv = app
            .oneshot(post("/api/survey/absorber-catalog?format=csv", req_body))
            .await
            .unwrap();
        assert_eq!(resp_csv.status(), StatusCode::OK);
        let ct = resp_csv
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        assert!(ct.starts_with("text/csv"), "expected text/csv, got {ct}");
        let csv_bytes = resp_csv.into_body().collect().await.unwrap().to_bytes();
        let csv_text = std::str::from_utf8(&csv_bytes).unwrap();
        let lines: Vec<&str> = csv_text.lines().filter(|l| !l.starts_with('#')).collect();
        assert_eq!(
            lines[0],
            "ray_id,b_kpc,azimuth_deg,ion,log10_n_cm2,v_los_kms,sigma_v_kms,temp_k,nh_cm3,metallicity_zsun,n_cells,s_start_kpc,s_end_kpc,estimator,cold_phase"
        );
        assert_eq!(lines.len(), 1 + catalog.len());

        // 6. Verify additive Issue #405 Wilson CI, CDDF, Delta X, and kinematic alignments
        assert!(j["delta_x_total"].as_f64().unwrap() > 0.0);
        assert!(j["kinematic_alignments"].is_array());
        for s in summaries {
            let fc = s["f_cov"].as_f64().unwrap();
            let lo = s["f_cov_lo"].as_f64().unwrap();
            let hi = s["f_cov_hi"].as_f64().unwrap();
            assert!(0.0 <= lo && lo <= fc && fc <= hi && hi <= 1.0);
            assert!(s["cddf"].is_array());
            for rb in s["radial_bins"].as_array().unwrap() {
                let r_fc = rb["f_cov"].as_f64().unwrap();
                let r_lo = rb["f_cov_lo"].as_f64().unwrap();
                let r_hi = rb["f_cov_hi"].as_f64().unwrap();
                assert!(0.0 <= r_lo && r_lo <= r_fc && r_fc <= r_hi && r_hi <= 1.0);
            }
        }
    }

    #[tokio::test]
    async fn every_ray_route_takes_and_reports_the_estimator() {
        use cgs_core::kernel_ray::{GasKernel, KernelRadius, SmoothingKernel};
        let app_with = |gas_kernel: Option<GasKernel>, tag: &str| {
            let state = AppState::new("ui/dist", format!("/tmp/cgs-server-test-cache-estimator-{tag}"));
            let mut snap = GasSnapshot::generate_synthetic_cgm(4000, 42);
            snap.meta.gas_kernel = gas_kernel;
            state.load_snapshot_blocking(snap, tag.to_string());
            build_router(state)
        };
        let record = |radius| GasKernel {
            code: "GIZMO MFM".into(),
            kernel: SmoothingKernel::CubicSpline,
            radius,
            neighbour_number: Some(32.0),
            sampling_factor: 1.0,
            lattice: None,
            source: "no neighbour number published".into(),
        };
        let post = |app: Router, uri: &'static str, body: serde_json::Value| async move {
            let req = Request::builder()
                .method("POST")
                .uri(uri)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.to_string()))
                .unwrap();
            let resp = app.oneshot(req).await.unwrap();
            let status = resp.status();
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            (status, String::from_utf8_lossy(&bytes).into_owned())
        };
        let ray = serde_json::json!({"origin_kpc": [-200.0, 5.0, 3.0], "direction": [1.0, 0.0, 0.0], "length_kpc": 400.0});
        let routes = [
            ("/api/ray/cast", serde_json::json!({ "ray": ray })),
            ("/api/raycast/compound", serde_json::json!({"origin_kpc": [-200.0, 5.0, 3.0], "direction": [1.0, 0.0, 0.0], "total_length_kpc": 400.0})),
            ("/api/simulation/cast-survey", serde_json::json!({"n_rays": 8})),
            ("/api/survey/absorber-catalog", serde_json::json!({"num_rays": 8})),
        ];
        let particles = app_with(Some(record(KernelRadius::Stored)), "particles");
        let unknown = app_with(Some(record(KernelRadius::Unknown)), "unknown");
        let cells = app_with(None, "cells");
        for (uri, body) in routes {
            for (app, asked, want) in [
                (&particles, None, "kernel_integral"),
                (&particles, Some("nearest_cell"), "nearest_cell"),
                (&unknown, None, "nearest_cell"),
                (&cells, None, "nearest_cell"),
            ] {
                let mut body = body.clone();
                if let Some(e) = asked {
                    body["estimator"] = e.into();
                }
                let (status, text) = post(app.clone(), uri, body).await;
                assert_eq!(status, StatusCode::OK, "{uri}: {text}");
                let json: serde_json::Value = serde_json::from_str(&text).unwrap();
                assert_eq!(json["estimator"]["id"], want, "{uri} asked {asked:?}");
                if !uri.contains("survey") {
                    assert_eq!(json["provenance"]["column_estimator"], want, "{uri} asked {asked:?}");
                }
            }
            for (app, why) in [(&unknown, "no neighbour number published"), (&cells, "no smoothing kernel is recorded")] {
                let mut body = body.clone();
                body["estimator"] = "kernel".into();
                let (status, text) = post(app.clone(), uri, body).await;
                assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{uri}: {text}");
                assert!(text.contains(why), "{uri}: {text}");
            }
        }
        for (uri, body) in [("/api/ray/cast", serde_json::json!({ "ray": ray })), ("/api/simulation/cast-survey", serde_json::json!({}))] {
            let mut body = body;
            body["estimator"] = "sph".into();
            let (status, text) = post(particles.clone(), uri, body).await;
            assert_eq!(status, StatusCode::BAD_REQUEST, "{uri}");
            assert!(text.contains("auto, kernel or nearest_cell"), "{uri}: {text}");
        }
        // Casts through the catalogue object's own snapshot, which records no kernel.
        let (status, text) = post(cells, "/api/spectrum", serde_json::json!({ "ray": ray })).await;
        assert_eq!(status, StatusCode::OK, "{text}");
        let json: serde_json::Value = serde_json::from_str(&text).unwrap();
        assert_eq!(json["estimator"]["id"], "nearest_cell");
        assert_eq!(json["provenance"]["column_estimator"], "nearest_cell");
        let csv = post(particles.clone(), "/api/survey/absorber-catalog?format=csv", serde_json::json!({"num_rays": 16})).await.1;
        let mut lines = csv.lines().skip_while(|l| l.starts_with('#'));
        assert!(lines.next().unwrap().ends_with(",estimator,cold_phase"));
        assert!(lines.all(|l| l.contains(",kernel_integral,")));
    }

    /// Every hosted object with cells has a sourced statement of its star-forming gas model, and gas
    /// that is not on an effective equation of state is never cooled.
    #[test]
    fn every_hosted_suite_states_its_star_forming_gas_model() {
        use cgs_core::SfGasModel::{self, *};
        let objects: Vec<serde_json::Value> =
            serde_json::from_str(include_str!("../../../ui/src/data/catalog_901.json")).unwrap();
        let mut seen = std::collections::BTreeMap::new();
        let mut own_threshold = 0;
        for o in &objects {
            let suite = format!("{} {}", o["scale"].as_str().unwrap(), o["suite"].as_str().unwrap());
            // No cell bundle is hosted for the IGM boxes and the DREAMS halos.
            if suite.starts_with("IGM") || suite.contains("DREAMS") {
                continue;
            }
            let url = format!("any/resolve/main/{}/gas.cgs1", o["rawId"].as_str().unwrap());
            let r = crate::hosted_raycast::hosted_gas_record(&url).sf_gas.unwrap_or_else(|| panic!("{suite}: no sf_gas record"));
            assert!(r.source.len() > 20, "{suite}");
            // a lower value would be reported in the reply and change nothing
            assert!(r.nh_threshold_cm3.is_none_or(|t| t >= 0.10), "{suite}");
            // Auriga runs whose gas joins the equation of state far below the cut
            let raw = o["rawId"].as_str().unwrap();
            if raw.starts_with("AuD") || raw.starts_with("AuL") || raw == "Au38_L3" {
                assert!(r.model.is_none() && r.source.contains("near n_H = 0.0"), "{raw}: {r:?}");
                own_threshold += 1;
                continue;
            }
            assert_eq!(*seen.entry(suite.clone()).or_insert((r.model, r.nh_threshold_cm3)), (r.model, r.nh_threshold_cm3), "{suite} {raw}");
        }
        assert_eq!(own_threshold, 22);
        let with = |m: Option<SfGasModel>| -> Vec<&str> {
            seen.iter().filter(|(_, v)| v.0 == m).map(|(k, _)| k.as_str()).collect()
        };
        assert_eq!(with(Some(SpringelHernquist03)), [
            "CGM Auriga", "CGM CAMELS-Astrid", "CGM CAMELS-IllustrisTNG", "CGM Illustris-1", "CGM TNG100-1", "CGM TNG300-1",
            "CGM TNG50-1", "ICM TNG-Cluster", "ICM TNG300-1", "ISM CosmicGrainII-GADGET4-CG10",
        ]);
        assert_eq!(with(Some(SimbaPressurizedIsm)), ["CGM CAMELS-SIMBA", "CGM SIMBA-100", "CGM SIMBA-25", "ICM SIMBA-100"]);
        assert_eq!(with(Some(EaglePolytrope)), ["CGM CAMELS-Swift-EAGLE"]);
        assert_eq!(with(Option::None), ["CGM CAMELS-GZ28"]);
        assert_eq!(with(Some(SfGasModel::None)), [
            "CGM AGORA-AREPO", "CGM CAMELS-CROCODILE", "CGM FIRE-2", "ISM Dhandha2024-AREPO-M57", "ISM Dhandha2024-AREPO-S57",
            "ISM FIRE-2", "ISM SILCC", "ISM STARFORGE", "ISM TIGRESS-R8", "ISM TheWell-supernova_explosion_64",
            "ISM TheWell-turbulence_gravity_cooling", "ISM WibkingKrumholz2023-GIZMO-HYDRO", "ISM WibkingKrumholz2023-GIZMO-MHD",
        ]);
        let own: Vec<_> = seen.iter().filter_map(|(k, v)| Some((k.as_str(), v.1?))).collect();
        assert_eq!(own, [("CGM Illustris-1", 0.13)]);
    }

    /// Cubes on disk made under another star-forming gas rule are not reused, also when the sampled cells agree.
    #[test]
    fn the_snapshot_fingerprint_follows_the_star_forming_gas_rule() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(500, 3);
        let before = snapshot_content_fingerprint(&snap);
        snap.meta.sf_gas = Some(cgs_core::SfGasRecord::as_given("why"));
        assert_ne!(before, snapshot_content_fingerprint(&snap));
    }

    /// The hosted files carry no kernel record: it comes from the registry, by object.
    #[test]
    fn hosted_objects_take_their_kernel_record_from_the_registry() {
        use crate::hosted_raycast::hosted_gas_kernel;
        use cgs_core::kernel_ray::{KernelRadius, SmoothingKernel};
        let base = "https://huggingface.co/datasets/tanmay-starslab/";
        let of = |path: &str| hosted_gas_kernel(&format!("{base}{path}"));
        let patch = of("ism-fire2-web-0/resolve/main/fire2_m12i_centre/gas.cgs1").unwrap();
        assert_eq!((patch.radius, patch.neighbour_number), (KernelRadius::Stored, Some(32.0)));
        assert!(patch.is_usable());
        assert_eq!(of("ism-fire2-web-0/resolve/main/fire2_m12i_centre"), Some(patch), "a pack folder is the same object");
        let catalog: Vec<serde_json::Value> =
            serde_json::from_str(include_str!("../../../ui/src/data/catalog_901.json")).unwrap();
        let mut seen = std::collections::BTreeMap::new();
        for o in &catalog {
            let id = o["rawId"].as_str().unwrap();
            let k = of(&format!("any/resolve/main/{id}/gas.cgs1"));
            if id == "silcc_s100_swrc_s2000" {
                // The one grid object whose cells are not cubes.
                assert!(k.is_some_and(|k| k.radius == KernelRadius::Unknown && !k.has_tree() && k.source.contains("shorter in z")));
                continue;
            }
            let label = k.map(|k| (k.radius, k.neighbour_number, k.kernel));
            let suite = format!("{} {}", o["scale"].as_str().unwrap(), o["suite"].as_str().unwrap());
            assert_eq!(*seen.entry(suite.clone()).or_insert(label), label, "{suite} {id}");
        }
        let from_volume = |n, k| Some((KernelRadius::FromVolume, Some(n), k));
        assert_eq!(seen["CGM FIRE-2"], from_volume(32.0, SmoothingKernel::CubicSpline));
        assert_eq!(seen["CGM SIMBA-100"], from_volume(64.0, SmoothingKernel::CubicSpline));
        assert_eq!(seen["CGM CAMELS-CROCODILE"], from_volume(120.0, SmoothingKernel::WendlandC4));
        assert_eq!(seen["CGM CAMELS-Astrid"], from_volume(113.1, SmoothingKernel::QuinticSpline));
        assert_eq!(seen["CGM CAMELS-Swift-EAGLE"], from_volume(57.27, SmoothingKernel::WendlandC2));
        for cells in ["CGM TNG50-1", "CGM Auriga", "CGM Illustris-1", "ICM TNG-Cluster", "CGM DREAMS-CDM_SB5", "CGM CAMELS-IllustrisTNG", "ISM Dhandha2024-AREPO-M57"] {
            assert_eq!(seen[cells], None, "{cells}");
        }
        for (grid, size) in [
            ("ISM TIGRESS-R8", KernelRadius::CellSide),
            ("ISM SILCC", KernelRadius::CellSide),
            // Hosted with centres 1/63 of the box apart and sides of 1/64: boxes would leave gaps.
            ("ISM TheWell-supernova_explosion_64", KernelRadius::Unknown),
            ("ISM TheWell-turbulence_gravity_cooling", KernelRadius::Unknown),
        ] {
            assert_eq!(seen[grid], Some((size, None, SmoothingKernel::Cube)), "{grid}");
        }
    }

    #[tokio::test]
    async fn test_compound_periodic_raycast_endpoint_and_cddf_csv() {
        let state = AppState::new("ui/dist", "/tmp/cgs-server-test-cache-compound-ray");
        let app = build_router(state);
        let post = |uri: &str, body: serde_json::Value| {
            Request::builder()
                .method("POST")
                .uri(uri)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.to_string()))
                .unwrap()
        };

        // 1. Open built-in synthetic CGM snapshot
        let resp_open = app
            .clone()
            .oneshot(post(
                "/api/simulation/open",
                serde_json::json!({ "path": "demo-cgm", "max_cells": 24000 }),
            ))
            .await
            .unwrap();
        assert_eq!(resp_open.status(), StatusCode::OK);

        // 2. Invalid compound ray requests -> 400 BAD_REQUEST
        for bad_body in [
            serde_json::json!({
                "origin_kpc": [0.0, 0.0, 0.0],
                "direction": [0.0, 0.0, 0.0],
                "total_length_kpc": 1000.0
            }),
            serde_json::json!({
                "origin_kpc": [0.0, 0.0, 0.0],
                "direction": [1.0, 0.0, 0.0],
                "total_length_kpc": -10.0
            }),
            serde_json::json!({
                "origin_kpc": [0.0, 0.0, 0.0],
                "direction": [1.0, 0.0, 0.0],
                "total_length_kpc": 1000.0,
                "z_start": -0.5
            }),
        ] {
            let resp = app
                .clone()
                .oneshot(post("/api/raycast/compound", bad_body))
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        }

        // 3. Valid compound raycast on a non-periodic snapshot (1500 kpc requested, ~400 kpc nominal box)
        let resp_ok = app
            .clone()
            .oneshot(post(
                "/api/raycast/compound",
                serde_json::json!({
                    "origin_kpc": [15.0, -20.0, 5.0],
                    "direction": [0.8, 0.3, 0.52],
                    "total_length_kpc": 1500.0,
                    "z_start": 0.25,
                    "hubble_flow": true,
                    "include_samples": true,
                    "include_spectra": true
                }),
            ))
            .await
            .unwrap();
        assert_eq!(resp_ok.status(), StatusCode::OK);
        let j: serde_json::Value = serde_json::from_slice(
            &resp_ok.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        // demo-cgm is a synthetic halo, not a periodic box: one chord through the data, never
        // tiled across its nominal box_size_kpc (which counted the same halo once per wrap).
        assert_eq!(j["periodic"], serde_json::json!(false));
        assert_eq!(j["n_wraps"].as_u64().unwrap(), 1);
        assert!(j["total_length_kpc"].as_f64().unwrap() < 1500.0);
        let total_l = j["total_length_kpc"].as_f64().unwrap();
        let covered_l = j["covered_length_kpc"].as_f64().unwrap();
        assert!((covered_l - total_l).abs() < 1e-9);
        assert!(j["delta_z"].as_f64().unwrap() > 0.0);
        assert!(j["delta_x"].as_f64().unwrap() > 0.0);
        assert_eq!(j["spectra"].as_array().unwrap().len(), 16);
        let z_samples = j["sample_redshifts"].as_array().unwrap();
        assert!(z_samples.len() >= 10);
        for pair in z_samples.windows(2) {
            assert!(pair[1].as_f64().unwrap() > pair[0].as_f64().unwrap());
        }
        // z = 0.25..0.6 sits inside the CLOUDY table, so no redshift clamp is reported.
        assert_eq!(j["provenance"]["lut_z_clamped"], false);
        assert!(j["provenance"]["lut_clamped_fraction"].is_number());
        assert_eq!(j["provenance"]["lut_out_of_range"]["z_clamped"], false);
        assert!(j["provenance"]["lut_out_of_range"]["frac_path_any"].is_number());
        // The demo snapshot has no header cosmology: Planck 2018 fallback, reported as used.
        assert_eq!(j["cosmology"]["h0_kms_mpc"].as_f64(), Some(67.36));

        // 3b. z_start = 3.5 lies past the table's z = 3: reported, not silently clamped.
        let resp_hi = app
            .clone()
            .oneshot(post(
                "/api/raycast/compound",
                serde_json::json!({
                    "origin_kpc": [15.0, -20.0, 5.0],
                    "direction": [0.8, 0.3, 0.52],
                    "total_length_kpc": 500.0,
                    "z_start": 3.5
                }),
            ))
            .await
            .unwrap();
        assert_eq!(resp_hi.status(), StatusCode::OK);
        let jh: serde_json::Value =
            serde_json::from_slice(&resp_hi.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(jh["provenance"]["lut_z_clamped"], true);
        assert_eq!(jh["provenance"]["lut_out_of_range"]["z_clamped"], true);
        assert!((jh["provenance"]["lut_out_of_range"]["frac_path_z"].as_f64().unwrap() - 1.0).abs() < 1e-5);
        assert!(jh["anomalies"]
            .as_array()
            .unwrap()
            .iter()
            .any(|a| a["kind"] == "LutBoundaryClamped"));

        // 4. Verify ?format=cddf_csv on /api/survey/absorber-catalog
        let resp_cddf_csv = app
            .oneshot(post(
                "/api/survey/absorber-catalog?format=cddf_csv",
                serde_json::json!({
                    "num_rays": 16,
                    "ions": ["HI", "OVI"],
                    "radial_bins": 3
                }),
            ))
            .await
            .unwrap();
        assert_eq!(resp_cddf_csv.status(), StatusCode::OK);
        let csv_bytes = resp_cddf_csv.into_body().collect().await.unwrap().to_bytes();
        let csv_text = std::str::from_utf8(&csv_bytes).unwrap();
        let first_line = csv_text.lines().find(|l| !l.starts_with('#')).unwrap();
        assert!(first_line.starts_with("ion,log10_n_mid,delta_log10_n,count,"));
    }

    #[tokio::test]
    async fn test_simulation_recenter_endpoint() {
        let state = AppState::new(PathBuf::from("nonexistent_ui"), std::env::temp_dir());
        let app = build_router(state.clone());
        let post = |body: serde_json::Value| {
            Request::builder()
                .method("POST")
                .uri("/api/simulation/recenter")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.to_string()))
                .unwrap()
        };

        let resp = app.clone().oneshot(post(serde_json::json!({}))).await.unwrap();
        assert_eq!(resp.status(), StatusCode::PRECONDITION_FAILED);

        let mut snap = GasSnapshot::load_preset("demo-cgm", Some(20_000)).unwrap();
        for x in snap.x_kpc.iter_mut() {
            *x += 50.0;
        }
        state.load_snapshot_blocking(snap, "test".into());

        let resp = app
            .clone()
            .oneshot(post(serde_json::json!({ "radius_kpc": -1.0 })))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        let resp = app
            .clone()
            .oneshot(post(serde_json::json!({ "use": "sideways" })))
            .await
            .unwrap();
        assert!(resp.status().is_client_error());

        let resp = app.clone().oneshot(post(serde_json::json!({ "use": "all" }))).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let j: serde_json::Value =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        let c = j["frame"]["center_kpc"].as_array().unwrap();
        assert!((c[0].as_f64().unwrap() - 50.0).abs() < 5.0, "{c:?}");
        let loaded = state.loaded.read().unwrap().clone().unwrap();
        assert_eq!(loaded.snapshot.meta.center_kpc, [0.0; 3]);
        assert_eq!(serde_json::json!([0.0, 0.0, 0.0]), j["meta"]["center_kpc"]);

        // A recenter that finishes after another snapshot was opened must not replace it.
        let newer = GasSnapshot::load_preset("demo-cgm", Some(2_000)).unwrap();
        state.load_snapshot_blocking(newer, "newer".into());
        let ver = state.current_snapshot_version();
        let entry = Arc::new(LoadedSnapshot {
            snapshot: loaded.snapshot.clone(),
            index: SpatialIndex::build(&loaded.snapshot),
            source: loaded.source.clone(),
            version: 0,
        });
        assert!(state.replace_loaded_snapshot_if(&loaded, entry).is_none());
        assert_eq!(state.loaded.read().unwrap().as_ref().unwrap().source, "newer");
        assert_eq!(state.current_snapshot_version(), ver);
    }

    #[tokio::test]
    async fn test_analysis_radial_profiles_endpoint() {
        let state = AppState::new(PathBuf::from("nonexistent_ui"), std::env::temp_dir());
        let app = build_router(state);

        // 1. A hosted object without cells is an error, not a model halo
        let resp_ref = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/analysis/radial-profiles")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "n_bins": 20,
                            "sector": "all_sky",
                            "halo_meta": {
                                "name": "TNG-Cluster-001",
                                "scale": "ICM",
                                "m200c": 5.0e14,
                                "r200c": 1600.0,
                                "redshift": 0.0
                            }
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_ref.status(), StatusCode::NOT_FOUND);
        let j_ref: serde_json::Value = serde_json::from_slice(
            &resp_ref.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(j_ref["code"], "no_object_cells");
        assert!(j_ref["error"].as_str().unwrap().contains("TNG-Cluster-001"), "{j_ref}");

        // 2. Open built-in demo-cgm snapshot and verify 3D Voronoi radial profiles + sector toggle
        let resp_open = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/simulation/open")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "path": "demo-cgm", "max_cells": 25000 }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_open.status(), StatusCode::OK);

        let resp_local = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/analysis/radial-profiles")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "n_bins": 24,
                            "sector": "minor_outflow"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_local.status(), StatusCode::OK);
        let j_loc: serde_json::Value = serde_json::from_slice(
            &resp_local.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(j_loc["sector"].as_str().unwrap(), "minor_outflow");
        assert_eq!(j_loc["bins"].as_array().unwrap().len(), 24);
        assert!(j_loc["elapsed_ms"].as_f64().unwrap() >= 0.0);
        assert!(j_loc["r200c_kpc"].as_f64().unwrap() > 0.0);
        assert!(j_loc["r500c_kpc"].as_f64().unwrap() > 0.0);

        // 3. Explicit demo_scale ICM check
        let resp_icm = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/analysis/radial-profiles")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"demo_scale": "icm", "n_bins": 16}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_icm.status(), StatusCode::OK);
        let j_icm: serde_json::Value = serde_json::from_slice(
            &resp_icm.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(j_icm["bins"].as_array().unwrap().len(), 16);
        assert!(j_icm["bins"]
            .as_array()
            .unwrap()
            .iter()
            .any(|b| b["t_sl_kev"].as_f64().is_some()));

        // 4. Invalid radial bounds -> 400 BAD_REQUEST
        let resp_bad = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/analysis/radial-profiles")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"r_min_kpc": 200.0, "r_max_kpc": 50.0}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bad.status(), StatusCode::BAD_REQUEST);
    }

    #[test]
    fn test_is_cors_origin_allowed_windows_tauri_v2_and_rejects_lookalikes() {
        let extra = vec!["https://studio.example.edu".to_string()];

        // Allowed Windows, macOS, and Linux Tauri v2 desktop origins
        assert!(is_cors_origin_allowed("http://tauri.localhost", &[]));
        assert!(is_cors_origin_allowed("http://tauri.localhost/", &[]));
        assert!(is_cors_origin_allowed("HTTP://TAURI.LOCALHOST", &[]));
        assert!(is_cors_origin_allowed("tauri://localhost", &[]));
        assert!(is_cors_origin_allowed("https://tauri.localhost", &[]));

        // Allowed loopback origins
        assert!(is_cors_origin_allowed("http://localhost", &[]));
        assert!(is_cors_origin_allowed("http://localhost:5173", &[]));
        assert!(is_cors_origin_allowed("http://127.0.0.1:8790", &[]));
        assert!(is_cors_origin_allowed("http://[::1]:19043", &[]));
        assert!(is_cors_origin_allowed("http://[::1]", &[]));
        assert!(is_cors_origin_allowed("http://127.0.0.2:8790", &[]));
        assert!(is_cors_origin_allowed("http://127.1.2.3", &[]));

        // Explicit allowlist
        assert!(is_cors_origin_allowed("https://studio.example.edu", &extra));

        // Rejected evil lookalikes, subdomains, invalid ports, and arbitrary origins
        assert!(!is_cors_origin_allowed("http://tauri.localhost.evil.com", &[]));
        assert!(!is_cors_origin_allowed("https://tauri.localhost.evil.com", &[]));
        assert!(!is_cors_origin_allowed("tauri://localhost.evil.com", &[]));
        assert!(!is_cors_origin_allowed("http://localhost.evil.com", &[]));
        assert!(!is_cors_origin_allowed("https://evil.example.com", &[]));
        assert!(!is_cors_origin_allowed("http://127.0.0.1:99999", &[]));
        assert!(!is_cors_origin_allowed("http://127.0.0.1:abc", &[]));
        assert!(!is_cors_origin_allowed("http://127.0.0.2.nip.io", &[]));
        assert!(!is_cors_origin_allowed("http://0.0.0.0:8790", &[]));
        assert!(!is_cors_origin_allowed("http://127.0.0.2:8790:1", &[]));
        assert!(!is_cors_origin_allowed("http://127.0.0.1]:8790", &[]));
        assert!(!is_cors_origin_allowed("http://[::1:8790", &[]));
        assert!(!is_cors_origin_allowed("https://127.0.0.2:8790", &[]));
        assert!(!is_cors_origin_allowed("", &[]));
        assert!(!is_cors_origin_allowed("http://tauri.localhost evil", &[]));
    }

    #[test]
    fn test_request_host_origin_allowlist() {
        let extra = parse_cors_origins_env("https://lab.example.org");
        // Loopback bind: Host must be loopback, Tauri or a CGS_CORS_ORIGINS host.
        for host in [
            "127.0.0.1:8790",
            "127.0.0.2:8790",
            "localhost:5173",
            "[::1]:8790",
            "tauri.localhost",
            "lab.example.org:443",
        ] {
            assert!(is_request_host_origin_allowed(Some(host), None, true, &extra), "{host}");
        }
        for host in [
            "evil.example:8790",
            "localhost.evil.com",
            "127.0.0.1.nip.io:8790",
            "127.0.0.1]:8790",
            "[[::1]:8790",
            "localhost:evil",
            "127.0.0.1:notaport",
            "[::1]garbage",
            "[::1]:evil",
            "\0",
        ] {
            assert!(!is_request_host_origin_allowed(Some(host), None, true, &extra), "{host}");
        }
        // Non-browser clients send no Host; non-loopback binds accept any Host.
        assert!(is_request_host_origin_allowed(None, None, true, &[]));
        assert!(is_request_host_origin_allowed(Some("node123.cluster:8790"), None, false, &[]));
        // A foreign Origin is refused on every bind, even with a good Host.
        let evil = Some("https://evil.example");
        assert!(!is_request_host_origin_allowed(Some("127.0.0.1:8790"), evil, true, &[]));
        assert!(!is_request_host_origin_allowed(Some("node123.cluster"), Some("null"), false, &[]));
        let dev = Some("http://localhost:5173");
        assert!(is_request_host_origin_allowed(Some("127.0.0.1:8790"), dev, true, &[]));
        // Opening a non-loopback bind directly needs its origin in CGS_CORS_ORIGINS: an Origin
        // equal to Host is not trusted on its own, because that is what a rebound page sends.
        let same = Some("http://labbox:8790");
        assert!(!is_request_host_origin_allowed(Some("labbox:8790"), same, false, &[]));
        let listed = parse_cors_origins_env("http://labbox:8790");
        assert!(is_request_host_origin_allowed(Some("labbox:8790"), same, false, &listed));
    }

    #[tokio::test]
    async fn test_host_origin_guard_blocks_rebinding_and_cross_site_requests() {
        let state = AppState::new("ui/dist", "/tmp/cgs-server-test-cache-host-guard");
        let app = build_router_with_cors_origins(state.clone(), Vec::new());
        let send = |method: &str, uri: &str, headers: &[(&str, &str)]| {
            let mut req = Request::builder().method(method).uri(uri);
            for (k, v) in headers {
                req = req.header(*k, *v);
            }
            app.clone().oneshot(req.body(Body::from("{}")).unwrap())
        };

        // DNS rebinding: a hostname resolving to 127.0.0.1 cannot reach notebook execution.
        let rebound = [("host", "evil.example:8790")];
        let resp = send("POST", "/api/notebook/execute", &rebound).await.unwrap();
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);
        let local = [("host", "127.0.0.1:8790")];
        let resp = send("POST", "/api/notebook/execute", &local).await.unwrap();
        assert_ne!(resp.status(), StatusCode::FORBIDDEN);

        // Cross-site bodiless POSTs are refused; same-machine and non-browser clients pass.
        let evil = [("origin", "https://evil.example")];
        let resp = send("POST", "/api/cache/clear", &evil).await.unwrap();
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);
        let dev = [("origin", "http://localhost:5173")];
        let resp = send("POST", "/api/cache/clear", &dev).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let resp = send("POST", "/api/cache/clear", &[]).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        // A tab opened on another loopback address (e.g. a 127.0.0.2 bind) can POST to itself.
        let alt = [("host", "127.0.0.2:8790"), ("origin", "http://127.0.0.2:8790")];
        let resp = send("POST", "/api/cache/clear", &alt).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);

        // Cross-site WebSocket hijacking of /ws/live is refused before the upgrade.
        let ws = [
            ("host", "127.0.0.1:8790"),
            ("origin", "https://evil.example"),
            ("connection", "upgrade"),
            ("upgrade", "websocket"),
            ("sec-websocket-version", "13"),
            ("sec-websocket-key", "dGhlIHNhbXBsZSBub25jZQ=="),
        ];
        let resp = send("GET", "/ws/live", &ws).await.unwrap();
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);

        // Non-loopback binds (HPC jobs) are reached by their own hostname.
        state.notebook.set_bind_addr("0.0.0.0:8790");
        let node = [("host", "node123.cluster:8790")];
        let resp = send("GET", "/api/health", &node).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        // ...but same-origin POSTs from that hostname need it listed in CGS_CORS_ORIGINS.
        let same = [
            ("host", "node123.cluster:8790"),
            ("origin", "http://node123.cluster:8790"),
        ];
        let resp = send("POST", "/api/cache/clear", &same).await.unwrap();
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);
        let listed = build_router_with_cors_origins(
            state.clone(),
            vec!["http://node123.cluster:8790".to_string()],
        );
        let req = Request::builder()
            .method("POST")
            .uri("/api/cache/clear")
            .header("host", "node123.cluster:8790")
            .header("origin", "http://node123.cluster:8790")
            .body(Body::empty())
            .unwrap();
        assert_eq!(listed.oneshot(req).await.unwrap().status(), StatusCode::OK);
    }

    #[test]
    fn test_upstream_urls_stay_inside_their_namespace() {
        use crate::routes_hosted::{confined_upstream_url, resolve_portal_fallback_url};
        let base = "https://huggingface.co/datasets/tanmay-starslab/cgm-atlas/resolve/main";
        assert_eq!(
            confined_upstream_url(&format!("{base}/catalog.json"), base),
            Some(format!("{base}/catalog.json"))
        );
        for rel in [
            "../../../attacker/x/resolve/main/p.html",
            "%2e%2e/%2e%2e/%2e%2e/attacker/p.html",
            "%252e%252e/p.html",
            "..\\..\\..\\attacker\\p.html",
            ".\t./.\t./.\t./attacker/p.html",
            // Inner dot segments that stay inside the base would make the cache key drift.
            "data/../catalog.json",
            "data/./catalog.json",
            "data/.\t./catalog.json",
        ] {
            assert_eq!(confined_upstream_url(&format!("{base}/{rel}"), base), None, "{rel}");
        }
        assert_eq!(confined_upstream_url("https://evil.example/x", base), None);
        assert!(resolve_portal_fallback_url("ism", "data/s/../../../../attacker/p.html").is_none());
        assert!(resolve_portal_fallback_url("ism", "data/s/%2e%2e/%2e%2e/p.html").is_none());
        assert!(resolve_portal_fallback_url("ism", "data/gal/supernova_explosion_64_t29/manifest.json").is_some());
        assert!(resolve_portal_fallback_url("ism", "data/gal/../../attacker/p.html").is_none());
    }

    #[test]
    fn test_portal_fallback_urls_resolve_per_object_and_https_hosts() {
        use crate::routes_hosted::resolve_portal_fallback_url;
        let ism = "https://huggingface.co/datasets/tanmay-starslab/ism-the-well-web-0/resolve/main";
        // ISM: no precomputed sightline library exists for the real bundles, so the bare library paths have no upstream.
        for rel in ["data/catalog.json", "data/components.json", "data/s/x.bin", "data/c/x.json"] {
            assert_eq!(resolve_portal_fallback_url("ism", rel), None, "{rel}");
        }
        assert_eq!(
            resolve_portal_fallback_url("ism", "data/gal/wibking_mhd570_solar_circle/manifest.json").as_deref(),
            Some(format!("{ism}/wibking_mhd570_solar_circle/manifest.json").as_str())
        );
        assert_eq!(
            resolve_portal_fallback_url("igm", "data/gal/tng50_cosmic_web/catalog.json").as_deref(),
            Some("https://igm.tanmaysingh.uk/igm/data/gal/tng50_cosmic_web/catalog.json")
        );
        assert_eq!(
            resolve_portal_fallback_url("icm", "data/catalog.json").as_deref(),
            Some("https://icm.tanmaysingh.uk/tng50/data/catalog.json")
        );
    }

    #[tokio::test]
    async fn test_hf_proxies_refuse_encoded_traversal_and_neuter_active_content() {
        let state = AppState::new("ui/dist", "/tmp/cgs-server-test-cache-hf-confine");
        let app = build_router(state);
        for uri in [
            "/api/hf/cgm/%2e%2e/%2e%2e/%2e%2e/attacker/x/resolve/main/p.html",
            "/api/hf/cgm/%252e%252e/%252e%252e/p.html",
            "/api/hf-cache?url=https://huggingface.co/datasets/tanmay-starslab/%252e%252e/attacker/p.html",
            "/api/hf-cache?url=https://huggingface.co/datasets/tanmay-starslab/a/%252e%252e/%252e%252e/x.html",
        ] {
            let resp = app
                .clone()
                .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::BAD_REQUEST, "{uri}");
            let csp = resp.headers().get(header::CONTENT_SECURITY_POLICY);
            assert_eq!(csp.unwrap(), "sandbox");
            let nosniff = resp.headers().get(header::X_CONTENT_TYPE_OPTIONS);
            assert_eq!(nosniff.unwrap(), "nosniff");
        }
    }

    /// Remote workers (`CGS_AUTH_TOKEN`) must reject every API/WS request without the token,
    /// including `/api/health` (so the launcher's readiness probe proves it reached its own worker),
    /// accept `Authorization: Bearer`, `cgs_token` cookie, or `?token=`, keep local dev open when
    /// unset, and disable Python execution by default.
    #[tokio::test]
    async fn test_auth_token_gates_api_routes_and_disables_python() {
        let tmp = crate::test_temp::unique_test_dir("cgs-auth-token-test");
        std::fs::create_dir_all(&tmp).unwrap();
        let open = build_router(AppState::new(&tmp, &tmp));
        let gated_state = AppState::new(&tmp, &tmp).with_auth_token("s3cret-token");
        assert!(
            !gated_state.notebook.is_execution_allowed(),
            "Python execution must be disabled when auth_token is set"
        );
        let gated = build_router(gated_state);

        let get = |uri: &str, auth: Option<&str>, cookie: Option<&str>| {
            let mut b = Request::builder().uri(uri);
            if let Some(a) = auth {
                b = b.header(header::AUTHORIZATION, a);
            }
            if let Some(c) = cookie {
                b = b.header(header::COOKIE, c);
            }
            b.body(Body::empty()).unwrap()
        };

        let fs_list_uri = format!("/api/fs/list?dir={}", tmp.to_string_lossy());
        for uri in ["/api/health", fs_list_uri.as_str(), "/api/notebook/status"] {
            let resp = gated.clone().oneshot(get(uri, None, None)).await.unwrap();
            assert_eq!(resp.status(), StatusCode::UNAUTHORIZED, "{uri} without token");
            let resp = gated
                .clone()
                .oneshot(get(uri, Some("Bearer wrong"), None))
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::UNAUTHORIZED, "{uri} wrong bearer");
            let resp = gated
                .clone()
                .oneshot(get(uri, None, Some("cgs_token=wrong")))
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::UNAUTHORIZED, "{uri} wrong cookie");
        }

        // Right Bearer token returns 200 on both /api/health and /api/fs/list.
        for uri in ["/api/health", fs_list_uri.as_str()] {
            let resp = gated
                .clone()
                .oneshot(get(uri, Some("Bearer s3cret-token"), None))
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK, "{uri} with valid bearer");
        }

        // `cgs_token` cookie is accepted (even alongside other cookies).
        let resp = gated
            .clone()
            .oneshot(get(
                "/api/health",
                None,
                Some("theme=dark; cgs_token=s3cret-token; lang=en"),
            ))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);

        // General HTTP API routes must reject `?token=` so long-lived tokens are not
        // leaked into proxy logs, Referer headers, or browser history.
        let resp = gated
            .clone()
            .oneshot(get("/api/health?token=s3cret-token", None, None))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);

        // Even a spoofed `Upgrade: websocket` header on `/api/health` cannot bypass the restriction.
        let spoofed_ws = gated
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/health?token=s3cret-token")
                    .header(header::UPGRADE, "websocket")
                    .header(header::CONNECTION, "upgrade")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(spoofed_ws.status(), StatusCode::UNAUTHORIZED);

        // WebSocket routes (`/ws/live`, `/ws/telemetry`, `/api/terminal/pty`) still accept `?token=`.
        for ws_uri in [
            "/ws/live?token=s3cret-token",
            "/ws/telemetry?token=s3cret-token",
            "/api/terminal/pty?token=s3cret-token",
        ] {
            let ws_resp = gated
                .clone()
                .oneshot(get(ws_uri, None, None))
                .await
                .unwrap();
            assert_ne!(
                ws_resp.status(),
                StatusCode::UNAUTHORIZED,
                "{ws_uri} should pass auth_token_middleware with valid ?token="
            );
        }

        // Authenticated remote worker still refuses Python cell execution with 403.
        let exec_resp = gated
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/notebook/execute")
                    .header(header::AUTHORIZATION, "Bearer s3cret-token")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"code":"print(1)"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(exec_resp.status(), StatusCode::FORBIDDEN);

        // Unset token keeps local development open.
        for uri in ["/api/health", fs_list_uri.as_str()] {
            let resp = open.clone().oneshot(get(uri, None, None)).await.unwrap();
            assert_eq!(resp.status(), StatusCode::OK, "{uri} when unset");
        }
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn test_spectra_continuum_fit_endpoint() {
        let state = AppState::new(PathBuf::from("nonexistent_ui"), std::env::temp_dir());
        let app = build_router(state);

        // Build synthetic tilted quadratic continuum with a centered absorption trough
        let vel_kms: Vec<f64> = (-200..=200).step_by(4).map(|v| v as f64).collect();
        let true_cont: Vec<f64> = vel_kms
            .iter()
            .map(|&v| 1.5 + 0.0012 * v - 3.0e-6 * v * v)
            .collect();
        let flux: Vec<f64> = vel_kms
            .iter()
            .zip(&true_cont)
            .map(|(&v, &c)| c * (-0.45 * (-(v / 22.0).powi(2)).exp()).exp())
            .collect();
        let flux_err = vec![0.03_f64; vel_kms.len()];

        // 1. Valid quadratic continuum fit + Sembach & Savage (1992) kinematics
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/spectra/continuum-fit")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "vel_kms": vel_kms,
                            "flux": flux,
                            "flux_err": flux_err,
                            "windows": [[-200.0, -80.0], [80.0, 200.0]],
                            "degree": 2,
                            "sigma_clip": 3.0,
                            "max_iter": 5,
                            "lambda0_a": 1031.9261,
                            "f_osc": 0.1325,
                            "snr": 30.0,
                            "measure_window": [-70.0, 70.0]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let j: serde_json::Value = serde_json::from_slice(
            &resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(j["degree"], 2);
        let curve = j["continuum_curve"].as_array().unwrap();
        assert_eq!(curve.len(), vel_kms.len());
        for (got, exact) in curve.iter().zip(&true_cont) {
            assert!((got.as_f64().unwrap() - exact).abs() < 1e-6);
        }
        let kin = &j["kinematics"];
        assert!(kin["ew_ma"].as_f64().unwrap() > 10.0);
        assert!(kin["ew_err_cont_ma"].as_f64().unwrap() > 0.0);
        assert!(kin["ew_err_ma"].as_f64().unwrap() > kin["ew_err_stat_ma"].as_f64().unwrap());
        assert!(kin["log_n_aod_err_cont"].as_f64().unwrap() > 0.0);
        assert!(kin["log_n_aod_err"].as_f64().unwrap() > kin["log_n_aod_err_stat"].as_f64().unwrap());

        // 2. Reject invalid degree > 4
        let resp_bad = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/spectra/continuum-fit")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "vel_kms": vel_kms,
                            "flux": flux,
                            "degree": 5
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bad.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn test_axum_eazy_sextractor_toolkit_run() {
        let state = AppState::new("ui/dist", "/tmp/cgs-server-test-cache-eazy-sep");
        let app = build_router(state);

        let payload = serde_json::json!({
            "eazy": {
                "preset": "jwst_highz_dropout",
                "z_min": 0.0,
                "z_max": 15.0,
                "z_step": 0.05,
                "sys_err": 0.03,
                "apply_prior": false
            },
            "sextractor": {
                "width": 96,
                "height": 96,
                "detect_thresh": 2.5,
                "min_area": 5,
                "back_size": 24,
                "back_filtersize": 3,
                "deblend_mincont": 0.005,
                "sky_rms": 1.0,
                "noise_seed": 42
            }
        });

        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/eazy-sextractor/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let body: serde_json::Value = serde_json::from_slice(&bytes).unwrap();

        let z_peak = body["eazy"]["z_peak"].as_f64().unwrap();
        let odds = body["eazy"]["odds"].as_f64().unwrap();
        assert!(
            (z_peak - 8.5).abs() / (1.0 + 8.5) < 0.04,
            "expected z_peak near 8.5 (|dz|/(1+z) < 0.04), got {z_peak}"
        );
        assert!(odds > 0.5 && odds <= 1.0001, "unexpected odds {odds}");
        assert!(body["eazy"]["pz_curve"].as_array().unwrap().len() >= 100);

        let n_detected = body["sextractor"]["n_detected"].as_u64().unwrap();
        assert!(n_detected >= 5, "expected >= 5 detected sources, got {n_detected}");
        assert!(body["exports"]["zphot_param"].as_str().unwrap().contains("FILTERS_RES"));
        assert!(body["exports"]["default_sex"].as_str().unwrap().contains("DETECT_THRESH"));
        assert!(body["exports"]["run_sep_py"].as_str().unwrap().contains("sep.Background"));
        assert!(body["exports"]["bibtex"].as_str().unwrap().contains("Brammer2008"));
        assert_eq!(body["engine"]["active_engine"].as_str().unwrap(), "native_rust");
        assert!(body["engine"]["probe"]["native_rust_ready"].as_bool().unwrap());

        // Dual-Engine probe endpoint
        let app2 = build_router(AppState::new("ui/dist", "/tmp/cgs-server-test-cache-eazy-sep"));
        let probe_resp = app2
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/toolkits/eazy-sextractor/engines")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(probe_resp.status(), StatusCode::OK);
        let probe_bytes = probe_resp.into_body().collect().await.unwrap().to_bytes();
        let probe_body: serde_json::Value = serde_json::from_slice(&probe_bytes).unwrap();
        assert_eq!(probe_body["native_rust_ready"].as_bool(), Some(true));
        assert!(probe_body["eazy_cli"]["name"].is_string());
        assert!(probe_body["sextractor_cli"]["name"].is_string());
        assert!(probe_body["sep_python"]["name"].is_string());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn test_eazy_sextractor_engines_reflects_managed_sed_env_dynamically() {
        use std::os::unix::fs::PermissionsExt;

        let tmp = std::env::temp_dir().join(format!(
            "cgs-eazy-managed-env-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let envs_root = tmp.join("envs");
        let _ = std::fs::create_dir_all(&envs_root);

        let mut state = AppState::new("ui/dist", tmp.join("cache"));
        state.envs = std::sync::Arc::new(crate::envs::EnvsManager::new(
            Some(envs_root.clone()),
            crate::envs::bundled_groups(),
        ));
        let app = build_router(state);

        // Install a mock managed `sed` environment python after AppState creation
        // and verify `/api/toolkits/eazy-sextractor/engines` picks it up without staleness.
        let env_dir_name = "0123456789abcdef-fedcba9876543210";
        let sed_bin = envs_root
            .join("envs")
            .join("sed")
            .join(env_dir_name)
            .join("venv")
            .join("bin");
        std::fs::create_dir_all(&sed_bin).unwrap();
        std::fs::write(
            envs_root.join("envs").join("sed").join("current"),
            format!("{env_dir_name}\n"),
        )
        .unwrap();
        let fake_py = sed_bin.join("python");
        std::fs::write(
            &fake_py,
            "#!/bin/sh\ncase \"$2\" in\n  *\"import eazy\"*) echo \"0.8.7-managed\" ;;\n  *\"import sep\"*) echo \"1.4.1-managed\" ;;\n  *) exit 1 ;;\nesac\n",
        )
        .unwrap();
        std::fs::set_permissions(&fake_py, std::fs::Permissions::from_mode(0o755)).unwrap();

        let resp = app
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/toolkits/eazy-sextractor/engines")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let body: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body["eazy_py"]["available"].as_bool(), Some(true));
        assert_eq!(body["eazy_py"]["version_hint"].as_str(), Some("0.8.7-managed"));
        assert_eq!(body["sep_python"]["available"].as_bool(), Some(true));
        assert_eq!(body["sep_python"]["version_hint"].as_str(), Some("1.4.1-managed"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn test_bagpipes_run_seeds_from_preset_and_rejects_out_of_range() {
        let post = |body: serde_json::Value| {
            let app = build_router(AppState::new("ui/dist", "/tmp/cgs-server-test-bagpipes-preset"));
            async move {
                let resp = app
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri("/api/toolkits/bagpipes/run")
                            .header(header::CONTENT_TYPE, "application/json")
                            .body(Body::from(body.to_string()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                let status = resp.status();
                let bytes = resp.into_body().collect().await.unwrap().to_bytes();
                (status, serde_json::from_slice::<serde_json::Value>(&bytes).unwrap())
            }
        };

        // preset_id alone runs that preset, not quiescent_z1 defaults.
        let (status, json) = post(serde_json::json!({ "preset_id": "jwst_highz_z6" })).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(json["request"]["redshift"].as_f64(), Some(6.2));
        assert_eq!(json["request"]["log10_mass_formed"].as_f64(), Some(9.25));
        assert_eq!(json["request"]["sfh_kind"], "delayed_tau");
        assert_eq!(json["engine_used"], "builtin_rust");

        // Supplied keys override the preset.
        let (_, json) = post(serde_json::json!({ "preset_id": "jwst_highz_z6", "av_mag": 0.5 })).await;
        assert_eq!(json["request"]["av_mag"].as_f64(), Some(0.5));
        assert_eq!(json["request"]["redshift"].as_f64(), Some(6.2));

        // Out-of-range values are rejected with the allowed range instead of silently clamped.
        let (status, json) = post(serde_json::json!({ "redshift": 15.0 })).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(json["error"], "redshift must be in [0.01, 12], got 15");
    }

    #[tokio::test]
    async fn test_bagpipes_toolkit_run_endpoint() {
        let state = AppState::new("ui/dist", "/tmp/cgs-server-test-bagpipes");
        let app = build_router(state);

        let payload = serde_json::json!({
            "preset_id": "star_forming_z2",
            "redshift": 2.1,
            "sfh_kind": "double_power_law",
            "log10_mass_formed": 10.35,
            "metallicity_zsun": 0.45,
            "tau_gyr": 2.4,
            "alpha": 1.5,
            "beta": 3.0,
            "include_nebular": true,
            "log_u": -2.4,
            "dust_law": "salim",
            "av_mag": 0.85,
            "salim_delta": -0.15,
            "salim_bump": 1.2,
            "dust_eta": 2.0,
            "velocity_dispersion_kms": 110.0
        });

        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/bagpipes/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert!(json["summary"]["mass_weighted_age_gyr"].as_f64().unwrap() > 0.0);
        assert!(json["summary"]["quenching_timescale_gyr"].as_f64().unwrap() > 0.0);
        assert!(!json["sfh"].as_array().unwrap().is_empty());
        assert!(!json["spectrum"].as_array().unwrap().is_empty());
        assert_eq!(json["photometry"].as_array().unwrap().len(), 12);
        assert!(!json["posterior"].as_array().unwrap().is_empty());
        let script = json["python_script"].as_str().unwrap();
        assert!(script.contains("pipes.galaxy("));
        assert!(script.contains("pipes.fit("));
        assert!(script.contains("fit_instructions"));
        let bibtex = json["bibtex"].as_str().unwrap();
        assert!(bibtex.contains("Carnall2018MNRAS.480.4379C"));
    }

    #[tokio::test]
    async fn test_bagpipes_toolkit_status_endpoint() {
        let state = AppState::new("ui/dist", "/tmp/cgs-server-test-bagpipes-status");
        let app = build_router(state);

        let resp = app
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/toolkits/bagpipes/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(json["active_engine"].as_str().unwrap(), "native_rust");
        assert!(json["external_available"].is_boolean());
        assert!(!json["note"].as_str().unwrap().is_empty());
    }

    #[tokio::test]
    async fn test_bagpipes_upstream_route_and_prefer_upstream_provenance() {
        let state = AppState::new("ui/dist", "/tmp/cgs-server-test-bagpipes-upstream");
        let app = build_router(state);

        // Non-object payload rejected on /upstream
        let bad = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/bagpipes/upstream")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from("[1,2,3]"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad.status(), StatusCode::BAD_REQUEST);
        let bad_bytes = bad.into_body().collect().await.unwrap().to_bytes();
        let bad_json: serde_json::Value = serde_json::from_slice(&bad_bytes).unwrap();
        assert_eq!(bad_json["ok"], false);
        assert_eq!(bad_json["engine_mode"], "analytical_preview");

        // Valid /upstream call reports honest provenance (upstream if installed, else analytical_preview 400)
        let up = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/bagpipes/upstream")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "redshift": 1.0, "sfh_kind": "dblplaw" }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        let up_status = up.status();
        let up_bytes = up.into_body().collect().await.unwrap().to_bytes();
        let up_json: serde_json::Value = serde_json::from_slice(&up_bytes).unwrap();
        if up_status == StatusCode::OK {
            assert_eq!(up_json["ok"], true);
            assert_eq!(up_json["engine_mode"], "upstream");
            assert!(up_json["engine_used"]
                .as_str()
                .unwrap_or("")
                .starts_with("upstream_bagpipes"));
        } else {
            assert_eq!(up_status, StatusCode::BAD_REQUEST);
            assert_eq!(up_json["ok"], false);
            assert_eq!(up_json["engine_mode"], "analytical_preview");
        }

        // /run with prefer_upstream=true in Auto mode succeeds with honest engine_mode
        let run_resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/bagpipes/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "preset_id": "quiescent_z1",
                            "prefer_upstream": true
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(run_resp.status(), StatusCode::OK);
        let run_bytes = run_resp.into_body().collect().await.unwrap().to_bytes();
        let run_json: serde_json::Value = serde_json::from_slice(&run_bytes).unwrap();
        let mode = run_json["engine_mode"].as_str().unwrap_or("");
        assert!(
            mode == "upstream" || mode == "analytical_preview",
            "unexpected bagpipes engine_mode: {mode}"
        );
    }

    #[tokio::test]
    async fn test_xspec_toolkit_run_endpoint() {
        let state = AppState::new("ui/dist", "/tmp/cgs-server-test-cache-xspec");
        let app = build_router(state);

        let payload = serde_json::json!({
            "preset": "seyfert_agn",
            "instrument": "xmm_epic",
            "statistic": "cstat",
            "exposure_ks": 60.0,
            "num_bins": 120,
            "noise_seed": 42,
            "run_fit": true
        });
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/xspec/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let j: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(j["instrument"], "xmm_epic");
        assert_eq!(j["spectrum"].as_array().unwrap().len(), 120);
        assert!(j["fluxes"]["unabsorbed_05_2_cgs"].as_f64().unwrap() > 0.0);
        assert!(j["fluxes"]["unabsorbed_2_10_cgs"].as_f64().unwrap() > 0.0);
        assert!(j["xspec_xcm"].as_str().unwrap().contains("model phabs*("));
        assert!(j["sherpa_py"].as_str().unwrap().contains("from sherpa.astro import ui"));
        assert!(j["sherpa_py"].as_str().unwrap().contains("abs1 = ui.xsphabs.abs1"));
        assert!(j["bibtex_refs"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["key"] == "Arnaud1996ASPC..101...17A"));

        // Mismatched observed_counts_per_s_kev length must return 400 Bad Request
        let bad_payload = serde_json::json!({
            "preset": "seyfert_agn",
            "instrument": "xmm_epic",
            "num_bins": 120,
            "observed_counts_per_s_kev": [1.0, 2.0, 3.0]
        });
        let resp_bad = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/xspec/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(bad_payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bad.status(), StatusCode::BAD_REQUEST);

        // Valid custom observed_counts_per_s_kev fitting with chi2 and galaxy_cluster preset
        let obs_rates: Vec<f64> = (0..60).map(|i| 0.5 / (0.3 + 0.15 * i as f64)).collect();
        let custom_payload = serde_json::json!({
            "preset": "galaxy_cluster",
            "instrument": "xrism_resolve",
            "statistic": "chi2",
            "exposure_ks": 80.0,
            "num_bins": 60,
            "run_fit": true,
            "observed_counts_per_s_kev": obs_rates
        });
        let resp_custom = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/xspec/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(custom_payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_custom.status(), StatusCode::OK);
        let body_custom = resp_custom.into_body().collect().await.unwrap().to_bytes();
        let jc: serde_json::Value = serde_json::from_slice(&body_custom).unwrap();
        assert_eq!(jc["preset"], "galaxy_cluster");
        assert_eq!(jc["statistic"], "chi2");
        assert_eq!(jc["spectrum"].as_array().unwrap().len(), 60);
        // Inactive power-law gamma must not be perturbed on galaxy_cluster
        assert!((jc["fitted_params"]["pl_gamma"].as_f64().unwrap() - 1.8).abs() < 1e-12);
        assert!(jc["xspec_xcm"].as_str().unwrap().contains("abund angr"));
        assert!(jc["xspec_xcm"].as_str().unwrap().contains("xsect bcmc"));
    }

    #[tokio::test]
    async fn test_xspec_toolkit_status_endpoint() {
        let state = AppState::new("ui/dist", "/tmp/cgs-server-test-cache-xspec-status");
        let app = build_router(state);

        let resp = app
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/toolkits/xspec/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let j: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(j["native_available"], true);
        assert_eq!(j["native_engine"], "cgs-core::xspec_toolkit");
        assert!(j.get("xspec_path").is_none());
        assert!(j["export_formats"]
            .as_array()
            .unwrap()
            .iter()
            .any(|f| f == "xspec_fit.xcm"));
    }

    #[tokio::test]
    async fn test_pyneb_toolkit_run_endpoint() {
        let state = AppState::new(PathBuf::from("nonexistent_ui"), std::env::temp_dir());
        let app = build_router(state);

        let payload = cgs_core::pyneb_toolkit::PynebToolkitRequest::preset("orion");
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/pyneb/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(serde_json::to_string(&payload).unwrap()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);

        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let parsed: cgs_core::pyneb_toolkit::PynebToolkitResponse =
            serde_json::from_slice(&body).unwrap();
        assert!(parsed.te_primary_k > 7_000.0 && parsed.te_primary_k < 11_000.0);
        assert!(parsed.ne_primary_cm3 > 200.0);
        assert_eq!(parsed.curves.len(), 5);
        assert_eq!(parsed.intersections.len(), 6);
        assert_eq!(parsed.ionic_abundances.len(), 4);
        assert!(parsed.total_abundances.log12_o_h > 7.5 && parsed.total_abundances.log12_o_h < 9.5);
        assert!(parsed.run_pyneb_py.contains("pn.Diagnostics()"));
        assert!(parsed.bibtex.contains("Luridiana2015A&A...573A..42L"));
        assert_eq!(parsed.engine_used, "native_rust");
    }

    #[tokio::test]
    async fn test_pyneb_toolkit_status_and_external_fallback_endpoint() {
        let state = AppState::new(PathBuf::from("nonexistent_ui"), std::env::temp_dir());
        let app = build_router(state);

        let status_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/toolkits/pyneb/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(status_resp.status(), StatusCode::OK);
        let status_body = status_resp.into_body().collect().await.unwrap().to_bytes();
        let status: cgs_core::pyneb_toolkit::PynebExternalEngineStatus =
            serde_json::from_slice(&status_body).unwrap();
        assert_eq!(status.default_engine, "native_rust");
        assert!(!status.message.is_empty());

        let mut payload = cgs_core::pyneb_toolkit::PynebToolkitRequest::preset("izw18");
        payload.engine_mode = cgs_core::pyneb_toolkit::PynebEngineMode::ExternalPyneb;
        let run_resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/pyneb/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(serde_json::to_string(&payload).unwrap()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(run_resp.status(), StatusCode::OK);
        let run_body = run_resp.into_body().collect().await.unwrap().to_bytes();
        let parsed: cgs_core::pyneb_toolkit::PynebToolkitResponse =
            serde_json::from_slice(&run_body).unwrap();
        assert!(parsed.te_primary_k.is_finite());
        assert!(parsed.ne_primary_cm3.is_finite());
        assert!(parsed.engine_used == "native_rust" || parsed.engine_used == "external_pyneb");
        assert!(parsed.external_engine_note.is_some());
    }

    #[tokio::test]
    async fn ppxf_toolkit_run_endpoint_recovers_kinematics_and_rejects_bad_preset() {
        let state = AppState::new(PathBuf::from("nonexistent_ui"), std::env::temp_dir());
        let app = build_router(state);

        // 1. Valid noiseless fit via POST /api/toolkits/ppxf/run
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/ppxf/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "preset": "star_forming_spiral",
                            "true_v_kms": 95.0,
                            "true_sigma_kms": 165.0,
                            "true_h3": 0.04,
                            "true_h4": -0.02,
                            "snr": 0.0,
                            "degree": 2,
                            "mdegree": 2,
                            "fit_gas": true,
                            "velscale_kms": 65.0
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let j: serde_json::Value = serde_json::from_slice(
            &resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert!(j["converged"].as_bool().unwrap());
        let v = j["stellar"]["v_kms"].as_f64().unwrap();
        let sig = j["stellar"]["sigma_kms"].as_f64().unwrap();
        assert!((v - 95.0).abs() < 1.0, "expected V ~ 95, got {v}");
        assert!((sig - 165.0).abs() < 1.0, "expected sigma ~ 165, got {sig}");
        assert!(j["run_ppxf_py"]
            .as_str()
            .unwrap()
            .contains("from ppxf.ppxf import ppxf"));
        assert!(j["bibtex"]
            .as_str()
            .unwrap()
            .contains("Cappellari2023MNRAS.526.3273C"));
        assert_eq!(j["emission_lines"].as_array().unwrap().len(), 6);

        // 2. Invalid preset returns 400 BAD_REQUEST
        let resp_bad = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/ppxf/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "preset": "nonexistent_galaxy_preset" }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bad.status(), StatusCode::BAD_REQUEST);

        // 3. Dual-Engine bridge status endpoint returns 200 OK with metadata
        let resp_status = app
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/toolkits/ppxf/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_status.status(), StatusCode::OK);
        let sj: serde_json::Value = serde_json::from_slice(
            &resp_status.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(sj["external_code"].as_str().unwrap(), "ppxf");
        assert_eq!(sj["install_cmd"].as_str().unwrap(), "pip install ppxf");
        assert!(sj["native_engine"].as_str().unwrap().contains("Rust"));
    }

    #[tokio::test]
    async fn post_toolkits_galfit_run_returns_sersic_fit_and_statmorph() {
        let state = AppState::new(PathBuf::from("nonexistent_ui"), std::env::temp_dir());
        let app = build_router(state);

        // 1. Valid preset fit (Exponential Disk n = 1)
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/galfit/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "preset": "exp_disk_n1",
                            "width": 48,
                            "height": 48,
                            "psf_fwhm_px": 2.0,
                            "snr": 0.0,
                            "max_iter": 35,
                            "object_name": "UGC_TEST"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let j: serde_json::Value = serde_json::from_slice(
            &resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(j["width"], 48);
        assert_eq!(j["height"], 48);
        let sersic_n = j["fitted_model"]["sersic"]["n"].as_f64().unwrap();
        assert!(
            (sersic_n - 1.0).abs() < 0.08,
            "expected recovered n ~ 1.0, got {sersic_n}"
        );
        let asym = j["statmorph"]["asymmetry_a"].as_f64().unwrap();
        assert!(asym < 1e-4, "expected symmetric A ~ 0, got {asym}");
        assert!(j["galfit_feedme"].as_str().unwrap().contains("0) sersic"));
        assert!(j["run_statmorph_py"]
            .as_str()
            .unwrap()
            .contains("statmorph.source_morphology"));
        assert!(j["bibtex"]
            .as_str()
            .unwrap()
            .contains("Peng2010AJ....139.2097P"));
        assert!(j["bibtex"]
            .as_str()
            .unwrap()
            .contains("RodriguezGomez2019MNRAS.483.4140R"));

        // 2. Reject invalid image dimensions
        let resp_bad = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/galfit/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "image": [1.0, 2.0, 3.0],
                            "width": 4,
                            "height": 4
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bad.status(), StatusCode::BAD_REQUEST);

        // 3. Dual-Engine bridge status endpoint returns structured engine_mode
        let resp_status = app
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/toolkits/galfit/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_status.status(), StatusCode::OK);
        let status_bytes = axum::body::to_bytes(resp_status.into_body(), 1024 * 64)
            .await
            .unwrap();
        let sj: serde_json::Value = serde_json::from_slice(&status_bytes).unwrap();
        let mode = sj["engine_mode"].as_str().unwrap();
        assert!(mode == "dual_engine" || mode == "native_rust");
        assert!(sj["install_hint"].as_str().unwrap().contains("statmorph"));
    }

    #[tokio::test]
    async fn test_axum_skirt_toolkit_run() {
        let state = AppState::new("ui/dist", "/tmp/cgs-server-test-cache-skirt");
        let app = build_router(state);

        let face_req = serde_json::json!({
            "preset": "mw_spiral",
            "inclination_deg": 0.0,
            "dust_mix": "themis",
            "map_size": 24,
            "num_photons": 500000
        });
        let resp_face = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/skirt/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(face_req.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_face.status(), StatusCode::OK);
        let j_face: serde_json::Value = serde_json::from_slice(
            &resp_face.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();

        let edge_req = serde_json::json!({
            "preset": "edge_on_dust_lane",
            "inclination_deg": 89.0,
            "dust_mix": "zubko",
            "map_size": 24,
            "num_photons": 500000
        });
        let resp_edge = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/skirt/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(edge_req.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_edge.status(), StatusCode::OK);
        let j_edge: serde_json::Value = serde_json::from_slice(
            &resp_edge.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();

        assert!(j_edge["a_v_mag"].as_f64().unwrap() > j_face["a_v_mag"].as_f64().unwrap());
        assert_eq!(j_edge["sed"].as_array().unwrap().len(), 80);
        assert_eq!(j_edge["optical_map"].as_array().unwrap().len(), 24 * 24);
        assert_eq!(j_edge["alma_map"].as_array().unwrap().len(), 24 * 24);
        assert!(j_edge["skirt_ski_xml"]
            .as_str()
            .unwrap()
            .contains("<skirt-simulation-hierarchy"));
        assert!(j_edge["skirt_ski_xml"]
            .as_str()
            .unwrap()
            .contains("<ZubkoDustMix/>"));
        assert!(j_edge["radmc3d_inp"]
            .as_str()
            .unwrap()
            .contains("nphot = 500000"));
        assert!(j_edge["bibtex"]
            .as_str()
            .unwrap()
            .contains("Camps2020A&C....3100381C"));
        assert_eq!(j_edge["engine_status"]["active_engine"], "native_rust");

        let resp_engines = app
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/toolkits/skirt/engines")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_engines.status(), StatusCode::OK);
        let j_eng: serde_json::Value = serde_json::from_slice(
            &resp_engines.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(j_eng["active_engine"], "native_rust");
        assert_eq!(j_eng["recommended_skirt_command"], "skirt halosight.ski");
        assert!(j_eng.get("skirt_cli_path").is_none());
        assert!(j_eng.get("radmc3d_cli_path").is_none());
    }

    #[test]
    fn test_skirt_detect_local_rt_engines_honors_env_overrides_without_freezing() {
        static SKIRT_ENV_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _guard = SKIRT_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let dir = crate::test_temp::TestTempDir::new("skirt-exe-probe");
        let fake_skirt = dir.path().join("skirt");
        let fake_radmc = dir.path().join("radmc3d");
        std::fs::write(&fake_skirt, "#!/bin/sh\nexit 0\n").unwrap();
        std::fs::write(&fake_radmc, "#!/bin/sh\nexit 0\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&fake_skirt, std::fs::Permissions::from_mode(0o755)).unwrap();
            std::fs::set_permissions(&fake_radmc, std::fs::Permissions::from_mode(0o755)).unwrap();
        }

        let prev_skirt = std::env::var_os("SKIRT_EXE");
        let prev_radmc = std::env::var_os("RADMC3D_EXE");

        std::env::remove_var("SKIRT_EXE");
        std::env::remove_var("RADMC3D_EXE");
        let baseline = cgs_core::skirt_toolkit::detect_local_rt_engines();
        assert_eq!(baseline.active_engine, "native_rust");

        std::env::set_var("SKIRT_EXE", &fake_skirt);
        std::env::set_var("RADMC3D_EXE", &fake_radmc);
        let both_detected = cgs_core::skirt_toolkit::detect_local_rt_engines();
        assert!(both_detected.skirt_cli_detected);
        assert!(both_detected.radmc3d_cli_detected);
        assert_eq!(both_detected.dual_engine_mode, "native_plus_local_cli");

        match prev_skirt {
            Some(v) => std::env::set_var("SKIRT_EXE", v),
            None => std::env::remove_var("SKIRT_EXE"),
        }
        match prev_radmc {
            Some(v) => std::env::set_var("RADMC3D_EXE", v),
            None => std::env::remove_var("RADMC3D_EXE"),
        }
    }

    #[tokio::test]
    async fn test_vpfit_toolkit_run_endpoint() {
        let state = AppState::new(PathBuf::from("nonexistent_ui"), std::env::temp_dir());
        let app = build_router(state);

        // 1. Default preset evaluation
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/vpfit/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "preset": "cos_halos_cgm",
                            "z_sys": 0.225,
                            "resolving_power": 20000.0,
                            "snr": 32.0
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let j: serde_json::Value =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(j["preset"], "cos_halos_cgm");
        assert!(j["chi2_red"].as_f64().unwrap() > 0.0);
        assert!(j["vpfit_f26"].as_str().unwrap().contains("%%"));
        assert!(j["voigtfit_py"].as_str().unwrap().contains("import VoigtFit"));
        assert!(j["bibtex"].as_str().unwrap().contains("Carswell2014"));
        assert!(j["bibtex"].as_str().unwrap().contains("Krogager2018"));

        // Verify thermal+turbulent tying b_HI > b_CIV for group "a"
        let comps = j["resolved_components"].as_array().unwrap();
        let b_hi = comps
            .iter()
            .find(|c| c["ion"] == "HI" && c["tie_b_group"] == "a")
            .unwrap()["b_total_kms"]
            .as_f64()
            .unwrap();
        let b_civ = comps
            .iter()
            .find(|c| c["ion"] == "CIV" && c["tie_b_group"] == "a")
            .unwrap()["b_total_kms"]
            .as_f64()
            .unwrap();
        assert!(b_hi > b_civ);

        // 1b. Preset-only request inherits hires_metal_cloud defaults (z_sys=2.15, R=45000, snr=45)
        let resp_hires = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/vpfit/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "preset": "hires_metal_cloud"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_hires.status(), StatusCode::OK);
        let j_hires: serde_json::Value = serde_json::from_slice(
            &resp_hires.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(j_hires["preset"], "hires_metal_cloud");
        assert!((j_hires["z_sys"].as_f64().unwrap() - 2.150).abs() < 1e-9);
        assert!((j_hires["resolving_power"].as_f64().unwrap() - 45_000.0).abs() < 1e-9);
        assert!((j_hires["snr"].as_f64().unwrap() - 45.0).abs() < 1e-9);

        // 2. Reject unsupported ion with 400
        let resp_bad = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/vpfit/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "components": [{
                                "id": "bad1",
                                "ion": "UnobtainiumIX",
                                "log10_n_cm2": 14.0,
                                "v_kms": 0.0,
                                "b_kms": 15.0
                            }]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bad.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn test_vpfit_toolkit_bridge_endpoint() {
        let state = AppState::new(PathBuf::from("nonexistent_ui"), std::env::temp_dir());
        let app = build_router(state);

        let resp = app
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/toolkits/vpfit/bridge")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let j: serde_json::Value =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(j["native_available"], true);
        assert!(j["native_engine"]
            .as_str()
            .unwrap()
            .contains("Native Rust"));
        assert!(j["vpfit"]["invocation_example"]
            .as_str()
            .unwrap()
            .contains("vpfit.f26"));
        assert!(j["voigtfit"]["invocation_example"]
            .as_str()
            .unwrap()
            .contains("run_voigtfit.py"));
        // Verify Python VoigtFit detection matches cgs_core::detect_local_voigtfit_bridge()
        let expected_vf = cgs_core::voigtfit_toolkit::detect_local_voigtfit_bridge();
        assert_eq!(
            j["voigtfit"]["available"].as_bool().unwrap(),
            expected_vf.python_voigtfit_available
        );
        // Verify no raw host filesystem paths are leaked in executable_path
        for key in ["vpfit", "voigtfit"] {
            if let Some(p) = j[key]["executable_path"].as_str() {
                assert!(
                    !p.contains('/') && !p.contains('\\'),
                    "executable_path must not leak host filesystem paths: {p}"
                );
            }
        }
    }

    #[tokio::test]
    async fn test_sed_fitter_run_and_presets_axum() {
        let state = AppState::new("ui/dist", "/tmp/cgs-server-test-cache-sed");
        let app = build_router(state);

        // 1. GET /api/sed-fitter/presets
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/sed-fitter/presets")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let presets_json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert!(presets_json["presets"].as_array().unwrap().len() >= 4);
        assert!(presets_json["filters"].as_array().unwrap().len() >= 20);

        // 2. POST /api/sed-fitter/run with preset
        let run_payload = serde_json::json!({
            "preset_id": "star_forming_spiral",
            "redshift": 0.25,
            "dust_law": "calzetti2000",
            "include_agn": false,
            "apply_igm": true,
            "n_walkers": 20,
            "n_steps": 180,
            "burn_fraction": 0.35,
            "seed": 42
        });
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/sed-fitter/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(run_payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let fit_json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert!(fit_json["reduced_chi2"].as_f64().unwrap() < 4.0);
        assert!(fit_json["posteriors"].as_array().unwrap().len() >= 5);
        assert!(fit_json["band_residuals"].as_array().unwrap().len() >= 10);
        assert!(fit_json["sed_curve"].as_array().unwrap().len() >= 100);
        assert!(fit_json["csv_export"].as_str().unwrap().contains("log_mstar"));
        assert!(fit_json["latex_export"].as_str().unwrap().contains("deluxetable*"));

        // 3. Reject invalid photometry (< 3 bands)
        let bad_payload = serde_json::json!({
            "redshift": 0.5,
            "photometry": [
                { "band": "SDSS_g", "flux_ujy": 10.0, "flux_err_ujy": 1.0 }
            ]
        });
        let resp_bad = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/sed-fitter/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(bad_payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bad.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn test_prospector_toolkit_run_endpoint() {
        let state = AppState::new("ui/dist", "/tmp/cgs-server-test-prospector");
        let app = build_router(state);

        // 1. Run with continuity SFH preset + explicit override
        let payload = serde_json::json!({
            "preset": "dusty_agn_host",
            "dust2": 1.25,
            "fagn": 0.30
        });
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/prospector/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let parsed: cgs_core::ProspectorRunResponse = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(parsed.toolkit_id, "prospector");
        assert_eq!(parsed.photometry.len(), 18);
        assert_eq!(parsed.sfh_bins.len(), 5);
        assert_eq!(parsed.posterior.len(), 5);
        assert!(parsed.sed.len() > 200);
        assert!(parsed.run_prospector_py.contains("CSPSpecBasis"));
        assert!(parsed.run_prospector_py.contains("dynesty"));
        assert!(parsed.bibtex.contains("Johnson2021ApJS..254...22J"));
        assert!((parsed.config.dust2 - 1.25).abs() < 1e-6);

        // 2. Run with delayed_tau SFH
        let payload_tau = serde_json::json!({
            "sfh_model": "delayed_tau",
            "redshift": 0.25,
            "log_mass": 10.6,
            "tage_gyr": 6.0,
            "tau_gyr": 1.5
        });
        let resp_tau = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/prospector/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(payload_tau.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_tau.status(), StatusCode::OK);
        let bytes_tau = resp_tau.into_body().collect().await.unwrap().to_bytes();
        let parsed_tau: cgs_core::ProspectorRunResponse =
            serde_json::from_slice(&bytes_tau).unwrap();
        assert_eq!(parsed_tau.sfh_model, cgs_core::ProspectorSfhModel::DelayedTau);
        assert!(parsed_tau
            .run_prospector_py
            .contains("TemplateLibrary[\"parametric_sfh\"]"));

        // 3. Check local external-engine bridge detection endpoint
        let resp_bridge = app
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/toolkits/prospector/bridge")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bridge.status(), StatusCode::OK);
        let bytes_bridge = resp_bridge.into_body().collect().await.unwrap().to_bytes();
        let parsed_bridge: cgs_core::ProspectorBridgeStatus =
            serde_json::from_slice(&bytes_bridge).unwrap();
        assert_eq!(parsed_bridge.toolkit_id, "prospector");
        assert!(!parsed_bridge.active_mode.is_empty());
    }

    #[tokio::test]
    async fn test_prospector_run_rejects_unknown_filter_instead_of_prior_only_fit() {
        let app = build_router(AppState::new("ui/dist", "/tmp/cgs-server-test-prospector-400"));
        let post = |payload: serde_json::Value| {
            Request::builder()
                .method("POST")
                .uri("/api/toolkits/prospector/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(payload.to_string()))
                .unwrap()
        };
        let bad = serde_json::json!({
            "observed_photometry": [{"filter_id": "F444W", "flux_ujy": 3.0, "flux_err_ujy": 1.0}]
        });
        let resp = app.clone().oneshot(post(bad)).await.unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        assert!(String::from_utf8_lossy(&body).contains("F444W"));

        // Negative (forced-photometry) flux on a known band is accepted and fitted.
        let ok = serde_json::json!({
            "observed_photometry": [{"filter_id": "sdss_r0", "flux_ujy": -0.5, "flux_err_ujy": 1.0}]
        });
        let resp = app.oneshot(post(ok)).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let parsed: cgs_core::ProspectorRunResponse = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(parsed.photometry.iter().filter(|b| b.is_observed).count(), 1);
    }

    #[tokio::test]
    async fn test_prospector_upstream_route_and_prefer_upstream_provenance() {
        let state = AppState::new("ui/dist", "/tmp/cgs-server-test-prospector-upstream");
        let app = build_router(state);

        // Non-object payload rejected on /upstream
        let bad = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/prospector/upstream")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from("[1,2,3]"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad.status(), StatusCode::BAD_REQUEST);
        let bad_bytes = bad.into_body().collect().await.unwrap().to_bytes();
        let bad_json: serde_json::Value = serde_json::from_slice(&bad_bytes).unwrap();
        assert_eq!(bad_json["ok"], false);
        assert_eq!(bad_json["engine_mode"], "analytical_preview");

        // Valid /upstream call reports honest provenance (upstream if installed, else analytical_preview 400)
        let up = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/prospector/upstream")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "redshift": 0.7, "sfh_model": "continuity_nonparametric" }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        let up_status = up.status();
        let up_bytes = up.into_body().collect().await.unwrap().to_bytes();
        let up_json: serde_json::Value = serde_json::from_slice(&up_bytes).unwrap();
        if up_status == StatusCode::OK {
            assert_eq!(up_json["ok"], true);
            assert_eq!(up_json["engine_mode"], "upstream");
            assert!(up_json["engine_used"]
                .as_str()
                .unwrap_or("")
                .starts_with("upstream_prospector"));
        } else {
            assert_eq!(up_status, StatusCode::BAD_REQUEST);
            assert_eq!(up_json["ok"], false);
            assert_eq!(up_json["engine_mode"], "analytical_preview");
        }

        // /run with prefer_upstream=true in Auto mode succeeds with honest engine_mode
        let run_resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/prospector/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "preset": "highz_starburst",
                            "prefer_upstream": true
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(run_resp.status(), StatusCode::OK);
        let run_bytes = run_resp.into_body().collect().await.unwrap().to_bytes();
        let run_json: serde_json::Value = serde_json::from_slice(&run_bytes).unwrap();
        assert_eq!(run_json["toolkit_id"], "prospector");
        let mode = run_json["engine_mode"].as_str().unwrap_or("");
        assert!(!mode.is_empty());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn test_prospector_translates_specmodel_zero_error_across_upstream_and_run() {
        use std::os::unix::fs::PermissionsExt;

        if std::env::var_os("CGS_PYTHON").is_some_and(|v| !v.is_empty()) {
            return;
        }
        let tmp = crate::test_temp::unique_test_dir("cgs-prospector-specmodel-zero");
        let envs_root = tmp.join("envs_root");
        let env_name = "1111111111111111-1111111111111111";
        let py_path = crate::envs::venv_python(&envs_root.join("envs/sed").join(env_name));
        std::fs::create_dir_all(py_path.parent().unwrap()).unwrap();
        std::fs::write(
            &py_path,
            r#"#!/bin/sh
echo '{"ok":false,"toolkit":"prospector","engine_mode":"analytical_preview","error":"Upstream prospect.models.SpecModel failed: 0"}'
exit 1
"#,
        )
        .unwrap();
        std::fs::set_permissions(&py_path, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::write(envs_root.join("envs/sed/current"), env_name).unwrap();

        let state = AppState::new(tmp.join("ui"), tmp.join("cache"))
            .with_envs_manager(crate::envs::EnvsManager::new(Some(envs_root), vec![]));
        let app = build_router(state);

        // 1. /api/toolkits/prospector/upstream translates SpecModel failed: 0
        let up_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/prospector/upstream")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "preset": "highz_starburst" }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(up_resp.status(), StatusCode::BAD_REQUEST);
        let up_bytes = up_resp.into_body().collect().await.unwrap().to_bytes();
        let up_json: serde_json::Value = serde_json::from_slice(&up_bytes).unwrap();
        let up_err = up_json["error"].as_str().unwrap_or("");
        assert!(up_err.contains("SPS_HOME"), "{up_json}");
        assert!(up_err.contains("FSPS"), "{up_json}");
        assert!(!up_err.contains("SpecModel failed: 0"), "{up_json}");

        // 2. /api/toolkits/prospector/run in strict upstream backend mode translates SpecModel failed: 0
        let mode_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/backends/mode")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "toolkit": "prospector", "mode": "upstream" }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(mode_resp.status(), StatusCode::OK);

        let run_resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/prospector/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "preset": "highz_starburst" }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(run_resp.status(), StatusCode::SERVICE_UNAVAILABLE);
        let run_bytes = run_resp.into_body().collect().await.unwrap().to_bytes();
        let run_json: serde_json::Value = serde_json::from_slice(&run_bytes).unwrap();
        let run_err = run_json["error"].as_str().unwrap_or("");
        assert!(run_err.contains("SPS_HOME"), "{run_json}");
        assert!(run_err.contains("FSPS"), "{run_json}");

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn test_cloudy_toolkit_run_endpoint() {
        let state = AppState::new("ui/dist", "/tmp/cgs-server-test-cache-cloudy");
        let app = build_router(state);

        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/cloudy/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "title": "Axum CLOUDY Studio Test",
                            "sed": "hm12",
                            "redshift": 0.2,
                            "log_nh": -3.0,
                            "log_z_sun": -0.5,
                            "log_t_eval": 4.3,
                            "stop_column_density": 19.0,
                            "include_cmb": true,
                            "cosmic_rays": true,
                            "grains": false
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let j: serde_json::Value = serde_json::from_slice(
            &resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();

        assert_eq!(j["ions_at_eval"].as_array().unwrap().len(), 10);
        assert_eq!(j["ion_curves"].as_array().unwrap().len(), 10);
        assert!(j["cooling_curve"].as_array().unwrap().len() >= 25);
        let deck = j["cloudy_in_deck"].as_str().unwrap();
        assert!(deck.contains("table HM12 redshift 0.200"));
        assert!(deck.contains("hden -3.000"));
        assert!(deck.contains("stop column density 19.00"));
        assert!(deck.contains("cosmic rays background"));
        assert!(j["run_cloudy_sh"].as_str().unwrap().contains("halosight_cloudy"));
        assert!(j["bibtex"].as_str().unwrap().contains("Chatzikos2023RMxAA..59..327C"));
        assert!(j["external_bridge"]["engine_mode"].as_str().is_some());
    }

    #[tokio::test]
    async fn test_cloudy_toolkit_status_endpoint() {
        let state = AppState::new("ui/dist", "/tmp/cgs-server-test-cache-cloudy-status");
        let app = build_router(state);

        let resp = app
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/toolkits/cloudy/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let j: serde_json::Value = serde_json::from_slice(
            &resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert!(j["available"].is_boolean());
        assert!(
            j["binary_path"].is_null(),
            "GET /api/toolkits/cloudy/status must omit/redact raw host binary_path: {j}"
        );
        assert!(!j["engine_mode"].as_str().unwrap().is_empty());
        assert!(!j["install_hint"].as_str().unwrap().is_empty());

        // Unit check: redact_cloudy_bridge_status strips raw host path while preserving availability
        let raw_status = cgs_core::cloudy_toolkit::CloudyExternalBridgeStatus {
            available: true,
            binary_path: Some("/home/researcher/cloudy/c23.01/source/cloudy.exe".to_string()),
            engine_mode: "Analytical Preview (CLOUDY detected)".to_string(),
            install_hint: "hint".to_string(),
            upstream_executed: false,
            upstream_version: None,
            upstream_note: None,
        };
        let redacted = crate::redact_cloudy_bridge_status(raw_status);
        assert!(redacted.available);
        assert!(redacted.binary_path.is_none());

        // POST /api/toolkits/cloudy/run must also redact external_bridge.binary_path
        let run_resp = build_router(AppState::new(
            "ui/dist",
            "/tmp/cgs-server-test-cache-cloudy-run-redact",
        ))
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/toolkits/cloudy/run")
                .header("content-type", "application/json")
                .body(Body::from("{}"))
                .unwrap(),
        )
        .await
        .unwrap();
        assert_eq!(run_resp.status(), StatusCode::OK);
        let run_json: serde_json::Value = serde_json::from_slice(
            &run_resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert!(
            run_json["external_bridge"]["binary_path"].is_null(),
            "POST /api/toolkits/cloudy/run must redact external_bridge.binary_path"
        );
    }

    #[tokio::test]
    async fn test_cloudy_exe_status_detection_and_prefer_upstream_execution() {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;

            struct EnvRestore(Option<std::ffi::OsString>);
            impl Drop for EnvRestore {
                fn drop(&mut self) {
                    if let Some(ref old) = self.0 {
                        std::env::set_var("CLOUDY_EXE", old);
                    } else {
                        std::env::remove_var("CLOUDY_EXE");
                    }
                }
            }

            struct DirCleanup(std::path::PathBuf);
            impl Drop for DirCleanup {
                fn drop(&mut self) {
                    let _ = std::fs::remove_dir_all(&self.0);
                }
            }
            let tmp_path = std::env::temp_dir().join(format!(
                "cgs_cloudy_mock_{}",
                std::process::id()
            ));
            let _ = std::fs::remove_dir_all(&tmp_path);
            std::fs::create_dir_all(&tmp_path).unwrap();
            let _dir_cleanup = DirCleanup(tmp_path.clone());
            let mock_bin = tmp_path.join("cloudy");
            std::fs::write(
                &mock_bin,
                "#!/usr/bin/env bash\nset -euo pipefail\ncat > halosight_cloudy.ovr <<'EOF'\n#depth\tTe\tHtot\thden\teden\n1.0e18\t14500.0\t1.0e-25\t1.0e-3\t1.08e-3\n2.0e18\t15500.0\t1.0e-25\t1.0e-3\t1.12e-3\nEOF\ncat > halosight_cloudy.cool <<'EOF'\n#depth\tTemp\tHtot\tCtot\n1.0e18\t14500.0\t2.0e-29\t5.0e-29\nEOF\n",
            )
            .unwrap();
            let mut perms = std::fs::metadata(&mock_bin).unwrap().permissions();
            perms.set_mode(0o755);
            std::fs::set_permissions(&mock_bin, perms).unwrap();

            let _restore = EnvRestore(std::env::var_os("CLOUDY_EXE"));
            std::env::set_var("CLOUDY_EXE", &mock_bin);

            let app = build_router(AppState::new(
                "ui/dist",
                "/tmp/cgs-server-test-cache-cloudy-exe-e2e",
            ));

            // 1. /api/toolkits/cloudy/status immediately reflects CLOUDY_EXE (no stale 60s cache)
            //    and redacts binary_path
            let st_resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("GET")
                        .uri("/api/toolkits/cloudy/status")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(st_resp.status(), StatusCode::OK);
            let st_json: serde_json::Value = serde_json::from_slice(
                &st_resp.into_body().collect().await.unwrap().to_bytes(),
            )
            .unwrap();
            assert_eq!(st_json["available"].as_bool(), Some(true));
            assert!(st_json["binary_path"].is_null());

            // 2. /api/toolkits/cloudy/run with prefer_upstream=true executes mock CLOUDY and parses outputs
            let run_resp = app
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/toolkits/cloudy/run")
                        .header("content-type", "application/json")
                        .body(Body::from(
                            serde_json::json!({
                                "sed": "fg11",
                                "log_nh": -3.0,
                                "prefer_upstream": true
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(run_resp.status(), StatusCode::OK);
            let run_json: serde_json::Value = serde_json::from_slice(
                &run_resp.into_body().collect().await.unwrap().to_bytes(),
            )
            .unwrap();
            assert_eq!(run_json["external_bridge"]["available"].as_bool(), Some(true));
            assert_eq!(
                run_json["external_bridge"]["upstream_executed"].as_bool(),
                Some(true)
            );
            assert!(run_json["external_bridge"]["binary_path"].is_null());
            let log_t_eq = run_json["log_t_eq"].as_f64().unwrap();
            assert!(
                (log_t_eq - 15000.0_f64.log10()).abs() < 1e-3,
                "expected log_t_eq from mock .ovr (~4.176), got {log_t_eq}"
            );
            let xe = run_json["electron_fraction_eval"].as_f64().unwrap();
            assert!(
                (xe - 1.10).abs() < 1e-3,
                "expected electron_fraction_eval from mock .ovr (~1.10), got {xe}"
            );
        }
    }

    #[tokio::test]
    async fn test_kinematics_xcorr_endpoint_runs_on_blocking_pool() {
        let state = AppState::new("ui/dist", "/tmp/cgs-server-test-cache-xcorr");
        let app = build_router(state);

        let vel_kms: Vec<f64> = (-20..=20).map(|i| i as f64 * 5.0).collect();
        let flux_a: Vec<f64> = vel_kms
            .iter()
            .map(|&v| 1.0 - 0.6 * (-((v - 0.0) / 15.0).powi(2)).exp())
            .collect();
        let flux_b: Vec<f64> = vel_kms
            .iter()
            .map(|&v| 1.0 - 0.6 * (-((v - 20.0) / 15.0).powi(2)).exp())
            .collect();

        let payload = serde_json::json!({
            "vel_kms": vel_kms,
            "flux_a": flux_a,
            "flux_b": flux_b,
            "max_lag_kms": 80.0
        });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/kinematics/xcorr")
                    .header("content-type", "application/json")
                    .body(Body::from(payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let j: serde_json::Value = serde_json::from_slice(
            &resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert!(
            (j["dv_peak_kms"].as_f64().unwrap() - 20.0).abs() <= 5.0,
            "expected peak lag near +20 km/s, got {j}"
        );
        assert!(j["r_max"].as_f64().unwrap() > 0.9);
    }
    #[tokio::test]
    async fn test_axum_cigale_toolkit_run_endpoint() {
        let state = AppState::new("ui/dist", "/tmp/cgs-server-test-cache-cigale");
        let app = build_router(state);

        // 1. Valid ULIRG request with Dale+14 dust & SKIRTOR AGN
        let payload = serde_json::json!({
            "preset": "ulirg_starburst",
            "dust_model": "dale2014",
            "agn_model": "skirtor2016",
            "av_mag": 2.8,
            "frac_agn": 0.25,
            "q_ir": 2.50,
            "num_points": 240
        });
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/cigale/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();

        let l_abs = json["summary"]["l_abs_lsun"].as_f64().unwrap();
        let l_dust = json["summary"]["l_dust_lsun"].as_f64().unwrap();
        let rel_err = json["summary"]["energy_balance_rel_err"].as_f64().unwrap();
        assert!(l_abs > 0.0);
        assert!(l_dust > 0.0);
        assert!((l_dust - l_abs).abs() / l_abs < 1.0e-3);
        assert!(rel_err < 1.0e-3);

        let sed = json["sed"].as_array().unwrap();
        assert_eq!(sed.len(), 240);
        assert!((sed.first().unwrap()["lambda_rest_um"].as_f64().unwrap() - 0.1).abs() < 1e-6);
        assert!((sed.last().unwrap()["lambda_rest_um"].as_f64().unwrap() - 1.0e6).abs() < 1e-1);

        let ini = json["pcigale_ini"].as_str().unwrap();
        assert!(ini.contains("[[dale2014]]"));
        assert!(ini.contains("[[skirtor2016]]"));
        assert!(ini.contains("normalise = False"));
        assert!(json["summary"]["m_dust_msun"].is_null());
        assert!(json["bibtex"]
            .as_str()
            .unwrap()
            .contains("Boquien2019A&A...622A.103B"));

        // 2. Reject invalid dust_model with 400 Bad Request
        let bad_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/cigale/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "dust_model": "invalid_dust" }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);

        // 3. GET /api/toolkits/cigale/status reports Dual-Engine availability
        let status_resp = app
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/toolkits/cigale/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(status_resp.status(), StatusCode::OK);
        let status_body = status_resp.into_body().collect().await.unwrap().to_bytes();
        let status_json: serde_json::Value = serde_json::from_slice(&status_body).unwrap();
        assert_eq!(status_json["toolkit"], "cigale");
        assert_eq!(status_json["native_available"], true);
        assert_eq!(status_json["external_engine"], "pcigale");
        assert_eq!(status_json["mode"], "dual_engine");
        assert_eq!(status_json["env_group"], "cigale");
        assert!(status_json["external_available"].is_boolean());
        if let Some(bin) = status_json["external_binary"].as_str() {
            assert!(!bin.contains('/') && !bin.contains('\\'));
        }
    }

    #[tokio::test]
    async fn test_axum_cigale_toolkit_models_validation_and_upstream() {
        let state = AppState::new("ui/dist", "/tmp/cgs-server-test-cache-cigale-ext");
        let app = build_router(state);

        // 1. Draine & Li (2014) + Fritz (2006) AGN produces finite positive M_dust and canonical ini
        let payload = serde_json::json!({
            "preset": "type2_obscured_agn",
            "dust_model": "draine_li2014",
            "agn_model": "fritz2006",
            "av_mag": 2.1,
            "frac_agn": 0.45,
            "viewing_angle_deg": 75.0,
            "num_points": 180
        });
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/cigale/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        let m_dust = json["summary"]["m_dust_msun"]
            .as_f64()
            .expect("dl2014 must report finite m_dust_msun");
        assert!(m_dust > 0.0 && m_dust.is_finite());
        let ini = json["pcigale_ini"].as_str().unwrap();
        assert!(ini.contains("[[dl2014]]"));
        assert!(ini.contains("[[fritz2006]]"));
        assert!(json["summary"]["energy_balance_rel_err"].as_f64().unwrap() < 1e-3);

        // 2. Reject invalid preset and invalid agn_model with 400 Bad Request
        for bad_body in [
            serde_json::json!({ "preset": "nonexistent_galaxy" }),
            serde_json::json!({ "agn_model": "unknown_torus" }),
        ] {
            let bad_resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/toolkits/cigale/run")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(bad_body.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST, "payload={bad_body}");
        }

        // 3. POST /api/toolkits/cigale/upstream with a JSON object payload returns honest structured JSON
        let up_resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/cigale/upstream")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "pcigale_ini": ini,
                            "redshift": 0.80,
                            "uploaded_rows": []
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        let up_bytes = up_resp.into_body().collect().await.unwrap().to_bytes();
        let up_json: serde_json::Value = serde_json::from_slice(&up_bytes).unwrap();
        assert_eq!(up_json["toolkit"], "cigale");
        let mode = up_json["engine_mode"].as_str().unwrap_or("");
        assert!(
            matches!(mode, "upstream" | "analytical_preview"),
            "unexpected engine_mode: {up_json}"
        );
        if up_json["ok"] == false {
            assert_eq!(mode, "analytical_preview");
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn test_cigale_run_dispatches_managed_pcigale_upstream_and_preview_provenance() {
        use std::os::unix::fs::PermissionsExt;
        use std::sync::Arc;

        if std::env::var_os("CGS_PYTHON")
            .is_some_and(|v| !v.to_string_lossy().trim().is_empty())
        {
            return;
        }

        let tmp = std::env::temp_dir().join(format!(
            "cgs-cigale-upstream-mock-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let envs_root = tmp.join("envs_root");
        let env_ready_name = "aaaa1111bbbb2222-cccc3333dddd4444";
        let venv_bin = envs_root
            .join("envs")
            .join("cigale")
            .join(env_ready_name)
            .join("venv")
            .join("bin");
        std::fs::create_dir_all(&venv_bin).unwrap();
        let fake_py = venv_bin.join("python");
        std::fs::write(
            &fake_py,
            r#"#!/bin/sh
cat <<'EOF'
{"ok":true,"toolkit":"cigale","engine_mode":"upstream","package":"pcigale","version":"2025.1","summary":{"pcigale_check":"pcigale check passed","pcigale_run":"pcigale run completed","analysis_method":"savefluxes","redshift":0.05},"sed":[],"photometry":[]}
EOF
"#,
        )
        .unwrap();
        let mut perms = std::fs::metadata(&fake_py).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&fake_py, perms).unwrap();
        std::fs::write(
            envs_root.join("envs").join("cigale").join("current"),
            format!("{env_ready_name}\n"),
        )
        .unwrap();

        let mut state = AppState::new(tmp.clone(), tmp.join("ui"));
        state.envs = Arc::new(crate::envs::EnvsManager::new(
            Some(envs_root.clone()),
            crate::envs::bundled_groups(),
        ));
        let app = build_router(state);

        // 1. Default /run returns honest Analytical Preview provenance
        let preview_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/cigale/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "preset": "star_forming_spiral" }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(preview_resp.status(), StatusCode::OK);
        let pbytes = preview_resp.into_body().collect().await.unwrap().to_bytes();
        let pval: serde_json::Value = serde_json::from_slice(&pbytes).unwrap();
        assert_eq!(pval["engine_mode"], "analytical_preview");
        assert_eq!(
            pval["engine_used"],
            "Analytical Preview (cgs-core::cigale_toolkit)"
        );

        // 2. prefer_upstream=true dispatches to managed pcigale 2025.1
        let up_resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/cigale/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "preset": "star_forming_spiral",
                            "prefer_upstream": true
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(up_resp.status(), StatusCode::OK);
        let ubytes = up_resp.into_body().collect().await.unwrap().to_bytes();
        let uval: serde_json::Value = serde_json::from_slice(&ubytes).unwrap();
        assert_eq!(uval["engine_mode"], "upstream");
        assert_eq!(uval["engine_used"], "upstream_pcigale (2025.1)");
        assert_eq!(uval["upstream_package"], "pcigale");
        assert_eq!(uval["upstream_version"], "2025.1");
        assert_eq!(uval["upstream_result"]["package"], "pcigale");

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn test_continuum_fit_enforces_max_iter_windows_and_sigma_clip_bounds() {
        let state = AppState::new("ui/dist", "/tmp/cgs-server-test-cache-cont-bounds");
        let app = build_router(state);
        let vel_kms = vec![-100.0, -50.0, 0.0, 50.0, 100.0];
        let flux = vec![1.0, 1.0, 0.5, 1.0, 1.0];

        // 1. Reject max_iter > 32
        let r1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/spectra/continuum-fit")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "vel_kms": vel_kms,
                            "flux": flux,
                            "max_iter": 1000
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r1.status(), StatusCode::BAD_REQUEST);

        // 2. Reject windows.len() > 256
        let too_many_windows: Vec<[f64; 2]> = (0..300).map(|i| [i as f64, (i + 1) as f64]).collect();
        let r2 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/spectra/continuum-fit")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "vel_kms": vel_kms,
                            "flux": flux,
                            "windows": too_many_windows
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r2.status(), StatusCode::BAD_REQUEST);

        // 3. Reject non-positive sigma_clip
        let r3 = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/spectra/continuum-fit")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "vel_kms": vel_kms,
                            "flux": flux,
                            "sigma_clip": 0.0
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r3.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn test_compound_ray_cast_rejects_excessive_wrap_amplification() {
        let state = AppState::new("ui/dist", "/tmp/cgs-server-test-cache-compound-wraps");
        let app = build_router(state.clone());
        let compound = |body: serde_json::Value| {
            Request::builder()
                .method("POST")
                .uri("/api/raycast/compound")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.to_string()))
                .unwrap()
        };

        // Periodic 100 kpc box: total_length_kpc / box_size_kpc >> 256 -> 400 Bad Request.
        // The preset is folded into [0, 100)^3 so it is a genuine periodic box (verified_periodic_box).
        let periodic_demo = |l: f32| {
            let mut snap = GasSnapshot::load_preset("demo-cgm", Some(2_000)).unwrap();
            for v in snap.x_kpc.iter_mut().chain(snap.y_kpc.iter_mut()).chain(snap.z_kpc.iter_mut()) {
                *v = v.rem_euclid(l).min(l * (1.0 - f32::EPSILON));
            }
            for h in snap.hsml_kpc.iter_mut() {
                *h = h.min(0.01 * l);
            }
            snap.meta.box_size_kpc = l as f64;
            snap.meta.periodic = true;
            snap
        };
        let snap = periodic_demo(100.0);
        state.set_loaded_snapshot_arc(Arc::new(LoadedSnapshot {
            index: SpatialIndex::build(&snap),
            snapshot: snap,
            source: "test-periodic".to_string(),
            version: 0,
        }));
        let resp = app
            .clone()
            .oneshot(compound(serde_json::json!({
                "origin_kpc": [0.0, 0.0, 0.0],
                "direction": [1.0, 0.0, 0.0],
                "total_length_kpc": 500_000.0
            })))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        // Inside the wrap limit the ray is tiled and reports it.
        let resp_ok = app
            .clone()
            .oneshot(compound(serde_json::json!({
                "origin_kpc": [10.0, 20.0, 30.0],
                "direction": [1.0, 0.0, 0.0],
                "total_length_kpc": 1_000.0
            })))
            .await
            .unwrap();
        assert_eq!(resp_ok.status(), StatusCode::OK);
        let jok: serde_json::Value =
            serde_json::from_slice(&resp_ok.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(jok["periodic"], serde_json::json!(true));
        assert!(jok["n_wraps"].as_u64().unwrap() >= 10);
        assert_eq!(jok["truncated"], serde_json::json!(false));

        // A periodic ray whose z(s) would pass z = 20 is refused, not run toward the horizon.
        let resp_hi = app
            .clone()
            .oneshot(compound(serde_json::json!({
                "origin_kpc": [10.0, 20.0, 30.0],
                "direction": [1.0, 0.0, 0.0],
                "total_length_kpc": 25_000.0,
                "z_start": 19.9
            })))
            .await
            .unwrap();
        assert_eq!(resp_hi.status(), StatusCode::BAD_REQUEST);
        let body_hi = resp_hi.into_body().collect().await.unwrap().to_bytes();
        assert!(
            String::from_utf8_lossy(&body_hi).contains("past z = 20"),
            "z bound must be the reason: {}",
            String::from_utf8_lossy(&body_hi)
        );

        // Object halos are not periodic: the same request is one bounded chord, never 5000 tiles.
        let resp_obj = app
            .clone()
            .oneshot(compound(serde_json::json!({
                "object_id": "demo-cgm-488530",
                "origin_kpc": [0.0, 0.0, 0.0],
                "direction": [1.0, 0.0, 0.0],
                "total_length_kpc": 500_000.0,
                "box_size": 100.0
            })))
            .await
            .unwrap();
        assert_eq!(resp_obj.status(), StatusCode::OK);
        let j: serde_json::Value =
            serde_json::from_slice(&resp_obj.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(j["periodic"], serde_json::json!(false));
        assert_eq!(j["n_wraps"].as_u64().unwrap(), 1);
        assert!(j["total_length_kpc"].as_f64().unwrap() < 10_000.0);

        // A ray that misses the halo entirely: 200 with an empty, finite result (spectra included).
        let resp_miss = app
            .clone()
            .oneshot(compound(serde_json::json!({
                "object_id": "demo-cgm-488530",
                "origin_kpc": [0.0, 1.0e5, 0.0],
                "direction": [1.0, 0.0, 0.0],
                "total_length_kpc": 5_000.0,
                "include_spectra": true
            })))
            .await
            .unwrap();
        assert_eq!(resp_miss.status(), StatusCode::OK);
        let jm: serde_json::Value =
            serde_json::from_slice(&resp_miss.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(jm["n_wraps"].as_u64().unwrap(), 0);
        assert_eq!(jm["total_nh_cm2"].as_f64().unwrap(), 0.0);
        assert!(jm["delta_x"].as_f64().unwrap().is_finite());

        // At high redshift (z_start = 20) the horizon-truncated request still succeeds.
        let resp_hi_z = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/raycast/compound")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "object_id": "demo-cgm-488530",
                            "origin_kpc": [0.0, 0.0, 0.0],
                            "direction": [1.0, 0.0, 0.0],
                            "total_length_kpc": 500_000.0,
                            "z_start": 20.0,
                            "include_samples": false
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_hi_z.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn test_spectra_export_azimuthal_and_cog_offloaded_endpoints_succeed() {
        let state = AppState::new("ui/dist", "/tmp/cgs-server-test-cache-offload");
        let app = build_router(state);

        // 1. Curve of Growth (spawn_blocking)
        let r_cog = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/kinematics/cog?ion=OVI&b=10,25")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r_cog.status(), StatusCode::OK);

        // 2. Azimuthal profile (spawn_blocking)
        let r_az = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/kinematics/azimuthal")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "az_deg": [5.0, 20.0, 45.0, 75.0, 88.0],
                            "log_n": [14.2, 13.8, 13.5, 14.5, 14.9],
                            "threshold": 14.0,
                            "n_bins": 3
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r_az.status(), StatusCode::OK);

        // 3. Spectrum export ASCII & FITS (spawn_blocking)
        for fmt in ["ascii", "fits"] {
            let r_exp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/spectrum/export")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            serde_json::json!({
                                "format": fmt,
                                "object": "TNG50-472",
                                "ion": "OVI",
                                "vel_kms": [-100.0, 0.0, 100.0],
                                "flux": [1.0, 0.4, 1.0],
                                "error": [0.02, 0.02, 0.02],
                                "tau": [0.0, 0.9, 0.0]
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r_exp.status(), StatusCode::OK);
        }
    }

    #[tokio::test]
    async fn test_w60_compression_predicate_skips_precompressed_and_binary_compresses_json() {
        use tower_http::compression::Predicate;

        let pred = CgsCompressionPredicate::default();
        let big_body = "x".repeat(2048);

        for skip_ct in [
            "application/octet-stream",
            "application/gzip",
            "application/x-gzip",
            "font/woff2",
            "audio/mpeg",
            "video/mp4",
        ] {
            let resp = axum::http::Response::builder()
                .header(header::CONTENT_TYPE, skip_ct)
                .body(Body::from(big_body.clone()))
                .unwrap();
            assert!(
                !pred.should_compress(&resp),
                "expected CgsCompressionPredicate to skip {skip_ct}"
            );
        }

        let marked = axum::http::Response::builder()
            .header(header::CONTENT_TYPE, "application/json")
            .header("x-cgs-precompressed", "1")
            .body(Body::from(big_body.clone()))
            .unwrap();
        assert!(!pred.should_compress(&marked));

        let json_resp = axum::http::Response::builder()
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(big_body))
            .unwrap();
        assert!(pred.should_compress(&json_resp));

        // End-to-end router check: local-viz .u8.gz cube is NOT double-gzipped, while /api/ions IS gzipped.
        let cache_dir = test_temp::unique_test_dir("w60-compression");
        let state = AppState::new("ui/dist", &cache_dir);
        let app = build_router(state);

        let cube_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/local-viz/gas/L0/nH.u8.gz?object_id=demo-cgm-488530&n=16")
                    .header(header::ACCEPT_ENCODING, "gzip")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(cube_resp.status(), StatusCode::OK);
        assert!(
            cube_resp.headers().get(header::CONTENT_ENCODING).is_none(),
            "already-gzipped local-viz cube must not be double-compressed"
        );
        assert_eq!(
            cube_resp
                .headers()
                .get("x-cgs-precompressed")
                .and_then(|v| v.to_str().ok()),
            Some("1")
        );
        let cube_bytes = cube_resp.into_body().collect().await.unwrap().to_bytes();
        assert!(cube_bytes.len() > 2 && cube_bytes[0] == 0x1f && cube_bytes[1] == 0x8b);

        let ions_resp = app
            .oneshot(
                Request::builder()
                    .uri("/api/ions")
                    .header(header::ACCEPT_ENCODING, "gzip")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ions_resp.status(), StatusCode::OK);
        assert_eq!(
            ions_resp
                .headers()
                .get(header::CONTENT_ENCODING)
                .and_then(|v| v.to_str().ok()),
            Some("gzip")
        );
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn test_w60_object_snapshot_async_single_flight_deduplicates_misses() {
        let cache_dir = test_temp::unique_test_dir("w60-obj-sf");
        let state = AppState::new("ui/dist", &cache_dir);

        let mut handles = Vec::new();
        for _ in 0..6 {
            let st = state.clone();
            handles.push(tokio::spawn(async move {
                st.get_or_build_object_snapshot_async(
                    "demo-w60-singleflight-halo",
                    Some("CGM"),
                    Some("TNG50-1"),
                    Some(320.0),
                )
                .await
            }));
        }

        let mut results = Vec::new();
        for h in handles {
            results.push(h.await.unwrap().unwrap());
        }
        for r in &results[1..] {
            assert!(
                Arc::ptr_eq(&results[0], r),
                "all concurrent callers must receive the exact same Arc<LoadedSnapshot>"
            );
        }
        let counters = &state.counters;
        assert_eq!(counters.object_cache_misses.load(Ordering::Relaxed), 1);
        assert_eq!(counters.object_cache_hits.load(Ordering::Relaxed), 5);
    }

    #[tokio::test]
    async fn test_w60_local_viz_derived_disk_cache_hit_offloaded_and_byte_identical() {
        let cache_dir = test_temp::unique_test_dir("w60-derived-disk");
        let state = AppState::new("ui/dist", &cache_dir);
        let app = build_router(state.clone());

        let r1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/local-viz/gas/L0/nH.u8.gz?object_id=demo-cgm-488530&n=16")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r1.status(), StatusCode::OK);
        assert_eq!(
            r1.headers().get("x-cgs-cache").and_then(|v| v.to_str().ok()),
            Some("MISS")
        );
        let bytes1 = r1.into_body().collect().await.unwrap().to_bytes();

        // Clear in-memory LRU to force a persistent derived disk-cache read.
        state.local_viz_cache.write().unwrap().clear();

        let r2 = app
            .oneshot(
                Request::builder()
                    .uri("/api/local-viz/gas/L0/nH.u8.gz?object_id=demo-cgm-488530&n=16")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r2.status(), StatusCode::OK);
        assert_eq!(
            r2.headers().get("x-cgs-cache").and_then(|v| v.to_str().ok()),
            Some("DISK-HIT")
        );
        let bytes2 = r2.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(bytes1, bytes2);
        assert!(
            state
                .counters
                .disk_cache_hits
                .load(Ordering::Relaxed)
                >= 1
        );
    }

    #[tokio::test]
    async fn test_w60_cache_control_and_etag_304_across_static_portals_hf_and_presets() {
        let ui_dir = test_temp::unique_test_dir("w60-ui-dist");
        let cache_dir = test_temp::unique_test_dir("w60-cache-hdrs");
        let portals_dir = test_temp::unique_test_dir("w60-portals");
        std::fs::create_dir_all(ui_dir.join("assets")).unwrap();
        std::fs::write(ui_dir.join("index.html"), "<html><body>ok</body></html>").unwrap();
        std::fs::write(
            ui_dir.join("assets").join("app-deadbeef.js"),
            "console.log('hi');",
        )
        .unwrap();
        std::fs::create_dir_all(portals_dir.join("cgm")).unwrap();
        std::fs::write(
            portals_dir.join("cgm").join("index.html"),
            "<html>portal</html>",
        )
        .unwrap();
        std::fs::write(
            portals_dir.join("cgm").join("app.js"),
            "export const ok = true;",
        )
        .unwrap();

        let mut state = AppState::new(&ui_dir, &cache_dir);
        state.portals_dir = portals_dir;

        // Pre-populate HF disk cache for /api/hf/cgm/catalog.json and a binary /api/hf/cgm/sample.bin
        let hf_path = state
            .cache
            .safe_path(cgs_core::atlas::AtlasScale::Cgm, "catalog.json")
            .unwrap();
        state
            .cache
            .write_path_atomic(&hf_path, br#"{"objects":[]}"#)
            .unwrap();
        let hf_bin_path = state
            .cache
            .safe_path(cgs_core::atlas::AtlasScale::Cgm, "sample.bin")
            .unwrap();
        state
            .cache
            .write_path_atomic(&hf_bin_path, b"BIN_DATA")
            .unwrap();

        let app = build_router(state);

        // 1. ui/dist /assets/* -> immutable; /index.html -> no-cache
        let asset_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/assets/app-deadbeef.js")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(asset_resp.status(), StatusCode::OK);
        assert_eq!(
            asset_resp
                .headers()
                .get(header::CACHE_CONTROL)
                .and_then(|v| v.to_str().ok()),
            Some("public, max-age=31536000, immutable")
        );

        let html_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/index.html")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(html_resp.status(), StatusCode::OK);
        assert_eq!(
            html_resp
                .headers()
                .get(header::CACHE_CONTROL)
                .and_then(|v| v.to_str().ok()),
            Some("no-cache")
        );

        // 2. /portals/cgm/index.html -> Cache-Control: no-cache + ETag + 304
        let portal_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/portals/cgm/index.html")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(portal_resp.status(), StatusCode::OK);
        assert_eq!(
            portal_resp
                .headers()
                .get(header::CACHE_CONTROL)
                .and_then(|v| v.to_str().ok()),
            Some("no-cache")
        );
        let portal_etag = portal_resp
            .headers()
            .get(header::ETAG)
            .and_then(|v| v.to_str().ok())
            .expect("portal ETag must be set")
            .to_string();

        let portal_304 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/portals/cgm/index.html")
                    .header(header::IF_NONE_MATCH, &portal_etag)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(portal_304.status(), StatusCode::NOT_MODIFIED);
        assert!(portal_304
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes()
            .is_empty());

        // 2b. Non-HTML portal asset /portals/cgm/app.js -> public, max-age=3600 + ETag
        let portal_js = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/portals/cgm/app.js")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(portal_js.status(), StatusCode::OK);
        assert_eq!(
            portal_js
                .headers()
                .get(header::CACHE_CONTROL)
                .and_then(|v| v.to_str().ok()),
            Some("public, max-age=3600")
        );
        assert!(portal_js.headers().get(header::ETAG).is_some());

        // 3. /api/hf/cgm/catalog.json -> Cache-Control: no-cache + ETag + 304;
        //    binary /api/hf/cgm/sample.bin -> Cache-Control: public, max-age=86400 + ETag
        let hf_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/hf/cgm/catalog.json")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(hf_resp.status(), StatusCode::OK);
        assert_eq!(
            hf_resp
                .headers()
                .get(header::CACHE_CONTROL)
                .and_then(|v| v.to_str().ok()),
            Some("no-cache")
        );
        let hf_etag = hf_resp
            .headers()
            .get(header::ETAG)
            .and_then(|v| v.to_str().ok())
            .expect("HF JSON response must include ETag")
            .to_string();
        let hf_304 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/hf/cgm/catalog.json")
                    .header(header::IF_NONE_MATCH, &hf_etag)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(hf_304.status(), StatusCode::NOT_MODIFIED);

        let hf_bin_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/hf/cgm/sample.bin")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(hf_bin_resp.status(), StatusCode::OK);
        assert_eq!(
            hf_bin_resp
                .headers()
                .get(header::CACHE_CONTROL)
                .and_then(|v| v.to_str().ok()),
            Some("public, max-age=86400")
        );
        assert!(hf_bin_resp.headers().get(header::ETAG).is_some());

        // 4. All 6 immutable preset/metadata endpoints -> Cache-Control + ETag + 304
        for uri in [
            "/api/ions",
            "/api/lines",
            "/api/emission-lines",
            "/api/cloudy/models",
            "/api/sed-fitter/presets",
            "/api/jwst-nebular/presets",
        ] {
            let r1 = app
                .clone()
                .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(r1.status(), StatusCode::OK, "GET {uri}");
            assert_eq!(
                r1.headers()
                    .get(header::CACHE_CONTROL)
                    .and_then(|v| v.to_str().ok()),
                Some("public, max-age=3600"),
                "Cache-Control on {uri}"
            );
            let etag = r1
                .headers()
                .get(header::ETAG)
                .and_then(|v| v.to_str().ok())
                .unwrap_or_else(|| panic!("ETag missing on {uri}"))
                .to_string();

            let r2 = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri(uri)
                        .header(header::IF_NONE_MATCH, &etag)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r2.status(), StatusCode::NOT_MODIFIED, "304 on {uri}");
            assert!(r2
                .into_body()
                .collect()
                .await
                .unwrap()
                .to_bytes()
                .is_empty());
        }
    }

    #[tokio::test]
    async fn test_w60_recenter_mutates_in_place_without_cloning_gas_snapshot() {
        let cache_dir = test_temp::unique_test_dir("w60-recenter-inplace");
        let state = AppState::new("ui/dist", &cache_dir);
        let snap = GasSnapshot::generate_synthetic_cgm(256, 42);
        let nh_ptr_before = snap.nh_cm3.as_ptr();
        let _ = state.load_snapshot_blocking(snap, "synthetic-cgm".into());

        let app = build_router(state.clone());
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/simulation/recenter")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "center": [1.0, -2.0, 3.0], "radius_kpc": 50.0 })
                            .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);

        // Because no other reader held an Arc clone, recenter must mutate in-place (same nh_cm3 buffer ptr).
        let after = state.loaded.read().unwrap().as_ref().cloned().unwrap();
        assert_eq!(
            after.snapshot.nh_cm3.as_ptr(),
            nh_ptr_before,
            "in-place recenter should reuse immutable SoA column buffers without cloning"
        );

        // Stale version CAS must return None (409 Conflict).
        let frame = cgs_core::frame::solve_galaxy_frame(
            &after.snapshot,
            &cgs_core::frame::FrameOpts::default(),
        )
        .unwrap();
        assert!(state
            .recenter_loaded_snapshot_if_version(after.version.wrapping_sub(1), &frame)
            .is_none());

        // While holding `after` (strong_count == 2), fallback path still succeeds with in_place == false.
        let (_, in_place) = state
            .recenter_loaded_snapshot_if_version(after.version, &frame)
            .expect("concurrent-reader recenter must succeed");
        assert!(!in_place);
    }

    #[tokio::test]
    async fn test_w60_clipmap_binary_octet_stream_matches_base64_json_parity() {
        let cache_dir = test_temp::unique_test_dir("w60-clipmap-bin");
        let state = AppState::new("ui/dist", &cache_dir);
        let app = build_router(state);

        let body_json = serde_json::json!({
            "demo_voronoi": true,
            "center_kpc": [0.0, 0.0, 0.0],
            "half_size_kpc": 50.0,
            "dim": 16,
            "field": "nH",
            "include_data": true
        })
        .to_string();

        let r_json = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/local-viz/clipmap")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(body_json.clone()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r_json.status(), StatusCode::OK);
        let json_bytes = r_json.into_body().collect().await.unwrap().to_bytes();
        let parsed: LocalVizClipmapResponse = serde_json::from_slice(&json_bytes).unwrap();
        let b64 = parsed.quantized_u8_b64.expect("JSON path includes base64");

        let r_bin = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/local-viz/clipmap")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header(header::ACCEPT, "application/octet-stream")
                    .header(header::ACCEPT_ENCODING, "gzip")
                    .body(Body::from(body_json))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r_bin.status(), StatusCode::OK);
        assert_eq!(
            r_bin
                .headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok()),
            Some("application/octet-stream")
        );
        assert!(r_bin.headers().get(header::CONTENT_ENCODING).is_none());
        assert_eq!(
            r_bin.headers().get("x-cgs-dim").and_then(|v| v.to_str().ok()),
            Some("16")
        );
        assert_eq!(
            r_bin
                .headers()
                .get("x-cgs-field")
                .and_then(|v| v.to_str().ok()),
            Some("nH")
        );
        assert!(r_bin.headers().get("x-cgs-min").is_some());
        assert!(r_bin.headers().get("x-cgs-max").is_some());
        assert!(r_bin.headers().get("x-cgs-center-kpc").is_some());
        let raw_voxels = r_bin.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(raw_voxels.len(), 16 * 16 * 16);
        assert_eq!(routes_volume::encode_base64(&raw_voxels), b64);
    }

    async fn post_clipmap(
        app: &axum::Router,
        body: serde_json::Value,
        binary: bool,
    ) -> axum::response::Response {
        let mut req = Request::builder()
            .method("POST")
            .uri("/api/local-viz/clipmap")
            .header(header::CONTENT_TYPE, "application/json");
        if binary {
            req = req.header(header::ACCEPT, "application/octet-stream");
        }
        app.clone()
            .oneshot(req.body(Body::from(body.to_string())).unwrap())
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn test_clipmap_binary_headers_round_trip_json_at_pc_scale_odd_dim() {
        let cache_dir = test_temp::unique_test_dir("clipmap-hdr-parity");
        let state = AppState::new("ui/dist", &cache_dir);
        let snap = GasSnapshot::generate_synthetic_cgm(2048, 4242);
        let _ = state.load_snapshot_blocking(snap, "unit-test-cgm".to_string());
        let app = build_router(state);
        // 1e-3 kpc / 17 voxels: fixed 6-decimal headers would read 0.000118 (0.3% off).
        let body = serde_json::json!({
            "center_kpc": [0.123456789, -1.0e-7, 2.5],
            "half_size_kpc": 1.0e-3,
            "dim": 17,
            "field": "T",
            "include_data": true
        });
        let r_json = post_clipmap(&app, body.clone(), false).await;
        assert_eq!(r_json.status(), StatusCode::OK);
        let json_hdr_source = r_json
            .headers()
            .get("x-cgs-source")
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        let j: LocalVizClipmapResponse =
            serde_json::from_slice(&r_json.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(j.source, "unit-test-cgm");
        assert_eq!(json_hdr_source.as_deref(), Some("unit-test-cgm"));
        assert_eq!(j.dim, 17);

        let r_bin = post_clipmap(&app, body, true).await;
        assert_eq!(r_bin.status(), StatusCode::OK);
        let h = r_bin.headers().clone();
        let hs = |k: &str| h.get(k).and_then(|v| v.to_str().ok()).unwrap().to_string();
        let hf = |k: &str| hs(k).parse::<f64>().unwrap();
        assert_eq!(hs("x-cgs-source"), "unit-test-cgm");
        assert_eq!(hs("x-cgs-dim"), "17");
        assert_eq!(hs("x-cgs-field"), j.field);
        // serde_json's default float parser can be 1 ulp off, so compare to 1e-14 relative
        // (the old fixed-decimal headers were off by percent).
        let close = |a: f64, b: f64| assert!((a - b).abs() <= 1e-14 * b.abs(), "{a} vs {b}");
        close(hf("x-cgs-voxel-size-kpc"), j.voxel_size_kpc);
        close(hf("x-cgs-voxel-size-pc"), j.voxel_size_pc);
        close(hf("x-cgs-half-size-kpc"), j.half_size_kpc);
        assert_eq!(hf("x-cgs-half-size-kpc"), 1.0e-3);
        assert_eq!(hf("x-cgs-voxel-size-kpc"), 2.0e-3 / 17.0);
        let center: Vec<f64> = hs("x-cgs-center-kpc")
            .split(',')
            .map(|v| v.parse().unwrap())
            .collect();
        assert_eq!(center, vec![0.123456789, -1.0e-7, 2.5]);
        for (a, b) in center.iter().zip(j.center_kpc) {
            close(*a, b);
        }
        assert_eq!(hs("x-cgs-min").parse::<f32>().unwrap(), j.min_val);
        assert_eq!(hs("x-cgs-max").parse::<f32>().unwrap(), j.max_val);
        assert_eq!(hs("x-cgs-non-empty-voxels"), j.non_empty_voxels.to_string());
        assert_eq!(hs("x-cgs-vram-bytes"), (17 * 17 * 17).to_string());
        let raw = r_bin.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(raw.len(), 17 * 17 * 17);
        assert_eq!(routes_volume::encode_base64(&raw), j.quantized_u8_b64.unwrap());
    }

    #[tokio::test]
    async fn test_clipmap_rejects_unknown_field_and_sub_minimum_half_size() {
        let cache_dir = test_temp::unique_test_dir("clipmap-errors");
        let app = build_router(AppState::new("ui/dist", &cache_dir));
        let bad_field = post_clipmap(
            &app,
            serde_json::json!({"demo_voronoi": true, "half_size_kpc": 10.0, "field": "not_a_field"}),
            false,
        )
        .await;
        assert_eq!(bad_field.status(), StatusCode::BAD_REQUEST);
        let tiny = cgs_core::clipmap::MIN_HALF_SIZE_KPC * 0.5;
        for hs in [0.0, tiny] {
            let r = post_clipmap(
                &app,
                serde_json::json!({"demo_voronoi": true, "half_size_kpc": hs}),
                false,
            )
            .await;
            assert_eq!(r.status(), StatusCode::BAD_REQUEST, "half_size_kpc={hs}");
        }
        let at_min = post_clipmap(
            &app,
            serde_json::json!({"demo_voronoi": true, "half_size_kpc": cgs_core::clipmap::MIN_HALF_SIZE_KPC, "dim": 16}),
            false,
        )
        .await;
        assert_eq!(at_min.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn test_clipmap_empty_brick_far_from_gas() {
        let cache_dir = test_temp::unique_test_dir("clipmap-empty");
        let app = build_router(AppState::new("ui/dist", &cache_dir));
        let r = post_clipmap(
            &app,
            serde_json::json!({"demo_voronoi": true, "center_kpc": [1.0e6, 0.0, 0.0], "half_size_kpc": 5.0, "dim": 16, "include_data": true}),
            false,
        )
        .await;
        assert_eq!(r.status(), StatusCode::OK);
        let j: LocalVizClipmapResponse =
            serde_json::from_slice(&r.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(j.source, "demo-voronoi-cgm");
        assert_eq!(j.cells_in_frustum, 0);
        assert_eq!(j.non_empty_voxels, 0);
        let bytes = decode_base64_for_test(j.quantized_u8_b64.as_deref().unwrap()).unwrap();
        assert!(bytes.iter().all(|&q| q == 0));
    }

    #[tokio::test]
    async fn test_w60_toolkit_status_endpoints_cached_with_cache_control() {
        let cache_dir = test_temp::unique_test_dir("w60-toolkit-cache");
        let state = AppState::new("ui/dist", &cache_dir);
        let app = build_router(state);

        for uri in [
            "/api/toolkits/ppxf/status",
            "/api/toolkits/galfit/status",
            "/api/toolkits/cloudy/status",
            "/api/toolkits/skirt/engines",
            "/api/toolkits/vpfit/status",
        ] {
            // Prime cache
            let r1 = app
                .clone()
                .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(r1.status(), StatusCode::OK, "first GET {uri}");
            assert_eq!(
                r1.headers()
                    .get(header::CACHE_CONTROL)
                    .and_then(|v| v.to_str().ok()),
                Some("public, max-age=60"),
                "Cache-Control on {uri}"
            );
            let b1 = r1.into_body().collect().await.unwrap().to_bytes();

            // Second call must hit TTL cache rapidly with identical payload
            let t0 = Instant::now();
            let r2 = app
                .clone()
                .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            let elapsed = t0.elapsed();
            assert_eq!(r2.status(), StatusCode::OK, "cached GET {uri}");
            assert_eq!(
                r2.headers()
                    .get(header::CACHE_CONTROL)
                    .and_then(|v| v.to_str().ok()),
                Some("public, max-age=60")
            );
            let b2 = r2.into_body().collect().await.unwrap().to_bytes();
            assert_eq!(b1, b2, "cached payload parity on {uri}");
            cgs_core::perf_accel::budget::check(&format!("cached GET {uri}"), elapsed, Duration::from_millis(50));
        }
    }

    #[tokio::test]
    async fn test_w60_auth_token_downgrades_public_cache_control_to_private() {
        let cache_dir = test_temp::unique_test_dir("w60-auth-private-cc");
        let portals_dir = test_temp::unique_test_dir("w60-auth-portals");
        std::fs::create_dir_all(portals_dir.join("cgm")).unwrap();
        std::fs::write(
            portals_dir.join("cgm").join("app.js"),
            "export const secret = 1;",
        )
        .unwrap();

        let mut state = AppState::new("ui/dist", &cache_dir);
        state.portals_dir = portals_dir;
        state.auth_token = Some("super-secret-w60-token".to_string());
        let app = build_router(state);

        for (uri, expected_cc) in [
            ("/api/ions", "private, max-age=3600"),
            ("/api/toolkits/ppxf/status", "private, max-age=60"),
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri(uri)
                        .header(header::AUTHORIZATION, "Bearer super-secret-w60-token")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK, "authed GET {uri}");
            assert_eq!(
                resp.headers()
                    .get(header::CACHE_CONTROL)
                    .and_then(|v| v.to_str().ok()),
                Some(expected_cc),
                "token-protected {uri} must never emit public Cache-Control"
            );
        }
    }

    #[tokio::test]
    async fn test_auth_token_portals_public_while_api_remains_strictly_gated() {
        let cache_dir = test_temp::unique_test_dir("w111a-auth-portals-cache");
        let portals_dir = test_temp::unique_test_dir("w111a-auth-portals");
        std::fs::create_dir_all(portals_dir.join("unified3d")).unwrap();
        std::fs::write(
            portals_dir.join("unified3d").join("index.html"),
            "<!doctype html><script src=\"/portals/unified3d/app.js\"></script>",
        )
        .unwrap();
        std::fs::write(
            portals_dir.join("unified3d").join("app.js"),
            "console.log('ok');",
        )
        .unwrap();

        let state = AppState::new("ui/dist", &cache_dir)
            .with_portals_dir(portals_dir)
            .with_auth_token("deadbeefcafebabe");
        let app = build_router(state);

        // 1. Static /portals/* assets return 200 without cookie or token so cross-site
        //    macOS WKWebView iframes (tauri://localhost -> http://127.0.0.1:<port>)
        //    can load HTML/CSS/JS/fonts even when ITP drops SameSite=Lax cookies.
        for portal_uri in [
            "/portals/unified3d/index.html",
            "/portals/unified3d/index.html?load_id=1&token=deadbeefcafebabe",
            "/portals/unified3d/app.js",
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri(portal_uri)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                resp.status(),
                StatusCode::OK,
                "{portal_uri} must load without cookies"
            );
        }

        // 2. All /api/* endpoints STILL strictly return 401 without Bearer/cookie/?token=.
        for api_uri in [
            "/api/health",
            "/api/hf-cache?url=https%3A%2F%2Fhuggingface.co%2Fdatasets%2Ftanmay-starslab%2Ftest.bin",
            "/api/local-viz/manifest_v2.json",
        ] {
            let unauthed = app
                .clone()
                .oneshot(Request::builder().uri(api_uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(
                unauthed.status(),
                StatusCode::UNAUTHORIZED,
                "{api_uri} must reject unauthenticated requests with 401"
            );
        }

        // 3. Cookie-free Authorization: Bearer <token> succeeds on /api/health (matching
        //    the portal iframe fetch/XHR Bearer forwarding hook).
        let bearer_ok = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/health")
                    .header(header::AUTHORIZATION, "Bearer deadbeefcafebabe")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bearer_ok.status(), StatusCode::OK);

        // 4. `?token=` on general HTTP `/api/*` routes is rejected with 401 (only WebSocket
        //    routes accept `?token=`; browsers should use `/auth/embed` or `Authorization: Bearer`).
        let query_rejected = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/health?token=deadbeefcafebabe")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(query_rejected.status(), StatusCode::UNAUTHORIZED);

        // 5. Subsequent API call using the `cgs_token` cookie succeeds without `?token=`.
        let cookie_ok = app
            .oneshot(
                Request::builder()
                    .uri("/api/health")
                    .header(header::COOKIE, "cgs_token=deadbeefcafebabe")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(cookie_ok.status(), StatusCode::OK);
    }

    /// Issue #1697: `ws_live_handler` must accept `cgs_token` cookie sessions minted via
    /// `/auth/embed` when `CGS_LIVE_TOKEN` / `with_live_token` is configured alongside
    /// `CGS_AUTH_TOKEN`, while still rejecting wrong or distinct tokens.
    #[tokio::test]
    async fn ws_live_accepts_cgs_token_cookie_from_embed_handoff_and_rejects_mismatch() {
        let tmp_cache = crate::test_temp::unique_test_dir("cgs_ws_live_cookie");
        let state = AppState::new("ui/dist", &tmp_cache)
            .with_auth_token("tok-r6-live")
            .with_live_token("tok-r6-live");
        let app = build_router(state);

        // Mint + redeem an embed ticket to obtain the HttpOnly cgs_token cookie.
        let minted = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/auth/embed-ticket")
                    .header(header::AUTHORIZATION, "Bearer tok-r6-live")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from("{}"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(minted.status(), StatusCode::OK);
        let minted_bytes = axum::body::to_bytes(minted.into_body(), 1024 * 64)
            .await
            .unwrap();
        let minted_json: serde_json::Value = serde_json::from_slice(&minted_bytes).unwrap();
        let ticket = minted_json["ticket"].as_str().expect("ticket").to_string();

        let redeem = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/auth/embed?ticket={ticket}&next=%2F"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(redeem.status(), StatusCode::SEE_OTHER);
        let set_cookie = redeem
            .headers()
            .get(header::SET_COOKIE)
            .and_then(|v| v.to_str().ok())
            .expect("Set-Cookie header")
            .to_string();
        let cookie_pair = set_cookie.split(';').next().unwrap().trim().to_string();
        assert!(
            cookie_pair.starts_with("cgs_token=cgs_embed_"),
            "embed handoff must mint a scoped session cookie, got {cookie_pair}"
        );
        assert!(
            !cookie_pair.contains("tok-r6-live"),
            "embed handoff must never mint raw CGS_AUTH_TOKEN, got {cookie_pair}"
        );

        // WebSocket upgrade request to /ws/live carrying ONLY the scoped embed Cookie
        // must NOT be rejected with 401 when CGS_LIVE_TOKEN matches CGS_AUTH_TOKEN.
        let ws_ok = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/ws/live")
                    .header(header::COOKIE, format!("theme=dark; {cookie_pair}"))
                    .header(header::CONNECTION, "upgrade")
                    .header(header::UPGRADE, "websocket")
                    .header("sec-websocket-version", "13")
                    .header("sec-websocket-key", "dGhlIHNhbXBsZSBub25jZQ==")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_ne!(
            ws_ok.status(),
            StatusCode::UNAUTHORIZED,
            "/ws/live must accept valid cgs_token cookie session"
        );

        // Wrong cookie must still be rejected with 401.
        let ws_bad = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/ws/live")
                    .header(header::COOKIE, "cgs_token=wrong-token")
                    .header(header::CONNECTION, "upgrade")
                    .header(header::UPGRADE, "websocket")
                    .header("sec-websocket-version", "13")
                    .header("sec-websocket-key", "dGhlIHNhbXBsZSBub25jZQ==")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ws_bad.status(), StatusCode::UNAUTHORIZED);

        // Distinct live_token must NOT be bypassed by auth_token cookie.
        let split_state = AppState::new("ui/dist", &tmp_cache)
            .with_auth_token("auth-only-tok")
            .with_live_token("separate-live-tok");
        let split_app = build_router(split_state);
        let ws_split_rejected = split_app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/ws/live")
                    .header(header::COOKIE, "cgs_token=auth-only-tok")
                    .header(header::CONNECTION, "upgrade")
                    .header(header::UPGRADE, "websocket")
                    .header("sec-websocket-version", "13")
                    .header("sec-websocket-key", "dGhlIHNhbXBsZSBub25jZQ==")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ws_split_rejected.status(), StatusCode::UNAUTHORIZED);

        // Distinct live_token MUST succeed on /ws/live via ?token= and Authorization: Bearer
        // without deadlocking against auth_token_middleware.
        let ws_split_query_ok = split_app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/ws/live?token=separate-live-tok")
                    .header(header::CONNECTION, "upgrade")
                    .header(header::UPGRADE, "websocket")
                    .header("sec-websocket-version", "13")
                    .header("sec-websocket-key", "dGhlIHNhbXBsZSBub25jZQ==")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_ne!(
            ws_split_query_ok.status(),
            StatusCode::UNAUTHORIZED,
            "/ws/live?token=separate-live-tok must pass both auth_token_middleware and ws_live_handler"
        );

        let ws_split_bearer_ok = split_app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/ws/live")
                    .header(header::AUTHORIZATION, "Bearer separate-live-tok")
                    .header(header::CONNECTION, "upgrade")
                    .header(header::UPGRADE, "websocket")
                    .header("sec-websocket-version", "13")
                    .header("sec-websocket-key", "dGhlIHNhbXBsZSBub25jZQ==")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_ne!(
            ws_split_bearer_ok.status(),
            StatusCode::UNAUTHORIZED,
            "/ws/live with Bearer separate-live-tok must pass both auth_token_middleware and ws_live_handler"
        );

        // Distinct live_token must still NOT authorize regular /api/* routes.
        let api_with_live_tok = split_app
            .oneshot(
                Request::builder()
                    .uri("/api/health")
                    .header(header::AUTHORIZATION, "Bearer separate-live-tok")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(api_with_live_tok.status(), StatusCode::UNAUTHORIZED);
    }

    #[test]
    fn generate_embed_auth_ticket_returns_unique_64_hex() {
        let t1 = generate_embed_auth_ticket().expect("embed ticket 1");
        let t2 = generate_embed_auth_ticket().expect("embed ticket 2");
        assert_eq!(t1.len(), 64);
        assert_eq!(t2.len(), 64);
        assert!(t1.chars().all(|c| c.is_ascii_hexdigit()));
        assert!(t2.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(t1, t2);
    }

    /// Issue #1697 & #1770: `/auth/embed` behind TRUSTED HTTPS proxies (`X-Forwarded-Proto: https` or
    /// `Forwarded: proto=https` from a configured `CGS_TRUSTED_PROXIES` peer) must emit
    /// `SameSite=None; Secure` with a scoped/expiring session token (never the raw `CGS_AUTH_TOKEN`),
    /// ignore forwarded headers from untrusted peers, and `CorsLayer` must emit
    /// `Access-Control-Allow-Credentials: true` with explicit methods/headers for `CGS_CORS_ORIGINS`.
    #[tokio::test]
    async fn auth_embed_https_cookie_attributes_and_cors_allow_credentials() {
        let tmp_cache = crate::test_temp::unique_test_dir("cgs_https_cookie_cors");
        let state = AppState::new("ui/dist", &tmp_cache)
            .with_auth_token("https-cookie-tok")
            .with_trusted_proxies(parse_trusted_proxies_env("127.0.0.1,10.0.0.0/8"));
        let extra = parse_cors_origins_env("https://jupyter.example.org");
        let app = build_router_with_cors_origins(state, extra);

        let trusted_peer = axum::extract::ConnectInfo(std::net::SocketAddr::from(([10, 0, 0, 5], 44321)));
        let untrusted_peer = axum::extract::ConnectInfo(std::net::SocketAddr::from(([203, 0, 113, 9], 44321)));

        // Helper to mint a fresh embed ticket.
        let mint_ticket = |app: Router| async move {
            let resp = app
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/auth/embed-ticket")
                        .header(header::AUTHORIZATION, "Bearer https-cookie-tok")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from("{}"))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let bytes = axum::body::to_bytes(resp.into_body(), 1024 * 64)
                .await
                .unwrap();
            let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            json["ticket"].as_str().unwrap().to_string()
        };

        // 1. X-Forwarded-Proto: https from TRUSTED proxy -> HttpOnly; SameSite=None; Secure; scoped session
        let t1 = mint_ticket(app.clone()).await;
        let mut req1 = Request::builder()
            .uri(format!("/auth/embed?ticket={t1}&next=%2F"))
            .header("x-forwarded-proto", "https")
            .body(Body::empty())
            .unwrap();
        req1.extensions_mut().insert(trusted_peer);
        let r1 = app.clone().oneshot(req1).await.unwrap();
        assert_eq!(r1.status(), StatusCode::SEE_OTHER);
        let sc1 = r1
            .headers()
            .get(header::SET_COOKIE)
            .and_then(|v| v.to_str().ok())
            .expect("Set-Cookie over trusted X-Forwarded-Proto: https");
        assert!(sc1.contains("cgs_token=cgs_embed_"), "expected scoped embed token, got {sc1}");
        assert!(!sc1.contains("https-cookie-tok"), "must never expose raw CGS_AUTH_TOKEN, got {sc1}");
        assert!(sc1.contains("Max-Age="), "expected expiring Max-Age, got {sc1}");
        assert!(sc1.contains("HttpOnly"), "got {sc1}");
        assert!(sc1.contains("SameSite=None"), "got {sc1}");
        assert!(sc1.contains("Secure"), "got {sc1}");

        // 2. RFC 7239 Forwarded: for=10.0.0.1;proto=https from TRUSTED proxy -> HttpOnly; SameSite=None; Secure
        let t2 = mint_ticket(app.clone()).await;
        let mut req2 = Request::builder()
            .uri(format!("/auth/embed?ticket={t2}&next=%2F"))
            .header(header::FORWARDED, "for=10.0.0.1;proto=https")
            .body(Body::empty())
            .unwrap();
        req2.extensions_mut().insert(trusted_peer);
        let r2 = app.clone().oneshot(req2).await.unwrap();
        assert_eq!(r2.status(), StatusCode::SEE_OTHER);
        let sc2 = r2
            .headers()
            .get(header::SET_COOKIE)
            .and_then(|v| v.to_str().ok())
            .expect("Set-Cookie over trusted Forwarded: proto=https");
        assert!(sc2.contains("SameSite=None"), "got {sc2}");
        assert!(sc2.contains("Secure"), "got {sc2}");

        // 2b. X-Forwarded-Proto: https from UNTRUSTED peer is IGNORED -> SameSite=Lax without Secure
        let t2b = mint_ticket(app.clone()).await;
        let mut req2b = Request::builder()
            .uri(format!("/auth/embed?ticket={t2b}&next=%2F"))
            .header("x-forwarded-proto", "https")
            .body(Body::empty())
            .unwrap();
        req2b.extensions_mut().insert(untrusted_peer);
        let r2b = app.clone().oneshot(req2b).await.unwrap();
        assert_eq!(r2b.status(), StatusCode::SEE_OTHER);
        let sc2b = r2b
            .headers()
            .get(header::SET_COOKIE)
            .and_then(|v| v.to_str().ok())
            .expect("Set-Cookie over untrusted peer");
        assert!(sc2b.contains("SameSite=Lax"), "untrusted X-Forwarded-Proto must be ignored, got {sc2b}");
        assert!(!sc2b.contains("Secure"), "untrusted X-Forwarded-Proto must not set Secure, got {sc2b}");

        // 3. CORS preflight & GET from CGS_CORS_ORIGINS emit Access-Control-Allow-Credentials: true
        let preflight = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("OPTIONS")
                    .uri("/api/health")
                    .header(header::ORIGIN, "https://jupyter.example.org")
                    .header(header::ACCESS_CONTROL_REQUEST_METHOD, "POST")
                    .header(
                        header::ACCESS_CONTROL_REQUEST_HEADERS,
                        "authorization, content-type",
                    )
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            preflight
                .headers()
                .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                .and_then(|v| v.to_str().ok()),
            Some("https://jupyter.example.org")
        );
        assert_eq!(
            preflight
                .headers()
                .get(header::ACCESS_CONTROL_ALLOW_CREDENTIALS)
                .and_then(|v| v.to_str().ok()),
            Some("true")
        );
        let allow_methods = preflight
            .headers()
            .get(header::ACCESS_CONTROL_ALLOW_METHODS)
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default();
        assert!(allow_methods.contains("POST") && allow_methods != "*", "got {allow_methods}");

        let cors_get = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/health")
                    .header(header::ORIGIN, "https://jupyter.example.org")
                    .header(header::COOKIE, "cgs_token=https-cookie-tok")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(cors_get.status(), StatusCode::OK);
        assert_eq!(
            cors_get
                .headers()
                .get(header::ACCESS_CONTROL_ALLOW_CREDENTIALS)
                .and_then(|v| v.to_str().ok()),
            Some("true")
        );

        // 4. Even when the server's raw auth token contains cookie-unsafe characters (`bad;token`),
        //    `/auth/embed` mints a clean, scoped hex session token instead of putting the raw
        //    `CGS_AUTH_TOKEN` into the cookie.
        let unsafe_state = AppState::new("ui/dist", &tmp_cache).with_auth_token("bad;token");
        let unsafe_app = build_router(unsafe_state);
        let t_unsafe = unsafe_app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/auth/embed-ticket")
                    .header(header::AUTHORIZATION, "Bearer bad;token")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from("{}"))
                    .unwrap(),
            )
            .await
            .unwrap();
        let t_unsafe_bytes = axum::body::to_bytes(t_unsafe.into_body(), 1024 * 64)
            .await
            .unwrap();
        let t_unsafe_json: serde_json::Value = serde_json::from_slice(&t_unsafe_bytes).unwrap();
        let ticket_unsafe = t_unsafe_json["ticket"].as_str().unwrap().to_string();
        let r_unsafe = unsafe_app
            .oneshot(
                Request::builder()
                    .uri(format!("/auth/embed?ticket={ticket_unsafe}&next=%2F"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r_unsafe.status(), StatusCode::SEE_OTHER);
        let sc_unsafe = r_unsafe
            .headers()
            .get(header::SET_COOKIE)
            .and_then(|v| v.to_str().ok())
            .expect("Set-Cookie for scoped embed session");
        assert!(sc_unsafe.contains("cgs_token=cgs_embed_"), "got {sc_unsafe}");
        assert!(!sc_unsafe.contains("bad;token"), "got {sc_unsafe}");
        assert!(build_cgs_token_cookie("bad;token", false, false, None).is_none());

        // 5. constant_time_eq correctness across equal, different, shorter, longer, and empty inputs.
        assert!(live_rpc::constant_time_eq(b"secret", b"secret"));
        assert!(!live_rpc::constant_time_eq(b"secreT", b"secret"));
        assert!(!live_rpc::constant_time_eq(b"sec", b"secret"));
        assert!(!live_rpc::constant_time_eq(b"secret-extra", b"secret"));
        assert!(!live_rpc::constant_time_eq(b"", b"secret"));
        assert!(live_rpc::constant_time_eq(b"", b""));
    }

    #[tokio::test]
    async fn embed_auth_ticket_handoff_mints_cookie_is_single_use_and_blocks_open_redirect() {
        let tmp_cache = crate::test_temp::unique_test_dir("cgs_embed_auth_ticket");
        let state = AppState::new("ui/dist", &tmp_cache).with_auth_token("s3cret-embed-tok");
        let app = build_router(state);

        // 1. Unauthenticated POST /api/auth/embed-ticket is rejected with 401
        let unauth = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/auth/embed-ticket")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from("{}"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

        // 2. Authenticated POST /api/auth/embed-ticket returns a 64-hex single-use ticket
        let minted = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/auth/embed-ticket")
                    .header(header::AUTHORIZATION, "Bearer s3cret-embed-tok")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from("{}"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(minted.status(), StatusCode::OK);
        assert_eq!(
            minted
                .headers()
                .get(header::CACHE_CONTROL)
                .and_then(|v| v.to_str().ok()),
            Some("no-store")
        );
        let minted_bytes = axum::body::to_bytes(minted.into_body(), 1024 * 64)
            .await
            .unwrap();
        let minted_json: serde_json::Value = serde_json::from_slice(&minted_bytes).unwrap();
        assert_eq!(minted_json["auth_required"], true);
        let ticket = minted_json["ticket"]
            .as_str()
            .expect("ticket string")
            .to_string();
        assert_eq!(ticket.len(), 64);
        assert!(ticket.bytes().all(|b| b.is_ascii_hexdigit()));

        // 3. Redeeming via GET /auth/embed (without Bearer or Cookie) sets HttpOnly cgs_token
        //    cookie and redirects to the requested relative workbench path.
        let redeem = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!(
                        "/auth/embed?ticket={ticket}&next=%2F%3Fworkspace%3Dspectra%26object%3Dcgm-488530"
                    ))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(redeem.status(), StatusCode::SEE_OTHER);
        assert_eq!(
            redeem
                .headers()
                .get(header::LOCATION)
                .and_then(|v| v.to_str().ok()),
            Some("/?workspace=spectra&object=cgm-488530")
        );
        let set_cookie = redeem
            .headers()
            .get(header::SET_COOKIE)
            .and_then(|v| v.to_str().ok())
            .expect("Set-Cookie header should be minted on embed ticket redeem");
        assert!(
            set_cookie.contains("cgs_token=cgs_embed_"),
            "embed cookie must be a scoped session token, got {set_cookie}"
        );
        assert!(
            !set_cookie.contains("s3cret-embed-tok"),
            "embed cookie must never contain raw CGS_AUTH_TOKEN, got {set_cookie}"
        );
        assert!(set_cookie.contains("Max-Age="));
        assert!(set_cookie.contains("HttpOnly"));
        assert!(set_cookie.contains("SameSite=Lax"));
        let embed_cookie_pair = set_cookie
            .split(';')
            .next()
            .expect("cookie pair")
            .trim()
            .to_string();

        // 4. Replaying the exact same ticket fails with 401 (single-use!)
        let replay = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/auth/embed?ticket={ticket}&next=%2F"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(replay.status(), StatusCode::UNAUTHORIZED);

        // 5. Subsequent normal API call using the minted embed session cookie succeeds
        let health = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/health")
                    .header(header::COOKIE, &embed_cookie_pair)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(health.status(), StatusCode::OK);

        // 5b. Privileged filesystem/cluster/terminal/auth routes reject the embed session cookie with 403
        for privileged in [
            "/api/fs/list",
            "/api/cluster/status",
            "/api/remote/status",
            "/api/terminal/status",
            "/api/notebook/status",
            "/api/backends/status",
            "/api/envs",
            "/api/workers",
        ] {
            let blocked = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri(privileged)
                        .header(header::COOKIE, &embed_cookie_pair)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                blocked.status(),
                StatusCode::FORBIDDEN,
                "embed session must be forbidden on {privileged}"
            );
        }

        // 6. Open-redirect attempts in `next` are sanitized to `/`
        let minted2 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/auth/embed-ticket")
                    .header(header::AUTHORIZATION, "Bearer s3cret-embed-tok")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from("{}"))
                    .unwrap(),
            )
            .await
            .unwrap();
        let minted2_bytes = axum::body::to_bytes(minted2.into_body(), 1024 * 64)
            .await
            .unwrap();
        let minted2_json: serde_json::Value = serde_json::from_slice(&minted2_bytes).unwrap();
        let ticket2 = minted2_json["ticket"].as_str().unwrap();

        let evil_redir = app
            .oneshot(
                Request::builder()
                    .uri(format!(
                        "/auth/embed?ticket={ticket2}&next=https%3A%2F%2Fevil.example.org%2Fphish"
                    ))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(evil_redir.status(), StatusCode::SEE_OTHER);
        assert_eq!(
            evil_redir
                .headers()
                .get(header::LOCATION)
                .and_then(|v| v.to_str().ok()),
            Some("/")
        );
    }

    #[tokio::test]
    async fn docs_portal_serves_html_assets_and_blocks_path_traversal() {
        let tmp_cache = crate::test_temp::unique_test_dir("cgs_docs_portal_cache");
        let state = AppState::new("ui/dist", &tmp_cache);
        let app = build_router(state);

        // 1. GET /docs returns HTTP 200 HTML with <base href="/docs/">
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/docs")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let ct = resp
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        assert!(ct.starts_with("text/html"), "expected text/html, got {ct}");
        let body_bytes = axum::body::to_bytes(resp.into_body(), 1024 * 512)
            .await
            .unwrap();
        let html = String::from_utf8(body_bytes.to_vec()).unwrap();
        assert!(html.contains("HaloSight Documentation"));
        assert!(html.contains("<base href=\"/docs/\">"));

        // 2. GET /docs/styles.css and /docs/docs.js return HTTP 200 with expected MIME types
        let css_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/docs/styles.css")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(css_resp.status(), StatusCode::OK);
        assert!(css_resp
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .starts_with("text/css"));

        let js_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/docs/docs.js")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(js_resp.status(), StatusCode::OK);
        assert!(js_resp
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .starts_with("application/javascript"));

        // 3. Path traversal is strictly blocked
        let trav = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/docs/..%2F..%2FCargo.toml")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert!(
            matches!(
                trav.status(),
                StatusCode::FORBIDDEN | StatusCode::BAD_REQUEST | StatusCode::NOT_FOUND
            ),
            "path traversal must be blocked, got {}",
            trav.status()
        );

        // 4. Symlink escape outside docs_dir is blocked with 403 Forbidden
        #[cfg(unix)]
        {
            let tmp_root = crate::test_temp::unique_test_dir("cgs_docs_symlink_test");
            let docs_dir = tmp_root.join("docs-site");
            std::fs::create_dir_all(&docs_dir).unwrap();
            std::fs::write(docs_dir.join("index.html"), "<html><head></head><body>ok</body></html>").unwrap();
            let secret = tmp_root.join("secret.txt");
            std::fs::write(&secret, "TOP_SECRET_DO_NOT_LEAK").unwrap();
            std::os::unix::fs::symlink(&secret, docs_dir.join("escape.txt")).unwrap();

            let state2 = AppState::new("ui/dist", &tmp_cache).with_docs_dir(&docs_dir);
            let app2 = build_router(state2);
            let esc = app2
                .oneshot(
                    Request::builder()
                        .uri("/docs/escape.txt")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(esc.status(), StatusCode::FORBIDDEN);
        }
    }

    #[test]
    fn non_loopback_unauthenticated_warning_matches_bind_and_token() {
        assert!(non_loopback_unauthenticated_warning("127.0.0.1:8790", None).is_none());
        assert!(non_loopback_unauthenticated_warning("[::1]:8790", None).is_none());
        assert!(non_loopback_unauthenticated_warning("localhost:8790", Some("")).is_none());

        let warn = non_loopback_unauthenticated_warning("0.0.0.0:8790", None)
            .expect("0.0.0.0 without CGS_AUTH_TOKEN must warn");
        assert!(warn.contains("0.0.0.0:8790"));
        assert!(warn.contains("CGS_AUTH_TOKEN"));

        assert!(non_loopback_unauthenticated_warning("[::]:8790", Some("   ")).is_some());
        assert!(non_loopback_unauthenticated_warning("0.0.0.0:8790", Some("secret")).is_none());
    }

    #[test]
    fn write_bound_port_file_writes_atomic_0600_port() {
        let tmp_dir = crate::test_temp::unique_test_dir("cgs_port_file_test");
        let port_file = tmp_dir.join("nested").join("server.port");
        write_bound_port_file(&port_file, 41234).expect("write_bound_port_file succeeds");
        assert_eq!(std::fs::read_to_string(&port_file).unwrap(), "41234\n");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&port_file).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }
    }

    #[test]
    fn fallback_private_temp_cache_dir_is_scoped_and_0700() {
        let dir = fallback_private_temp_cache_dir();
        let name = dir
            .file_name()
            .and_then(|n| n.to_str())
            .expect("fallback dir must have a file name");
        assert_ne!(
            name, "cosmic-gas-studio-cache",
            "fallback dir must not use predictable shared name"
        );
        assert!(
            name.contains(&std::process::id().to_string()),
            "fallback dir should be process-scoped: {name}"
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let meta = std::fs::symlink_metadata(&dir).expect("fallback dir must exist");
            assert!(!meta.file_type().is_symlink());
            assert!(meta.is_dir());
            assert_eq!(meta.permissions().mode() & 0o777, 0o700);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn app_state_without_ui_dir_returns_404_at_root() {
        let tmp_cache = crate::test_temp::unique_test_dir("cgs_without_ui_dir");
        let token = "test-desktop-tok";
        let state = AppState::without_ui_dir(&tmp_cache)
            .with_desktop_launch_token(token);
        assert!(state.ui_dir.is_none());
        let app = build_router(state);

        // Unauthenticated GET / returns 404 Not Found rather than serving any static ui_dir fallback.
        let unauth_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/")
                    .header("host", "127.0.0.1:8790")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(unauth_resp.status(), StatusCode::NOT_FOUND);

        // Authenticated GET / returns 404 Not Found (no static ui_dir mounted).
        let auth_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/")
                    .header("host", "127.0.0.1:8790")
                    .header("authorization", format!("Bearer {token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(auth_resp.status(), StatusCode::NOT_FOUND);

        // /docs and /docs/ still serve the documentation portal on the UI-less embedded server
        // and inject cgs-workbench-available=0 so standalone pop-out windows never link to 404 /.
        for uri in ["/docs", "/docs/"] {
            let docs_resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri(uri)
                        .header("host", "127.0.0.1:8790")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(docs_resp.status(), StatusCode::OK, "GET {uri} must succeed");
            let body = axum::body::to_bytes(docs_resp.into_body(), 1024 * 512)
                .await
                .unwrap();
            let html = String::from_utf8(body.to_vec()).unwrap();
            assert!(
                html.contains(r#"<meta name="cgs-workbench-available" content="0">"#),
                "GET {uri} on UI-less server must mark workbench unavailable"
            );
        }
    }

    #[tokio::test]
    async fn trigger_shutdown_closes_active_ws_live_and_unblocks_graceful_shutdown() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let tmp_cache = crate::test_temp::unique_test_dir("cgs_ws_shutdown");
        let token = "shutdown-test-token";
        let state = AppState::without_ui_dir(&tmp_cache)
            .with_desktop_launch_token(token)
            .with_live_token(token);
        let state_for_shutdown = state.clone();
        let router = build_router(state);

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let (stop_tx, mut stop_rx) = tokio::sync::watch::channel(false);

        let server_task = tokio::spawn(async move {
            axum::serve(
                listener,
                router.into_make_service_with_connect_info::<std::net::SocketAddr>(),
            )
            .with_graceful_shutdown(async move {
                let _ = stop_rx.wait_for(|&stopped| stopped).await;
            })
            .await
            .unwrap();
        });

        let mut ws = tokio::net::TcpStream::connect(addr).await.unwrap();
        let req = format!(
            "GET /ws/live?token={token} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nOrigin: tauri://localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
            addr.port()
        );
        ws.write_all(req.as_bytes()).await.unwrap();
        let mut buf = [0u8; 2048];
        let n = ws.read(&mut buf).await.unwrap();
        let head = String::from_utf8_lossy(&buf[..n]);
        assert!(head.starts_with("HTTP/1.1 101"), "expected 101, got: {head}");

        state_for_shutdown.trigger_shutdown();
        let _ = stop_tx.send(true);
        // Graceful shutdown here has no fallback timeout: unless trigger_shutdown closes the open
        // /ws/live socket it never completes, so the guard only stops a hang (#2776).
        tokio::time::timeout(Duration::from_secs(30), server_task)
            .await
            .expect("graceful shutdown must complete with open /ws/live socket")
            .unwrap();
        drop(ws);
    }

    #[test]
    fn r11_trusted_proxy_and_is_request_https_fail_closed() {
        let mut hdrs = HeaderMap::new();
        hdrs.insert("x-forwarded-proto", HeaderValue::from_static("https"));
        let peer_private: std::net::IpAddr = "10.1.2.3".parse().unwrap();
        let peer_public: std::net::IpAddr = "203.0.113.5".parse().unwrap();
        let peer_v4_mapped_v6: std::net::IpAddr = "::ffff:10.1.2.3".parse().unwrap();

        // Empty trusted proxies -> X-Forwarded-Proto is ignored.
        assert!(!is_request_https(&hdrs, Some("http"), Some(peer_private), &[]));
        assert!(!is_request_https(&hdrs, None, None, &[]));
        // Direct HTTPS URI scheme is always trusted.
        assert!(is_request_https(&HeaderMap::new(), Some("https"), None, &[]));

        let trusted = parse_trusted_proxies_env("10.0.0.0/8, ::1");
        assert!(is_request_https(&hdrs, Some("http"), Some(peer_private), &trusted));
        assert!(is_request_https(&hdrs, Some("http"), Some(peer_v4_mapped_v6), &trusted));
        assert!(!is_request_https(&hdrs, Some("http"), Some(peer_public), &trusted));
        assert!(!is_request_https(&hdrs, Some("http"), None, &trusted));

        let mut fwd_hdrs = HeaderMap::new();
        fwd_hdrs.insert(header::FORWARDED, HeaderValue::from_static("for=1.2.3.4;proto=https"));
        assert!(is_request_https(&fwd_hdrs, None, Some(peer_private), &trusted));
        assert!(!is_request_https(&fwd_hdrs, None, Some(peer_public), &trusted));
    }

    #[test]
    fn r11_validate_non_loopback_auth_fails_closed_by_default() {
        assert!(validate_non_loopback_auth("127.0.0.1:8790", None, false).unwrap().is_none());
        assert!(validate_non_loopback_auth("[::1]:8790", None, false).unwrap().is_none());
        assert!(validate_non_loopback_auth("[0:0:0:0:0:0:0:1]:8790", None, false)
            .unwrap()
            .is_none());
        assert!(validate_non_loopback_auth("0.0.0.0:8790", Some("secret"), false)
            .unwrap()
            .is_none());

        let err = validate_non_loopback_auth("0.0.0.0:8790", None, false)
            .expect_err("non-loopback without CGS_AUTH_TOKEN must fail closed");
        assert!(err.contains("0.0.0.0:8790"));
        assert!(err.contains("CGS_AUTH_TOKEN"));
        assert!(err.contains("CGS_ALLOW_UNAUTHENTICATED_REMOTE=1"));

        assert!(validate_non_loopback_auth("[::]:8790", Some("  "), false).is_err());

        // Explicit opt-in yields a warning instead of an error.
        let warn = validate_non_loopback_auth("0.0.0.0:8790", None, true)
            .expect("explicit opt-in must succeed")
            .expect("explicit opt-in must still emit warning");
        assert!(warn.contains("CGS_AUTH_TOKEN"));
    }

    #[tokio::test]
    async fn r11_toolkit_engine_used_middleware_bounds_response_buffering() {
        use axum::response::IntoResponse;

        // Under cap -> splices engine_used cleanly.
        let small = (
            StatusCode::OK,
            [(header::CONTENT_TYPE, "application/json")],
            r#"{"ok":true}"#,
        )
            .into_response();
        let spliced = apply_toolkit_engine_used_with_limit(small, 64).await;
        assert_eq!(spliced.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(spliced.into_body(), 1024).await.unwrap();
        let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(json["engine_used"], TOOLKIT_ENGINE_USED_BUILTIN);
        assert_eq!(json["ok"], true);

        // Over cap with Content-Length header -> rejected immediately with 500 JSON.
        let big_payload = format!(r#"{{"pad":"{}"}}"#, "x".repeat(200));
        let mut over_cl = (
            StatusCode::OK,
            [(header::CONTENT_TYPE, "application/json")],
            big_payload.clone(),
        )
            .into_response();
        over_cl.headers_mut().insert(
            header::CONTENT_LENGTH,
            HeaderValue::from_str(&big_payload.len().to_string()).unwrap(),
        );
        let rej_cl = apply_toolkit_engine_used_with_limit(over_cl, 64).await;
        assert_eq!(rej_cl.status(), StatusCode::INTERNAL_SERVER_ERROR);

        // Over cap without Content-Length header (chunked/streamed) -> bounded by to_bytes -> 500 JSON.
        let mut over_no_cl = (
            StatusCode::OK,
            [(header::CONTENT_TYPE, "application/json")],
            big_payload,
        )
            .into_response();
        over_no_cl.headers_mut().remove(header::CONTENT_LENGTH);
        let rej_no_cl = apply_toolkit_engine_used_with_limit(over_no_cl, 64).await;
        assert_eq!(rej_no_cl.status(), StatusCode::INTERNAL_SERVER_ERROR);
    }

    #[tokio::test]
    async fn r11_request_timeout_middleware_returns_408_on_slow_handler() {
        let tmp_cache = crate::test_temp::unique_test_dir("cgs_r11_timeout");
        let state = AppState::new("ui/dist", &tmp_cache)
            .with_http_request_timeout(Some(Duration::from_millis(40)));
        let slow_router = Router::new()
            .route(
                "/api/slow-test",
                get(|| async {
                    tokio::time::sleep(Duration::from_millis(250)).await;
                    "ok"
                }),
            )
            .layer(axum::middleware::from_fn_with_state(
                state,
                request_timeout_middleware,
            ));

        let resp = slow_router
            .oneshot(
                Request::builder()
                    .uri("/api/slow-test")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::REQUEST_TIMEOUT);
        let body = axum::body::to_bytes(resp.into_body(), 4096).await.unwrap();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert!(json["error"].as_str().unwrap_or("").contains("timed out"));
    }

    #[tokio::test]
    async fn r31_request_timeout_middleware_exempts_movie_finish_and_mp4() {
        let tmp_cache = crate::test_temp::unique_test_dir("cgs_r31_movie_timeout");
        let state = AppState::new("ui/dist", &tmp_cache)
            .with_http_request_timeout(Some(Duration::from_millis(30)));
        let router = Router::new()
            .route(
                "/api/movie/finish",
                axum::routing::post(|| async {
                    tokio::time::sleep(Duration::from_millis(90)).await;
                    "finished"
                }),
            )
            .route(
                "/api/movie/mp4",
                get(|| async {
                    tokio::time::sleep(Duration::from_millis(90)).await;
                    "mp4-bytes"
                }),
            )
            .layer(axum::middleware::from_fn_with_state(
                state,
                request_timeout_middleware,
            ));

        let finish_resp = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/movie/finish")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(finish_resp.status(), StatusCode::OK);

        let mp4_resp = router
            .oneshot(
                Request::builder()
                    .uri("/api/movie/mp4?job=testjob12")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(mp4_resp.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn r11_expired_embed_session_cookie_is_rejected_with_401() {
        let tmp_cache = crate::test_temp::unique_test_dir("cgs_r11_expired_embed");
        let state = AppState::new("ui/dist", &tmp_cache).with_auth_token("root-tok");
        {
            let mut guard = state.embed_sessions.lock().unwrap();
            guard.insert(
                "cgs_embed_expired_session_test".to_string(),
                Instant::now() - Duration::from_secs(5),
            );
        }
        let app = build_router(state);
        let resp = app
            .oneshot(
                Request::builder()
                    .uri("/api/health")
                    .header(header::COOKIE, "cgs_token=cgs_embed_expired_session_test")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn r33_derived_cache_key_separates_subvolume_crops_and_multishard_updates() {
        let tmp_dir = crate::test_temp::TestTempDir::new("cgs_r33_derived_crops");
        let cache_root = tmp_dir.path().join("cache");
        let snap_file = tmp_dir.path().join("same_snapshot.hdf5");
        std::fs::write(&snap_file, b"FAKE_HDF5_CONTENT_FOR_DERIVED_CACHE_TEST").unwrap();

        let state = AppState::new("ui/dist", &cache_root);
        let app = build_router(state.clone());

        // Crop A: center [0,0,0], box 400 kpc, dense core
        let mut snap_a = GasSnapshot::load_preset("cgm", Some(1200)).unwrap();
        snap_a.meta.center_kpc = [0.0, 0.0, 0.0];
        snap_a.meta.box_size_kpc = 400.0;
        state.load_snapshot_blocking(snap_a, snap_file.to_string_lossy().into_owned());

        let radial_body = serde_json::json!({ "n_bins": 12 }).to_string();
        let req_radial = |body: &str| {
            Request::builder()
                .method("POST")
                .uri("/api/analysis/radial-profiles")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.to_string()))
                .unwrap()
        };

        let r_a1 = app.clone().oneshot(req_radial(&radial_body)).await.unwrap();
        assert_eq!(r_a1.status(), StatusCode::OK);
        assert_eq!(r_a1.headers().get("x-cgs-derived-cache").unwrap(), "MISS");
        let body_a1 = axum::body::to_bytes(r_a1.into_body(), 1024 * 1024)
            .await
            .unwrap();

        // Same crop again -> HIT
        let r_a2 = app.clone().oneshot(req_radial(&radial_body)).await.unwrap();
        assert_eq!(r_a2.status(), StatusCode::OK);
        assert_eq!(r_a2.headers().get("x-cgs-derived-cache").unwrap(), "HIT");

        // Also populate local-viz derived cache for Crop A
        let lv_a = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/local-viz/gas/L0/nH.u8.gz?n=16")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(lv_a.status(), StatusCode::OK);
        assert_eq!(lv_a.headers().get("x-cgs-cache").unwrap(), "MISS");
        let lv_a_bytes = axum::body::to_bytes(lv_a.into_body(), 1024 * 1024)
            .await
            .unwrap();

        // Crop B: SAME file path, EQUAL box_size_kpc & cell count, different center_kpc & distinct spatial/density structure
        let mut snap_b = GasSnapshot::load_preset("cgm", Some(1200)).unwrap();
        snap_b.meta.center_kpc = [250.0, -120.0, 80.0];
        snap_b.meta.box_size_kpc = 400.0;
        for (i, nh) in snap_b.nh_cm3.iter_mut().enumerate() {
            if i % 2 == 0 {
                *nh *= 25.0;
            }
        }
        for x in &mut snap_b.x_kpc {
            *x = -*x;
        }
        state.load_snapshot_blocking(snap_b, snap_file.to_string_lossy().into_owned());

        // Radial profiles MUST MISS and produce distinct output (not Crop A's cached profile!)
        let r_b = app.clone().oneshot(req_radial(&radial_body)).await.unwrap();
        assert_eq!(r_b.status(), StatusCode::OK);
        assert_eq!(
            r_b.headers().get("x-cgs-derived-cache").unwrap(),
            "MISS",
            "re-opening same file at a different center_kpc must not hit Crop A's derived cache"
        );
        let body_b = axum::body::to_bytes(r_b.into_body(), 1024 * 1024)
            .await
            .unwrap();
        assert_ne!(body_a1, body_b);

        // Local-viz MUST MISS (not DISK-HIT Crop A) and return distinct cube bytes
        let lv_b = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/local-viz/gas/L0/nH.u8.gz?n=16")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(lv_b.status(), StatusCode::OK);
        assert_eq!(
            lv_b.headers().get("x-cgs-cache").unwrap(),
            "MISS",
            "local-viz must not DISK-HIT Crop A for a different center_kpc crop"
        );
        let lv_b_bytes = axum::body::to_bytes(lv_b.into_body(), 1024 * 1024)
            .await
            .unwrap();
        assert_ne!(lv_a_bytes, lv_b_bytes);

        // Multi-shard snapdir invalidation: modifying shard 1 must invalidate keys built from both
        // the `snapdir_000` directory path AND the `snap_000.0.hdf5` shard-0 path.
        let snapdir = tmp_dir.path().join("snapdir_000");
        std::fs::create_dir_all(&snapdir).unwrap();
        let shard0 = snapdir.join("snap_000.0.hdf5");
        let shard1 = snapdir.join("snap_000.1.hdf5");
        std::fs::write(&shard0, b"SHARD_ZERO_V1").unwrap();
        std::fs::write(&shard1, b"SHARD_ONE__V1").unwrap();

        let snap_multi = GasSnapshot::load_preset("cgm", Some(256)).unwrap();
        let idx_multi = SpatialIndex::build(&snap_multi);
        let loaded_dir = LoadedSnapshot {
            snapshot: snap_multi.clone(),
            index: SpatialIndex::build(&snap_multi),
            source: snapdir.to_string_lossy().into_owned(),
            version: 1,
        };
        let loaded_s0 = LoadedSnapshot {
            snapshot: snap_multi,
            index: idx_multi,
            source: shard0.to_string_lossy().into_owned(),
            version: 1,
        };

        let key_dir_before = AppState::derived_cache_key_for_snapshot(&loaded_dir, "q=test");
        let key_s0_before = AppState::derived_cache_key_for_snapshot(&loaded_s0, "q=test");
        // Ion cubes and profiles on disk belong to one interpolation rule of the ion tables.
        let rule = format!("|ion_rule={}", cgs_core::ionization::ION_INTERPOLATION_RULE);
        assert!(key_dir_before.query_params.ends_with(&rule), "{}", key_dir_before.query_params);

        // Mutate shard 1 in-place (same byte length, bumped mtime)
        std::fs::write(&shard1, b"SHARD_ONE__V2").unwrap();
        let bumped = std::time::SystemTime::now() + Duration::from_secs(10);
        std::fs::OpenOptions::new()
            .write(true)
            .open(&shard1)
            .unwrap()
            .set_modified(bumped)
            .unwrap();

        let key_dir_after = AppState::derived_cache_key_for_snapshot(&loaded_dir, "q=test");
        let key_s0_after = AppState::derived_cache_key_for_snapshot(&loaded_s0, "q=test");
        assert_ne!(
            key_dir_before.digest_hex(),
            key_dir_after.digest_hex(),
            "snapdir derived key must invalidate when shard 1 changes"
        );
        assert_ne!(
            key_s0_before.digest_hex(),
            key_s0_after.digest_hex(),
            "shard-0 derived key must invalidate when sibling shard 1 changes"
        );
    }

    #[tokio::test]
    async fn r33_cache_clear_quota_isolation_and_perf_telemetry_buckets() {
        let tmp_dir = crate::test_temp::TestTempDir::new("cgs_r33_cache_coord");
        let cache_root = tmp_dir.path().join("cache");
        let mut state = AppState::new("ui/dist", &cache_root);
        // Set explicit custom budgets to verify telemetry does not hardcode defaults
        state.cache = Arc::new(DiskCache::new(&cache_root).with_max_bytes(128 * 1024 * 1024));
        state.derived_cache = Arc::new(DerivedDiskCache::new(&cache_root).with_max_mb(64));
        state.snap_cache = Some(Arc::new(
            DerivedDiskCache::in_dir(cache_root.join("snapcache")).with_max_mb(256),
        ));

        // Populate all three caches
        let hf_file = cache_root.join("hf/test/a.bin");
        state.cache.write_path_atomic(&hf_file, &[1u8; 2048]).unwrap();
        let dk = DerivedCacheKey::from_parts("snap.h5", 10, 1, "derived-1");
        state.derived_cache.put(&dk, &[2u8; 2048]).unwrap();
        let sk = DerivedCacheKey::from_parts("snap.h5", 10, 1, "snap-1");
        state
            .snap_cache
            .as_ref()
            .unwrap()
            .put(&sk, &[3u8; 2048])
            .unwrap();

        // 1. Unrelated DiskCache::prune_now with small quota must NOT truncate derived/ or snapcache/
        state.cache.set_max_bytes(512);
        let rep = state.cache.prune_now();
        assert_eq!(rep.lru_removed, 1);
        assert!(!hf_file.exists());
        assert!(
            state.derived_cache.get(&dk).is_some(),
            "DiskCache::prune_now must not delete derived_cache entries"
        );
        assert!(
            state.snap_cache.as_ref().unwrap().get(&sk).is_some(),
            "DiskCache::prune_now must not delete snap_cache entries"
        );

        // Restore a clean quota for telemetry assertion
        state.cache.set_max_bytes(128 * 1024 * 1024);
        let app = build_router(state.clone());

        // 2. /api/perf/telemetry reports actual max_mb for all three disk caches + evictions
        let perf_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/perf/telemetry")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(perf_resp.status(), StatusCode::OK);
        let perf_bytes = axum::body::to_bytes(perf_resp.into_body(), 1024 * 1024)
            .await
            .unwrap();
        let perf_json: serde_json::Value = serde_json::from_slice(&perf_bytes).unwrap();
        let caches = perf_json["caches"].as_array().unwrap();
        let derived_bucket = caches
            .iter()
            .find(|b| b["name"] == "Derived Disk LRU")
            .expect("Derived Disk LRU bucket");
        assert_eq!(derived_bucket["max_mb"].as_f64(), Some(64.0));
        let atlas_bucket = caches
            .iter()
            .find(|b| b["name"] == "Atlas SSD Proxy Cache")
            .expect("Atlas SSD Proxy Cache bucket");
        assert_eq!(atlas_bucket["max_mb"].as_f64(), Some(128.0));
        assert!(
            atlas_bucket["evictions"].as_u64().unwrap_or(0) >= 1,
            "Atlas SSD Proxy Cache must report non-zero evictions after prune_now"
        );
        let snap_bucket = caches
            .iter()
            .find(|b| b["name"] == "HDF5 Bridge Snapshot Cache")
            .expect("HDF5 Bridge Snapshot Cache bucket");
        assert_eq!(snap_bucket["max_mb"].as_f64(), Some(256.0));
        assert_eq!(snap_bucket["entries"].as_u64(), Some(1));

        // 3. POST /api/cache/clear clears derived_cache (and its lru_lock) + snap_cache cleanly
        state.cache.write_path_atomic(&hf_file, &[1u8; 2048]).unwrap();
        let clear_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/cache/clear")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(clear_resp.status(), StatusCode::OK);
        let clear_bytes = axum::body::to_bytes(clear_resp.into_body(), 65536)
            .await
            .unwrap();
        let clear_json: serde_json::Value = serde_json::from_slice(&clear_bytes).unwrap();
        assert_eq!(clear_json["cleared_files"].as_u64(), Some(3));
        assert_eq!(state.derived_cache.stats().entry_count, 0);
        assert_eq!(
            state.derived_cache.lru_len(),
            0,
            "POST /api/cache/clear must clear derived_cache.lru_lock"
        );
        assert_eq!(state.snap_cache.as_ref().unwrap().stats().entry_count, 0);
        assert_eq!(
            state.snap_cache.as_ref().unwrap().lru_len(),
            0,
            "POST /api/cache/clear must clear snap_cache.lru_lock"
        );
    }

    #[tokio::test]
    async fn root_query_token_handoff_sets_cookie_and_docker_remote_bind_cors_flow() {
        let tmp_cache = crate::test_temp::unique_test_dir("cgs_r32_token_handoff");
        let ui_dir = tmp_cache.join("ui");
        std::fs::create_dir_all(&ui_dir).unwrap();
        std::fs::write(ui_dir.join("index.html"), "<!doctype html><html></html>").unwrap();

        let token = "hpc-session-tok-42";

        // 1. Non-loopback bind (0.0.0.0:8790) WITHOUT CGS_CORS_ALLOW_LOCALHOST or CGS_CORS_ORIGINS:
        //    - GET /?token=<valid> still exchanges into an HttpOnly cookie + 303 redirect to /.
        //    - GET /?workspace=spectra&token=<valid> preserves non-token query parameters.
        //    - Wrong token on GET /?token=wrong returns 401 without Set-Cookie.
        //    - Browser POST from Origin: http://127.0.0.1:8790 is rejected with 403.
        let mut state_no_cors = AppState::new(&ui_dir, &tmp_cache).with_auth_token(token);
        state_no_cors.notebook.set_bind_addr("0.0.0.0:8790");
        state_no_cors.trusted_proxies = Arc::new(parse_trusted_proxies_env("127.0.0.1"));
        let app_no_cors = build_router(state_no_cors);

        let handoff = app_no_cors
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/?token={token}"))
                    .header(header::HOST, "127.0.0.1:8790")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(handoff.status(), StatusCode::SEE_OTHER);
        assert_eq!(
            handoff
                .headers()
                .get(header::LOCATION)
                .and_then(|v| v.to_str().ok()),
            Some("/")
        );
        assert_eq!(
            handoff
                .headers()
                .get(header::CACHE_CONTROL)
                .and_then(|v| v.to_str().ok()),
            Some("no-store")
        );
        assert_eq!(
            handoff
                .headers()
                .get(header::REFERRER_POLICY)
                .and_then(|v| v.to_str().ok()),
            Some("no-referrer")
        );
        let set_cookie = handoff
            .headers()
            .get(header::SET_COOKIE)
            .and_then(|v| v.to_str().ok())
            .expect("GET /?token=<valid> must set cgs_token cookie");
        assert!(set_cookie.starts_with(&format!("cgs_token={token};")));
        assert!(set_cookie.contains("HttpOnly"));
        assert!(set_cookie.contains("SameSite=Lax"));
        assert!(!set_cookie.contains("Secure"));

        // Preserves extra query parameters when stripping token
        let handoff_with_extra = app_no_cors
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/?workspace=spectra&token={token}"))
                    .header(header::HOST, "127.0.0.1:8790")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(handoff_with_extra.status(), StatusCode::SEE_OTHER);
        assert_eq!(
            handoff_with_extra
                .headers()
                .get(header::LOCATION)
                .and_then(|v| v.to_str().ok()),
            Some("/?workspace=spectra")
        );

        // Over trusted HTTPS reverse proxy, cookie carries Secure
        let mut https_req = Request::builder()
            .uri(format!("/?token={token}"))
            .header(header::HOST, "halosight.example.org")
            .header("x-forwarded-proto", "https")
            .body(Body::empty())
            .unwrap();
        https_req
            .extensions_mut()
            .insert(axum::extract::ConnectInfo(std::net::SocketAddr::from((
                [127, 0, 0, 1],
                54321,
            ))));
        let https_handoff = app_no_cors.clone().oneshot(https_req).await.unwrap();
        assert_eq!(https_handoff.status(), StatusCode::SEE_OTHER);
        let https_cookie = https_handoff
            .headers()
            .get(header::SET_COOKIE)
            .and_then(|v| v.to_str().ok())
            .unwrap();
        assert!(https_cookie.contains("; Secure"));

        // Wrong token on GET /?token=wrong must return 401 without Set-Cookie
        let wrong = app_no_cors
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/?token=wrong-token")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(wrong.status(), StatusCode::UNAUTHORIZED);
        assert!(wrong.headers().get(header::SET_COOKIE).is_none());

        // /api/* still strictly rejects ?token=
        let api_qtok = app_no_cors
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/health?token={token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(api_qtok.status(), StatusCode::UNAUTHORIZED);

        // Browser POST from http://127.0.0.1:8790 against 0.0.0.0:8790 without CORS opt-in -> 403
        let post_blocked = app_no_cors
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/cache/clear")
                    .header(header::HOST, "127.0.0.1:8790")
                    .header(header::ORIGIN, "http://127.0.0.1:8790")
                    .header(header::COOKIE, format!("cgs_token={token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(post_blocked.status(), StatusCode::FORBIDDEN);

        // 2. With CGS_CORS_ALLOW_LOCALHOST=1 on 0.0.0.0:8790, cookie-authed POST succeeds
        let state_allow_local = AppState::new(&ui_dir, &tmp_cache)
            .with_auth_token(token)
            .with_allow_localhost_cors_remote(true);
        state_allow_local.notebook.set_bind_addr("0.0.0.0:8790");
        let app_allow_local = build_router(state_allow_local);
        let post_ok_local = app_allow_local
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/cache/clear")
                    .header(header::HOST, "127.0.0.1:8790")
                    .header(header::ORIGIN, "http://127.0.0.1:8790")
                    .header(header::COOKIE, format!("cgs_token={token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(post_ok_local.status(), StatusCode::OK);

        // 3. With explicit CGS_CORS_ORIGINS on 0.0.0.0:8790, cookie-authed POST succeeds
        let state_explicit_cors = AppState::new(&ui_dir, &tmp_cache).with_auth_token(token);
        state_explicit_cors.notebook.set_bind_addr("0.0.0.0:8790");
        let app_explicit_cors = build_router_with_cors_origins(
            state_explicit_cors,
            parse_cors_origins_env("http://127.0.0.1:8790"),
        );
        let post_ok_explicit = app_explicit_cors
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/cache/clear")
                    .header(header::HOST, "127.0.0.1:8790")
                    .header(header::ORIGIN, "http://127.0.0.1:8790")
                    .header(header::COOKIE, format!("cgs_token={token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(post_ok_explicit.status(), StatusCode::OK);

        let _ = std::fs::remove_dir_all(&tmp_cache);
    }

    #[test]
    fn auth_cookie_parsing_handles_multiple_headers_whitespace_empty_and_malformed_pairs() {
        // Basic, surrounding whitespace, empty segments, malformed valueless pairs, duplicate cookies, and `=` inside value.
        let mut h = axum::http::HeaderMap::new();
        h.append(
            header::COOKIE,
            HeaderValue::from_static("flag; =noval; ; theme=dark; cgs_token= ; cgs_token=bad"),
        );
        h.append(
            header::COOKIE,
            HeaderValue::from_bytes(b"\xff\xfeinvalid").unwrap(),
        );
        h.append(
            header::COOKIE,
            HeaderValue::from_static("  CGS_TOKEN=wrong; my_cgs_token=wrong; cgs_token_x=wrong; cgs_token =wrong; cgs_token=  tok=with==eq  ; lang=en "),
        );

        let vals: Vec<&str> = live_rpc::cgs_token_cookie_values(&h).collect();
        assert_eq!(vals, vec!["bad", "tok=with==eq"]);
        assert!(live_rpc::has_matching_cgs_token_cookie(&h, "tok=with==eq"));
        assert!(!live_rpc::has_matching_cgs_token_cookie(&h, "wrong"));
        assert!(!live_rpc::has_matching_cgs_token_cookie(&h, "tok=with"));

        // Quoted value must not match unquoted secret.
        let mut quoted = axum::http::HeaderMap::new();
        quoted.insert(header::COOKIE, HeaderValue::from_static("cgs_token=\"secret\""));
        assert!(!live_rpc::has_matching_cgs_token_cookie(&quoted, "secret"));

        // Empty/whitespace-only cgs_token and bare cgs_token must be ignored.
        let mut empty = axum::http::HeaderMap::new();
        empty.insert(header::COOKIE, HeaderValue::from_static("cgs_token; cgs_token=; cgs_token=   "));
        assert_eq!(live_rpc::cgs_token_cookie_values(&empty).count(), 0);

        // Embed session cookie verification shares the same parser and rejects expired/mismatched cookies.
        let tmp = crate::test_temp::TestTempDir::new("cgs_r5_embed_cookie_parse");
        let state = AppState::new("ui/dist", tmp.path()).with_auth_token("root-secret");
        {
            let mut guard = state.embed_sessions.lock().unwrap();
            guard.insert(
                "cgs_embed_active_tok".to_string(),
                Instant::now() + Duration::from_secs(60),
            );
            guard.insert(
                "cgs_embed_stale_tok".to_string(),
                Instant::now() - Duration::from_secs(1),
            );
        }
        let mut embed_h = axum::http::HeaderMap::new();
        embed_h.append(
            header::COOKIE,
            HeaderValue::from_static("cgs_token=cgs_embed_stale_tok; cgs_token=not-real"),
        );
        assert!(!state.verify_embed_session_cookie(&embed_h));
        embed_h.append(
            header::COOKIE,
            HeaderValue::from_static("a=1; cgs_token=cgs_embed_active_tok"),
        );
        assert!(state.verify_embed_session_cookie(&embed_h));
    }

    #[test]
    fn auth_bearer_scheme_and_constant_time_eq_hygiene() {
        assert!(live_rpc::constant_time_eq(b"", b""));
        assert!(live_rpc::constant_time_eq(b"tok-1234", b"tok-1234"));
        assert!(!live_rpc::constant_time_eq(b"tok-1235", b"tok-1234"));
        assert!(!live_rpc::constant_time_eq(b"tok-123", b"tok-1234"));
        assert!(!live_rpc::constant_time_eq(b"tok-12345", b"tok-1234"));
        assert!(!live_rpc::constant_time_eq(b"", b"tok-1234"));
        assert!(!live_rpc::constant_time_eq(b"tok-1234", b""));
        let long_a = vec![b'a'; 1024];
        let mut long_b = long_a.clone();
        long_b[1023] = b'b';
        assert!(!live_rpc::constant_time_eq(&long_a, &long_b));

        // RFC 9110 case-insensitive Bearer scheme with SP/HTAB and strict rejection of malformed schemes.
        for ok_header in [
            "Bearer s3cret",
            "bearer s3cret",
            "BEARER s3cret",
            "BeArEr\t  s3cret  ",
        ] {
            let mut h = axum::http::HeaderMap::new();
            h.insert(header::AUTHORIZATION, HeaderValue::from_static(ok_header));
            assert!(
                live_rpc::verify_live_token(Some("s3cret"), None, &h),
                "expected valid Bearer header: {ok_header:?}"
            );
        }
        for bad_header in [
            "Bearer",
            "Bearer   ",
            "Bearer_x s3cret",
            "Basic s3cret",
            "Token s3cret",
            "Bearer s3creT",
            "Bearer s3cret extra",
        ] {
            let mut h = axum::http::HeaderMap::new();
            h.insert(header::AUTHORIZATION, HeaderValue::from_static(bad_header));
            assert!(
                !live_rpc::verify_live_token(Some("s3cret"), None, &h),
                "expected rejected Authorization header: {bad_header:?}"
            );
        }
    }

    #[tokio::test]
    async fn auth_tokens_never_echoed_in_errors_and_sensitive_headers_set() {
        let tmp = crate::test_temp::TestTempDir::new("cgs_r5_auth_no_echo");
        let ui_dir = tmp.path().join("ui");
        std::fs::create_dir_all(&ui_dir).unwrap();
        std::fs::write(ui_dir.join("index.html"), "<!doctype html><html></html>").unwrap();
        let state = AppState::new(&ui_dir, tmp.path()).with_auth_token("real-root-token-xyz");
        let app = build_router(state);

        let sentinel = "SENTINEL_SECRET_987654";
        let checks = [
            Request::builder()
                .uri(format!("/?token={sentinel}"))
                .body(Body::empty())
                .unwrap(),
            Request::builder()
                .uri(format!("/api/health?token={sentinel}"))
                .body(Body::empty())
                .unwrap(),
            Request::builder()
                .uri("/api/health")
                .header(header::AUTHORIZATION, format!("Bearer {sentinel}"))
                .body(Body::empty())
                .unwrap(),
            Request::builder()
                .uri("/api/health")
                .header(header::COOKIE, format!("cgs_token={sentinel}"))
                .body(Body::empty())
                .unwrap(),
        ];

        for req in checks {
            let uri = req.uri().to_string();
            let resp = app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::UNAUTHORIZED, "{uri}");
            assert_eq!(
                resp.headers()
                    .get(header::CACHE_CONTROL)
                    .and_then(|v| v.to_str().ok()),
                Some("no-store"),
                "missing Cache-Control: no-store on {uri}"
            );
            assert_eq!(
                resp.headers()
                    .get(header::REFERRER_POLICY)
                    .and_then(|v| v.to_str().ok()),
                Some("no-referrer"),
                "missing Referrer-Policy: no-referrer on {uri}"
            );
            assert!(resp.headers().get(header::SET_COOKIE).is_none(), "{uri}");
            let body = axum::body::to_bytes(resp.into_body(), 64 * 1024)
                .await
                .unwrap();
            let text = String::from_utf8_lossy(&body);
            assert!(
                !text.contains(sentinel) && !text.contains("real-root-token-xyz"),
                "error response leaked token on {uri}: {text}"
            );
        }

        // Redirect strips both `token` and mixed-case `TOKEN` query params.
        let handoff = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/?token=real-root-token-xyz&TOKEN=leakme&workspace=spectra")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(handoff.status(), StatusCode::SEE_OTHER);
        assert_eq!(
            handoff
                .headers()
                .get(header::LOCATION)
                .and_then(|v| v.to_str().ok()),
            Some("/?workspace=spectra")
        );

        // Cookie-unsafe auth token on GET /?token=... returns 400 with no-store/no-referrer and no token echo.
        let unsafe_tok = "bad\"token\\xyz";
        let unsafe_state = AppState::new(&ui_dir, tmp.path()).with_auth_token(unsafe_tok);
        let unsafe_app = build_router(unsafe_state);
        let bad_cookie_resp = unsafe_app
            .oneshot(
                Request::builder()
                    .uri("/?token=bad%22token%5Cxyz")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_cookie_resp.status(), StatusCode::BAD_REQUEST);
        assert_eq!(
            bad_cookie_resp
                .headers()
                .get(header::CACHE_CONTROL)
                .and_then(|v| v.to_str().ok()),
            Some("no-store")
        );
        assert_eq!(
            bad_cookie_resp
                .headers()
                .get(header::REFERRER_POLICY)
                .and_then(|v| v.to_str().ok()),
            Some("no-referrer")
        );
        let body = axum::body::to_bytes(bad_cookie_resp.into_body(), 64 * 1024)
            .await
            .unwrap();
        let text = String::from_utf8_lossy(&body);
        assert!(!text.contains(unsafe_tok) && !text.contains("bad%22token"));
    }

    #[test]
    fn auth_cookie_attributes_reject_rfc6265_delimiters_and_contradictory_proxy_headers() {
        for bad in [
            "",
            "has space",
            "has;semi",
            "has,comma",
            "has\"quote",
            "has\\slash",
            "has\x01ctrl",
            "has\x7fdel",
            "nonascii-\u{00e9}",
        ] {
            assert!(
                build_cgs_token_cookie(bad, true, true, Some(60)).is_none(),
                "expected cookie rejection for {bad:?}"
            );
        }

        let sc_https_embed = build_cgs_token_cookie("cgs_embed_abc123", true, true, Some(3600))
            .unwrap()
            .to_str()
            .unwrap()
            .to_string();
        assert_eq!(
            sc_https_embed,
            "cgs_token=cgs_embed_abc123; Path=/; Max-Age=3600; HttpOnly; SameSite=None; Secure"
        );

        // Trusted peer sending X-Forwarded-Proto: http alongside Forwarded: proto=https must fail closed.
        let trusted = parse_trusted_proxies_env("10.0.0.0/8");
        let peer = Some(std::net::IpAddr::from([10, 0, 0, 2]));
        let mut h = axum::http::HeaderMap::new();
        h.insert("x-forwarded-proto", HeaderValue::from_static("http"));
        h.insert(header::FORWARDED, HeaderValue::from_static("proto=https"));
        assert!(!is_request_https(&h, Some("http"), peer, &trusted));
    }

    #[tokio::test]
    async fn auth_embed_ticket_rejects_expired_malformed_and_bad_query_without_leaks() {
        let tmp = crate::test_temp::TestTempDir::new("cgs_r5_embed_reject");
        let state = AppState::new("ui/dist", tmp.path()).with_auth_token("embed-root-tok");
        let expired_ticket = "deadbeef".repeat(8);
        {
            let mut guard = state.embed_auth_tickets.lock().unwrap();
            guard.insert(expired_ticket.clone(), Instant::now() - Duration::from_secs(1));
        }
        let app = build_router(state.clone());

        let cases = [
            format!("/auth/embed?ticket={expired_ticket}"),
            "/auth/embed".to_string(),
            "/auth/embed?ticket=".to_string(),
            "/auth/embed?ticket=%20%20%20".to_string(),
            "/auth/embed?ticket=SHORT_SENTINEL_BAD".to_string(),
            "/auth/embed?ticket=DUP_SENTINEL_A&ticket=DUP_SENTINEL_B".to_string(),
            "/auth/embed?ticket=%ZZ_MALFORMED_SENTINEL".to_string(),
        ];

        for uri in cases {
            let resp = app
                .clone()
                .oneshot(Request::builder().uri(&uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::UNAUTHORIZED, "{uri}");
            assert_eq!(
                resp.headers()
                    .get(header::CACHE_CONTROL)
                    .and_then(|v| v.to_str().ok()),
                Some("no-store"),
                "{uri}"
            );
            assert_eq!(
                resp.headers()
                    .get(header::REFERRER_POLICY)
                    .and_then(|v| v.to_str().ok()),
                Some("no-referrer"),
                "{uri}"
            );
            assert!(resp.headers().get(header::SET_COOKIE).is_none(), "{uri}");
            let body = axum::body::to_bytes(resp.into_body(), 64 * 1024)
                .await
                .unwrap();
            let json: serde_json::Value = serde_json::from_slice(&body)
                .unwrap_or_else(|e| panic!("expected JSON error for {uri}: {e}"));
            let err_msg = json["error"].as_str().unwrap_or("");
            assert!(
                !err_msg.contains("SENTINEL") && !err_msg.contains(&expired_ticket),
                "embed error leaked ticket input on {uri}: {err_msg}"
            );
        }

        // Expired ticket must have been evicted from pending map.
        assert!(state.embed_auth_tickets.lock().unwrap().is_empty());
    }

    #[test]
    fn auth_cors_origin_edge_cases_reject_null_wildcard_ports_and_double_slash() {
        let parsed = parse_cors_origins_env(
            "*, null, bare-host, https://ok.example.org/, https://bad.example.org//, https://ctrl\n.example.org, https://sp .example.org",
        );
        assert_eq!(parsed, vec!["https://ok.example.org"]);

        let hostile_extra = vec!["null".to_string(), "*".to_string()];
        for rejected in [
            "null",
            "*",
            "http://localhost:0",
            "http://localhost:08790",
            "http://127.0.0.1:0",
            "http://127.0.0.1:0080",
            "http://[::1]:0",
            "http://tauri.localhost//",
            "http://127.0.0.1:8790//",
            "http://127.0.0.1:8790\0",
            "http://127.0.0.1:8790\r\n",
            "http://127.0.0.1@evil.example",
        ] {
            assert!(
                !is_cors_origin_allowed(rejected, &hostile_extra),
                "expected CORS rejection for {rejected:?}"
            );
        }
        assert!(is_cors_origin_allowed("http://tauri.localhost/", &[]));
        assert!(is_cors_origin_allowed("http://localhost:5173", &[]));
        assert!(is_cors_origin_allowed("https://ok.example.org", &parsed));
    }

    #[tokio::test]
    async fn auth_ws_live_malformed_query_returns_json_without_echoing_token() {
        let tmp = crate::test_temp::TestTempDir::new("cgs_r5_ws_live_bad_query");
        let state = AppState::new("ui/dist", tmp.path()).with_live_token("ws-live-secret-tok");
        let app = build_router(state);

        for uri in [
            "/ws/live?token=SENTINEL_1&token=SENTINEL_2",
            "/ws/live?token=%ZZSENTINEL",
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri(uri)
                        .header(header::CONNECTION, "upgrade")
                        .header(header::UPGRADE, "websocket")
                        .header("sec-websocket-version", "13")
                        .header("sec-websocket-key", "dGhlIHNhbXBsZSBub25jZQ==")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::UNAUTHORIZED, "{uri}");
            assert_eq!(
                resp.headers()
                    .get(header::CACHE_CONTROL)
                    .and_then(|v| v.to_str().ok()),
                Some("no-store"),
                "{uri}"
            );
            assert_eq!(
                resp.headers()
                    .get(header::REFERRER_POLICY)
                    .and_then(|v| v.to_str().ok()),
                Some("no-referrer"),
                "{uri}"
            );
            let body = axum::body::to_bytes(resp.into_body(), 64 * 1024)
                .await
                .unwrap();
            let json: serde_json::Value = serde_json::from_slice(&body)
                .unwrap_or_else(|e| panic!("expected JSON error for {uri}: {e}"));
            let err_msg = json["error"].as_str().unwrap_or("");
            assert!(!err_msg.contains("SENTINEL") && !err_msg.contains("ws-live-secret-tok"));
        }
    }



