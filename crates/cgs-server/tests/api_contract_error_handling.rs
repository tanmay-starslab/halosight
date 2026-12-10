//! Contract tests for Wave 66B: Server API 4xx/5xx contracts, finite query validation,
//! consistent JSON error envelopes, and host filesystem path redaction.

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use cgs_server::{build_router, AppState};
use http_body_util::BodyExt;
use tower::ServiceExt;

fn test_app() -> axum::Router {
    let tmp = std::env::temp_dir().join(format!(
        "cgs-w66b-contract-test-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    ));
    let _ = std::fs::create_dir_all(&tmp);
    build_router(AppState::new(tmp.join("no-ui"), tmp))
}

async fn send_and_parse_json(
    app: &axum::Router,
    req: Request<Body>,
) -> (StatusCode, String, serde_json::Value) {
    let resp = app.clone().oneshot(req).await.unwrap();
    let status = resp.status();
    let content_type = resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap_or_else(|e| {
        panic!(
            "Expected JSON response (status={status}, content-type={content_type}), got {:?}: {e}",
            String::from_utf8_lossy(&bytes)
        )
    });
    (status, content_type, json)
}

#[tokio::test]
async fn volume_get_and_multilevel_reject_non_finite_query_params() {
    let app = test_app();
    let bad_uris = [
        "/api/volume?cx=NaN&cy=0&cz=0",
        "/api/volume?cx=0&cy=inf&cz=0",
        "/api/volume?cx=0&cy=0&cz=0&redshift=inf",
        "/api/volume?cx=0&cy=0&cz=0&redshift=-0.5",
        "/api/volume?cx=0&cy=0&cz=0&half_width_kpc=0",
        "/api/volume/multilevel?cx=NaN&cy=0&cz=0",
        "/api/volume/multilevel?cx=0&cy=0&cz=-inf",
        "/api/volume/multilevel?cx=0&cy=0&cz=0&redshift=NaN",
        "/api/volume/multilevel?cx=0&cy=0&cz=0&half_width_kpc=-10",
    ];
    for uri in bad_uris {
        let req = Request::builder()
            .method("GET")
            .uri(uri)
            .body(Body::empty())
            .unwrap();
        let (status, ct, json) = send_and_parse_json(&app, req).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "uri={uri}");
        assert!(ct.starts_with("application/json"), "uri={uri}, ct={ct}");
        assert!(json["error"].is_string(), "uri={uri}, json={json}");
    }
}

#[tokio::test]
async fn axum_json_and_query_rejections_return_sanitized_json_error_envelopes() {
    let app = test_app();

    // Malformed JSON syntax
    let req = Request::builder()
        .method("POST")
        .uri("/api/toolkits/rebound/run")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from("{not valid json"))
        .unwrap();
    let (status, ct, json) = send_and_parse_json(&app, req).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(ct.starts_with("application/json"), "ct={ct}");
    let err = json["error"].as_str().unwrap();
    assert!(!err.contains("cgs_core::"));
    assert!(!err.contains("cgs_server::"));

    // Wrong JSON type / invalid enum variant (422)
    let req = Request::builder()
        .method("POST")
        .uri("/api/toolkits/rebound/run")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(r#"{"preset":"not_a_real_preset","t_end":"oops"}"#))
        .unwrap();
    let (status, ct, json) = send_and_parse_json(&app, req).await;
    assert!(status.is_client_error(), "status={status}");
    assert!(ct.starts_with("application/json"), "ct={ct}");
    let err = json["error"].as_str().unwrap();
    assert!(!err.contains("cgs_core::"));
    assert!(!err.contains("ReboundToolkitRequest"));

    // Missing Content-Type: application/json (415)
    let req = Request::builder()
        .method("POST")
        .uri("/api/toolkits/bagpipes/run")
        .body(Body::from("{}"))
        .unwrap();
    let (status, ct, json) = send_and_parse_json(&app, req).await;
    assert_eq!(status, StatusCode::UNSUPPORTED_MEDIA_TYPE);
    assert!(ct.starts_with("application/json"), "ct={ct}");
    assert!(json["error"].is_string());

    // Malformed query string
    let req = Request::builder()
        .method("GET")
        .uri("/api/volume?resolution=not_a_number")
        .body(Body::empty())
        .unwrap();
    let (status, ct, json) = send_and_parse_json(&app, req).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(ct.starts_with("application/json"), "ct={ct}");
    assert!(json["error"].is_string());
}

#[tokio::test]
async fn toolkit_and_project_post_endpoints_validate_inputs_with_400() {
    let app = test_app();

    let cases: [(&str, serde_json::Value); 12] = [
        (
            "/api/toolkits/bagpipes/run",
            serde_json::json!({ "preset_id": "nonexistent_preset" }),
        ),
        (
            "/api/toolkits/bagpipes/run",
            serde_json::json!({ "redshift": -1.5 }),
        ),
        (
            "/api/toolkits/bagpipes/run",
            serde_json::json!({ "tau_gyr": -0.5 }),
        ),
        (
            "/api/toolkits/rebound/run",
            serde_json::json!({ "t_end": -10.0 }),
        ),
        (
            "/api/toolkits/rebound/run",
            serde_json::json!({ "perturber_eccentricity": 1.2 }),
        ),
        (
            "/api/chem/evolve",
            serde_json::json!({ "preset": "unknown_galaxy_preset" }),
        ),
        (
            "/api/chem/evolve",
            serde_json::json!({ "eta_m": -2.0 }),
        ),
        (
            "/api/chem/export",
            serde_json::json!({ "format": "invalid_fmt" }),
        ),
        (
            "/api/starforge/analyze",
            serde_json::json!({ "preset_id": "no_such_cloud" }),
        ),
        (
            "/api/starforge/export",
            serde_json::json!({ "format": "xml" }),
        ),
        (
            "/api/toolkits/rockstar/run",
            serde_json::json!({ "preset_id": "bogus_preset" }),
        ),
        (
            "/api/project/export-citation",
            serde_json::json!({ "format": "docx" }),
        ),
    ];

    for (uri, payload) in cases {
        let req = Request::builder()
            .method("POST")
            .uri(uri)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(payload.to_string()))
            .unwrap();
        let (status, ct, json) = send_and_parse_json(&app, req).await;
        assert_eq!(
            status,
            StatusCode::BAD_REQUEST,
            "uri={uri}, payload={payload}, json={json}"
        );
        assert!(ct.starts_with("application/json"), "uri={uri}, ct={ct}");
        assert!(json["error"].is_string(), "uri={uri}, json={json}");
    }
}

#[tokio::test]
async fn get_query_endpoints_reject_nan_inf_and_out_of_domain_floats() {
    let app = test_app();
    let bad_uris = [
        "/api/cloudy/ion-locus?ion=OVI&z=NaN",
        "/api/cloudy/ion-locus?ion=OVI&z=-1.0",
        "/api/cloudy/ion-ratio?ion_num=OVI&ion_den=CIV&z=inf",
        "/api/cloudy/ion-ratio?ion_num=OVI&ion_den=CIV&log_z=NaN",
        "/api/dm/sparc-benchmarks?redshift=NaN",
        "/api/dm/sparc-benchmarks?redshift=-0.2",
        "/api/outflows/benchmarks?m_star_msun=NaN",
        "/api/outflows/benchmarks?sigma_sfr=-1.0",
        "/api/voigt/line-catalog?obs_wave_a=NaN",
        "/api/voigt/line-catalog?obs_wave_a=-100.0",
        "/api/voigt/line-catalog?obs_wave_a=1215.67&z=-1.0",
        "/api/voigt/line-catalog?obs_wave_a=1215.67&tol_a=-5.0",
    ];
    for uri in bad_uris {
        let req = Request::builder()
            .method("GET")
            .uri(uri)
            .body(Body::empty())
            .unwrap();
        let (status, ct, json) = send_and_parse_json(&app, req).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "uri={uri}, json={json}");
        assert!(ct.starts_with("application/json"), "uri={uri}, ct={ct}");
        assert!(json["error"].is_string(), "uri={uri}, json={json}");
    }
}

#[tokio::test]
async fn fits_export_endpoints_validate_dimensions_and_physics_params() {
    let app = test_app();

    let cases: [(&str, serde_json::Value); 6] = [
        ("/api/export/fits-2d", serde_json::json!({ "size": 4 })),
        ("/api/export/fits-2d", serde_json::json!({ "nx": 1024 })),
        (
            "/api/export/fits-2d",
            serde_json::json!({ "half_extent_kpc": -5.0 }),
        ),
        (
            "/api/export/fits-2d",
            serde_json::json!({ "redshift": -0.1 }),
        ),
        ("/api/export/fits-cube", serde_json::json!({ "grid_n": 4 })),
        (
            "/api/export/fits-cube",
            serde_json::json!({ "half_extent_kpc": 0.0 }),
        ),
    ];

    for (uri, payload) in cases {
        let req = Request::builder()
            .method("POST")
            .uri(uri)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(payload.to_string()))
            .unwrap();
        let (status, ct, json) = send_and_parse_json(&app, req).await;
        assert_eq!(
            status,
            StatusCode::BAD_REQUEST,
            "uri={uri}, payload={payload}, json={json}"
        );
        assert!(ct.starts_with("application/json"), "uri={uri}, ct={ct}");
        assert!(json["error"].is_string(), "uri={uri}, json={json}");
    }
}

#[tokio::test]
async fn host_paths_and_os_errors_are_redacted() {
    let app = test_app();

    // 1. /api/fs/list must not leak the requested host path or raw OS error string
    let secret_segment = "nonexistent_w66b_secret_host_dir_99999";
    let req = Request::builder()
        .method("GET")
        .uri(format!("/api/fs/list?dir=/{secret_segment}"))
        .body(Body::empty())
        .unwrap();
    let (status, ct, json) = send_and_parse_json(&app, req).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(ct.starts_with("application/json"));
    let err = json["error"].as_str().unwrap();
    assert!(
        !err.contains(secret_segment),
        "Host path leaked in /api/fs/list error: {err}"
    );
    assert!(
        !err.contains("os error"),
        "Raw OS error leaked in /api/fs/list error: {err}"
    );

    // 1b. /api/fs/read must not leak the requested host path or raw OS error string
    let req_read = Request::builder()
        .method("GET")
        .uri(format!("/api/fs/read?path=/{secret_segment}/spec.csv"))
        .body(Body::empty())
        .unwrap();
    let (status_read, ct_read, json_read) = send_and_parse_json(&app, req_read).await;
    assert_eq!(status_read, StatusCode::BAD_REQUEST);
    assert!(ct_read.starts_with("application/json"));
    let err_read = json_read["error"].as_str().unwrap();
    assert!(
        !err_read.contains(secret_segment),
        "Host path leaked in /api/fs/read error: {err_read}"
    );
    assert!(
        !err_read.contains("os error"),
        "Raw OS error leaked in /api/fs/read error: {err_read}"
    );

    // 2. /api/toolkits/rebound/status must redact python_path
    let req = Request::builder()
        .method("GET")
        .uri("/api/toolkits/rebound/status")
        .body(Body::empty())
        .unwrap();
    let (status, _, json) = send_and_parse_json(&app, req).await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        json["python_path"].is_null(),
        "REBOUND status leaked host python_path: {json}"
    );

    // 3. /api/toolkits/bagpipes/status must redact python_executable
    let req = Request::builder()
        .method("GET")
        .uri("/api/toolkits/bagpipes/status")
        .body(Body::empty())
        .unwrap();
    let (status, _, json) = send_and_parse_json(&app, req).await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        json["python_executable"].is_null(),
        "Bagpipes status leaked host python_executable: {json}"
    );
}

#[tokio::test]
async fn simulation_cast_survey_and_ray_cast_validate_parameters() {
    let app = test_app();

    let survey_cases = [
        serde_json::json!({ "n_rays": 0 }),
        serde_json::json!({ "n_rays": 999999 }),
        serde_json::json!({ "b_min_kpc": -5.0 }),
        serde_json::json!({ "b_max_kpc": -1.0 }),
        serde_json::json!({ "b_min_kpc": 100.0, "b_max_kpc": 20.0 }),
    ];
    for payload in survey_cases {
        let req = Request::builder()
            .method("POST")
            .uri("/api/simulation/cast-survey")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(payload.to_string()))
            .unwrap();
        let (status, ct, json) = send_and_parse_json(&app, req).await;
        assert_eq!(
            status,
            StatusCode::BAD_REQUEST,
            "payload={payload}, json={json}"
        );
        assert!(ct.starts_with("application/json"));
        assert!(json["error"].is_string());
    }

    let ray_cases = [
        serde_json::json!({
            "ray": { "origin_kpc": [0.0, 0.0, 0.0], "direction": [0.0, 0.0, 0.0], "length_kpc": 100.0 }
        }),
        serde_json::json!({
            "ray": { "origin_kpc": [0.0, 0.0, 0.0], "direction": [1.0, 0.0, 0.0], "length_kpc": 0.0 }
        }),
        serde_json::json!({
            "ray": { "origin_kpc": [0.0, 0.0, 0.0], "direction": [1.0, 0.0, 0.0], "length_kpc": 100.0, "redshift": -0.5 }
        }),
        serde_json::json!({
            "ray": { "origin_kpc": [0.0, 0.0, 0.0], "direction": [1.0, 0.0, 0.0], "length_kpc": 100.0 },
            "synthesis": cgs_core::SynthesisConfig { num_pixels: 0, ..Default::default() }
        }),
    ];
    for payload in ray_cases {
        let req = Request::builder()
            .method("POST")
            .uri("/api/ray/cast")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(payload.to_string()))
            .unwrap();
        let (status, ct, json) = send_and_parse_json(&app, req).await;
        assert_eq!(
            status,
            StatusCode::BAD_REQUEST,
            "payload={payload}, json={json}"
        );
        assert!(ct.starts_with("application/json"));
        assert!(json["error"].is_string());
    }
}
