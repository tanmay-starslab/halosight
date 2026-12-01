//! Axum HTTP handlers for the Enzo / Grackle Cosmological AMR & Primordial Cooling Studio.
//!
//! - `POST /api/toolkits/enzo-grackle/run`: strictly validates JSON object payload and preset
//!   names, preserves explicit `preset: null` custom runs, executes the native Rust solver on
//!   `tokio::task::spawn_blocking`, and returns 9-species chemistry, Grackle cooling/heating
//!   curves, Pop III Jeans collapse track, block-AMR diagnostics, and `enzo.param` /
//!   `run_grackle.py` / BibTeX exporters.
//! - `GET /api/toolkits/enzo-grackle/status`: returns cached (60s TTL), shared-deadline
//!   (`<= 2.5s`), path-free local bridge status for `enzo`, `pygrackle`, and `yt`.

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::enzo_grackle_toolkit::{
    detect_local_enzo_grackle_status, run_enzo_grackle_toolkit, EnzoGracklePreset,
    EnzoGrackleRequest, EnzoGrackleResponse,
};
use serde_json::{Map, Value};

fn parse_opt_f64(map: &Map<String, Value>, key: &str, dest: &mut f64) -> Result<(), String> {
    if let Some(v) = map.get(key) {
        if v.is_null() {
            return Ok(());
        }
        let num = v
            .as_f64()
            .ok_or_else(|| format!("Field '{key}' must be a finite number."))?;
        if !num.is_finite() {
            return Err(format!("Field '{key}' must be finite."));
        }
        *dest = num;
    }
    Ok(())
}

fn parse_opt_bool(map: &Map<String, Value>, key: &str, dest: &mut bool) -> Result<(), String> {
    if let Some(v) = map.get(key) {
        if v.is_null() {
            return Ok(());
        }
        let b = v
            .as_bool()
            .ok_or_else(|| format!("Field '{key}' must be a boolean."))?;
        *dest = b;
    }
    Ok(())
}

fn parse_opt_u64(map: &Map<String, Value>, key: &str) -> Result<Option<u64>, String> {
    if let Some(v) = map.get(key) {
        if v.is_null() {
            return Ok(None);
        }
        let n = v
            .as_u64()
            .ok_or_else(|| format!("Field '{key}' must be a non-negative integer."))?;
        return Ok(Some(n));
    }
    Ok(None)
}

const ALLOWED_REQUEST_FIELDS: &[&str] = &[
    "preset",
    "run_name",
    "redshift",
    "log10_z_solar",
    "log10_nh_cm3",
    "temperature_k",
    "j21_lw",
    "uv_background",
    "primordial_chemistry",
    "metal_cooling",
    "box_size_mpc_h",
    "root_grid_dim",
    "max_amr_level",
    "jeans_refinement_cells",
    "overdensity_refine_factor",
    "hubble_h",
    "omega_m",
    "omega_b",
];

fn parse_enzo_grackle_request(body: Value) -> Result<EnzoGrackleRequest, String> {
    let map = body
        .as_object()
        .ok_or_else(|| "Request body must be a JSON object.".to_string())?;

    let mut unknown_keys: Vec<&str> = map
        .keys()
        .map(String::as_str)
        .filter(|k| !ALLOWED_REQUEST_FIELDS.contains(k))
        .collect();
    if !unknown_keys.is_empty() {
        unknown_keys.sort_unstable();
        return Err(format!(
            "Unknown request field(s): {}.",
            unknown_keys.join(", ")
        ));
    }

    let mut req = match map.get("preset") {
        Some(Value::Null) | None => EnzoGrackleRequest {
            preset: None,
            ..Default::default()
        },
        Some(Value::String(raw)) if raw.trim().is_empty() => EnzoGrackleRequest {
            preset: None,
            ..Default::default()
        },
        Some(Value::String(raw)) => match EnzoGracklePreset::from_name(raw) {
            Some(preset) => preset.default_request(),
            None => {
                return Err(format!(
                    "Unknown preset '{}'. Valid presets: pop3_minihalo, dcbh_lw_halo, first_galaxy_enriched, cgm_milky_way_amr, cluster_cool_core.",
                    raw.trim()
                ));
            }
        },
        Some(_) => {
            return Err("Field 'preset' must be a string or null.".to_string());
        }
    };

    if let Some(v) = map.get("run_name") {
        if !v.is_null() {
            let s = v
                .as_str()
                .ok_or_else(|| "Field 'run_name' must be a string.".to_string())?;
            req.run_name = s.to_string();
        }
    }

    parse_opt_f64(map, "redshift", &mut req.redshift)?;
    parse_opt_f64(map, "log10_z_solar", &mut req.log10_z_solar)?;
    parse_opt_f64(map, "log10_nh_cm3", &mut req.log10_nh_cm3)?;
    parse_opt_f64(map, "temperature_k", &mut req.temperature_k)?;
    parse_opt_f64(map, "j21_lw", &mut req.j21_lw)?;
    parse_opt_bool(map, "uv_background", &mut req.uv_background)?;
    parse_opt_bool(map, "metal_cooling", &mut req.metal_cooling)?;
    parse_opt_f64(map, "box_size_mpc_h", &mut req.box_size_mpc_h)?;
    parse_opt_f64(
        map,
        "overdensity_refine_factor",
        &mut req.overdensity_refine_factor,
    )?;
    parse_opt_f64(map, "hubble_h", &mut req.hubble_h)?;
    parse_opt_f64(map, "omega_m", &mut req.omega_m)?;
    parse_opt_f64(map, "omega_b", &mut req.omega_b)?;

    if let Some(v) = parse_opt_u64(map, "primordial_chemistry")? {
        req.primordial_chemistry = v.min(u8::MAX as u64) as u8;
    }
    if let Some(v) = parse_opt_u64(map, "root_grid_dim")? {
        req.root_grid_dim = v.min(u32::MAX as u64) as u32;
    }
    if let Some(v) = parse_opt_u64(map, "max_amr_level")? {
        req.max_amr_level = v.min(u8::MAX as u64) as u8;
    }
    if let Some(v) = parse_opt_u64(map, "jeans_refinement_cells")? {
        req.jeans_refinement_cells = v.min(u32::MAX as u64) as u32;
    }

    Ok(req)
}

/// `POST /api/toolkits/enzo-grackle/run`
pub async fn enzo_grackle_run_handler(Json(body): Json<Value>) -> Response {
    let req = match parse_enzo_grackle_request(body) {
        Ok(r) => r,
        Err(msg) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
    };

    let res = tokio::task::spawn_blocking(move || -> Result<EnzoGrackleResponse, String> {
        run_enzo_grackle_toolkit(&req)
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
            Json(serde_json::json!({ "error": format!("Enzo/Grackle toolkit worker failed: {e}") })),
        )
            .into_response(),
    }
}

/// `GET /api/toolkits/enzo-grackle/status`
pub async fn enzo_grackle_status_handler() -> Response {
    match tokio::task::spawn_blocking(detect_local_enzo_grackle_status).await {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Enzo/Grackle status probe failed: {e}") })),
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

    fn test_app() -> (axum::Router, std::path::PathBuf) {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-enzo-grackle-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        (build_router(state), tmp)
    }

    #[tokio::test]
    async fn enzo_grackle_run_supports_presets_and_explicit_null_preset() {
        let (app, tmp) = test_app();

        // 1. Valid preset request
        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/enzo-grackle/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "preset": "pop3_minihalo" }).to_string(),
            ))
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["preset_id"], "pop3_minihalo");
        assert!(val["cooling_curve"].as_array().unwrap().len() >= 90);
        assert!(val["collapse_track"].as_array().unwrap().len() >= 80);
        assert!(val["amr_levels"].as_array().unwrap().len() >= 10);
        assert!(val["enzo_param"].as_str().unwrap().contains("use_grackle"));
        assert!(val["run_grackle_py"]
            .as_str()
            .unwrap()
            .contains("from pygrackle import chemistry_data"));
        assert!(val["bibtex"].as_str().unwrap().contains("Bryan2014"));

        // 2. Explicit preset: null preserves custom parameters without overwriting with preset_id
        let custom_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/enzo-grackle/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({
                    "preset": null,
                    "redshift": 12.5,
                    "j21_lw": 500.0,
                    "log10_z_solar": -3.0,
                    "metal_cooling": true,
                    "max_amr_level": 12
                })
                .to_string(),
            ))
            .unwrap();
        let custom_resp = app.clone().oneshot(custom_req).await.unwrap();
        assert_eq!(custom_resp.status(), StatusCode::OK);
        let custom_bytes = custom_resp.into_body().collect().await.unwrap().to_bytes();
        let custom_val: serde_json::Value = serde_json::from_slice(&custom_bytes).unwrap();
        assert!(custom_val["preset_id"].is_null());
        assert_eq!(custom_val["redshift"], 12.5);
        assert_eq!(custom_val["j21_lw"], 500.0);
        assert_eq!(custom_val["amr_levels"].as_array().unwrap().len(), 13);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn enzo_grackle_run_rejects_non_object_json_and_unknown_presets() {
        let (app, tmp) = test_app();

        // Non-object JSON array -> 400
        let arr_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/enzo-grackle/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from("[1, 2, 3]"))
            .unwrap();
        let arr_resp = app.clone().oneshot(arr_req).await.unwrap();
        assert_eq!(arr_resp.status(), StatusCode::BAD_REQUEST);

        // Non-object JSON scalar -> 400
        let str_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/enzo-grackle/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from("\"hello\""))
            .unwrap();
        let str_resp = app.clone().oneshot(str_req).await.unwrap();
        assert_eq!(str_resp.status(), StatusCode::BAD_REQUEST);

        // Unknown non-empty preset -> 400
        let bad_preset_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/enzo-grackle/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "preset": "totally_invalid_preset" }).to_string(),
            ))
            .unwrap();
        let bad_preset_resp = app.clone().oneshot(bad_preset_req).await.unwrap();
        assert_eq!(bad_preset_resp.status(), StatusCode::BAD_REQUEST);

        // Unknown / misspelled JSON key -> 400
        let unknown_key_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/enzo-grackle/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({
                    "preset": "pop3_minihalo",
                    "temperature_kk": 500.0
                })
                .to_string(),
            ))
            .unwrap();
        let unknown_key_resp = app.clone().oneshot(unknown_key_req).await.unwrap();
        assert_eq!(unknown_key_resp.status(), StatusCode::BAD_REQUEST);
        let unknown_key_bytes = unknown_key_resp.into_body().collect().await.unwrap().to_bytes();
        let unknown_key_val: serde_json::Value = serde_json::from_slice(&unknown_key_bytes).unwrap();
        assert!(
            unknown_key_val["error"]
                .as_str()
                .unwrap_or("")
                .contains("temperature_kk"),
            "Error message should identify the unknown key: {unknown_key_val}"
        );

        // Unsupported primordial_chemistry = 3 (12-species + D/HD) -> 400
        let bad_chem_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/enzo-grackle/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({
                    "preset": "pop3_minihalo",
                    "primordial_chemistry": 3
                })
                .to_string(),
            ))
            .unwrap();
        let bad_chem_resp = app.clone().oneshot(bad_chem_req).await.unwrap();
        assert_eq!(bad_chem_resp.status(), StatusCode::BAD_REQUEST);
        let bad_chem_bytes = bad_chem_resp.into_body().collect().await.unwrap().to_bytes();
        let bad_chem_val: serde_json::Value = serde_json::from_slice(&bad_chem_bytes).unwrap();
        assert!(
            bad_chem_val["error"]
                .as_str()
                .unwrap_or("")
                .contains("primordial_chemistry"),
            "Error message should identify unsupported primordial_chemistry: {bad_chem_val}"
        );

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn enzo_grackle_status_is_fast_and_never_exposes_host_paths() {
        let (app, tmp) = test_app();

        let req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/enzo-grackle/status")
            .body(Body::empty())
            .unwrap();
        let resp = app.oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let raw_text = String::from_utf8_lossy(&bytes);
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["toolkit"], "enzo-grackle");
        assert_eq!(val["native_available"], true);
        assert!(val.get("python_executable").is_none());
        assert!(!raw_text.contains("/usr/"), "Must not leak host paths: {raw_text}");
        assert!(!raw_text.contains("/home/"), "Must not leak host paths: {raw_text}");

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
