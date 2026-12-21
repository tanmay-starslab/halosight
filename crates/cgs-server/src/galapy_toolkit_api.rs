//! Axum HTTP handlers for the GalaPy Panchromatic UV-to-Radio SED Modeling &
//! Dust Attenuation Studio (Ronconi et al. 2024; Charlot & Fall 2000):
//! - `GET /api/toolkits/galapy/status`: Local Python `galapy` / `astropy` detection probe
//!   (honoring `CGS_PYTHON` before `PATH`) and native Rust analytical preview readiness.
//! - `POST /api/toolkits/galapy/run`: Synthesizes panchromatic UV-to-radio SEDs using the
//!   native Rust analytical preview engine, or executes real upstream `galapy-fit` via
//!   `scripts/upstream_galapy_worker.py` when backend mode is `Upstream` or JSON
//!   `prefer_upstream=true` / `engine_mode="upstream"` is requested.

use crate::cosmo_igm_upstream::run_managed_python_worker_value;
use crate::AppState;
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::galapy_toolkit::{
    detect_local_galapy_bridge, galapy_presets, run_galapy_toolkit, GalapyToolkitRequest,
    GalapyToolkitResult,
};
use std::process::Stdio;
use std::time::Duration;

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

fn resolve_galapy_request(raw: serde_json::Value) -> Result<GalapyToolkitRequest, String> {
    if !raw.is_object() {
        return Err("galapy request body must be a JSON object".to_string());
    }
    let base_req = raw
        .get("preset_id")
        .and_then(|v| v.as_str())
        .and_then(|id| {
            galapy_presets()
                .into_iter()
                .find(|p| p.id == id)
                .map(|p| p.request)
        })
        .unwrap_or_default();
    let mut merged = serde_json::to_value(base_req)
        .map_err(|e| format!("failed to serialize galapy preset base: {e}"))?;
    merge_json_objects(&mut merged, raw);
    serde_json::from_value::<GalapyToolkitRequest>(merged)
        .map_err(|e| format!("invalid galapy request payload: {e}"))
}

fn sanitize_galapy_version(raw: &str) -> String {
    let trimmed = raw.trim();
    if !trimmed.is_empty()
        && trimmed.len() <= 48
        && !trimmed.contains('/')
        && !trimmed.contains('\\')
    {
        trimmed.to_string()
    } else {
        "installed".to_string()
    }
}

/// Fast metadata-only probe of HaloSight's managed `sed` env for `galapy-fit` and `astropy`.
/// Uses `find_spec` + `importlib.metadata.version` (avoiding slow cold imports) and honors the
/// same `*find_spec*` JSON contract as `cosmo_igm_upstream::probe_managed_packages`.
async fn probe_managed_galapy_bridge(
    python_exe: &std::path::Path,
    group: &'static str,
) -> cgs_core::galapy_toolkit::GalapyBridgeStatus {
    let probe_code = r#"import importlib.metadata as md, importlib.util as iu, json, sys
galapy_ver = None
if iu.find_spec("galapy") is not None:
    for dist in ("galapy-fit", "galapy"):
        try:
            galapy_ver = md.version(dist)
            break
        except Exception:
            pass
    if not galapy_ver:
        galapy_ver = "installed"
astropy_ver = None
if iu.find_spec("astropy") is not None:
    try:
        astropy_ver = md.version("astropy")
    except Exception:
        astropy_ver = "installed"
ver = f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}"
print(json.dumps({"python_version": ver, "packages": {"galapy": galapy_ver, "astropy": astropy_ver}}))"#;

    let mut cmd = tokio::process::Command::new(python_exe);
    cmd.args(crate::cosmo_igm_upstream::python_isolation_args(Some(group)))
        .args(["-c", probe_code])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    crate::upstream_runner::configure_sanitized_python_env(&mut cmd);
    crate::envs::isolate_managed_python(&mut cmd, Some(group));

    let parsed: Option<serde_json::Value> =
        match tokio::time::timeout(Duration::from_secs(3), cmd.output()).await {
            Ok(Ok(out)) if out.status.success() => serde_json::from_slice(&out.stdout).ok(),
            _ => None,
        };

    let galapy_ver = parsed
        .as_ref()
        .and_then(|v| v.get("packages"))
        .and_then(|p| p.get("galapy"))
        .and_then(|v| v.as_str())
        .map(sanitize_galapy_version);
    let astropy_ok = parsed
        .as_ref()
        .and_then(|v| v.get("packages"))
        .and_then(|p| p.get("astropy"))
        .and_then(|v| v.as_str())
        .is_some();
    let python_galapy_available = galapy_ver.is_some();
    let active_engine = if let Some(ref v) = galapy_ver {
        format!(
            "Native Rust Analytical Preview (managed '{group}' env galapy-fit {v} available via prefer_upstream / engine_mode=upstream)"
        )
    } else {
        "Native Rust Analytical Preview (built-in GalaPy-inspired SED model)".to_string()
    };
    let probe_notes = if let Some(ref v) = galapy_ver {
        format!(
            "Managed '{group}' env provides galapy-fit ({v}); pass prefer_upstream=true or engine_mode=\"upstream\" (or set backend mode to upstream) to run upstream_galapy_worker.py."
        )
    } else {
        format!(
            "Interactive Run executes the built-in analytical Rust SED preview; galapy-fit is not installed in the managed '{group}' env."
        )
    };

    cgs_core::galapy_toolkit::GalapyBridgeStatus {
        toolkit: "galapy".to_string(),
        native_available: true,
        native_engine: "cgs-core::galapy_toolkit".to_string(),
        python_galapy_available,
        python_galapy_version: galapy_ver,
        python_astropy_available: astropy_ok,
        active_engine,
        install_command: "pip install galapy-fit astropy".to_string(),
        probe_notes,
    }
}

/// `GET /api/toolkits/galapy/status`
pub async fn galapy_status_handler(State(state): State<AppState>) -> Response {
    if let Some((group, py_path)) = state.envs.managed_python_for_toolkit("galapy") {
        let status = probe_managed_galapy_bridge(&py_path, group).await;
        return (StatusCode::OK, Json(status)).into_response();
    }
    let res = tokio::task::spawn_blocking(detect_local_galapy_bridge).await;
    match res {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("galapy bridge probe failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/toolkits/galapy/run`
pub async fn galapy_run_handler(
    State(state): State<AppState>,
    Json(raw): Json<serde_json::Value>,
) -> Response {
    let backend_pref = crate::toolkit_guard::backend_mode(&state, "galapy");
    let choice = crate::toolkit_guard::choose_engine_for("galapy", backend_pref, &raw);
    let prefer_upstream = choice != crate::toolkit_guard::EngineChoice::Preview;
    let strict_upstream = choice == crate::toolkit_guard::EngineChoice::RequireUpstream;
    let req = match resolve_galapy_request(raw) {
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
    let res = tokio::task::spawn_blocking(move || -> Result<GalapyToolkitResult, String> {
        run_galapy_toolkit(&req_clone)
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
                Json(serde_json::json!({ "error": format!("galapy worker failed: {e}") })),
            )
                .into_response();
        }
    };

    if prefer_upstream {
        let sfh_kind = serde_json::to_value(req.sfh_kind)
            .ok()
            .and_then(|v| v.as_str().map(str::to_string))
            .unwrap_or_else(|| "in_situ".to_string());
        let up_req = serde_json::json!({
            "preset_id": req.preset_id,
            "sfh_kind": sfh_kind,
            "age_gyr": req.age_gyr,
            "tau_star_gyr": req.tau_star_gyr,
            "psi_max_msun_yr": req.psi_max_msun_yr,
            "redshift": req.redshift,
            "tau_v_ism": req.tau_v_ism,
        });
        let (status, val) = run_managed_python_worker_value(
            &state,
            "galapy",
            "upstream_galapy_worker.py",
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
            if let Some(d_l) = val.get("luminosity_distance_mpc").and_then(|v| v.as_f64()) {
                payload.summary.luminosity_distance_mpc = d_l;
            }
            let is_full_gxy =
                val.get("execution_path").and_then(|v| v.as_str()) == Some("galapy.Galaxy.GXY");
            payload.engine_used = format!("upstream_galapy ({ver})");
            if let Ok(mut out_val) = serde_json::to_value(&payload) {
                if let Some(obj) = out_val.as_object_mut() {
                    obj.insert(
                        "engine_mode".to_string(),
                        serde_json::json!(if is_full_gxy {
                            "upstream"
                        } else {
                            "native_analytical_preview"
                        }),
                    );
                    obj.insert("upstream_version".to_string(), serde_json::json!(ver));
                    if let Some(note) = val.get("provenance_note") {
                        obj.insert("provenance_note".to_string(), note.clone());
                    }
                    if let Some(path) = val.get("execution_path") {
                        obj.insert("upstream_execution_path".to_string(), path.clone());
                    }
                    if let Some(samples) = val.get("sed_samples") {
                        obj.insert("upstream_sed_samples".to_string(), samples.clone());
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
                .unwrap_or("Upstream execution for galapy was requested, but galapy-fit is not installed in the managed 'sed' environment.");
            return (
                err_status,
                Json(serde_json::json!({ "error": err_msg })),
            )
                .into_response();
        } else {
            let err_msg = val
                .get("error")
                .and_then(|v| v.as_str())
                .unwrap_or("upstream galapy worker unavailable");
            let fallback_reason =
                crate::toolkit_guard::fallback_reason("galapy", status, err_msg);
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
    async fn api_toolkits_galapy_run_and_status_succeed() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-galapy-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // 1. POST /api/toolkits/galapy/run with custom parameters
        let body_json = serde_json::json!({
            "preset_id": "local_starburst",
            "sfh_kind": "in_situ",
            "age_gyr": 0.35,
            "tau_star_gyr": 0.25,
            "psi_max_msun_yr": 18.0,
            "redshift": 0.01,
            "tau_v_bc": 2.0,
            "tau_v_ism": 0.65,
            "t_dust_bc_k": 52.0,
            "t_dust_ism_k": 26.0,
            "f_pah": 0.11,
            "include_radio": true
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/galapy/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["preset_id"], "local_starburst");
        assert!(val["sed"].as_array().unwrap().len() >= 200);
        assert_eq!(val["photometry"].as_array().unwrap().len(), 25);
        let eb_err = val["summary"]["energy_balance_rel_err"].as_f64().unwrap();
        assert!(eb_err < 1.0e-5, "energy balance rel err = {eb_err}");
        assert!(val["run_galapy_py"]
            .as_str()
            .unwrap()
            .contains("from galapy.Galaxy import GXY"));
        assert!(val["bibtex"].as_str().unwrap().contains("Ronconi2024galapy"));

        // 1b. Preset-only JSON payload expands local_starburst redshift & SFH parameters
        let preset_only_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/galapy/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "preset_id": "local_starburst" }).to_string(),
            ))
            .unwrap();
        let preset_only_resp = app.clone().oneshot(preset_only_req).await.unwrap();
        assert_eq!(preset_only_resp.status(), StatusCode::OK);
        let po_bytes = preset_only_resp.into_body().collect().await.unwrap().to_bytes();
        let po_val: serde_json::Value = serde_json::from_slice(&po_bytes).unwrap();
        assert_eq!(po_val["preset_id"], "local_starburst");
        assert!((po_val["summary"]["redshift"].as_f64().unwrap() - 0.01).abs() < 1e-6);

        // 2. Invalid out-of-bounds and unsafe preset_id must return 400 BAD_REQUEST
        for invalid_body in [
            serde_json::json!({ "redshift": 99.0 }),
            serde_json::json!({ "tau_v_bc": -2.0 }),
            serde_json::json!({ "preset_id": "bad\"\"\"\nimport os" }),
            serde_json::json!({ "t_dust_ism_k": 500.0 }),
        ] {
            let bad_req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/galapy/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(invalid_body.to_string()))
                .unwrap();
            let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
            assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);
        }

        // 3. GET /api/toolkits/galapy/status returns native + optional bridge status without host paths
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/galapy/status")
            .body(Body::empty())
            .unwrap();
        let status_resp = app.oneshot(status_req).await.unwrap();
        assert_eq!(status_resp.status(), StatusCode::OK);
        let status_bytes = status_resp.into_body().collect().await.unwrap().to_bytes();
        let status_val: serde_json::Value = serde_json::from_slice(&status_bytes).unwrap();
        assert_eq!(status_val["native_available"], true);
        assert_eq!(status_val["toolkit"], "galapy");
        assert!(
            !status_val["active_engine"]
                .as_str()
                .unwrap()
                .to_ascii_lowercase()
                .contains("dual-engine"),
            "status active_engine must not claim Dual-Engine"
        );
        assert!(status_val["install_command"]
            .as_str()
            .unwrap()
            .contains("galapy"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn api_toolkits_galapy_prefer_upstream_and_engine_mode_honest_fallback() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-galapy-upstream-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // Auto mode: prefer_upstream=true falls back honestly with fallback_reason when absent;
        // engine_mode="upstream" is strict (RequireUpstream) and returns 503 when absent.
        let pref_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/galapy/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "preset_id": "local_starburst", "prefer_upstream": true })
                    .to_string(),
            ))
            .unwrap();
        let pref_resp = app.clone().oneshot(pref_req).await.unwrap();
        assert_eq!(pref_resp.status(), StatusCode::OK);
        let pref_bytes = pref_resp.into_body().collect().await.unwrap().to_bytes();
        let pref_val: serde_json::Value = serde_json::from_slice(&pref_bytes).unwrap();
        let eng = pref_val["engine_used"].as_str().unwrap_or("");
        assert!(
            eng.starts_with("upstream_galapy (")
                || (eng.contains("analytical") && pref_val["fallback_reason"].is_string()),
            "unexpected engine_used/fallback: {pref_val}"
        );

        if !eng.starts_with("upstream_galapy (") {
            let strict_req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/galapy/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "preset_id": "local_starburst", "engine_mode": "upstream" })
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
    async fn api_toolkits_galapy_dual_engine_mock_parity() {
        use std::os::unix::fs::PermissionsExt;

        if std::env::var_os("CGS_PYTHON").is_some_and(|v| !v.to_string_lossy().trim().is_empty()) {
            return;
        }
        let tmp = std::env::temp_dir().join(format!(
            "cgs-galapy-mock-parity-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let root = tmp.join("managed_envs");
        let name = "2222222222222222-2222222222222222";
        let group = root.join("envs").join("sed");
        let bin = group.join(name).join("venv").join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o700)).unwrap();
        let mode_file = tmp.join("worker_mode");
        std::fs::write(&mode_file, "gxy").unwrap();
        let py = bin.join("python");
        let shim = format!(
            r#"#!/bin/sh
case "$*" in
  *find_spec*) echo '{{"python_version":"3.12.1","packages":{{"galapy":"0.6.3","astropy":"8.0.3"}}}}'; exit 0;;
esac
cat >/dev/null
case "$(cat {mode})" in
  gxy) echo '{{"ok":true,"toolkit":"galapy","engine_mode":"upstream","version":"0.6.3","execution_path":"galapy.Galaxy.GXY","luminosity_distance_mpc":6791.0,"sed_samples":[{{"lambda_obs_um":1.0,"fnu_mjy":0.5}}]}}';;
  csm) echo '{{"ok":true,"toolkit":"galapy","engine_mode":"upstream","version":"0.6.3","execution_path":"galapy.Cosmology.CSM+StarFormationHistory.SFH","luminosity_distance_mpc":6791.0}}';;
  *) echo '{{"ok":false,"toolkit":"galapy","engine_mode":"analytical_preview","error":"mock galapy failure"}}';;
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

        // Status detects managed sed env galapy-fit 0.6.3 + astropy
        let st_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/toolkits/galapy/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(st_resp.status(), StatusCode::OK);
        let st_val: serde_json::Value =
            serde_json::from_slice(&st_resp.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(st_val["python_galapy_available"], true);
        assert_eq!(st_val["python_galapy_version"], "0.6.3");
        assert_eq!(st_val["python_astropy_available"], true);
        assert_eq!(st_val["engine"]["upstream_importable"], true);
        assert!(
            !st_val["active_engine"]
                .as_str()
                .unwrap()
                .to_ascii_lowercase()
                .contains("dual-engine")
        );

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

        // Auto + {} stays native preview for galapy (default_upstream=false)
        let (st, v) = post(&app, "/api/toolkits/galapy/run", serde_json::json!({})).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(v["engine_provenance"]["kind"], "preview");

        // Auto + prefer_upstream=true runs GXY upstream
        let (st, v) = post(
            &app,
            "/api/toolkits/galapy/run",
            serde_json::json!({ "prefer_upstream": true }),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(v["engine_mode"], "upstream");
        assert_eq!(v["engine_used"], "upstream_galapy (0.6.3)");
        assert_eq!(v["upstream_execution_path"], "galapy.Galaxy.GXY");
        assert_eq!(v["env_group"], "sed");
        assert_eq!(v["engine_provenance"]["kind"], "upstream");

        // CSM+SFH partial path keeps engine_mode honest while reporting upstream_galapy
        std::fs::write(&mode_file, "csm").unwrap();
        let (st, v) = post(
            &app,
            "/api/toolkits/galapy/run",
            serde_json::json!({ "prefer_upstream": true }),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(v["engine_mode"], "native_analytical_preview");
        assert_eq!(v["engine_used"], "upstream_galapy (0.6.3)");
        assert_eq!(
            v["upstream_execution_path"],
            "galapy.Cosmology.CSM+StarFormationHistory.SFH"
        );
        assert_eq!(v["engine_provenance"]["kind"], "preview");

        // engine_mode="preview" overrides prefer_upstream=true
        std::fs::write(&mode_file, "gxy").unwrap();
        let (st, v) = post(
            &app,
            "/api/toolkits/galapy/run",
            serde_json::json!({ "engine_mode": "preview", "prefer_upstream": true }),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(v["engine_provenance"]["kind"], "preview");

        // Failure handling: prefer_upstream=true falls back with reason; engine_mode="upstream" -> 503
        std::fs::write(&mode_file, "fail").unwrap();
        let (st, v) = post(
            &app,
            "/api/toolkits/galapy/run",
            serde_json::json!({ "prefer_upstream": true }),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert!(v["fallback_reason"]
            .as_str()
            .is_some_and(|r| r.contains("mock galapy failure")));

        let (st, _) = post(
            &app,
            "/api/toolkits/galapy/run",
            serde_json::json!({ "engine_mode": "upstream" }),
        )
        .await;
        assert_eq!(st, StatusCode::SERVICE_UNAVAILABLE);

        // Saved backend mode overrides request flags
        let _ = post(
            &app,
            "/api/backends/mode",
            serde_json::json!({ "toolkit": "galapy", "mode": "preview" }),
        )
        .await;
        std::fs::write(&mode_file, "gxy").unwrap();
        let (st, v) = post(
            &app,
            "/api/toolkits/galapy/run",
            serde_json::json!({ "engine_mode": "upstream" }),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(v["engine_provenance"]["kind"], "preview");

        let _ = post(
            &app,
            "/api/backends/mode",
            serde_json::json!({ "toolkit": "galapy", "mode": "upstream" }),
        )
        .await;
        std::fs::write(&mode_file, "fail").unwrap();
        let (st, _) = post(
            &app,
            "/api/toolkits/galapy/run",
            serde_json::json!({ "engine_mode": "preview" }),
        )
        .await;
        assert_eq!(st, StatusCode::SERVICE_UNAVAILABLE);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn api_toolkits_galapy_real_env_parity() {
        let Ok(root) = std::env::var("CGS_REAL_ENVS_DIR") else {
            return;
        };
        if std::env::var_os("CGS_PYTHON").is_some_and(|v| !v.to_string_lossy().trim().is_empty()) {
            return;
        }
        let tmp = std::env::temp_dir().join(format!(
            "cgs-galapy-real-parity-{}",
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
                    .uri("/api/toolkits/galapy/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(st_resp.status(), StatusCode::OK);
        let st_val: serde_json::Value =
            serde_json::from_slice(&st_resp.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(st_val["python_galapy_available"], true, "status={st_val}");
        assert_eq!(st_val["python_galapy_version"], "0.6.3", "status={st_val}");
        assert_eq!(st_val["python_astropy_available"], true, "status={st_val}");
        assert_eq!(st_val["engine"]["upstream_importable"], true);

        // Auto + {} / prefer_upstream=false / engine_mode="preview" stay native preview
        for body in [
            serde_json::json!({ "preset_id": "local_starburst" }),
            serde_json::json!({ "preset_id": "local_starburst", "prefer_upstream": false }),
            serde_json::json!({ "preset_id": "local_starburst", "engine_mode": "preview" }),
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/toolkits/galapy/run")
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
            assert_eq!(v["engine_provenance"]["kind"], "preview", "payload={v}");
        }

        // prefer_upstream=true and engine_mode="upstream" execute real galapy-fit 0.6.3
        for body in [
            serde_json::json!({ "preset_id": "local_starburst", "prefer_upstream": true }),
            serde_json::json!({ "preset_id": "local_starburst", "engine_mode": "upstream" }),
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/toolkits/galapy/run")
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
            assert_eq!(v["engine_used"], "upstream_galapy (0.6.3)", "payload={v}");
            assert_eq!(v["env_group"], "sed");
            let path = v["upstream_execution_path"].as_str().unwrap_or("");
            if path == "galapy.Galaxy.GXY" {
                assert_eq!(v["engine_mode"], "upstream");
                assert_eq!(v["engine_provenance"]["kind"], "upstream", "payload={v}");
            } else {
                assert_eq!(path, "galapy.Cosmology.CSM+StarFormationHistory.SFH");
                assert_eq!(v["engine_mode"], "native_analytical_preview");
                assert_eq!(v["engine_provenance"]["kind"], "preview", "payload={v}");
            }
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
