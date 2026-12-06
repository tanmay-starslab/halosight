//! Axum HTTP handlers for the SWIFT / swiftsimio Cosmological SPH Analysis Studio:
//! - `GET /api/toolkits/swift/status`: Dual-Engine local bridge probe reporting
//!   native Rust readiness and optional local `swiftsimio` / `velociraptor` / `unyt`
//!   availability in the managed `cgm` env or active Python interpreter (cached 60s
//!   per interpreter/env key, `?refresh=true` bypass, timeout <= 2.5s, never exposing host paths).
//! - `POST /api/toolkits/swift/run`: Honors `/api/backends/mode` (`upstream` | `preview` | `auto`),
//!   runs the native Rust cosmological SPH model (halo baryon fraction f_b(<R500c),
//!   GSMF, cosmic SFRD(z), SPHENIX gas-phase diagram), and generates sanitized
//!   `run_swiftsimio.py`, `swift_params.yml`, and BibTeX exports.

use crate::{backends_api::BackendExecutionMode, resolve_python_executable, AppState};
use axum::{
    extract::{Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::swift_toolkit::{
    detect_swift_bridge_status_for_python, run_swift_toolkit, SwiftToolkitRequest,
    SwiftToolkitResult,
};

#[derive(Debug, Default, serde::Deserialize)]
pub struct SwiftStatusQuery {
    pub refresh: Option<String>,
}

fn swift_probe_target(state: &AppState) -> (String, bool, String) {
    let (python, group) = state.envs.toolkit_python("swift", resolve_python_executable);
    let installed = state.envs.installed_envs();
    let isolate_managed = group.is_some();
    let cache_key = format!("{python}|{isolate_managed}|{installed:?}");
    (python, isolate_managed, cache_key)
}

/// `GET /api/toolkits/swift/status`
pub async fn swift_toolkit_status_handler(
    State(state): State<AppState>,
    Query(query): Query<SwiftStatusQuery>,
) -> Response {
    let force_refresh = matches!(
        query.refresh.as_deref().map(str::trim),
        Some("1" | "true" | "TRUE" | "yes" | "YES")
    );
    let (python, isolate_managed, cache_key) = swift_probe_target(&state);
    match tokio::task::spawn_blocking(move || {
        detect_swift_bridge_status_for_python(
            Some((python.as_str(), isolate_managed)),
            Some(cache_key.as_str()),
            force_refresh,
        )
    })
    .await
    {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("SWIFT bridge probe failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/toolkits/swift/run`
pub async fn swift_toolkit_run_handler(
    State(state): State<AppState>,
    Json(req): Json<SwiftToolkitRequest>,
) -> Response {
    let mode = match state.backends.mode_for("swift") {
        BackendExecutionMode::Auto => state.backends.mode_for("swiftsimio"),
        other => other,
    };

    if mode == BackendExecutionMode::Upstream {
        let (python, isolate_managed, cache_key) = swift_probe_target(&state);
        let probe = tokio::task::spawn_blocking(move || {
            detect_swift_bridge_status_for_python(
                Some((python.as_str(), isolate_managed)),
                Some(cache_key.as_str()),
                false,
            )
        })
        .await;
        match probe {
            Ok(status) if !status.external_bridge_ready => {
                return (
                    StatusCode::SERVICE_UNAVAILABLE,
                    Json(serde_json::json!({
                        "error": "Backend execution mode for swift is set to 'upstream', but swiftsimio is not installed in the managed 'cgm' environment. Install the 'cgm' environment or switch mode to 'auto' or 'preview'."
                    })),
                )
                    .into_response();
            }
            Err(e) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(serde_json::json!({ "error": format!("SWIFT bridge probe failed: {e}") })),
                )
                    .into_response();
            }
            Ok(_) => {}
        }
    }

    let res = tokio::task::spawn_blocking(move || -> Result<SwiftToolkitResult, String> {
        run_swift_toolkit(&req)
    })
    .await;

    match res {
        Ok(Ok(payload)) => (StatusCode::OK, Json(payload)).into_response(),
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("SWIFT toolkit worker failed: {e}") })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use crate::{build_router, AppState};
    use axum::{
        body::Body,
        http::{header, Request, StatusCode},
    };
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    #[tokio::test]
    async fn api_toolkits_swift_run_and_status_work_end_to_end() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-swift-toolkit-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // 1. Valid FLAMINGO Jet AGN run
        let body_json = serde_json::json!({
            "preset": "flamingo_jet_fgas_m8",
            "redshift": 0.25,
            "log_m500c_msun": 14.5,
            "box_size_cmpc": 1000.0,
            "log_mgas_msun": 9.03,
            "agn_mode": "kinetic_jet",
            "agn_delta_t_log10": 8.30,
            "agn_feedback_scale": 1.85,
            "sn_feedback_scale": 1.0,
            "snapshot_id": "flamingo_jet_0077; rm -rf /",
            "catalog_id": "soap_0077\nevil: 1"
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/swift/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["preset"], "flamingo_jet_fgas_m8");
        assert_eq!(val["agn_mode"], "kinetic_jet");
        assert!(val["kpi"]["r500c_kpc"].as_f64().unwrap() > 500.0);
        assert!(val["baryon_fraction_curve"].as_array().unwrap().len() >= 40);
        assert!(val["gsmf"].as_array().unwrap().len() >= 40);
        assert!(val["sfrd_history"].as_array().unwrap().len() >= 40);
        let py = val["run_swiftsimio_py"].as_str().unwrap();
        assert!(py.contains("import swiftsimio as sw"));
        assert!(!py.contains("rm -rf"));
        let yml = val["swift_params_yml"].as_str().unwrap();
        assert!(yml.contains("SWIFTBlackHoles:"));
        assert!(!yml.contains("evil:"));
        assert!(val["bibtex"].as_str().unwrap().contains("Schaller2024SWIFT"));

        // 2. Out-of-bounds parameter returns 400 BAD_REQUEST
        let bad_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/swift/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({
                    "redshift": 25.0
                })
                .to_string(),
            ))
            .unwrap();
        let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
        assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);

        // 3. GET /api/toolkits/swift/status returns safe, path-free bridge status
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/swift/status")
            .body(Body::empty())
            .unwrap();
        let status_resp = app.oneshot(status_req).await.unwrap();
        assert_eq!(status_resp.status(), StatusCode::OK);
        let status_bytes = status_resp.into_body().collect().await.unwrap().to_bytes();
        let status_text = String::from_utf8(status_bytes.to_vec()).unwrap();
        let status_val: serde_json::Value = serde_json::from_str(&status_text).unwrap();
        assert_eq!(status_val["native_available"], true);
        assert_eq!(status_val["install_command"], "pip install swiftsimio");
        assert!(!status_text.contains("python_executable"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn api_toolkits_swift_status_uses_managed_cgm_env_refresh_and_backend_mode() {
        use std::os::unix::fs::PermissionsExt;
        use std::sync::Arc;

        if std::env::var_os("CGS_PYTHON")
            .is_some_and(|v| !v.to_string_lossy().trim().is_empty())
        {
            return; // CGS_PYTHON overrides managed env routing by design
        }

        let tmp = std::env::temp_dir().join(format!(
            "cgs-swift-cgm-env-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let envs_root = tmp.join("envs_root");
        let env_ready_name = "abcdef0123456789-9876543210fedcba";
        let venv_bin = envs_root
            .join("envs")
            .join("cgm")
            .join(env_ready_name)
            .join("venv")
            .join("bin");
        std::fs::create_dir_all(&venv_bin).unwrap();
        let fake_py = venv_bin.join("python");
        std::fs::write(
            &fake_py,
            "#!/bin/sh\necho '{\"swiftsimio\":\"12.4.0\",\"velociraptor\":null,\"unyt\":\"3.2.0\"}'\n",
        )
        .unwrap();
        let mut perms = std::fs::metadata(&fake_py).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&fake_py, perms).unwrap();
        std::fs::write(
            envs_root.join("envs").join("cgm").join("current"),
            format!("{env_ready_name}\n"),
        )
        .unwrap();

        let mut state = AppState::new(tmp.clone(), tmp.join("ui"));
        state.envs = Arc::new(crate::envs::EnvsManager::new(
            Some(envs_root.clone()),
            crate::envs::bundled_groups(),
        ));
        let app = build_router(state);

        // 1. Status endpoint resolves managed `cgm` interpreter and reports detected versions
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/swift/status?refresh=true")
            .body(Body::empty())
            .unwrap();
        let status_resp = app.clone().oneshot(status_req).await.unwrap();
        assert_eq!(status_resp.status(), StatusCode::OK);
        let status_bytes = status_resp.into_body().collect().await.unwrap().to_bytes();
        let status_val: serde_json::Value = serde_json::from_slice(&status_bytes).unwrap();
        assert_eq!(status_val["swiftsimio_available"], true);
        assert_eq!(status_val["swiftsimio_version"], "12.4.0");
        assert_eq!(status_val["unyt_available"], true);
        assert_eq!(status_val["unyt_version"], "3.2.0");
        assert_eq!(status_val["external_bridge_ready"], true);
        assert_eq!(status_val["install_command"], "pip install swiftsimio");
        assert!(status_val.get("python_executable").is_none());

        // 2. Replace script output without changing `current` hash -> cached until ?refresh=true
        std::fs::write(
            &fake_py,
            "#!/bin/sh\necho '{\"swiftsimio\":null,\"velociraptor\":null,\"unyt\":null}'\n",
        )
        .unwrap();
        let cached_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/toolkits/swift/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let cached_val: serde_json::Value = serde_json::from_slice(
            &cached_resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(cached_val["swiftsimio_available"], true);

        let refreshed_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/toolkits/swift/status?refresh=true")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let refreshed_val: serde_json::Value = serde_json::from_slice(
            &refreshed_resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(refreshed_val["swiftsimio_available"], false);
        assert_eq!(refreshed_val["external_bridge_ready"], false);

        // 3. When `cgm` lacks swiftsimio and mode is forced to `upstream`, /run returns 503
        let mode_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/backends/mode")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "id": "swift", "mode": "upstream" }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(mode_resp.status(), StatusCode::OK);

        let run_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/swift/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from("{}"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(run_resp.status(), StatusCode::SERVICE_UNAVAILABLE);

        // 4. Switching mode to `preview` allows native Rust Analytical Preview to succeed
        let preview_mode_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/backends/mode")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "id": "swift", "mode": "preview" }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(preview_mode_resp.status(), StatusCode::OK);

        let preview_run_resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/swift/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from("{}"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(preview_run_resp.status(), StatusCode::OK);
        let preview_val: serde_json::Value = serde_json::from_slice(
            &preview_run_resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(preview_val["engine_mode"], "analytical_preview");
        assert!(preview_val["kpi"]["n_gas_particles_r500c"].as_f64().unwrap() > 0.0);
        assert!(preview_val["kpi"]["box_volume_cmpc3"].as_f64().unwrap() > 0.0);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
