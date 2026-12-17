//! Axum HTTP handlers for the DSPS/Diffstar Differentiable SPS Studio:
//! - `GET /api/toolkits/dsps/status`: Local bridge probe reporting native Rust analytical
//!   preview engine readiness and optional local Python/JAX `dsps` / `diffstar` availability
//!   (respecting `CGS_PYTHON` and HaloSight's managed `jax` environment).
//! - `POST /api/toolkits/dsps/run`: Seeds defaults from `preset_id` via `curated_dsps_presets()`
//!   (overlaying explicitly supplied fields) and evaluates the native Rust analytical preview
//!   Diffstar SFH(t), two-blackbody SSP convolution, Calzetti/Charlot-Fall dust attenuation,
//!   Madau (1995) IGM transmission, rest+observed-frame AB magnitudes across JWST/HST/SDSS/LSST
//!   filters, exact analytic parameter gradients d(SED)/d(lgm_crit, t_quench, A_V), and canonical
//!   `run_dsps.py` + BibTeX.

use crate::backends_api::BackendExecutionMode;
use crate::cosmo_igm_upstream::{prefer_upstream_from_request, run_managed_python_worker_value};
use crate::AppState;
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::dsps_toolkit::{
    detect_local_dsps_bridge_with_python, resolve_dsps_request_from_json, run_dsps_toolkit,
    DspsToolkitResult,
};

/// `GET /api/toolkits/dsps/status`
pub async fn dsps_status_handler(State(state): State<AppState>) -> Response {
    let managed_py = state
        .envs
        .managed_python_for_toolkit("dsps")
        .map(|(_, p)| p.to_string_lossy().into_owned());
    let isolate_managed = managed_py.is_some();
    let res = tokio::task::spawn_blocking(move || {
        detect_local_dsps_bridge_with_python(managed_py.as_deref(), isolate_managed)
    })
    .await;
    match res {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("dsps bridge probe failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/toolkits/dsps/run`
pub async fn dsps_run_handler(
    State(state): State<AppState>,
    Json(raw): Json<serde_json::Value>,
) -> Response {
    let backend_pref = crate::toolkit_guard::backend_mode(&state, "dsps");
    let prefer_upstream = prefer_upstream_from_request(backend_pref, &raw);
    let req = match resolve_dsps_request_from_json(raw) {
        Ok(r) => r,
        Err(msg) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
    };
    let req_clone = req.clone();
    let res = tokio::task::spawn_blocking(move || -> Result<DspsToolkitResult, String> {
        run_dsps_toolkit(&req_clone)
    })
    .await;

    let mut payload = match res {
        Ok(Ok(payload)) => payload,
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
                Json(serde_json::json!({ "error": format!("dsps worker failed: {e}") })),
            )
                .into_response();
        }
    };

    if prefer_upstream {
        let up_req = serde_json::json!({
            "redshift": req.redshift,
            "a_v": req.a_v,
            "dust_law": format!("{:?}", req.dust_law).to_ascii_lowercase(),
            "lg_z_solar": req.lg_z_solar,
            "sfh_t_gyr": payload.sfh_profile.iter().map(|p| p.t_gyr).collect::<Vec<_>>(),
            "sfh_sfr_msun_yr": payload.sfh_profile.iter().map(|p| p.sfr_msun_yr).collect::<Vec<_>>(),
        });
        let (status, val) = run_managed_python_worker_value(
            &state,
            "dsps",
            "upstream_dsps_worker.py",
            &[],
            up_req,
        )
        .await;
        if status == StatusCode::OK
            && val.get("ok").and_then(|v| v.as_bool()) == Some(true)
            && val.get("engine_mode").and_then(|v| v.as_str()) == Some("upstream")
        {
            let ver = val
                .get("version")
                .and_then(|v| v.as_str())
                .unwrap_or("installed");
            if let Some(t_obs) = val.get("t_obs_gyr").and_then(|v| v.as_f64()) {
                payload.summary.t_obs_gyr = t_obs;
            }
            // Headline label is "upstream" only when dsps synthesised the SED; with just
            // the cosmology and dust curve upstream, the result stays a preview.
            if val.get("upstream_scope").and_then(|v| v.as_str()) == Some("sps") {
                payload.engine_mode = "upstream".to_string();
            }
            if let Ok(mut out_val) = serde_json::to_value(&payload) {
                if let Some(obj) = out_val.as_object_mut() {
                    obj.insert(
                        "engine_used".to_string(),
                        serde_json::json!(format!("upstream_dsps ({ver})")),
                    );
                    if let Some(note) = val.get("provenance_note") {
                        obj.insert("provenance_note".to_string(), note.clone());
                    }
                    if let Some(curve) = val.get("dust_attenuation_curve") {
                        obj.insert("upstream_dust_attenuation".to_string(), curve.clone());
                    }
                    // "sps" only when dsps itself synthesised the SED; else just cosmology + dust.
                    for key in ["upstream_scope", "ssp_file"] {
                        if let Some(v) = val.get(key) {
                            obj.insert(key.to_string(), v.clone());
                        }
                    }
                    if let Some(sed) = val.get("sed_samples") {
                        obj.insert("upstream_sed_samples".to_string(), sed.clone());
                    }
                    if let Some(eg) = val.get("env_group") {
                        obj.insert("env_group".to_string(), eg.clone());
                    }
                }
                return (StatusCode::OK, Json(out_val)).into_response();
            }
        } else if backend_pref == BackendExecutionMode::Upstream {
            let err_msg = val
                .get("error")
                .and_then(|v| v.as_str())
                .unwrap_or("Backend execution mode for dsps is set to 'upstream', but dsps/jax is not installed in the managed 'jax' environment.");
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(serde_json::json!({ "error": err_msg })),
            )
                .into_response();
        }
    }

    (StatusCode::OK, Json(payload)).into_response()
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
    async fn api_toolkits_dsps_run_and_status_succeed() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-dsps-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // 1. POST /api/toolkits/dsps/run with Quenched Massive Elliptical
        let body_json = serde_json::json!({
            "preset_id": "quenched_elliptical_z05",
            "redshift": 0.50,
            "lgm_halo": 13.0,
            "lgm_crit": 11.9,
            "lg_eps_ms": -0.52,
            "t_quench_gyr": 4.2,
            "dt_quench_gyr": 0.45,
            "lg_q_drop": -2.4,
            "lg_z_solar": 0.15,
            "a_v": 0.15,
            "dust_law": "calzetti",
            "filter_suite": "all",
            "n_time": 64,
            "n_wave": 140
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/dsps/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["preset_id"], "quenched_elliptical_z05");
        assert_eq!(val["dust_law"], "calzetti");
        assert_eq!(val["sfh_profile"].as_array().unwrap().len(), 64);
        assert_eq!(val["sed_profile"].as_array().unwrap().len(), 140);
        assert!(val["photometry"].as_array().unwrap().len() >= 20);
        assert_eq!(val["summary"]["is_quenched"], true);
        assert!(val["run_dsps_py"].as_str().unwrap().contains("dsps"));
        assert!(val["bibtex"].as_str().unwrap().contains("Hearin2023DSPS"));

        // 2. Invalid requests return 400 BAD_REQUEST
        for invalid_body in [
            serde_json::json!({ "redshift": -1.0 }),
            serde_json::json!({ "lgm_crit": 20.0 }),
            serde_json::json!({ "t_quench_gyr": 0.01 }),
            serde_json::json!({ "a_v": -0.5 }),
            serde_json::json!({ "n_time": 4 }),
            serde_json::json!({ "preset_id": "bad\"\"\"\nimport os" }),
        ] {
            let bad_req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/dsps/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(invalid_body.to_string()))
                .unwrap();
            let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
            assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);
        }

        // 3. GET /api/toolkits/dsps/status returns native + optional bridge status without host paths
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/dsps/status")
            .body(Body::empty())
            .unwrap();
        let status_resp = app.oneshot(status_req).await.unwrap();
        assert_eq!(status_resp.status(), StatusCode::OK);
        let status_bytes = status_resp.into_body().collect().await.unwrap().to_bytes();
        let status_val: serde_json::Value = serde_json::from_slice(&status_bytes).unwrap();
        assert_eq!(status_val["native_available"], true);
        assert!(status_val.get("python_executable").is_none());
        assert!(status_val["install_command"]
            .as_str()
            .unwrap()
            .contains("dsps"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn api_toolkits_dsps_run_seeds_preset_id_defaults() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-dsps-preset-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // Posting only preset_id must seed defaults from curated_dsps_presets()
        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/dsps/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "preset_id": "highz_jwst_z6" }).to_string(),
            ))
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["engine_mode"], "native_analytical_preview");
        assert_eq!(val["preset_id"], "highz_jwst_z6");
        assert_eq!(val["redshift"], 6.0);
        assert_eq!(val["lgm_halo"], 11.2);
        assert_eq!(val["lg_z_solar"], -1.1);

        // Explicit fields overlay the preset defaults
        let req2 = Request::builder()
            .method("POST")
            .uri("/api/toolkits/dsps/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "preset_id": "highz_jwst_z6", "a_v": 1.25 }).to_string(),
            ))
            .unwrap();
        let resp2 = app.oneshot(req2).await.unwrap();
        assert_eq!(resp2.status(), StatusCode::OK);
        let bytes2 = resp2.into_body().collect().await.unwrap().to_bytes();
        let val2: serde_json::Value = serde_json::from_slice(&bytes2).unwrap();
        assert_eq!(val2["redshift"], 6.0);
        assert_eq!(val2["a_v"], 1.25);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
