//! Dual-Engine HTTP API handlers for the CAMB / CLASS Boltzmann Cosmology Studio.
//!
//! - `POST /api/toolkits/camb-class/run`: validates JSON object payload, preserves
//!   explicit `"preset": null`, rejects unknown presets / enums / non-object JSON
//!   with `400 Bad Request`, executes the native Rust Boltzmann solver in
//!   `tokio::task::spawn_blocking`, and returns `500 Internal Server Error` on JoinError.
//! - `GET  /api/toolkits/camb-class/status`: executes the cached, bounded-timeout
//!   (`<= 2.5s`), path-free local `camb` / `classy` Python probe in `spawn_blocking`.

use crate::api_helpers::{bad_request, internal_error};
use crate::backends_api::BackendExecutionMode;
use crate::cosmo_igm_upstream::{probe_managed_packages, run_upstream_cosmo_igm_worker_value};
use crate::AppState;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use cgs_core::camb_class_toolkit::{
    run_camb_class_toolkit, BoltzmannCodeTarget, CambClassPreset, CambClassRequest,
    CmbSpectrumSample, MatterPkSample, NonlinearModel,
};
use serde_json::{Map, Value};

fn parse_opt_f64(obj: &Map<String, Value>, key: &str) -> Result<Option<f64>, String> {
    match obj.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(n)) => {
            let v = n
                .as_f64()
                .ok_or_else(|| format!("Parameter '{key}' must be a finite number"))?;
            if !v.is_finite() {
                return Err(format!("Parameter '{key}' must be a finite number"));
            }
            Ok(Some(v))
        }
        Some(_) => Err(format!("Parameter '{key}' must be a number")),
    }
}

fn parse_opt_usize(obj: &Map<String, Value>, key: &str) -> Result<Option<usize>, String> {
    match obj.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(n)) => {
            let u = n
                .as_u64()
                .ok_or_else(|| format!("Parameter '{key}' must be a non-negative integer"))?;
            Ok(Some(u as usize))
        }
        Some(_) => Err(format!("Parameter '{key}' must be a non-negative integer")),
    }
}

pub(crate) fn parse_camb_class_payload(payload: Value) -> Result<CambClassRequest, String> {
    let obj = payload
        .as_object()
        .ok_or_else(|| "Request body must be a JSON object".to_string())?;

    let mut req = match obj.get("preset") {
        // Explicit `"preset": null` -> custom cosmology seeded from Planck 2018 values,
        // preserving `req.preset = None` so `preset_id == "custom"`.
        Some(Value::Null) => {
            let mut r = CambClassPreset::Planck18Lcdm.default_request();
            r.preset = None;
            r.run_label = "custom_cosmo".to_string();
            r
        }
        Some(Value::String(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                let mut r = CambClassPreset::Planck18Lcdm.default_request();
                r.preset = None;
                r
            } else {
                let preset = CambClassPreset::from_name(trimmed)
                    .ok_or_else(|| format!("Unknown CAMB/CLASS preset '{trimmed}'"))?;
                preset.default_request()
            }
        }
        Some(_) => {
            return Err("Parameter 'preset' must be a string or null".to_string());
        }
        None => CambClassPreset::Planck18Lcdm.default_request(),
    };

    if let Some(val) = obj.get("code_target") {
        match val {
            Value::Null => {}
            Value::String(s) if !s.trim().is_empty() => {
                req.code_target = BoltzmannCodeTarget::from_name(s)
                    .ok_or_else(|| format!("Unsupported code_target '{s}'"))?;
            }
            Value::String(_) => {}
            _ => return Err("Parameter 'code_target' must be a string".to_string()),
        }
    }

    if let Some(val) = obj.get("nonlinear_model") {
        match val {
            Value::Null => {}
            Value::String(s) if !s.trim().is_empty() => {
                req.nonlinear_model = NonlinearModel::from_name(s)
                    .ok_or_else(|| format!("Unsupported nonlinear_model '{s}'"))?;
            }
            Value::String(_) => {}
            _ => return Err("Parameter 'nonlinear_model' must be a string".to_string()),
        }
    }

    let h0_lower = parse_opt_f64(obj, "h0")?;
    let h0_upper = parse_opt_f64(obj, "H0")?;
    let h_dim = parse_opt_f64(obj, "h")?;
    if let Some(h_val) = h_dim {
        if !h_val.is_finite() || h_val <= 0.0 {
            return Err(format!("Parameter 'h' must be positive (> 0), got {h_val}"));
        }
    }
    if let (Some(a), Some(b)) = (h0_lower, h0_upper) {
        if (a - b).abs() > 1.0e-9 {
            return Err("Conflicting values supplied for 'h0' and 'H0'".to_string());
        }
    }
    let h0_explicit = h0_lower.or(h0_upper);
    if let (Some(h0_val), Some(h_val)) = (h0_explicit, h_dim) {
        if (h0_val - h_val * 100.0).abs() > 1.0e-6 {
            return Err(
                "Conflicting values supplied for 'h0'/'H0' and 'h' (expected H0 = 100 * h)"
                    .to_string(),
            );
        }
    }
    if let Some(v) = h0_explicit.or_else(|| h_dim.map(|h_val| h_val * 100.0)) {
        req.h0 = v;
    }
    if let Some(v) = parse_opt_f64(obj, "omega_b_h2")? {
        req.omega_b_h2 = v;
    }
    if let Some(v) = parse_opt_f64(obj, "omega_c_h2")? {
        req.omega_c_h2 = v;
    }
    if let Some(v) = parse_opt_f64(obj, "tau_reio")? {
        req.tau_reio = v;
    }
    if let Some(v) = parse_opt_f64(obj, "ln10_10_as")? {
        req.ln10_10_as = v;
    }
    if let Some(v) = parse_opt_f64(obj, "n_s")? {
        req.n_s = v;
    }
    if let Some(v) = parse_opt_f64(obj, "sum_mnu_ev")? {
        req.sum_mnu_ev = v;
    }
    if let Some(v) = parse_opt_f64(obj, "n_eff")? {
        req.n_eff = v;
    }
    if let Some(v) = parse_opt_f64(obj, "w0")? {
        req.w0 = v;
    }
    if let Some(v) = parse_opt_f64(obj, "wa")? {
        req.wa = v;
    }
    if let Some(v) = parse_opt_f64(obj, "r_tensor")? {
        req.r_tensor = v;
    }
    if let Some(v) = parse_opt_f64(obj, "redshift_pk")? {
        req.redshift_pk = v;
    }
    if let Some(v) = parse_opt_usize(obj, "l_max")? {
        req.l_max = v;
    }
    if let Some(v) = parse_opt_usize(obj, "num_k")? {
        req.num_k = v;
    }
    if let Some(val) = obj.get("run_label") {
        match val {
            Value::Null => {}
            Value::String(s) => req.run_label = s.clone(),
            _ => return Err("Parameter 'run_label' must be a string".to_string()),
        }
    }

    validate_camb_class_physical_inputs(&req)?;

    Ok(req)
}

fn validate_camb_class_physical_inputs(req: &CambClassRequest) -> Result<(), String> {
    if !req.h0.is_finite() || req.h0 <= 0.0 {
        return Err(format!(
            "Parameter 'h0' (Hubble constant H0) must be positive (> 0 km/s/Mpc), got {}",
            req.h0
        ));
    }
    if !(45.0..=95.0).contains(&req.h0) {
        return Err(format!(
            "Parameter 'h0' (Hubble constant H0) must be between 45 and 95 km/s/Mpc, got {}",
            req.h0
        ));
    }
    if !req.omega_b_h2.is_finite() || req.omega_b_h2 <= 0.0 {
        return Err(format!(
            "Parameter 'omega_b_h2' must be positive (> 0), got {}",
            req.omega_b_h2
        ));
    }
    if !req.omega_c_h2.is_finite() || req.omega_c_h2 < 0.0 {
        return Err(format!(
            "Parameter 'omega_c_h2' must be non-negative (>= 0), got {}",
            req.omega_c_h2
        ));
    }
    if !req.tau_reio.is_finite() || req.tau_reio < 0.0 {
        return Err(format!(
            "Parameter 'tau_reio' must be non-negative (>= 0), got {}",
            req.tau_reio
        ));
    }
    if !req.sum_mnu_ev.is_finite() || req.sum_mnu_ev < 0.0 {
        return Err(format!(
            "Parameter 'sum_mnu_ev' must be non-negative (>= 0 eV), got {}",
            req.sum_mnu_ev
        ));
    }
    if !req.n_eff.is_finite() || req.n_eff <= 0.0 {
        return Err(format!(
            "Parameter 'n_eff' must be positive (> 0), got {}",
            req.n_eff
        ));
    }
    if !req.r_tensor.is_finite() || req.r_tensor < 0.0 {
        return Err(format!(
            "Parameter 'r_tensor' must be non-negative (>= 0), got {}",
            req.r_tensor
        ));
    }
    if !req.redshift_pk.is_finite() || req.redshift_pk < 0.0 {
        return Err(format!(
            "Parameter 'redshift_pk' must be non-negative (>= 0), got {}",
            req.redshift_pk
        ));
    }
    if req.l_max == 0 {
        return Err("Parameter 'l_max' must be positive (> 0)".to_string());
    }
    if req.num_k == 0 {
        return Err("Parameter 'num_k' must be positive (> 0)".to_string());
    }
    Ok(())
}

/// `POST /api/toolkits/camb-class/run`
pub async fn camb_class_toolkit_run_handler(
    State(state): State<AppState>,
    Json(payload): Json<Value>,
) -> Response {
    let backend_pref = crate::toolkit_guard::backend_mode(&state, "camb-class");
    let prefer_upstream = match backend_pref {
        BackendExecutionMode::Preview => false,
        BackendExecutionMode::Upstream => true,
        BackendExecutionMode::Auto => {
            payload
                .get("prefer_upstream")
                .and_then(|v| v.as_bool())
                .unwrap_or(false)
                || payload
                    .get("engine_mode")
                    .and_then(|v| v.as_str())
                    .is_some_and(|s| s.eq_ignore_ascii_case("upstream"))
        }
    };
    let uploaded_rows = payload.get("uploaded_rows").cloned();

    let req = match parse_camb_class_payload(payload) {
        Ok(r) => r,
        Err(msg) => return bad_request(msg),
    };

    let req_clone = req.clone();
    let mut resp = match tokio::task::spawn_blocking(move || run_camb_class_toolkit(&req_clone)).await
    {
        Ok(Ok(resp)) => resp,
        Ok(Err(msg)) => return bad_request(msg),
        Err(_) => return internal_error("CAMB/CLASS solver worker task panicked"),
    };

    let mut engine_mode = "analytical_preview".to_string();
    let mut upstream_package: Option<String> = None;
    let mut upstream_version: Option<String> = None;
    let mut uploaded_evaluation: Option<Value> = None;

    if prefer_upstream {
        let mut upstream_req = serde_json::json!({
            "code_target": req.code_target.as_str(),
            "nonlinear_model": req.nonlinear_model.as_str(),
            "h0": req.h0,
            "omega_b_h2": req.omega_b_h2,
            "omega_c_h2": req.omega_c_h2,
            "tau_reio": req.tau_reio,
            "ln10_10_as": req.ln10_10_as,
            "n_s": req.n_s,
            "sum_mnu_ev": req.sum_mnu_ev,
            "n_eff": req.n_eff,
            "w0": req.w0,
            "wa": req.wa,
            "r_tensor": req.r_tensor,
            "redshift_pk": req.redshift_pk,
            "l_max": req.l_max,
            "num_k": req.num_k,
        });
        if let (Some(obj), Some(rows)) = (upstream_req.as_object_mut(), uploaded_rows) {
            obj.insert("uploaded_rows".to_string(), rows);
        }
        let (status, val) =
            run_upstream_cosmo_igm_worker_value(&state, "camb-class", upstream_req).await;
        if status == StatusCode::OK
            && val.get("ok").and_then(|v| v.as_bool()) == Some(true)
            && val.get("engine_mode").and_then(|v| v.as_str()) == Some("upstream")
        {
            engine_mode = "upstream".to_string();
            upstream_package = val
                .get("package")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            upstream_version = val
                .get("version")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            uploaded_evaluation = val.get("uploaded_evaluation").cloned();

            if let Some(d) = val.get("derived").and_then(|v| v.as_object()) {
                if let Some(v) = d.get("r_d_mpc").and_then(|x| x.as_f64()).filter(|x| x.is_finite())
                {
                    resp.derived.r_d_mpc = v;
                }
                if let Some(v) = d
                    .get("theta_star_100")
                    .and_then(|x| x.as_f64())
                    .filter(|x| x.is_finite())
                {
                    resp.derived.theta_star_100 = v;
                }
                if let Some(v) = d
                    .get("sigma_8_z0")
                    .and_then(|x| x.as_f64())
                    .filter(|x| x.is_finite())
                {
                    resp.derived.sigma_8_z0 = v;
                    resp.derived.sigma_8_z = v * resp.derived.growth_factor_z;
                }
                if let Some(v) = d.get("s_8").and_then(|x| x.as_f64()).filter(|x| x.is_finite()) {
                    resp.derived.s_8 = v;
                }
                if let Some(v) = d.get("age_gyr").and_then(|x| x.as_f64()).filter(|x| x.is_finite())
                {
                    resp.derived.age_gyr = v;
                }
                if let Some(v) = d.get("omega_m").and_then(|x| x.as_f64()).filter(|x| x.is_finite())
                {
                    resp.derived.omega_m = v;
                }
                if let Some(v) = d.get("z_star").and_then(|x| x.as_f64()).filter(|x| x.is_finite())
                {
                    resp.derived.z_star = v;
                }
                if let Some(v) = d.get("z_drag").and_then(|x| x.as_f64()).filter(|x| x.is_finite())
                {
                    resp.derived.z_drag = v;
                }
                if let Some(v) = d
                    .get("da_star_mpc")
                    .and_then(|x| x.as_f64())
                    .filter(|x| x.is_finite())
                {
                    resp.derived.da_star_mpc = v;
                }
            }
            if let Some(cmb) = val
                .get("cmb")
                .and_then(|v| serde_json::from_value::<Vec<CmbSpectrumSample>>(v.clone()).ok())
            {
                if cmb.len() >= 2 {
                    // The first peak is read off the spectrum shown.
                    if let Some(p) = cmb
                        .iter()
                        .filter(|p| (140..=320).contains(&p.ell))
                        .max_by(|a, b| a.d_tt_uk2.total_cmp(&b.d_tt_uk2))
                    {
                        resp.derived.ell_peak1 = p.ell;
                        resp.derived.d_tt_peak1_uk2 = p.d_tt_uk2;
                    }
                    resp.cmb = cmb;
                }
            }
            if let Some(pk) = val
                .get("matter_pk")
                .and_then(|v| serde_json::from_value::<Vec<MatterPkSample>>(v.clone()).ok())
            {
                if pk.len() >= 2 {
                    resp.matter_pk = pk;
                }
            }
        }
    }

    let mut out = match serde_json::to_value(&resp) {
        Ok(v) => v,
        Err(_) => return internal_error("Failed to serialize CAMB/CLASS response"),
    };
    if let Some(obj) = out.as_object_mut() {
        obj.insert("engine_mode".to_string(), Value::String(engine_mode));
        if let Some(pkg) = upstream_package {
            obj.insert("upstream_package".to_string(), Value::String(pkg));
        }
        if let Some(ver) = upstream_version {
            obj.insert("upstream_version".to_string(), Value::String(ver));
        }
        if let Some(eval) = uploaded_evaluation {
            if !eval.is_null() {
                obj.insert("uploaded_evaluation".to_string(), eval);
            }
        }
    }
    (StatusCode::OK, Json(out)).into_response()
}

/// `GET /api/toolkits/camb-class/status`
pub async fn camb_class_toolkit_status_handler(State(state): State<AppState>) -> Response {
    let probe = probe_managed_packages(&state, "camb-class", &["camb", "classy"]).await;
    let camb_version = probe.packages.get("camb").cloned().flatten();
    let classy_version = probe.packages.get("classy").cloned().flatten();
    let camb_available = camb_version.is_some();
    let classy_available = classy_version.is_some();
    let external_available = camb_available || classy_available;
    let mode = if external_available {
        "upstream_ready"
    } else {
        "analytical_preview"
    };
    let message = if external_available {
        "Upstream Boltzmann solver ready in managed env"
    } else {
        "Analytical Preview active (camb/classy not installed in managed env)"
    };
    (
        StatusCode::OK,
        Json(serde_json::json!({
            "toolkit": "camb-class",
            "native_engine": "cgs-core::camb_class_toolkit (Rust Analytical Preview)",
            "native_available": true,
            "camb_available": camb_available,
            "camb_version": camb_version,
            "classy_available": classy_available,
            "classy_version": classy_version,
            "external_available": external_available,
            "env_group": probe.env_group,
            "mode": mode,
            "message": message,
        })),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::{header, Request};
    use axum::routing::{get, post};
    use axum::Router;
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn test_router() -> Router {
        let tmp = std::env::temp_dir().join("cgs-camb-class-api-unit-test");
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        Router::new()
            .route(
                "/api/toolkits/camb-class/run",
                post(camb_class_toolkit_run_handler),
            )
            .route(
                "/api/toolkits/camb-class/status",
                get(camb_class_toolkit_status_handler),
            )
            .with_state(state)
    }

    #[tokio::test]
    async fn run_endpoint_computes_desi_preset_and_exporters() {
        let app = test_router();
        let payload = serde_json::json!({
            "preset": "desi_dr1_w0wa",
            "code_target": "class",
            "nonlinear_model": "hmcode2020",
            "num_k": 80,
            "l_max": 2000
        });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/camb-class/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let json: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["preset_id"], "desi_dr1_w0wa");
        assert_eq!(json["code_target"], "class");
        assert_eq!(json["nonlinear_model"], "hmcode2020");
        assert_eq!(json["matter_pk"].as_array().unwrap().len(), 80);
        assert!(json["derived"]["r_d_mpc"].as_f64().unwrap() > 140.0);
        assert!(json["run_camb_class_py"]
            .as_str()
            .unwrap()
            .contains("def run_class():"));
        assert!(json["params_ini"].as_str().unwrap().contains("wa_fld = -0.7500"));
        assert!(json["bibtex"].as_str().unwrap().contains("Blas2011CLASS"));
    }

    #[tokio::test]
    async fn run_endpoint_preserves_explicit_null_preset_and_rejects_bad_inputs() {
        let app = test_router();

        // Explicit preset: null -> custom
        let custom_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/camb-class/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "preset": null,
                            "h0": 70.0,
                            "sum_mnu_ev": 0.15
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(custom_resp.status(), StatusCode::OK);
        let custom_body = custom_resp.into_body().collect().await.unwrap().to_bytes();
        let custom_json: Value = serde_json::from_slice(&custom_body).unwrap();
        assert_eq!(custom_json["preset_id"], "custom");
        assert!(custom_json["params"]["preset"].is_null());
        assert!((custom_json["params"]["h0"].as_f64().unwrap() - 70.0).abs() < 1e-6);

        // Unknown preset -> 400
        let bad_preset = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/camb-class/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "preset": "nonexistent_cosmo" }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_preset.status(), StatusCode::BAD_REQUEST);

        // Non-object JSON array -> 400
        let non_obj = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/camb-class/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from("[1, 2, 3]"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(non_obj.status(), StatusCode::BAD_REQUEST);

        // Unknown nonlinear_model -> 400
        let bad_nl = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/camb-class/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "nonlinear_model": "magic_nl" }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_nl.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn status_endpoint_returns_path_free_dual_engine_metadata() {
        let app = test_router();
        let resp = app
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/toolkits/camb-class/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let json: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["toolkit"], "camb-class");
        assert_eq!(json["native_available"], true);
        assert!(json["camb_available"].is_boolean());
        assert!(json["classy_available"].is_boolean());
        assert!(json["external_available"].is_boolean());
        assert!(json.get("python_executable").is_none());
    }

    #[tokio::test]
    async fn run_endpoint_covers_all_presets_domain_rejections_and_label_sanitization() {
        let app = test_router();

        // All 5 presets succeed and emit valid engine-specific params.ini
        for (preset, code_target, expected_ini_token) in [
            ("planck18_lcdm", "camb", "hubble ="),
            ("desi_dr1_w0wa", "class", "wa_fld = -0.7500"),
            ("massive_neutrinos_03ev", "camb", "hubble ="),
            ("hubble_tension_sh0es", "class", "omega_b ="),
            ("inflation_r003_bicep", "camb", "get_tensor_cls = T"),
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/toolkits/camb-class/run")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            serde_json::json!({
                                "preset": preset,
                                "code_target": code_target,
                                "num_k": 40,
                                "l_max": 1200
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK, "preset {preset} failed");
            let body = resp.into_body().collect().await.unwrap().to_bytes();
            let json: Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(json["preset_id"], preset);
            assert_eq!(json["engine_mode"], "analytical_preview");
            assert!(
                json["params_ini"]
                    .as_str()
                    .unwrap()
                    .contains(expected_ini_token),
                "preset {preset} missing '{expected_ini_token}' in params_ini"
            );
        }

        // Early-DE CPL (w0 + wa >= 0) -> 400
        let early_de = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/camb-class/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "preset": null, "w0": -0.5, "wa": 0.6 }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(early_de.status(), StatusCode::BAD_REQUEST);

        // Omega_m >= 0.96 -> 400 (low H0 + high omega_c_h2 + high sum_mnu_ev)
        let high_om = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/camb-class/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "preset": null,
                            "h0": 45.0,
                            "omega_c_h2": 0.25,
                            "omega_b_h2": 0.035
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(high_om.status(), StatusCode::BAD_REQUEST);

        // Wrong-type numeric field -> 400
        let wrong_type = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/camb-class/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(serde_json::json!({ "h0": "sixty-seven" }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(wrong_type.status(), StatusCode::BAD_REQUEST);

        // run_label sanitization
        let label_resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/camb-class/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "preset": null,
                            "run_label": "test; rm -rf / && $(id)",
                            "num_k": 32
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(label_resp.status(), StatusCode::OK);
        let label_body = label_resp.into_body().collect().await.unwrap().to_bytes();
        let label_json: Value = serde_json::from_slice(&label_body).unwrap();
        assert!(!label_json["run_camb_class_py"].as_str().unwrap().contains("rm -rf"));
        assert!(!label_json["params_ini"].as_str().unwrap().contains("rm -rf"));
    }

    #[tokio::test]
    async fn run_endpoint_rejects_non_physical_h0_and_supports_h0_alias() {
        let app = test_router();

        for bad_payload in [
            serde_json::json!({ "H0": -5 }),
            serde_json::json!({ "h0": -5 }),
            serde_json::json!({ "h": -0.5 }),
            serde_json::json!({ "H0": 0 }),
            serde_json::json!({ "h0": 0 }),
            serde_json::json!({ "h": 0 }),
            serde_json::json!({ "h0": 5.0 }),
            serde_json::json!({ "h": 0.05 }),
            serde_json::json!({ "h0": 250.0 }),
            serde_json::json!({ "h": 2.5 }),
            serde_json::json!({ "h0": 67.4, "H0": 70.0 }),
            serde_json::json!({ "h0": 67.4, "h": 0.7 }),
            serde_json::json!({ "l_max": 0 }),
            serde_json::json!({ "num_k": 0 }),
            serde_json::json!({ "omega_b_h2": 0.0 }),
            serde_json::json!({ "omega_c_h2": -0.1 }),
            serde_json::json!({ "n_eff": 0.0 }),
            serde_json::json!({ "redshift_pk": -0.5 }),
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/toolkits/camb-class/run")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(bad_payload.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                resp.status(),
                StatusCode::BAD_REQUEST,
                "payload {bad_payload} must be rejected with 400"
            );
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            let v: Value = serde_json::from_slice(&bytes).unwrap();
            let err = v["error"].as_str().unwrap_or("");
            assert!(!err.is_empty(), "payload {bad_payload} missing error message");
        }

        // Valid uppercase H0 alias and dimensionless h alias are honored
        for (body, expected_h0) in [
            (serde_json::json!({ "preset": null, "H0": 71.5 }), 71.5),
            (serde_json::json!({ "preset": null, "h": 0.715 }), 71.5),
        ] {
            let ok_resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/toolkits/camb-class/run")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(body.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(ok_resp.status(), StatusCode::OK, "body={body}");
            let bytes = ok_resp.into_body().collect().await.unwrap().to_bytes();
            let v: Value = serde_json::from_slice(&bytes).unwrap();
            assert!((v["params"]["h0"].as_f64().unwrap() - expected_h0).abs() < 1e-6);
        }
    }
}
