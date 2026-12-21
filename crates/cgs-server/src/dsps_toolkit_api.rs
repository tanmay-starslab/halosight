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

use crate::cosmo_igm_upstream::{probe_managed_packages, run_managed_python_worker_value};
use crate::AppState;
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::dsps_toolkit::{
    detect_local_dsps_bridge, resolve_dsps_request_from_json, run_dsps_toolkit, DspsBridgeStatus,
    DspsToolkitResult,
};

/// `GET /api/toolkits/dsps/status`
pub async fn dsps_status_handler(State(state): State<AppState>) -> Response {
    if state.envs.managed_python_for_toolkit("dsps").is_some() {
        let probe = probe_managed_packages(&state, "dsps", &["dsps", "diffstar", "jax"]).await;
        let dsps_version = probe.packages.get("dsps").cloned().flatten();
        let diffstar_version = probe.packages.get("diffstar").cloned().flatten();
        let jax_version = probe.packages.get("jax").cloned().flatten();
        let dsps_available = dsps_version.is_some();
        let diffstar_available = diffstar_version.is_some();
        let jax_available = jax_version.is_some();
        let status = DspsBridgeStatus {
            native_engine:
                "cgs-core::dsps_toolkit (Native Rust Analytical Diffstar SFH + Preview SSP + Dust)"
                    .to_string(),
            native_available: true,
            python_version: probe.python_version,
            dsps_available,
            dsps_version,
            diffstar_available,
            diffstar_version,
            jax_available,
            jax_version,
            external_bridge_ready: dsps_available && diffstar_available && jax_available,
            install_command: "pip install dsps diffstar jax jaxlib".to_string(),
        };
        return (StatusCode::OK, Json(status)).into_response();
    }
    let res = tokio::task::spawn_blocking(detect_local_dsps_bridge).await;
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
    let choice = crate::toolkit_guard::choose_engine_for("dsps", backend_pref, &raw);
    let prefer_upstream = choice != crate::toolkit_guard::EngineChoice::Preview;
    let strict_upstream = choice == crate::toolkit_guard::EngineChoice::RequireUpstream;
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
        } else if strict_upstream {
            let err_status = if status == StatusCode::GATEWAY_TIMEOUT {
                StatusCode::GATEWAY_TIMEOUT
            } else {
                StatusCode::SERVICE_UNAVAILABLE
            };
            let err_msg = val
                .get("error")
                .and_then(|v| v.as_str())
                .unwrap_or("Upstream execution for dsps was requested, but dsps/jax is not installed in the managed 'jax' environment.");
            return (
                err_status,
                Json(serde_json::json!({ "error": err_msg })),
            )
                .into_response();
        } else {
            let err_msg = val
                .get("error")
                .and_then(|v| v.as_str())
                .unwrap_or("upstream dsps worker unavailable");
            let fallback_reason =
                crate::toolkit_guard::fallback_reason("dsps", status, err_msg);
            if let Ok(mut out_val) = serde_json::to_value(&payload) {
                if let Some(obj) = out_val.as_object_mut() {
                    obj.insert(
                        "fallback_reason".to_string(),
                        serde_json::json!(fallback_reason),
                    );
                }
                return (StatusCode::OK, Json(out_val)).into_response();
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

    #[tokio::test]
    async fn api_toolkits_dsps_prefer_upstream_and_engine_mode_honest_fallback() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-dsps-upstream-fallback-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // Auto mode + prefer_upstream=true falls back honestly when dsps is absent
        let pref_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/dsps/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "preset_id": "highz_jwst_z6", "prefer_upstream": true })
                    .to_string(),
            ))
            .unwrap();
        let pref_resp = app.clone().oneshot(pref_req).await.unwrap();
        assert_eq!(pref_resp.status(), StatusCode::OK);
        let pref_val: serde_json::Value =
            serde_json::from_slice(&pref_resp.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        let eng = pref_val["engine_used"].as_str().unwrap_or("");
        assert!(
            eng.starts_with("upstream_dsps (") || pref_val["fallback_reason"].is_string(),
            "unexpected fallback payload: {pref_val}"
        );

        // Auto mode + engine_mode="upstream" is strict (RequireUpstream): 503 when absent
        if pref_val["engine_mode"] != "upstream" && !eng.starts_with("upstream_dsps (") {
            let strict_req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/dsps/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "preset_id": "highz_jwst_z6", "engine_mode": "upstream" })
                        .to_string(),
                ))
                .unwrap();
            let strict_resp = app.oneshot(strict_req).await.unwrap();
            assert_eq!(strict_resp.status(), StatusCode::SERVICE_UNAVAILABLE);
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn api_toolkits_dsps_dual_engine_mock_parity() {
        use std::os::unix::fs::PermissionsExt;

        if std::env::var_os("CGS_PYTHON").is_some_and(|v| !v.to_string_lossy().trim().is_empty()) {
            return;
        }
        let tmp = std::env::temp_dir().join(format!(
            "cgs-dsps-mock-parity-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let root = tmp.join("managed_envs");
        let name = "1111111111111111-1111111111111111";
        let group = root.join("envs").join("jax");
        let bin = group.join(name).join("venv").join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o700)).unwrap();
        let mode_file = tmp.join("worker_mode");
        std::fs::write(&mode_file, "sps").unwrap();
        let py = bin.join("python");
        let shim = format!(
            r#"#!/bin/sh
case "$*" in
  *find_spec*)
    if [ "$(cat {mode})" = "probe_fail" ]; then exit 1; fi
    echo '{{"python_version":"3.12.1","packages":{{"dsps":"0.4.8","diffstar":"1.0.3","jax":"0.12.1"}}}}'; exit 0;;
esac
cat >/dev/null
case "$(cat {mode})" in
  sps) echo '{{"ok":true,"toolkit":"dsps","engine_mode":"upstream","version":"0.4.8","t_obs_gyr":8.41,"upstream_scope":"sps","ssp_file":"ssp.h5","sed_samples":[]}}';;
  cosmo) echo '{{"ok":true,"toolkit":"dsps","engine_mode":"upstream","version":"0.4.8","t_obs_gyr":8.42,"upstream_scope":"cosmology_dust"}}';;
  *) echo '{{"ok":false,"toolkit":"dsps","engine_mode":"analytical_preview","error":"mock dsps failure"}}';;
esac
"#,
            mode = mode_file.display()
        );
        std::fs::write(&py, shim).unwrap();
        std::fs::set_permissions(&py, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::write(group.join("current"), format!("{name}\n")).unwrap();

        let envs = crate::envs::EnvsManager::new(Some(root), crate::envs::bundled_groups());
        let state = AppState::new(tmp.clone(), tmp.join("ui")).with_envs_manager(envs);
        let app = build_router(state);

        // Status fast-probes managed jax env without timing out on heavy imports
        let st_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/toolkits/dsps/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(st_resp.status(), StatusCode::OK);
        let st_val: serde_json::Value =
            serde_json::from_slice(&st_resp.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(st_val["dsps_available"], true);
        assert_eq!(st_val["dsps_version"], "0.4.8");
        assert_eq!(st_val["diffstar_version"], "1.0.3");
        assert_eq!(st_val["jax_version"], "0.12.1");
        assert_eq!(st_val["external_bridge_ready"], true);
        assert_eq!(st_val["engine"]["upstream_importable"], true);

        async fn post(app: &axum::Router, uri: &str, body: serde_json::Value) -> (StatusCode, serde_json::Value) {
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
            let val = serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
            (status, val)
        }

        // Auto + {} defaults to upstream for dsps
        let (st, v) = post(&app, "/api/toolkits/dsps/run", serde_json::json!({})).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(v["engine_mode"], "upstream");
        assert_eq!(v["engine_used"], "upstream_dsps (0.4.8)");
        assert_eq!(v["upstream_scope"], "sps");
        assert_eq!(v["env_group"], "jax");
        assert_eq!(v["engine_provenance"]["kind"], "upstream");

        // Auto + prefer_upstream=false and engine_mode="preview" stay native preview
        for body in [
            serde_json::json!({ "prefer_upstream": false }),
            serde_json::json!({ "engine_mode": "preview", "prefer_upstream": true }),
        ] {
            let (st, v) = post(&app, "/api/toolkits/dsps/run", body).await;
            assert_eq!(st, StatusCode::OK);
            assert_eq!(v["engine_mode"], "native_analytical_preview");
            assert_eq!(v["engine_provenance"]["kind"], "preview");
        }

        // cosmology_dust scope stays honest preview headline while recording upstream_dsps
        std::fs::write(&mode_file, "cosmo").unwrap();
        let (st, v) = post(
            &app,
            "/api/toolkits/dsps/run",
            serde_json::json!({ "prefer_upstream": true }),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(v["engine_mode"], "native_analytical_preview");
        assert_eq!(v["engine_used"], "upstream_dsps (0.4.8)");
        assert_eq!(v["upstream_scope"], "cosmology_dust");
        assert_eq!(v["engine_provenance"]["kind"], "preview");

        // Failure handling: prefer_upstream=true falls back with reason; engine_mode="upstream" -> 503
        std::fs::write(&mode_file, "fail").unwrap();
        let (st, v) = post(
            &app,
            "/api/toolkits/dsps/run",
            serde_json::json!({ "prefer_upstream": true }),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(v["engine_mode"], "native_analytical_preview");
        assert!(v["fallback_reason"]
            .as_str()
            .is_some_and(|r| r.contains("mock dsps failure")));

        let (st, _) = post(
            &app,
            "/api/toolkits/dsps/run",
            serde_json::json!({ "engine_mode": "upstream" }),
        )
        .await;
        assert_eq!(st, StatusCode::SERVICE_UNAVAILABLE);

        // Saved backend mode overrides request flags
        let _ = post(
            &app,
            "/api/backends/mode",
            serde_json::json!({ "toolkit": "dsps", "mode": "preview" }),
        )
        .await;
        std::fs::write(&mode_file, "sps").unwrap();
        let (st, v) = post(
            &app,
            "/api/toolkits/dsps/run",
            serde_json::json!({ "engine_mode": "upstream" }),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(v["engine_mode"], "native_analytical_preview");

        let _ = post(
            &app,
            "/api/backends/mode",
            serde_json::json!({ "toolkit": "dsps", "mode": "upstream" }),
        )
        .await;
        std::fs::write(&mode_file, "fail").unwrap();
        let (st, _) = post(
            &app,
            "/api/toolkits/dsps/run",
            serde_json::json!({ "engine_mode": "preview" }),
        )
        .await;
        assert_eq!(st, StatusCode::SERVICE_UNAVAILABLE);

        // When the managed env probe fails/times out, dsps status must not fall back to host PATH
        std::fs::write(&mode_file, "probe_fail").unwrap();
        let st_fail = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/toolkits/dsps/status?nocache=1")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(st_fail.status(), StatusCode::OK);
        let st_fail_val: serde_json::Value =
            serde_json::from_slice(&st_fail.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(st_fail_val["dsps_available"], false);
        assert_eq!(st_fail_val["external_bridge_ready"], false);
        assert!(st_fail_val["python_version"].is_null());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn api_toolkits_dsps_real_env_parity() {
        let Ok(root) = std::env::var("CGS_REAL_ENVS_DIR") else {
            return;
        };
        if std::env::var_os("CGS_PYTHON").is_some_and(|v| !v.to_string_lossy().trim().is_empty()) {
            return;
        }
        let tmp = std::env::temp_dir().join(format!(
            "cgs-dsps-real-parity-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let envs = crate::envs::EnvsManager::new(
            Some(std::path::PathBuf::from(root)),
            crate::envs::bundled_groups(),
        );
        let state = AppState::new(tmp.clone(), tmp.join("ui")).with_envs_manager(envs);
        let app = build_router(state);

        let st_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/toolkits/dsps/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(st_resp.status(), StatusCode::OK);
        let st_val: serde_json::Value =
            serde_json::from_slice(&st_resp.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(st_val["dsps_available"], true, "status={st_val}");
        assert_eq!(st_val["dsps_version"], "0.4.8", "status={st_val}");
        assert_eq!(st_val["jax_available"], true, "status={st_val}");
        assert_eq!(st_val["engine"]["upstream_importable"], true);
        assert!(st_val.get("python_executable").is_none());

        for body in [
            serde_json::json!({ "preset_id": "quenched_elliptical_z05", "prefer_upstream": true }),
            serde_json::json!({ "preset_id": "quenched_elliptical_z05", "engine_mode": "upstream" }),
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/toolkits/dsps/run")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(body.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let v: serde_json::Value =
                serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes())
                    .unwrap();
            assert_eq!(v["engine_used"], "upstream_dsps (0.4.8)", "payload={v}");
            assert_eq!(v["env_group"], "jax");
            let scope = v["upstream_scope"].as_str().unwrap_or("");
            assert!(scope == "sps" || scope == "cosmology_dust", "scope={scope}");
            if scope == "sps" {
                assert_eq!(v["engine_mode"], "upstream");
                assert_eq!(v["engine_provenance"]["kind"], "upstream", "payload={v}");
            } else {
                assert_eq!(v["engine_mode"], "native_analytical_preview");
                assert_eq!(v["engine_provenance"]["kind"], "preview", "payload={v}");
            }
        }

        for body in [
            serde_json::json!({ "preset_id": "quenched_elliptical_z05", "prefer_upstream": false }),
            serde_json::json!({ "preset_id": "quenched_elliptical_z05", "engine_mode": "preview" }),
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/toolkits/dsps/run")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(body.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let v: serde_json::Value =
                serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes())
                    .unwrap();
            assert_eq!(v["engine_mode"], "native_analytical_preview");
            assert_eq!(v["engine_provenance"]["kind"], "preview");
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
