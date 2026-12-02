//! Axum HTTP API routes for the REBOUND Symplectic N-Body Dynamics Studio.
//!
//! Endpoints:
//! - `POST /api/toolkits/rebound/run`: Run native Rust WHFast / Velocity-Verlet simulation.
//! - `GET /api/toolkits/rebound/status`: Report local external Python `rebound` bridge status.

use axum::http::StatusCode;
use axum::Json;
use cgs_core::rebound_toolkit::{
    detect_local_rebound_bridge, run_rebound_toolkit, ReboundExternalBridgeStatus,
    ReboundToolkitRequest, ReboundToolkitResponse,
};

/// Map a blocking-task join failure into an HTTP 500 JSON error response.
fn simulation_join_error(err: tokio::task::JoinError) -> (StatusCode, Json<serde_json::Value>) {
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(serde_json::json!({
            "error": format!("REBOUND simulation task failed: {err}")
        })),
    )
}

fn validate_rebound_request(req: &ReboundToolkitRequest) -> Result<(), String> {
    if !req.t_end.is_finite() || req.t_end <= 0.0 {
        return Err(format!(
            "t_end must be a finite positive number, got {}",
            req.t_end
        ));
    }
    if !req.dt.is_finite() || req.dt <= 0.0 {
        return Err(format!("dt must be a finite positive number, got {}", req.dt));
    }
    if req.n_samples < 2 {
        return Err(format!("n_samples must be >= 2, got {}", req.n_samples));
    }
    if !req.softening.is_finite() || req.softening < 0.0 {
        return Err(format!(
            "softening must be a finite non-negative number, got {}",
            req.softening
        ));
    }
    if !req.perturber_inclination_deg.is_finite() {
        return Err(format!(
            "perturber_inclination_deg must be finite, got {}",
            req.perturber_inclination_deg
        ));
    }
    if !req.perturber_eccentricity.is_finite()
        || !(0.0..1.0).contains(&req.perturber_eccentricity)
    {
        return Err(format!(
            "perturber_eccentricity must be finite in [0, 1), got {}",
            req.perturber_eccentricity
        ));
    }
    if !req.mass_ratio_scale.is_finite() || req.mass_ratio_scale <= 0.0 {
        return Err(format!(
            "mass_ratio_scale must be a finite positive number, got {}",
            req.mass_ratio_scale
        ));
    }
    Ok(())
}

/// Strip raw host filesystem paths from REBOUND external bridge status before serializing HTTP responses.
fn redact_rebound_bridge_status(
    mut status: ReboundExternalBridgeStatus,
) -> ReboundExternalBridgeStatus {
    status.python_path = None;
    status
}

/// Run the REBOUND Symplectic N-Body Dynamics Studio (`POST /api/toolkits/rebound/run`).
pub async fn rebound_toolkit_run_handler(
    Json(req): Json<ReboundToolkitRequest>,
) -> Result<Json<ReboundToolkitResponse>, (StatusCode, Json<serde_json::Value>)> {
    if let Err(msg) = validate_rebound_request(&req) {
        return Err((StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg }))));
    }
    let resp = tokio::task::spawn_blocking(move || run_rebound_toolkit(&req))
        .await
        .map_err(simulation_join_error)?;
    Ok(Json(resp))
}

/// Report local external Python `rebound` bridge status (`GET /api/toolkits/rebound/status`).
pub async fn rebound_toolkit_status_handler() -> Json<ReboundExternalBridgeStatus> {
    let status = tokio::task::spawn_blocking(detect_local_rebound_bridge)
        .await
        .unwrap_or_else(|_| ReboundExternalBridgeStatus {
            available: false,
            python_path: None,
            rebound_version: None,
            engine_mode: "Native Rust Engine".to_string(),
            install_hint: "Install REBOUND locally via `pip install rebound`.".to_string(),
        });
    Json(redact_rebound_bridge_status(status))
}

#[cfg(test)]
mod tests {
    use crate::{build_router, AppState};
    use axum::body::Body;
    use axum::http::{Request, StatusCode};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    #[tokio::test]
    async fn test_rebound_toolkit_status_endpoint() {
        let app = build_router(AppState::new(std::env::temp_dir(), std::env::temp_dir()));
        let resp = app
            .oneshot(
                Request::builder()
                    .uri("/api/toolkits/rebound/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert!(json["available"].is_boolean());
        assert!(json["engine_mode"].is_string());
        assert!(json["install_hint"].is_string());
    }

    #[tokio::test]
    async fn test_rebound_toolkit_run_endpoint_whfast_and_kozai() {
        let app = build_router(AppState::new(std::env::temp_dir(), std::env::temp_dir()));
        let body = serde_json::json!({
            "preset": "kozai_lidov_triple",
            "integrator": "whfast",
            "t_end": 120.0,
            "dt": 0.025,
            "n_samples": 96,
            "perturber_inclination_deg": 72.0,
            "perturber_eccentricity": 0.2,
            "mass_ratio_scale": 1.0,
            "enable_megno": true
        });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/rebound/run")
                    .header("content-type", "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(json["preset"], "kozai_lidov_triple");
        assert_eq!(json["integrator"], "whfast");
        assert!(json["bodies"].as_array().unwrap().len() >= 3);
        assert!(json["diagnostics"]["max_rel_energy_error"].as_f64().unwrap() < 1.0e-3);
        assert!(json["run_rebound_py"].as_str().unwrap().contains("import rebound"));
        assert!(json["bibtex"].as_str().unwrap().contains("Rein2012"));
    }

    #[tokio::test]
    async fn test_simulation_join_error_maps_to_http_500() {
        let err = tokio::task::spawn_blocking(|| -> () {
            panic!("synthetic solver panic");
        })
        .await
        .unwrap_err();
        let (status, axum::Json(payload)) = super::simulation_join_error(err);
        assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
        assert!(payload["error"]
            .as_str()
            .unwrap()
            .contains("REBOUND simulation task failed"));
    }
}
