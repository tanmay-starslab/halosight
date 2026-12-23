//! Axum HTTP handlers for the Dual-Engine COLOSSUS Cosmology, Concentration & Splashback Studio:
//! - `GET /api/toolkits/colossus/status`: Cached, bounded-timeout local Python `colossus` probe.
//! - `POST /api/toolkits/colossus/run`: Evaluates P(k), sigma(R), nu(M, z), Tinker+08 / Despali+16
//!   halo mass function, Diemer & Joyce (2019) concentration-mass relation, NFW/Einasto/DK14
//!   density profiles with splashback radius R_sp, and exports `run_colossus.py` + BibTeX.

use crate::backends_api::BackendExecutionMode;
use crate::cosmo_igm_upstream::{probe_managed_packages, run_upstream_cosmo_igm_worker_value};
use crate::AppState;
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::colossus_toolkit::{
    run_colossus_toolkit, ColossusToolkitRequest, ColossusToolkitResponse, ConcentrationPoint,
    HmfPoint, PowerSpectrumPoint, ProfilePoint,
};

/// `GET /api/toolkits/colossus/status`
pub async fn colossus_status_handler(State(state): State<AppState>) -> Response {
    let probe = probe_managed_packages(&state, "colossus", &["colossus", "numpy", "scipy"]).await;
    let colossus_version = probe.packages.get("colossus").cloned().flatten();
    let colossus_available = colossus_version.is_some();
    let numpy_available = probe.packages.get("numpy").and_then(|v| v.as_ref()).is_some();
    let scipy_available = probe.packages.get("scipy").and_then(|v| v.as_ref()).is_some();
    let external_bridge_ready = colossus_available && numpy_available && scipy_available;
    let engine_mode = if colossus_available {
        "upstream_ready"
    } else {
        "analytical_preview"
    };
    (
        StatusCode::OK,
        Json(serde_json::json!({
            "native_engine": "cgs-core::colossus_toolkit (Rust Analytical Preview)",
            "native_available": true,
            "python_version": probe.python_version,
            "colossus_available": colossus_available,
            "colossus_version": colossus_version,
            "numpy_available": numpy_available,
            "scipy_available": scipy_available,
            "external_bridge_ready": external_bridge_ready,
            "engine_mode": engine_mode,
            "env_group": probe.env_group,
            "install_command": "pip install colossus numpy scipy",
        })),
    )
        .into_response()
}

/// `POST /api/toolkits/colossus/run`
pub async fn colossus_run_handler(
    State(state): State<AppState>,
    Json(raw): Json<serde_json::Value>,
) -> Response {
    if !raw.is_object() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "colossus request body must be a JSON object" })),
        )
            .into_response();
    }
    let backend_pref = crate::toolkit_guard::backend_mode(&state, "colossus");
    let prefer_upstream = match backend_pref {
        BackendExecutionMode::Preview => false,
        BackendExecutionMode::Upstream => true,
        BackendExecutionMode::Auto => {
            raw.get("prefer_upstream")
                .and_then(|v| v.as_bool())
                .unwrap_or(false)
                || raw
                    .get("engine_mode")
                    .and_then(|v| v.as_str())
                    .is_some_and(|s| s.eq_ignore_ascii_case("upstream"))
        }
    };
    let uploaded_rows = raw.get("uploaded_rows").cloned();

    let req = match serde_json::from_value::<ColossusToolkitRequest>(raw) {
        Ok(req) => req,
        Err(e) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": format!("invalid colossus request payload: {e}") })),
            )
                .into_response();
        }
    };

    let req_clone = req.clone();
    let res = tokio::task::spawn_blocking(move || -> Result<ColossusToolkitResponse, String> {
        run_colossus_toolkit(&req_clone)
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
                Json(serde_json::json!({ "error": format!("COLOSSUS toolkit worker failed: {e}") })),
            )
                .into_response();
        }
    };

    if prefer_upstream {
        if let Ok(mut upstream_req) = serde_json::to_value(&req) {
            if let (Some(obj), Some(rows)) = (upstream_req.as_object_mut(), uploaded_rows) {
                obj.insert("uploaded_rows".to_string(), rows);
            }
            let (status, val) =
                run_upstream_cosmo_igm_worker_value(&state, "colossus", upstream_req).await;
            if status == StatusCode::OK
                && val.get("ok").and_then(|v| v.as_bool()) == Some(true)
                && val.get("engine_mode").and_then(|v| v.as_str()) == Some("upstream")
            {
                let ver = val
                    .get("version")
                    .and_then(|v| v.as_str())
                    .unwrap_or("installed");
                if let Some(summary) = val.get("summary") {
                    if let Some(v) = summary.get("growth_factor_d").and_then(|x| x.as_f64()) {
                        payload.growth_factor_d = v;
                    }
                    if let Some(v) = summary.get("growth_rate_f").and_then(|x| x.as_f64()) {
                        payload.growth_rate_f = v;
                    }
                    if let Some(v) = summary.get("target_sigma_m").and_then(|x| x.as_f64()) {
                        payload.target_sigma_m = v;
                    }
                    if let Some(v) = summary.get("target_nu").and_then(|x| x.as_f64()) {
                        payload.target_nu = v;
                    }
                    if let Some(v) = summary.get("target_c200c").and_then(|x| x.as_f64()) {
                        payload.target_c200c = v;
                    }
                    if let Some(v) = summary.get("target_c200m").and_then(|x| x.as_f64()) {
                        payload.target_c200m = v;
                    }
                    if let Some(v) = summary.get("target_r200c_kpc_h").and_then(|x| x.as_f64()) {
                        payload.target_r200c_kpc_h = v;
                    }
                    if let Some(v) = summary.get("target_r200m_kpc_h").and_then(|x| x.as_f64()) {
                        payload.target_r200m_kpc_h = v;
                    }
                    if let Some(v) = summary.get("target_rs_kpc_h").and_then(|x| x.as_f64()) {
                        payload.target_rs_kpc_h = v;
                    }
                    if let Some(v) = summary.get("target_r_sp_kpc_h").and_then(|x| x.as_f64()) {
                        payload.target_r_sp_kpc_h = v;
                    }
                    if let Some(v) = summary.get("r_sp_over_r200m").and_then(|x| x.as_f64()) {
                        payload.r_sp_over_r200m = v;
                    }
                    if let Some(v) = summary.get("r_steep_over_r200m").and_then(|x| x.as_f64()) {
                        payload.r_steep_over_r200m = v;
                    }
                    if let Some(v) = summary.get("min_dk14_slope").and_then(|x| x.as_f64()) {
                        payload.min_dk14_slope = v;
                    }
                }
                if let Some(ps) = val
                    .get("power_spectrum")
                    .and_then(|v| serde_json::from_value::<Vec<PowerSpectrumPoint>>(v.clone()).ok())
                {
                    if !ps.is_empty() {
                        payload.power_spectrum = ps;
                    }
                }
                if let Some(hmf) = val
                    .get("hmf_curve")
                    .and_then(|v| serde_json::from_value::<Vec<HmfPoint>>(v.clone()).ok())
                {
                    if !hmf.is_empty() {
                        payload.hmf_curve = hmf;
                    }
                }
                if let Some(conc) = val
                    .get("concentration_curve")
                    .and_then(|v| serde_json::from_value::<Vec<ConcentrationPoint>>(v.clone()).ok())
                {
                    if !conc.is_empty() {
                        payload.concentration_curve = conc;
                    }
                }
                if let Some(prof) = val
                    .get("profile_curve")
                    .and_then(|v| serde_json::from_value::<Vec<ProfilePoint>>(v.clone()).ok())
                {
                    if !prof.is_empty() {
                        payload.profile_curve = prof;
                    }
                }
                payload.engine_mode = "upstream".to_string();
                payload.engine_used = format!("upstream_colossus ({ver})");
            } else if backend_pref == BackendExecutionMode::Upstream {
                let err_msg = val
                    .get("error")
                    .and_then(|v| v.as_str())
                    .unwrap_or(
                        "Backend execution mode for colossus is set to 'upstream', but upstream colossus execution failed or is not installed. Install the managed 'cgm' environment or switch mode to 'auto' or 'preview'.",
                    );
                return (
                    StatusCode::SERVICE_UNAVAILABLE,
                    Json(serde_json::json!({ "error": err_msg })),
                )
                    .into_response();
            }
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
    async fn api_toolkits_colossus_run_and_status_work() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-colossus-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        let body_json = serde_json::json!({
            "cosmology_name": "planck18",
            "omega_m": 0.3111,
            "omega_b": 0.04897,
            "h": 0.6766,
            "sigma8": 0.8102,
            "n_s": 0.9665,
            "redshift": 0.2,
            "log10_halo_mass": 14.2,
            "gamma_accretion": 2.4,
            "mdef": "200m",
            "hmf_model": "tinker08",
            "conc_model": "diemer19",
            "include_bao": true,
            "grid_points": 48
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/colossus/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["cosmology_name"], "planck18");
        assert_eq!(val["power_spectrum"].as_array().unwrap().len(), 48);
        assert_eq!(val["hmf_curve"].as_array().unwrap().len(), 48);
        assert_eq!(val["concentration_curve"].as_array().unwrap().len(), 48);
        assert_eq!(val["profile_curve"].as_array().unwrap().len(), 48);
        assert!(val["r_sp_over_r200m"].as_f64().unwrap() > 0.5);
        assert!(val["run_colossus_py"]
            .as_str()
            .unwrap()
            .contains("colossus.cosmology"));
        assert!(val["bibtex"].as_str().unwrap().contains("Diemer2018Colossus"));

        // GET /api/toolkits/colossus/status
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/colossus/status")
            .body(Body::empty())
            .unwrap();
        let status_resp = app.oneshot(status_req).await.unwrap();
        assert_eq!(status_resp.status(), StatusCode::OK);
        let status_bytes = status_resp.into_body().collect().await.unwrap().to_bytes();
        let status_val: serde_json::Value = serde_json::from_slice(&status_bytes).unwrap();
        assert_eq!(status_val["native_available"], true);
        assert!(
            status_val.get("python_executable").is_none(),
            "status endpoint must never expose host python_executable path"
        );
        if let Some(py_ver) = status_val.get("python_version").and_then(|v| v.as_str()) {
            assert!(!py_ver.contains('/') && !py_ver.contains('\\'));
        }
        assert!(status_val["install_command"]
            .as_str()
            .unwrap()
            .contains("colossus"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn api_toolkits_colossus_variants_validation_and_prefer_upstream() {
        let tmp = crate::test_temp::unique_test_dir("cgs-colossus-variants");
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // 1. Variants: despali16 + dutton14 + 200c + include_bao=false + cosmology_name sanitization
        let body_a = serde_json::json!({
            "cosmology_name": "custom / ../bad!name",
            "omega_m": 0.2865,
            "omega_b": 0.04628,
            "h": 0.6932,
            "sigma8": 0.82,
            "n_s": 0.9608,
            "redshift": 0.5,
            "log10_halo_mass": 13.5,
            "gamma_accretion": 2.0,
            "mdef": "200c",
            "hmf_model": "despali16",
            "conc_model": "dutton14",
            "include_bao": false,
            "grid_points": 32,
            "prefer_upstream": true
        });
        let req_a = Request::builder()
            .method("POST")
            .uri("/api/toolkits/colossus/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_a.to_string()))
            .unwrap();
        let resp_a = app.clone().oneshot(req_a).await.unwrap();
        assert_eq!(resp_a.status(), StatusCode::OK);
        let val_a: serde_json::Value =
            serde_json::from_slice(&resp_a.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(val_a["cosmology_name"], "custom..badname");
        assert_eq!(val_a["mdef"], "200c");
        assert_eq!(val_a["hmf_model"], "despali16");
        assert_eq!(val_a["conc_model"], "dutton14");
        assert_eq!(val_a["power_spectrum"].as_array().unwrap().len(), 32);
        assert!(val_a["engine_mode"] == "analytical_preview" || val_a["engine_mode"] == "upstream");
        // include_bao: false -> pk_z == pk_no_wiggle_z
        let p0 = &val_a["power_spectrum"][12];
        assert!(
            (p0["pk_z"].as_f64().unwrap() - p0["pk_no_wiggle_z"].as_f64().unwrap()).abs() < 1e-12
        );

        // 2. ishiyama21 + vir + empty cosmology_name -> planck18 fallback
        let body_b = serde_json::json!({
            "cosmology_name": "!!!",
            "mdef": "vir",
            "hmf_model": "tinker08",
            "conc_model": "ishiyama21",
            "grid_points": 24
        });
        let req_b = Request::builder()
            .method("POST")
            .uri("/api/toolkits/colossus/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_b.to_string()))
            .unwrap();
        let resp_b = app.clone().oneshot(req_b).await.unwrap();
        assert_eq!(resp_b.status(), StatusCode::OK);
        let val_b: serde_json::Value =
            serde_json::from_slice(&resp_b.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(val_b["cosmology_name"], "planck18");
        assert_eq!(val_b["mdef"], "vir");
        assert_eq!(val_b["conc_model"], "ishiyama21");
        assert_eq!(val_b["hmf_curve"].as_array().unwrap().len(), 24);

        // 3. Invalid model enum & non-object payload -> 400
        for bad_body in ["[1, 2, 3]", r#"{"mdef":"500c"}"#, r#"{"omega_m":"nan"}"#] {
            let bad_req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/colossus/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(bad_body))
                .unwrap();
            let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
            assert_eq!(
                bad_resp.status(),
                StatusCode::BAD_REQUEST,
                "expected 400 for {bad_body}"
            );
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn api_toolkits_colossus_honors_backend_execution_mode() {
        let tmp = crate::test_temp::unique_test_dir("cgs-colossus-mode");
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // Preview mode must force analytical_preview even when prefer_upstream=true is requested
        let set_preview = Request::builder()
            .method("POST")
            .uri("/api/backends/mode")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "id": "colossus", "mode": "preview" }).to_string(),
            ))
            .unwrap();
        assert_eq!(
            app.clone().oneshot(set_preview).await.unwrap().status(),
            StatusCode::OK
        );

        let run_preview = Request::builder()
            .method("POST")
            .uri("/api/toolkits/colossus/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "prefer_upstream": true, "grid_points": 24 }).to_string(),
            ))
            .unwrap();
        let resp_preview = app.clone().oneshot(run_preview).await.unwrap();
        assert_eq!(resp_preview.status(), StatusCode::OK);
        let val_preview: serde_json::Value = serde_json::from_slice(
            &resp_preview.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(val_preview["engine_mode"], "analytical_preview");

        // Upstream mode must either return 200 with engine_mode=="upstream" or 503 when unavailable
        let set_upstream = Request::builder()
            .method("POST")
            .uri("/api/backends/mode")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "id": "colossus", "mode": "upstream" }).to_string(),
            ))
            .unwrap();
        assert_eq!(
            app.clone().oneshot(set_upstream).await.unwrap().status(),
            StatusCode::OK
        );

        let run_upstream = Request::builder()
            .method("POST")
            .uri("/api/toolkits/colossus/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(serde_json::json!({ "grid_points": 24 }).to_string()))
            .unwrap();
        let resp_upstream = app.oneshot(run_upstream).await.unwrap();
        let status_up = resp_upstream.status();
        let val_up: serde_json::Value = serde_json::from_slice(
            &resp_upstream.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        if status_up == StatusCode::OK {
            assert_eq!(val_up["engine_mode"], "upstream");
        } else {
            assert_eq!(status_up, StatusCode::SERVICE_UNAVAILABLE);
            assert!(val_up["error"].as_str().is_some());
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
