//! Server API handlers for the AREPO / SubLink Moving-Mesh Voronoi & Merger-Tree Studio.
//!
//! - `GET  /api/toolkits/arepo-sublink/status`: cached, bounded-timeout (<= 2.5s), path-free
//!   local `arepo` & `illustris_python` bridge probe.
//! - `POST /api/toolkits/arepo-sublink/run`: validates JSON object + preset name, preserves
//!   explicit `preset: null`, runs the native Rust solver on `spawn_blocking`, and returns
//!   `400 Bad Request` on invalid input or `500 Internal Server Error` on task join failure.

use crate::api_helpers::{bad_request, internal_error};
use crate::AppState;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use cgs_core::arepo_sublink_toolkit::{
    probe_arepo_sublink_external_status_for_python, run_arepo_sublink_toolkit, ArepoSublinkPreset,
    ArepoSublinkRequest,
};
use serde::Deserialize;
use serde_json::Value;

#[derive(Debug, Deserialize, Default)]
#[serde(default)]
pub struct ArepoSublinkStatusQuery {
    pub refresh: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(default)]
struct ArepoSublinkApiOverrides {
    run_name: Option<String>,
    z_final: Option<f64>,
    z_start: Option<f64>,
    log10_m200_msun: Option<f64>,
    log10_mstar_msun: Option<f64>,
    log10_mbh_msun: Option<f64>,
    target_gas_mass_msun: Option<f64>,
    courant_fac: Option<f64>,
    mesh_regularization: Option<f64>,
    chi_0: Option<f64>,
    chi_beta: Option<f64>,
    eps_kin_max: Option<f64>,
    f_edd_now: Option<f64>,
    major_merger_count: Option<usize>,
    minor_merger_count: Option<usize>,
    num_snapshots: Option<usize>,
    num_density_bins: Option<usize>,
}

/// Handler for `GET /api/toolkits/arepo-sublink/status[?refresh=1]`.
pub async fn arepo_sublink_status_handler(
    State(state): State<AppState>,
    Query(query): Query<ArepoSublinkStatusQuery>,
) -> Response {
    let refresh = query
        .refresh
        .as_deref()
        .is_some_and(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes"));
    let (py_bin, managed_group) = state
        .envs
        .toolkit_python("arepo-sublink", crate::backends_api::resolve_python_executable);
    let isolate_managed = managed_group.is_some();
    match tokio::task::spawn_blocking(move || {
        probe_arepo_sublink_external_status_for_python(Some(&py_bin), isolate_managed, refresh)
    })
    .await
    {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(err) => internal_error(format!(
            "AREPO/SubLink external status probe failed to join: {err}"
        )),
    }
}

/// Handler for `POST /api/toolkits/arepo-sublink/run`.
pub async fn arepo_sublink_run_handler(Json(raw_value): Json<Value>) -> Response {
    let Some(obj) = raw_value.as_object() else {
        return bad_request("Request body must be a JSON object.");
    };

    // Resolve preset explicitly:
    // - Explicit `"preset": null` -> custom mode (preset: None)
    // - Non-empty string -> must match a known ArepoSublinkPreset or return 400
    // - Non-string/non-null `"preset"` -> return 400
    // - Omitted `"preset"` -> default preset (Tng50MwAnalog)
    let mut req: ArepoSublinkRequest = match obj.get("preset") {
        Some(Value::Null) => {
            let mut base = ArepoSublinkPreset::Tng50MwAnalog.default_request();
            base.preset = None;
            base
        }
        Some(Value::String(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                let mut base = ArepoSublinkPreset::Tng50MwAnalog.default_request();
                base.preset = None;
                base
            } else {
                match ArepoSublinkPreset::from_name(trimmed) {
                    Some(preset) => preset.default_request(),
                    None => {
                        return bad_request(format!(
                            "Unknown AREPO/SubLink preset '{}'. Expected one of: tng50_mw_analog, tng100_quenched_elliptical, tng300_bcg_cluster, tng50_highz_starburst, tng50_dwarf_disk.",
                            trimmed
                        ));
                    }
                }
            }
        }
        Some(_) => {
            return bad_request("Field 'preset' must be a string or null.");
        }
        None => ArepoSublinkPreset::Tng50MwAnalog.default_request(),
    };

    let overrides: ArepoSublinkApiOverrides = match serde_json::from_value(raw_value) {
        Ok(parsed) => parsed,
        Err(err) => {
            return bad_request(format!("Invalid AREPO/SubLink parameters: {err}"));
        }
    };

    if let Some(v) = overrides.run_name {
        req.run_name = v;
    }
    if let Some(v) = overrides.z_final {
        req.z_final = v;
    }
    if let Some(v) = overrides.z_start {
        req.z_start = v;
    }
    if let Some(v) = overrides.log10_m200_msun {
        req.log10_m200_msun = v;
    }
    if let Some(v) = overrides.log10_mstar_msun {
        req.log10_mstar_msun = v;
    }
    if let Some(v) = overrides.log10_mbh_msun {
        req.log10_mbh_msun = v;
    }
    if let Some(v) = overrides.target_gas_mass_msun {
        req.target_gas_mass_msun = v;
    }
    if let Some(v) = overrides.courant_fac {
        req.courant_fac = v;
    }
    if let Some(v) = overrides.mesh_regularization {
        req.mesh_regularization = v;
    }
    if let Some(v) = overrides.chi_0 {
        req.chi_0 = v;
    }
    if let Some(v) = overrides.chi_beta {
        req.chi_beta = v;
    }
    if let Some(v) = overrides.eps_kin_max {
        req.eps_kin_max = v;
    }
    if let Some(v) = overrides.f_edd_now {
        req.f_edd_now = v;
    }
    if let Some(v) = overrides.major_merger_count {
        req.major_merger_count = v;
    }
    if let Some(v) = overrides.minor_merger_count {
        req.minor_merger_count = v;
    }
    if let Some(v) = overrides.num_snapshots {
        req.num_snapshots = v;
    }
    if let Some(v) = overrides.num_density_bins {
        req.num_density_bins = v;
    }

    match tokio::task::spawn_blocking(move || run_arepo_sublink_toolkit(&req)).await {
        Ok(Ok(response)) => (StatusCode::OK, Json(response)).into_response(),
        Ok(Err(msg)) => bad_request(msg),
        Err(err) => internal_error(format!("AREPO/SubLink solver task failed: {err}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::Request;
    use axum::routing::{get, post};
    use axum::Router;
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn test_router() -> Router {
        let tmp = crate::test_temp::unique_test_dir("arepo-sublink-api");
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        Router::new()
            .route(
                "/api/toolkits/arepo-sublink/status",
                get(arepo_sublink_status_handler),
            )
            .route(
                "/api/toolkits/arepo-sublink/run",
                post(arepo_sublink_run_handler),
            )
            .with_state(state)
    }

    #[tokio::test]
    async fn status_endpoint_returns_path_free_json() {
        let app = test_router();
        let res = app
            .oneshot(
                Request::builder()
                    .uri("/api/toolkits/arepo-sublink/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body["toolkit"], "arepo-sublink");
        assert_eq!(body["native_available"], true);
        assert!(body.get("python_executable").is_none());
        assert!(body.get("sys_executable").is_none());
    }

    #[tokio::test]
    async fn run_endpoint_accepts_valid_preset_and_explicit_null_preset() {
        let app = test_router();
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/arepo-sublink/run")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        r#"{"preset":"tng100_quenched_elliptical"}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body["preset_id"], "tng100_quenched_elliptical");
        assert!(body["voronoi_bins"].as_array().unwrap().len() >= 16);
        assert!(body["mpb_track"].as_array().unwrap().len() >= 16);

        // High-z preset -> snapshot 33 in exported run_sublink.py and no synthetic SUBFIND_ID literal
        let res_highz = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/arepo-sublink/run")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"preset":"tng50_highz_starburst"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res_highz.status(), StatusCode::OK);
        let bytes_h = res_highz.into_body().collect().await.unwrap().to_bytes();
        let body_h: Value = serde_json::from_slice(&bytes_h).unwrap();
        let script_h = body_h["run_sublink_py"].as_str().unwrap();
        assert!(script_h.contains("SNAP_NUM = 33"));
        assert!(!script_h.contains("SUBFIND_ID ="));

        // Explicit preset: null -> custom mode preserved
        let res_custom = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/arepo-sublink/run")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        r#"{"preset":null,"log10_m200_msun":13.4,"major_merger_count":3}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res_custom.status(), StatusCode::OK);
        let bytes_c = res_custom.into_body().collect().await.unwrap().to_bytes();
        let body_c: Value = serde_json::from_slice(&bytes_c).unwrap();
        assert_eq!(body_c["preset_id"], "custom");
        assert_eq!(body_c["summary"]["major_mergers"], 3);
    }

    #[tokio::test]
    async fn run_endpoint_rejects_unknown_preset_and_non_object_json() {
        let app = test_router();

        // Unknown preset -> 400
        let res_bad = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/arepo-sublink/run")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"preset":"bogus_sim_preset"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res_bad.status(), StatusCode::BAD_REQUEST);

        // Array JSON -> 400
        let res_arr = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/arepo-sublink/run")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"[1, 2, 3]"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res_arr.status(), StatusCode::BAD_REQUEST);

        // Scalar string JSON -> 400
        let res_str = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/arepo-sublink/run")
                    .header("content-type", "application/json")
                    .body(Body::from(r#""not_an_object""#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res_str.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn run_endpoint_covers_bcg_quenching_dwarf_disk_and_rejects_invalid_numerics() {
        let app = test_router();

        // TNG300 BCG cluster -> quenched + BoxSize 205000.0
        let res_bcg = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/arepo-sublink/run")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"preset":"tng300_bcg_cluster"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res_bcg.status(), StatusCode::OK);
        let bcg: Value =
            serde_json::from_slice(&res_bcg.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(bcg["preset_id"], "tng300_bcg_cluster");
        assert_eq!(bcg["summary"]["is_quenched"], true);
        assert!(bcg["summary"]["quenching_redshift"].is_number());
        assert!(bcg["param_arepo_txt"]
            .as_str()
            .unwrap()
            .contains("205000.0"));

        // TNG50 dwarf disk -> star-forming
        let res_dwarf = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/arepo-sublink/run")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"preset":"tng50_dwarf_disk"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res_dwarf.status(), StatusCode::OK);
        let dwarf: Value =
            serde_json::from_slice(&res_dwarf.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(dwarf["preset_id"], "tng50_dwarf_disk");
        assert_eq!(dwarf["summary"]["is_quenched"], false);

        // Negative target_gas_mass_msun / courant_fac / f_edd_now -> 400
        for bad_body in [
            r#"{"preset":null,"target_gas_mass_msun":-100.0}"#,
            r#"{"preset":null,"courant_fac":0.0}"#,
            r#"{"preset":null,"f_edd_now":-0.1}"#,
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/toolkits/arepo-sublink/run")
                        .header("content-type", "application/json")
                        .body(Body::from(bad_body))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                resp.status(),
                StatusCode::BAD_REQUEST,
                "Expected 400 for payload {bad_body}"
            );
        }
    }

    #[tokio::test]
    async fn status_endpoint_supports_refresh_and_cgm_env_group_mapping() {
        assert_eq!(crate::envs::group_for_toolkit("arepo-sublink"), Some("cgm"));
        assert_eq!(crate::envs::group_for_toolkit("illustris_python"), Some("cgm"));

        let app = test_router();
        let res = app
            .oneshot(
                Request::builder()
                    .uri("/api/toolkits/arepo-sublink/status?refresh=1")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let body: Value =
            serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(body["toolkit"], "arepo-sublink");
        assert_eq!(body["native_available"], true);
        if body["illustris_python_available"] == Value::Bool(true) {
            let ver = body["illustris_python_version"].as_str().unwrap_or("");
            assert_ne!(
                ver, "installed",
                "illustris_python version should resolve via importlib.metadata, not generic 'installed'"
            );
        }
    }
}
