//! Axum HTTP handlers for the halotools / halomod HOD & Galaxy-Halo Clustering Studio:
//! - `GET /api/toolkits/halotools/status`: Cached, bounded-timeout Dual-Engine local probe
//!   reporting native Rust engine readiness and optional local Python `halotools` / `halomod`
//!   availability.
//! - `POST /api/toolkits/halotools/run`: Evaluates the Zheng+07 5-parameter HOD, 1-halo +
//!   2-halo galaxy power spectrum $P_{gg}(k)$, projected correlation function $w_p(r_p)$,
//!   derived bias $b_g(z)$ and satellite fraction $f_{\mathrm{sat}}$, and canonical
//!   `run_halotools.py` + BibTeX exporters.

use crate::backends_api::BackendExecutionMode;
use crate::cosmo_igm_upstream::{probe_managed_packages, run_upstream_cosmo_igm_worker_value};
use crate::AppState;
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::halotools_toolkit::{
    halotools_preset_request, run_halotools_toolkit, HalotoolsRequest, HalotoolsResult,
    HalotoolsSummary, HodMassPoint, HodSurveyPreset, PowerSpectrumPoint, ProjectedCorrPoint,
};
use serde::{Deserialize, Serialize};

/// Dual-Engine availability report for the halotools / halomod toolkit.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HalotoolsEngineStatus {
    pub native_engine: String,
    pub native_available: bool,
    pub python_available: bool,
    pub halotools_available: bool,
    pub halotools_version: Option<String>,
    pub halomod_available: bool,
    pub halomod_version: Option<String>,
    pub external_bridge_ready: bool,
    pub env_group: Option<String>,
    pub engine_mode: String,
    pub install_command: String,
}

#[cfg(test)]
#[derive(Debug, Deserialize)]
#[allow(dead_code)]
struct PyProbeOutput {
    halotools: Option<String>,
    halomod: Option<String>,
}

fn merge_json_objects(base: &mut serde_json::Value, overlay: serde_json::Value) {
    match (base, overlay) {
        (serde_json::Value::Object(base_map), serde_json::Value::Object(overlay_map)) => {
            for (k, v) in overlay_map {
                if let Some(existing) = base_map.get_mut(&k) {
                    if existing.is_object() && v.is_object() {
                        merge_json_objects(existing, v);
                    } else {
                        *existing = v;
                    }
                } else {
                    base_map.insert(k, v);
                }
            }
        }
        (base_slot, other) => {
            *base_slot = other;
        }
    }
}

fn resolve_halotools_request(raw: serde_json::Value) -> Result<HalotoolsRequest, String> {
    if !raw.is_object() {
        return Err("halotools request body must be a JSON object".to_string());
    }
    let base_req = match raw.get("preset") {
        Some(v) if !v.is_null() => {
            let preset: HodSurveyPreset = serde_json::from_value(v.clone())
                .map_err(|e| format!("invalid halotools preset: {e}"))?;
            halotools_preset_request(preset)
        }
        _ => HalotoolsRequest::default(),
    };
    let mut merged = serde_json::to_value(base_req)
        .map_err(|e| format!("failed to serialize halotools preset base: {e}"))?;
    merge_json_objects(&mut merged, raw);
    serde_json::from_value::<HalotoolsRequest>(merged)
        .map_err(|e| format!("invalid halotools request payload: {e}"))
}

/// Probe the managed `dyn` environment for `halotools` and `halomod` packages
/// with bounded subprocess timeout and zero raw host path exposure.
pub async fn detect_local_engine_status_async(state: &AppState) -> HalotoolsEngineStatus {
    let probe = probe_managed_packages(state, "halotools", &["halotools", "halomod"]).await;
    let halotools_version = probe.packages.get("halotools").cloned().flatten();
    let halomod_version = probe.packages.get("halomod").cloned().flatten();
    let halotools_available = halotools_version.is_some();
    let halomod_available = halomod_version.is_some();
    let ready = halotools_available || halomod_available;
    HalotoolsEngineStatus {
        native_engine: "cgs-core::halotools_toolkit (Rust Analytical Preview)".to_string(),
        native_available: true,
        python_available: probe.python_available,
        halotools_available,
        halotools_version,
        halomod_available,
        halomod_version,
        external_bridge_ready: ready,
        env_group: probe.env_group.map(str::to_string),
        engine_mode: if ready {
            "upstream_ready".to_string()
        } else {
            "analytical_preview".to_string()
        },
        install_command: "pip install halotools halomod".to_string(),
    }
}

/// `GET /api/toolkits/halotools/status`
pub async fn halotools_status_handler(State(state): State<AppState>) -> Response {
    let status = detect_local_engine_status_async(&state).await;
    (StatusCode::OK, Json(status)).into_response()
}

/// `POST /api/toolkits/halotools/run`
pub async fn halotools_run_handler(
    State(state): State<AppState>,
    Json(raw): Json<serde_json::Value>,
) -> Response {
    let backend_pref = match state.backends.mode_for("halotools") {
        BackendExecutionMode::Auto => state.backends.mode_for("halomod"),
        other => other,
    };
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

    let req = match resolve_halotools_request(raw) {
        Ok(req) => req,
        Err(msg) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
    };

    let req_clone = req.clone();
    let res = tokio::task::spawn_blocking(move || -> Result<HalotoolsResult, String> {
        run_halotools_toolkit(&req_clone)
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
                Json(serde_json::json!({ "error": format!("halotools toolkit worker failed: {e}") })),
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
                run_upstream_cosmo_igm_worker_value(&state, "halotools", upstream_req).await;
            if status == StatusCode::OK
                && val.get("ok").and_then(|v| v.as_bool()) == Some(true)
                && val.get("engine_mode").and_then(|v| v.as_str()) == Some("upstream")
            {
                let pkg = val
                    .get("package")
                    .and_then(|v| v.as_str())
                    .unwrap_or("halotools");
                let ver = val
                    .get("version")
                    .and_then(|v| v.as_str())
                    .unwrap_or("installed");
                if let Some(s) = val
                    .get("summary")
                    .and_then(|v| serde_json::from_value::<HalotoolsSummary>(v.clone()).ok())
                {
                    payload.summary = s;
                }
                if let Some(hod) = val
                    .get("hod_curve")
                    .and_then(|v| serde_json::from_value::<Vec<HodMassPoint>>(v.clone()).ok())
                {
                    if !hod.is_empty() {
                        payload.hod_curve = hod;
                    }
                }
                if let Some(pk) = val
                    .get("power_spectrum")
                    .and_then(|v| serde_json::from_value::<Vec<PowerSpectrumPoint>>(v.clone()).ok())
                {
                    if !pk.is_empty() {
                        payload.power_spectrum = pk;
                    }
                }
                if let Some(wp) = val
                    .get("projected_corr")
                    .and_then(|v| serde_json::from_value::<Vec<ProjectedCorrPoint>>(v.clone()).ok())
                {
                    if !wp.is_empty() {
                        payload.projected_corr = wp;
                    }
                }
                if let Some(up_rows) = val
                    .get("uploaded_results")
                    .and_then(|v| v.as_array())
                    .cloned()
                {
                    payload.uploaded_results = up_rows;
                }
                payload.engine_mode = "upstream".to_string();
                payload.engine_used = format!("upstream_{pkg} ({ver})");
            } else if backend_pref == BackendExecutionMode::Upstream {
                let err_msg = val
                    .get("error")
                    .and_then(|v| v.as_str())
                    .unwrap_or(
                        "Backend execution mode for halotools is set to 'upstream', but upstream halotools/halomod execution failed or is not installed. Install the managed 'dyn' environment or switch mode to 'auto' or 'preview'.",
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
    async fn api_toolkits_halotools_run_and_status_succeed() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-halotools-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        let body_json = serde_json::json!({
            "preset": "boss_cmass",
            "log_m_min": 13.09,
            "sigma_log_m": 0.596,
            "log_m0": 13.077,
            "log_m1": 14.00,
            "alpha": 1.013,
            "modulate_with_cen": true,
            "redshift": 0.57,
            "pi_max_mpc_h": 80.0,
            "halo_model": "tinker10"
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/halotools/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert!(val["summary"]["b_gal"].as_f64().unwrap() > 1.3);
        assert!(val["summary"]["f_sat"].as_f64().unwrap() >= 0.0);
        assert!(!val["hod_curve"].as_array().unwrap().is_empty());
        assert!(!val["power_spectrum"].as_array().unwrap().is_empty());
        assert!(!val["projected_corr"].as_array().unwrap().is_empty());
        assert!(val["run_halotools_py"]
            .as_str()
            .unwrap()
            .contains("PrebuiltHodModelFactory"));
        assert!(val["run_halotools_py"]
            .as_str()
            .unwrap()
            .contains("hod_model=\"Zheng05\""));
        assert!(val["run_halotools_py"]
            .as_str()
            .unwrap()
            .contains("\"central\": MODULATE_WITH_CEN"));
        assert!(!val["run_halotools_py"]
            .as_str()
            .unwrap()
            .contains("hod_model=\"Zheng07\""));
        assert!(val["bibtex"].as_str().unwrap().contains("Hearin2017Halotools"));

        // Out-of-range redshift returns 400 BAD_REQUEST
        let bad_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/halotools/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "redshift": 12.0 }).to_string(),
            ))
            .unwrap();
        let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
        assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);

        // GET /api/toolkits/halotools/status returns native readiness without leaking host paths
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/halotools/status")
            .body(Body::empty())
            .unwrap();
        let status_resp = app.oneshot(status_req).await.unwrap();
        assert_eq!(status_resp.status(), StatusCode::OK);
        let status_bytes = status_resp.into_body().collect().await.unwrap().to_bytes();
        let status_val: serde_json::Value = serde_json::from_slice(&status_bytes).unwrap();
        assert_eq!(status_val["native_available"], true);
        assert!(status_val["python_available"].is_boolean());
        assert!(
            status_val.get("python_executable").is_none(),
            "status payload must not expose raw host python_executable path"
        );
        assert!(status_val["install_command"]
            .as_str()
            .unwrap()
            .contains("halotools"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn halotools_status_probe_enforces_subprocess_timeout() {
        let start = std::time::Instant::now();
        let res = crate::api_helpers::probe_python_with_timeout::<super::PyProbeOutput>(
            "python3",
            &["-I", "-c", "import time; time.sleep(60)"],
            std::time::Duration::from_millis(120),
        )
        .await;
        assert!(res.is_none(), "hung subprocess should time out and return None");
        // The hung child sleeps 60 s: returning in under half that proves the deadline fired
        // (a tight wall-clock bound here flaked on loaded machines, #2776).
        assert!(
            start.elapsed() < std::time::Duration::from_secs(30),
            "probe timeout should bound execution promptly"
        );
    }

    #[tokio::test]
    async fn halotools_run_expands_presets_supports_variants_and_rejects_bad_inputs() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-halotools-variants-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // 1. Preset-only payload expands non-default preset values (boss_cmass -> z=0.57, log_m_min=13.09)
        for (preset, expected_z, expected_mmin) in [
            ("sdss_mr21", 0.10, 12.78),
            ("sdss_mr20", 0.05, 11.96),
            ("boss_cmass", 0.57, 13.09),
            ("desi_lrg", 0.70, 12.89),
            ("desi_elg", 1.00, 11.65),
        ] {
            let req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/halotools/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::json!({ "preset": preset }).to_string()))
                .unwrap();
            let resp = app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::OK, "preset={preset}");
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert!(
                (val["request"]["redshift"].as_f64().unwrap() - expected_z).abs() < 1e-6,
                "preset={preset} redshift mismatch"
            );
            assert!(
                (val["request"]["log_m_min"].as_f64().unwrap() - expected_mmin).abs() < 1e-6,
                "preset={preset} log_m_min mismatch"
            );
        }

        // 2. Sheth-Tormen, modulate_with_cen=false, sat_conc_ratio=1.8, uploaded_rows, prefer_upstream
        let variant_body = serde_json::json!({
            "preset": "desi_lrg",
            "halo_model": "sheth_tormen",
            "modulate_with_cen": false,
            "sat_conc_ratio": 1.8,
            "prefer_upstream": true,
            "uploaded_rows": [
                { "rp_mpc_h": 1.5, "wp_tot": 85.0, "wp_err": 10.0 }
            ]
        });
        let v_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/halotools/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(variant_body.to_string()))
            .unwrap();
        let v_resp = app.clone().oneshot(v_req).await.unwrap();
        assert_eq!(v_resp.status(), StatusCode::OK);
        let v_bytes = v_resp.into_body().collect().await.unwrap().to_bytes();
        let v_val: serde_json::Value = serde_json::from_slice(&v_bytes).unwrap();
        assert_eq!(v_val["request"]["halo_model"], "sheth_tormen");
        assert_eq!(v_val["request"]["modulate_with_cen"], false);
        assert_eq!(v_val["summary"]["uploaded_evaluated"], 1);
        assert!(v_val["run_halotools_py"].as_str().unwrap().contains("hmf_model=\"SMT\""));

        // 3. Invalid preset, non-object JSON, and malformed JSON return 400 BAD_REQUEST
        for bad_body in [
            serde_json::json!({ "preset": "nonexistent_survey" }).to_string(),
            "[1, 2, 3]".to_string(),
            "{not valid json".to_string(),
        ] {
            let bad_req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/halotools/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(bad_body.clone()))
                .unwrap();
            let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
            assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST, "body={bad_body}");
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn api_toolkits_halotools_honors_backend_execution_mode_and_engine_mode() {
        let tmp = crate::test_temp::unique_test_dir("cgs-halotools-mode");
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // Preview mode must force analytical_preview even when prefer_upstream=true
        let set_preview = Request::builder()
            .method("POST")
            .uri("/api/backends/mode")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "id": "halotools", "mode": "preview" }).to_string(),
            ))
            .unwrap();
        assert_eq!(
            app.clone().oneshot(set_preview).await.unwrap().status(),
            StatusCode::OK
        );

        let run_preview = Request::builder()
            .method("POST")
            .uri("/api/toolkits/halotools/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "preset": "boss_cmass", "prefer_upstream": true }).to_string(),
            ))
            .unwrap();
        let resp_preview = app.clone().oneshot(run_preview).await.unwrap();
        assert_eq!(resp_preview.status(), StatusCode::OK);
        let val_preview: serde_json::Value = serde_json::from_slice(
            &resp_preview.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(val_preview["engine_mode"], "analytical_preview");

        // Upstream mode must return 200 with engine_mode=="upstream" or 503 when unavailable
        let set_upstream = Request::builder()
            .method("POST")
            .uri("/api/backends/mode")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "id": "halotools", "mode": "upstream" }).to_string(),
            ))
            .unwrap();
        assert_eq!(
            app.clone().oneshot(set_upstream).await.unwrap().status(),
            StatusCode::OK
        );

        let run_upstream = Request::builder()
            .method("POST")
            .uri("/api/toolkits/halotools/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "preset": "boss_cmass" }).to_string(),
            ))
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
