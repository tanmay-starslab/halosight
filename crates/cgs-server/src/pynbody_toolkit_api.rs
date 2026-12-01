//! Axum HTTP handlers for the pynbody / Tangos Simulation Halo & Disk Profiler:
//! - `GET /api/toolkits/pynbody-tangos/status`: Dual-Engine local bridge probe reporting
//!   native Rust engine readiness and optional local Python `pynbody` / `tangos` availability.
//! - `POST /api/toolkits/pynbody-tangos/run`: Evaluates angular-momentum alignment,
//!   kinematic circularity j_z/j_circ decomposition, radial density/rotation-curve/Toomre-Q/SFR
//!   profiles, Tangos merger-tree tracks, and canonical `run_pynbody_tangos.py` + BibTeX export.

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::pynbody_toolkit::{
    fallback_native_bridge_status, parse_bridge_probe_output, run_pynbody_toolkit,
    PynbodyBridgeStatus, PynbodyToolkitRequest, PynbodyToolkitResponse, PYNBODY_PROBE_CODE,
};
use std::process::Stdio;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

const PROBE_TIMEOUT: Duration = Duration::from_secs(3);
const STATUS_CACHE_TTL: Duration = Duration::from_secs(60);

static STATUS_CACHE: OnceLock<tokio::sync::Mutex<Option<(Instant, PynbodyBridgeStatus)>>> =
    OnceLock::new();

async fn probe_python_with_timeout(
    program: &str,
    args: &[&str],
    timeout: Duration,
) -> Option<PynbodyBridgeStatus> {
    let mut cmd = tokio::process::Command::new(program);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);

    let output = tokio::time::timeout(timeout, cmd.output())
        .await
        .ok()?
        .ok()?;
    if !output.status.success() {
        return None;
    }
    parse_bridge_probe_output(&output.stdout)
}

/// Safely probe local Python environment for optional `pynbody` and `tangos` packages
/// with a strict subprocess timeout so hung interpreters cannot stall Tokio workers.
pub async fn detect_local_pynbody_status_async() -> PynbodyBridgeStatus {
    probe_python_with_timeout("python3", &["-I", "-c", PYNBODY_PROBE_CODE], PROBE_TIMEOUT)
        .await
        .unwrap_or_else(fallback_native_bridge_status)
}

/// `GET /api/toolkits/pynbody-tangos/status`
pub async fn pynbody_status_handler() -> Response {
    let cache = STATUS_CACHE.get_or_init(|| tokio::sync::Mutex::new(None));
    let mut guard = cache.lock().await;
    if let Some((cached_at, ref status)) = *guard {
        if cached_at.elapsed() < STATUS_CACHE_TTL {
            return (StatusCode::OK, Json(status.clone())).into_response();
        }
    }
    let status = detect_local_pynbody_status_async().await;
    *guard = Some((Instant::now(), status.clone()));
    (StatusCode::OK, Json(status)).into_response()
}

/// `POST /api/toolkits/pynbody-tangos/run`
pub async fn pynbody_run_handler(Json(req): Json<PynbodyToolkitRequest>) -> Response {
    let res = tokio::task::spawn_blocking(move || -> Result<PynbodyToolkitResponse, String> {
        run_pynbody_toolkit(&req)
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
            Json(serde_json::json!({ "error": format!("pynbody/Tangos toolkit worker failed: {e}") })),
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
    async fn api_toolkits_pynbody_tangos_run_and_status_succeed() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-pynbody-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        let body_json = serde_json::json!({
            "target_name": "NIHAO MW Test Halo",
            "sim_format": "tipsy",
            "snapshot_path": "snapshots/g8.26e11.01024",
            "halo_id": 1,
            "alignment": "face_on",
            "log_m200_msun": 12.08,
            "log_mstar_msun": 10.74,
            "bulge_fraction": 0.22,
            "disk_scale_kpc": 3.4,
            "gas_fraction": 0.14,
            "sigma_gas_kms": 14.0,
            "n_radial_bins": 32,
            "n_tree_steps": 16,
            "major_merger_z": 1.4
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/pynbody-tangos/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["target_name"], "NIHAO MW Test Halo");
        assert_eq!(val["radial_profile"].as_array().unwrap().len(), 32);
        assert_eq!(val["tangos_track"].as_array().unwrap().len(), 16);
        assert!(val["run_pynbody_tangos_py"]
            .as_str()
            .unwrap()
            .contains("pynbody.analysis.angmom.faceon"));
        assert!(val["bibtex"]
            .as_str()
            .unwrap()
            .contains("Pontzen2018ApJS..237...23P"));

        // Reject SSRF URL in snapshot_path
        let bad_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/pynbody-tangos/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({
                    "snapshot_path": "https://evil.example/snap.hdf5"
                })
                .to_string(),
            ))
            .unwrap();
        let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
        assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);

        // GET /api/toolkits/pynbody-tangos/status
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/pynbody-tangos/status")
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
            "status endpoint must not expose raw host python executable paths"
        );
        assert!(status_val["install_command"]
            .as_str()
            .unwrap()
            .contains("pynbody"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn status_probe_enforces_subprocess_timeout() {
        let start = std::time::Instant::now();
        let res = super::probe_python_with_timeout(
            "python3",
            &["-I", "-c", "import time; time.sleep(10)"],
            std::time::Duration::from_millis(120),
        )
        .await;
        assert!(res.is_none());
        assert!(start.elapsed() < std::time::Duration::from_secs(2));
    }
}
