//! Axum HTTP handlers for the MESA 1D Stellar Evolution & Kippenhahn Studio:
//! - `GET /api/toolkits/mesa/status`: Safe cached (60s TTL, <= 3s timeout) read-only local
//!   `MESA_DIR` / `py_mesa_reader` bridge probe (zero raw host filesystem path exposure).
//! - `POST /api/toolkits/mesa/run`: Runs the pure-Rust 1D MESA stellar evolution track,
//!   Kippenhahn convection/burning structure, core (Tc, rhoc) trajectory, and
//!   `inlist_project` + `run_mesa.sh` + BibTeX exporters.

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::mesa_toolkit::{
    detect_mesa_bridge, mesa_preset_request, run_mesa_toolkit, MesaToolkitRequest,
    MesaToolkitResult, MesaWindScheme,
};
use serde::Deserialize;

/// Wire request allowing partial preset overrides cleanly.
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct MesaApiRunRequest {
    pub preset: Option<String>,
    pub initial_mass_msun: Option<f64>,
    pub metallicity_z: Option<f64>,
    pub overshoot_f_ov: Option<f64>,
    pub wind_scheme: Option<MesaWindScheme>,
    pub wind_eta: Option<f64>,
    pub mixing_length_alpha: Option<f64>,
    pub n_steps: Option<usize>,
    pub project_name: Option<String>,
}

impl MesaApiRunRequest {
    fn into_core_request(self) -> Result<MesaToolkitRequest, String> {
        let normalized_preset = self
            .preset
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());

        let mut base = if let Some(preset_id) = normalized_preset {
            mesa_preset_request(preset_id).ok_or_else(|| {
                format!(
                    "Unknown MESA preset '{}'. Valid presets: solar_1msun, intermediate_5msun, massive_15msun, massive_40msun_wr, metal_poor_pop2",
                    preset_id
                )
            })?
        } else {
            MesaToolkitRequest {
                preset: None,
                ..Default::default()
            }
        };

        if let Some(m) = self.initial_mass_msun {
            base.initial_mass_msun = m;
        }
        if let Some(z) = self.metallicity_z {
            base.metallicity_z = z;
        }
        if let Some(f_ov) = self.overshoot_f_ov {
            base.overshoot_f_ov = f_ov;
        }
        if let Some(w) = self.wind_scheme {
            base.wind_scheme = w;
        }
        if let Some(eta) = self.wind_eta {
            base.wind_eta = eta;
        }
        if let Some(alpha) = self.mixing_length_alpha {
            base.mixing_length_alpha = alpha;
        }
        if let Some(n) = self.n_steps {
            base.n_steps = n;
        }
        if let Some(name) = self.project_name {
            base.project_name = name;
        }
        Ok(base)
    }
}

/// `GET /api/toolkits/mesa/status`
pub async fn mesa_status_handler() -> Response {
    match tokio::task::spawn_blocking(detect_mesa_bridge).await {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("MESA bridge probe failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/toolkits/mesa/run`
pub async fn mesa_run_handler(Json(req): Json<MesaApiRunRequest>) -> Response {
    let core_req = match req.into_core_request() {
        Ok(r) => r,
        Err(msg) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
    };
    let res = tokio::task::spawn_blocking(move || -> MesaToolkitResult {
        run_mesa_toolkit(&core_req)
    })
    .await;

    match res {
        Ok(payload) => (StatusCode::OK, Json(payload)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("MESA toolkit worker failed: {e}") })),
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
            "cgs-mesa-api-test-{}",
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
    async fn api_toolkits_mesa_run_returns_track_kippenhahn_and_exporters() {
        let (app, tmp) = test_app();

        let body_json = serde_json::json!({
            "preset": "massive_15msun",
            "overshoot_f_ov": 0.02,
            "project_name": "rsg_15msun_check"
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/mesa/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();

        assert_eq!(val["toolkit_id"], "mesa");
        assert_eq!(val["config"]["initial_mass_msun"], 15.0);
        assert_eq!(val["config"]["overshoot_f_ov"], 0.02);
        assert!(val["track"].as_array().unwrap().len() >= 100);
        assert!(val["markers"].as_array().unwrap().len() >= 4);
        assert!(val["inlist_project"]
            .as_str()
            .unwrap()
            .contains("initial_mass = 15.0000"));
        assert!(val["run_mesa_sh"]
            .as_str()
            .unwrap()
            .contains("PROJECT_NAME=\"rsg_15msun_check\""));
        assert!(val["bibtex"]
            .as_str()
            .unwrap()
            .contains("Paxton2011ApJS..192....3P"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn api_toolkits_mesa_status_reports_native_without_raw_paths() {
        let (app, tmp) = test_app();

        let req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/mesa/status")
            .body(Body::empty())
            .unwrap();

        let resp = app.oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let text = String::from_utf8(bytes.to_vec()).unwrap();
        let val: serde_json::Value = serde_json::from_str(&text).unwrap();

        assert_eq!(val["toolkit_id"], "mesa");
        assert_eq!(val["native_available"], true);
        assert!(val.get("python_executable").is_none());
        assert!(val.get("mesa_dir").is_none());
        assert!(val["install_hint"].as_str().unwrap().contains("mesa-reader"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn api_toolkits_mesa_run_rejects_unknown_preset_with_400() {
        let (app, tmp) = test_app();

        let body_json = serde_json::json!({
            "preset": "massive_15msnu"
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/mesa/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert!(val["error"]
            .as_str()
            .unwrap()
            .contains("Unknown MESA preset 'massive_15msnu'"));

        // Custom run with null preset succeeds and does not echo a stale preset ID
        let custom_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/mesa/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({
                    "preset": null,
                    "initial_mass_msun": 7.5
                })
                .to_string(),
            ))
            .unwrap();
        let custom_resp = app.oneshot(custom_req).await.unwrap();
        assert_eq!(custom_resp.status(), StatusCode::OK);
        let custom_bytes = custom_resp.into_body().collect().await.unwrap().to_bytes();
        let custom_val: serde_json::Value = serde_json::from_slice(&custom_bytes).unwrap();
        assert!(custom_val["config"]["preset"].is_null());
        assert_eq!(custom_val["config"]["initial_mass_msun"], 7.5);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
